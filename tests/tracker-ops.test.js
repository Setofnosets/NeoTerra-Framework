import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    STATE_TRACKER_SCHEMA,
    applyTrackerOps,
    buildStateTrackerPrompt,
    normalizeStateTrackerResult,
    runTurnPipeline,
} from '../src/agents/state-tracker.js';
import {
    applyOps,
    describeOp,
    expirePendingOps,
    isMajorOp,
    normalizeOp,
    planOps,
    resolvePendingOp,
} from '../src/agents/tracker-ops.js';
import { validateJsonSchema } from '../src/agents/client.js';
import { validateWorldState } from '../src/state/world-state.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { renderContext } from '../src/context/renderer.js';
import { createWorldStateStore } from '../src/state/store.js';
import { buildConfirmBarModel } from '../src/ui/confirm-bar.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

function makeStore() {
    const store = createWorldStateStore({
        metadata: {},
        chatId: 'ops-test',
        storage: null,
        schedule: () => 1,
        cancel: () => {},
        context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'ops-test', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    return store;
}

function places(state) {
    const here = state.scene.locationId;
    const district = state.locations[here].district;
    const ids = Object.keys(state.locations);
    return {
        here,
        near: ids.find((id) => id !== here && state.locations[id].district === district) ?? null,
        far: ids.find((id) => state.locations[id].district && state.locations[id].district !== district),
    };
}

function someCharacter(state) {
    return Object.keys(state.characters).find((id) => state.characters[id].alive !== false
        && state.characters[id].controlledBy !== 'player');
}

test('the tracker schema accepts ops, and the prompt lists the ids it may use', () => {
    const output = {
        changes: [], relationships: [], rationale: '',
        ops: [{ kind: 'lead', action: 'add', title: 'The courier', confidence: 0.8, evidence: 'a courier ran' }],
    };
    assert.equal(validateJsonSchema(output, STATE_TRACKER_SCHEMA).ok, true);
    const state = makeStore().get();
    const prompt = buildStateTrackerPrompt({ state, message: 'x' });
    assert.match(prompt, /## Reference \(ids for ops\)/);
    assert.match(prompt, new RegExp(`Locations: .*${state.scene.locationId}`));
    assert.match(prompt, /## World ops/);
});

test('ops are validated against the world', () => {
    const state = makeStore().get();
    assert.equal(normalizeOp({ kind: 'move', to: 'nowhere', confidence: 1 }, state).reason, 'unknown-location:nowhere');
    assert.equal(normalizeOp({ kind: 'move', to: state.scene.locationId, confidence: 1 }, state).reason, 'already-there');
    assert.equal(normalizeOp({ kind: 'present', characterId: 'nobody', action: 'enter' }, state).ok, false);
    assert.equal(normalizeOp({ kind: 'faction', factionId: 'nope', influenceDelta: 5 }, state).ok, false);
    assert.equal(normalizeOp({ kind: 'fate', characterId: 'x', outcome: 'dead' }, state).ok, false);
    assert.equal(normalizeOp({ kind: 'spell' }, state).reason, 'unknown-kind');
    const factionId = Object.keys(state.factions)[0];
    assert.equal(normalizeOp({ kind: 'faction', factionId, influenceDelta: 40 }, state).op.influenceDelta, 10);
});

test('weak ops are ignored, big ones held, small ones applied', () => {
    const state = makeStore().get();
    const { near, far } = places(state);
    const who = someCharacter(state);
    const plan = planOps({
        state,
        ops: [
            { kind: 'lead', action: 'add', title: 'A smell of ozone', confidence: 0.3 },
            { kind: 'lead', action: 'add', title: 'The courier', confidence: 0.9 },
            { kind: 'fate', characterId: who, outcome: 'captured', confidence: 0.95 },
            { kind: 'move', to: far, confidence: 0.9 },
            ...(near ? [{ kind: 'move', to: near, confidence: 0.9 }] : []),
            { kind: 'move', to: 'atlantis', confidence: 0.9 },
        ],
    });
    assert.equal(plan.ignored.length, 1);
    assert.deepEqual(plan.pending.map((op) => op.kind), ['fate', 'move']);
    assert.deepEqual(plan.apply.map((op) => op.kind), near ? ['lead', 'move'] : ['lead']);
    assert.equal(plan.rejected.length, 1);
    assert.equal(isMajorOp({ kind: 'faction', factionId: 'a', allegiance: 'a' }, state), true);
});

test('applied ops change the world and leave a valid state', () => {
    const state = makeStore().get();
    const { here, far } = places(state);
    const who = someCharacter(state);
    const factionId = Object.keys(state.factions)[0];
    const before = state.factions[factionId].influence;
    const ops = [
        { kind: 'lead', action: 'add', leadId: 'the-courier', title: 'The courier', confidence: 1 },
        { kind: 'item', action: 'gain', name: 'Brass key', confidence: 1 },
        { kind: 'move', place: 'the back room', confidence: 1 },
        { kind: 'faction', factionId, influenceDelta: -5, confidence: 1 },
        { kind: 'present', characterId: who, action: state.scene.present.includes(who) ? 'leave' : 'enter', confidence: 1 },
    ];
    const result = applyOps(state, ops.map((op) => normalizeOp(op, state).op));
    assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
    const next = result.state;
    assert.equal(validateWorldState(next).ok, true);
    assert.equal(next.flags.leads[0].status, 'open');
    assert.deepEqual(next.flags.inventory.map((item) => item.name), ['Brass key']);
    assert.deepEqual(next.flags.subScene, { locationId: here, place: 'the back room', turn: next.meta.turn });
    assert.equal(next.factions[factionId].influence, Math.max(0, before - 5));
    assert.notEqual(next.scene.present.includes(who), state.scene.present.includes(who));

    const moved = applyOps(next, [{ kind: 'move', to: far, confidence: 1 }]).state;
    assert.equal(moved.scene.locationId, far);
    assert.equal(moved.flags.subScene, undefined, 'a real move leaves the sub-scene');
    const mapTrip = applyWorldEvents(next, [{ type: 'SET_LOCATION', locationId: far }]);
    assert.equal(mapTrip.flags.subScene, undefined, 'map travel leaves it too');

    const resolved = applyOps(next, [normalizeOp({ kind: 'lead', action: 'resolve', leadId: 'the-courier', confidence: 1 }, next).op]).state;
    assert.equal(resolved.flags.leads[0].status, 'resolved');
});

test('pending ops: keep applies, set aside notes it, silence lapses after three turns', () => {
    const store = makeStore();
    const who = someCharacter(store.get());
    const report = applyTrackerOps(store, { ops: [{ kind: 'fate', characterId: who, outcome: 'captured', confidence: 0.9, evidence: 'they drag her off' }] });
    assert.equal(report.pending.length, 1);
    assert.equal(store.get().characters[who].status === 'captured', false, 'held, not applied');

    const model = buildConfirmBarModel(store.get());
    assert.equal(model.visible, true);
    assert.equal(model.rows[0].turnsLeft, 4, 'before this reply ticks the clock');
    const ticked = { ...store.get(), meta: { ...store.get().meta, turn: store.get().meta.turn + 1 } };
    assert.equal(buildConfirmBarModel(ticked).rows[0].turnsLeft, 3);

    const kept = resolvePendingOp(store.get(), report.pending[0].id, true);
    assert.equal(kept.ok, true);
    assert.equal(kept.state.characters[who].status, 'captured');
    assert.equal(kept.state.flags.pendingOps.length, 0);

    const aside = resolvePendingOp(store.get(), report.pending[0].id, false);
    assert.equal(aside.state.characters[who].status === 'captured', false);
    assert.match(aside.state.recentEvents.at(-1).summary, /^Set aside: /);

    const later = { ...store.get(), meta: { ...store.get().meta, turn: store.get().meta.turn + 4 } };
    assert.equal(expirePendingOps({ ...later, meta: { ...later.meta, turn: later.meta.turn - 1 } }).lapsed.length, 0);
    const expired = expirePendingOps(later);
    assert.equal(expired.lapsed.length, 1);
    assert.equal(expired.state.flags.pendingOps.length, 0);
    assert.match(expired.state.recentEvents.at(-1).summary, /^Unconfirmed, let go: /);
});

test('a narrated trip costs travel time on the clock', async () => {
    const store = makeStore();
    const { far } = places(store.get());
    const tracker = {
        run: async () => ({
            ...normalizeStateTrackerResult({ result: { changes: [], relationships: [], rationale: '', elapsedMinutes: 2 }, state: store.get() }),
            ops: [{ kind: 'move', to: far, confidence: 0.9 }],
        }),
    };
    const settings = { agents: { stateTracker: { enabled: true } }, clock: { storyTime: true }, pacing: { enabled: false } };
    const result = await runTurnPipeline({ store, tracker, getSettings: () => settings, message: 'We cross town.' });
    // Cross-district: held for confirmation, so no time is charged yet.
    assert.equal(result.tracker.ops.pending.length, 1);
    assert.equal(result.tracker.ops.minMinutes, 0);

    const { near } = places(store.get());
    if (near) {
        tracker.run = async () => ({ ...normalizeStateTrackerResult({ result: null, state: store.get() }), ops: [{ kind: 'move', to: near, confidence: 0.9 }] });
        const short = await runTurnPipeline({ store, tracker, getSettings: () => settings, message: 'Next door.' });
        assert.equal(short.tracker.ops.applied.length, 1);
        assert.equal(short.tracker.ops.minMinutes, 15);
        assert.equal(store.get().scene.locationId, near);
    }
});

test('the narrator sees the sub-scene, open leads, items and unconfirmed changes', () => {
    const store = makeStore();
    const who = someCharacter(store.get());
    applyTrackerOps(store, {
        ops: [
            { kind: 'move', place: 'the roof', confidence: 0.9 },
            { kind: 'lead', action: 'add', title: 'The courier', confidence: 0.9 },
            { kind: 'item', action: 'gain', name: 'Brass key', confidence: 0.9 },
            { kind: 'fate', characterId: who, outcome: 'dead', confidence: 0.9 },
        ],
    });
    const text = renderContext(store.get(), { descriptive: true }).text;
    assert.match(text, /Inside: the roof/);
    assert.match(text, /Open leads: The courier/);
    assert.match(text, /Carrying: Brass key/);
    assert.match(text, /Unconfirmed \(keep open, do not build on\): .* dies/);
    const entry = store.get().flags.pendingOps[0];
    const aside = resolvePendingOp(store.get(), entry.id, false).state;
    assert.match(renderContext(aside, { descriptive: true }).text, /Did not happen \(the player set it aside\): .* dies/);
    assert.equal(describeOp({ kind: 'fate', characterId: 'player', outcome: 'captured' }, aside), 'You are captured');
});

/* ---------------------- playtest fixes (phase 3 step 1) ---------------------- */

import { salvageJsonValue } from '../src/agents/client.js';
import { STATE_TRACKER_SCHEMA as TRACKER_SCHEMA } from '../src/agents/state-tracker.js';
import { locationNamedIn, titleOverlap, MAX_OPEN_LEADS } from '../src/agents/tracker-ops.js';
import { previewCheck } from '../src/flows/action-check.js';
import { fallbackAdjudication } from '../src/core/attempt-contract.js';

function inCombat(state, who) {
    return {
        ...state,
        meta: { ...state.meta, inCombat: true },
        scene: { ...state.scene, combat: { id: 'c1', kind: 'skirmish', participants: ['player', who], sides: { player: 'hero', [who]: 'villain' }, round: 2, maxRounds: 8 } },
    };
}

test('B1: the story can end a fight; without one the op is refused', () => {
    const state = makeStore().get();
    const who = someCharacter(state);
    assert.equal(normalizeOp({ kind: 'combat', action: 'end', confidence: 0.9 }, state).reason, 'no-combat');
    const fighting = inCombat(state, who);
    const plan = planOps({ state: fighting, ops: [{ kind: 'combat', action: 'end', confidence: 0.9, evidence: 'he goes down' }] });
    assert.equal(plan.apply.length, 1, 'ending a fight needs no confirmation');
    const ended = applyOps(fighting, plan.apply).state;
    assert.equal(ended.scene.combat, null);
    assert.equal(ended.meta.inCombat, false);
    assert.equal(ended.flags.lastCombat.endReason, 'narrated');
    assert.equal(fighting.scene.combat.id, 'c1', 'the input state is untouched');
});

test('phase 4: the story alone cannot end a fight run on action checks', () => {
    const state = makeStore().get();
    const who = someCharacter(state);
    const fighting = inCombat(state, who);
    const engine = { ...fighting, scene: { ...fighting.scene, combat: { ...fighting.scene.combat, edges: { player: [], opponents: [] }, log: [] } } };
    assert.equal(normalizeOp({ kind: 'combat', action: 'end', confidence: 0.9 }, engine).reason, 'engine-owned-fight');
});

test('B2: a cross-district move the player asked for applies at once', () => {
    const state = makeStore().get();
    const { far } = places(state);
    const farName = state.locations[far].name;
    const asked = planOps({ state, ops: [{ kind: 'move', to: far, confidence: 0.9 }], playerMessage: `I head over to ${farName}.` });
    assert.equal(asked.apply.length, 1);
    const flagged = planOps({ state, ops: [{ kind: 'move', to: far, byPlayer: true, confidence: 0.9 }] });
    assert.equal(flagged.apply.length, 1);
    const directors = planOps({ state, ops: [{ kind: 'move', to: far, confidence: 0.9 }], playerMessage: 'I wait.' });
    assert.equal(directors.pending.length, 1, 'a move the narration made on its own still waits');
});

test('B3: a "room" named after another known location is a trip there', () => {
    const state = makeStore().get();
    const { far } = places(state);
    const farName = state.locations[far].name;
    const op = normalizeOp({ kind: 'move', place: `Across the street from gate 3, ${farName}`, confidence: 0.9 }, state).op;
    assert.equal(op.to, far);
    assert.equal(op.place, undefined);
    assert.equal(locationNamedIn(state, 'the stairwell outside her apartment'), null);
});

test('B4/B5: one bad field no longer sinks the reply; long text is trimmed', () => {
    const reply = {
        changes: [{ path: 'notes', value: { bad: true }, reason: 'x' }, { path: 'mood', value: 'calm', reason: 'y' }],
        relationships: [],
        rationale: 'r',
        ops: [{ kind: 'item', action: 'gain', name: 'Key', confidence: 0.9, evidence: 'e' }, { kind: 'item', confidence: 'high', evidence: 'e' }],
    };
    const salvage = salvageJsonValue(reply, TRACKER_SCHEMA);
    assert.equal(salvage.ok, true, JSON.stringify(salvage.errors));
    assert.deepEqual(salvage.value.changes.map((change) => change.path), ['mood']);
    assert.deepEqual(salvage.value.ops.map((op) => op.name), ['Key']);
    const choices = salvageJsonValue({ theme: 'x'.repeat(80) }, { type: 'object', properties: { theme: { type: 'string', maxLength: 40 } } });
    assert.equal(choices.value.theme.length, 40);
});

test('B6: leads need 0.75, one per reply, no near-duplicates, and old ones go stale', () => {
    let state = makeStore().get();
    const plan = planOps({
        state,
        ops: [
            { kind: 'lead', action: 'add', title: 'Weak hunch', confidence: 0.7 },
            { kind: 'lead', action: 'add', title: 'Berth seventeen manifest', confidence: 0.8 },
            { kind: 'lead', action: 'add', title: 'T. Voss in inventory', confidence: 0.9 },
        ],
    });
    assert.deepEqual(plan.apply.map((op) => op.title), ['T. Voss in inventory']);
    state = applyOps(state, plan.apply).state;
    assert.ok(titleOverlap("Clarity's unmanifested harbor shipments", 'Clarity harbor shipments at berth 17') >= 0.5);
    assert.equal(normalizeOp({ kind: 'lead', action: 'add', title: 'Voss and the inventory', confidence: 0.9 }, state).reason, 'similar-lead');
    const words = ['Alpha', 'Bravo', 'Cobalt', 'Delta', 'Ember', 'Fable', 'Garnet', 'Harbor', 'Indigo', 'Juniper', 'Kestrel'];
    for (let index = 0; index < MAX_OPEN_LEADS + 2; index += 1) {
        state = applyOps(state, [normalizeOp({ kind: 'lead', action: 'add', title: `${words[index]} ${words[index].toLowerCase()}x`, confidence: 0.9 }, state).op]).state;
    }
    assert.equal(state.flags.leads.filter((lead) => lead.status === 'open').length, MAX_OPEN_LEADS);
    assert.equal(state.flags.leads[0].status, 'stale');
});

test('B7: talking down a group of hostiles is not "likely"', () => {
    const state = makeStore().get();
    const ids = Object.keys(state.characters).filter((id) => state.characters[id].controlledBy !== 'player').slice(0, 3);
    const encounter = { locationId: state.scene.locationId, characterIds: ids, threatNames: [], source: 'scene' };
    const odds = previewCheck({ state, encounter, adjudication: fallbackAdjudication({ approach: 'talk' }) });
    assert.notEqual(odds.label, 'likely');
    assert.ok(odds.factors.some((factor) => factor.name === 'outnumbered'));
});
