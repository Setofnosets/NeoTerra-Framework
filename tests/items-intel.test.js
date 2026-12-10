import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyOps, describeOp, normalizeOp, planOps, LEAD_CONFIDENCE } from '../src/agents/tracker-ops.js';
import { buildStateTrackerPrompt } from '../src/agents/state-tracker.js';
import { readInventory, discoveredWeaknesses } from '../src/core/attempt-contract.js';
import { createWorldStateStore } from '../src/state/store.js';
import { carriedItems, buildPlayerSheet, renderPlayerPanelMarkup } from '../src/ui/player-panel.js';
import { buildJournalIntel, renderJournalMarkup } from '../src/ui/journal.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const WEAKNESSES = [
    { id: 'fears-water', name: 'Fears running water', description: 'She never fights near a river.', hint: 'she keeps away from the canal' },
    { id: 'old-wound', name: 'Old wound', description: 'Her left side is weak.', hint: 'she guards her left side' },
];

/** A seeded state with two weaknesses on one character and one open lead. */
function fixture() {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'intel-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'intel-test', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    const state = store.get();
    const id = Object.keys(state.characters).find((key) => state.characters[key].controlledBy !== 'player');
    return {
        id,
        state: {
            ...state,
            characters: { ...state.characters, [id]: { ...state.characters[id], weaknesses: WEAKNESSES } },
            flags: {
                ...(state.flags ?? {}),
                leads: [{ id: 'canal', title: 'The canal rumour', detail: 'someone saw her there', status: 'open', createdTurn: 1 }],
            },
        },
    };
}

const base = { confidence: 0.9, evidence: 'x' };
const withItems = (state, inventory) => ({ ...state, flags: { ...state.flags, inventory } });

test('item gain stores name only, or description and enables', () => {
    const { state } = fixture();
    let result = applyOps(state, [normalizeOp({ ...base, kind: 'item', action: 'gain', name: 'Rope' }, state).op]);
    assert.deepEqual(readInventory(result.state), [{ name: 'Rope', description: '', enables: '', status: 'ok', gainedTurn: state.meta.turn }]);
    const raw = { ...base, kind: 'item', action: 'gain', name: 'Bolt cutters', description: 'Heavy cutters', enables: 'cut chain-link' };
    result = applyOps(state, [normalizeOp(raw, state).op]);
    const [item] = readInventory(result.state);
    assert.equal(item.enables, 'cut chain-link');
    assert.equal(item.status, 'ok');
});

test('regaining a carried item updates its text; without new text it is already held', () => {
    const { state } = fixture();
    const held = withItems(state, [{ name: 'Rope', gainedTurn: 2 }]);
    assert.equal(normalizeOp({ ...base, kind: 'item', action: 'gain', name: 'rope' }, held).reason, 'already-held');
    const op = normalizeOp({ ...base, kind: 'item', action: 'gain', name: 'Rope', enables: 'climb walls' }, held).op;
    const next = applyOps(held, [op]).state;
    const items = readInventory(next);
    assert.equal(items.length, 1);
    assert.equal(items[0].enables, 'climb walls');
    assert.equal(items[0].gainedTurn, 2);
});

test('item lose and repair', () => {
    const { state } = fixture();
    const held = withItems(state, [{ name: 'Rope', gainedTurn: 2 }, { name: 'Mask', status: 'damaged', gainedTurn: 3 }]);
    assert.equal(normalizeOp({ ...base, kind: 'item', action: 'lose', name: 'Sword' }, held).reason, 'not-held');
    assert.equal(normalizeOp({ ...base, kind: 'item', action: 'repair', name: 'Rope' }, held).reason, 'no-change');
    assert.equal(normalizeOp({ ...base, kind: 'item', action: 'repair', name: 'Sword' }, held).reason, 'not-held');
    const repaired = applyOps(held, [normalizeOp({ ...base, kind: 'item', action: 'repair', name: 'mask' }, held).op]).state;
    assert.equal(readInventory(repaired).find((item) => item.name === 'Mask').status, 'ok');
    const lost = applyOps(held, [normalizeOp({ ...base, kind: 'item', action: 'lose', name: 'Rope' }, held).op]).state;
    assert.deepEqual(readInventory(lost).map((item) => item.name), ['Mask']);
    assert.equal(describeOp({ kind: 'item', action: 'repair', name: 'Mask' }, held), 'Repaired: Mask');
});

test('old inventory entries stay readable', () => {
    const { state } = fixture();
    const held = withItems(state, [{ name: 'Lantern', gainedTurn: 4 }]);
    assert.deepEqual(readInventory(held)[0], { name: 'Lantern', description: '', enables: '', status: 'ok', gainedTurn: 4 });
});

test('Carrying card shows enables and a damaged marker', () => {
    const { state } = fixture();
    const held = withItems(state, [
        { name: 'Lantern', gainedTurn: 4 },
        { name: 'Cutters', enables: 'cut chain-link', status: 'damaged', gainedTurn: 5 },
    ]);
    const items = carriedItems(held);
    assert.equal(items[0].name, 'Cutters');
    assert.equal(items[0].damaged, true);
    assert.equal(items[0].enables, 'cut chain-link');
    assert.equal(items[1].damaged, false);
    const markup = renderPlayerPanelMarkup(buildPlayerSheet({ state: held }));
    assert.match(markup, /neoterra-player-item-damaged/);
    assert.match(markup, /cut chain-link/);
});

test('intel op validation', () => {
    const { state, id } = fixture();
    const op = { ...base, kind: 'intel', characterId: id, weaknessId: 'fears-water' };
    assert.equal(normalizeOp({ ...op, characterId: 'nobody' }, state).reason, 'unknown-character:nobody');
    assert.equal(normalizeOp({ ...op, weaknessId: 'nope' }, state).reason, 'unknown-weakness:nope');
    assert.equal(normalizeOp(op, state).ok, true);
    const applied = applyOps(state, [normalizeOp(op, state).op]);
    assert.equal(applied.failed.length, 0);
    assert.deepEqual(discoveredWeaknesses(applied.state, id).map((entry) => entry.id), ['fears-water']);
    assert.ok(applied.state.recentEvents.some((event) => /You learned something about .*: Fears running water\./.test(event.summary)));
    assert.equal(normalizeOp(op, applied.state).reason, 'already-discovered');
});

test('intel below the lead confidence is ignored', () => {
    const { state, id } = fixture();
    const low = { kind: 'intel', characterId: id, weaknessId: 'fears-water', confidence: LEAD_CONFIDENCE - 0.1, evidence: 'x' };
    const plan = planOps({ ops: [low, { ...low, confidence: LEAD_CONFIDENCE }], state });
    assert.equal(plan.ignored.length, 1);
    assert.equal(plan.apply.length, 1);
});

test('a lead resolve can reveal a weakness at the same time', () => {
    const { state, id } = fixture();
    const raw = { ...base, kind: 'lead', action: 'resolve', leadId: 'canal', characterId: id, weaknessId: 'old-wound' };
    const op = normalizeOp(raw, state).op;
    assert.equal(op.weaknessId, 'old-wound');
    const next = applyOps(state, [op]).state;
    assert.equal(next.flags.leads[0].status, 'resolved');
    assert.deepEqual(discoveredWeaknesses(next, id).map((entry) => entry.id), ['old-wound']);
    // A bad weakness drops only the reveal.
    const bad = normalizeOp({ ...raw, weaknessId: 'nope' }, state);
    assert.equal(bad.ok, true);
    assert.equal(bad.op.weaknessId, undefined);
    // An unsure resolve still settles the lead without the reveal.
    const plan = planOps({ ops: [{ ...raw, confidence: 0.65 }], state });
    assert.equal(plan.apply[0].weaknessId, undefined);
});

test('tracker prompt lists undiscovered weakness ids and hints only', () => {
    const { state, id } = fixture();
    const here = { ...state, scene: { ...state.scene, present: [id] } };
    const prompt = buildStateTrackerPrompt({ state: here, message: 'hello' });
    assert.match(prompt, /fears-water \(she keeps away from the canal\)/);
    assert.match(prompt, /old-wound/);
    assert.doesNotMatch(prompt, /Fears running water/);
    assert.doesNotMatch(prompt, /never fights near a river/);
    const learned = applyOps(here, [normalizeOp({ ...base, kind: 'intel', characterId: id, weaknessId: 'fears-water' }, here).op]).state;
    const after = buildStateTrackerPrompt({ state: learned, message: 'hello' });
    assert.doesNotMatch(after, /fears-water/);
    assert.match(after, /old-wound/);
});

test('prompt hints cover characters named by an open lead and skip absent ones', () => {
    const { state, id } = fixture();
    const quiet = buildStateTrackerPrompt({ state, message: 'hello' });
    assert.doesNotMatch(quiet, /Undiscovered weaknesses/);
    const name = state.characters[id].displayName;
    const led = { ...state, flags: { ...state.flags, leads: [{ id: 'l', title: `Find ${name}`, status: 'open', createdTurn: 1 }] } };
    assert.match(buildStateTrackerPrompt({ state: led, message: 'hello' }), /fears-water/);
});

test('Journal intel model and markup', () => {
    const { state, id } = fixture();
    assert.deepEqual(buildJournalIntel(state), []);
    let next = applyOps(state, [normalizeOp({ ...base, kind: 'intel', characterId: id, weaknessId: 'fears-water' }, state).op]).state;
    next = applyOps(next, [normalizeOp({ ...base, kind: 'intel', characterId: id, weaknessId: 'old-wound' }, next).op]).state;
    const intel = buildJournalIntel(next);
    assert.equal(intel.length, 1);
    assert.deepEqual(intel[0].weaknesses.map((entry) => entry.id), ['old-wound', 'fears-water']);
    const markup = renderJournalMarkup({ view: 'leads', intel });
    assert.match(markup, /Known weaknesses/);
    assert.match(markup, /Her left side is weak\./);
    assert.match(renderJournalMarkup({ view: 'leads' }), /Nothing yet/);
});
