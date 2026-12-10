import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyOps, normalizeOp, planOps, TRACKER_OP_SCHEMA } from '../src/agents/tracker-ops.js';
import { buildStateTrackerPrompt } from '../src/agents/state-tracker.js';
import { readInventory, discoveredWeaknesses } from '../src/core/attempt-contract.js';
import { MAX_OPEN_LEADS, mappableLeads, normalizeLead } from '../src/core/phase5-contract.js';
import {
    buildFollowDirective,
    followActionLabel,
    leadMarkers,
    planFollow,
    resolveLeadReward,
    rewardWords,
} from '../src/flows/leads.js';
import { createWorldStateStore } from '../src/state/store.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { buildJournalLeads, renderJournalLeadsMarkup } from '../src/ui/journal.js';
import { leadPopupHtml, locationPoint } from '../src/ui/leaflet-adapter.js';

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
    { id: 'fears-water', name: 'Fears running water', description: 'x', hint: 'keeps from the canal' },
    { id: 'old-wound', name: 'Old wound', description: 'y', hint: 'guards her side' },
];
const base = { confidence: 0.9, evidence: 'x' };

function fixture(leads = []) {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'leads-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'leads-test', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    const state = store.get();
    const ids = Object.keys(state.characters).filter((key) => state.characters[key].controlledBy !== 'player');
    const [id, other] = ids;
    const here = state.scene.locationId;
    const there = Object.keys(state.locations).find((key) => key !== here);
    return {
        id, other, here, there,
        state: {
            ...state,
            characters: { ...state.characters, [id]: { ...state.characters[id], weaknesses: WEAKNESSES } },
            flags: { ...(state.flags ?? {}), leads: typeof leads === 'function' ? leads({ here, there }) : leads },
        },
    };
}

const openLead = (extra = {}) => ({ id: 'canal', title: 'The canal rumour', detail: 'seen there', status: 'open', createdTurn: 1, ...extra });

test('the tracker op schema carries the new lead fields', () => {
    for (const key of ['destinationId', 'setup', 'risk', 'reward']) {
        assert.ok(TRACKER_OP_SCHEMA.properties[key], key);
    }
    assert.deepEqual(TRACKER_OP_SCHEMA.properties.reward.properties.kind.enum, ['intel', 'item', 'ally', 'lead', 'none']);
    const { state } = fixture();
    assert.match(buildStateTrackerPrompt({ state, message: 'x' }), /`destinationId`/);
});

test('a new lead keeps its destination, setup, risk and reward; an unknown destination is dropped, not the op', () => {
    const { state, there } = fixture();
    const raw = {
        ...base, kind: 'lead', action: 'add', title: 'The back door', detail: 'a guard hinted at it',
        destinationId: there, setup: 'A locked yard behind the market.', risk: 'grave',
        reward: { kind: 'item', text: 'a key', itemName: 'Brass key' },
    };
    const op = normalizeOp(raw, state).op;
    assert.equal(op.destinationId, there);
    assert.equal(op.risk, 'grave');
    assert.equal(op.reward.itemName, 'Brass key');
    const next = applyOps(state, [op]).state;
    const lead = normalizeLead(next.flags.leads[0]);
    assert.equal(lead.destinationId, there);
    assert.equal(lead.setup, 'A locked yard behind the market.');
    assert.equal(lead.locationId, state.scene.locationId);
    assert.equal(lead.status, 'open');
    assert.equal(lead.createdTurn, state.meta.turn);

    const unknown = normalizeOp({ ...raw, destinationId: 'nowhere-land' }, state);
    assert.equal(unknown.ok, true);
    assert.equal(unknown.op.destinationId, undefined);
    assert.equal(unknown.op.setup, 'A locked yard behind the market.');
    const bareReward = normalizeOp({ ...raw, reward: { kind: 'bogus', text: 'x' } }, state).op;
    assert.equal(bareReward.reward, undefined);
});

test('new leads go through appendLead: the open cap goes stale, old behaviour intact', () => {
    let { state } = fixture();
    const words = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];
    for (const word of words) {
        state = applyOps(state, [normalizeOp({ ...base, kind: 'lead', action: 'add', title: `${word} ${word.toLowerCase()}x` }, state).op]).state;
    }
    assert.equal(state.flags.leads.filter((lead) => lead.status === 'open').length, MAX_OPEN_LEADS);
    assert.equal(state.flags.leads[0].status, 'stale');
    assert.ok(Number.isInteger(state.flags.leads[0].staleTurn));
});

test('resolving: an intel reward reveals the weakness the lead promised', () => {
    const { state, id } = fixture([openLead({ reward: { kind: 'intel', text: 'her weakness', characterId: 'x-wrong' } })]);
    // A character mismatch with what the lead promised is dropped; the resolve stands.
    const op = normalizeOp({ ...base, kind: 'lead', action: 'resolve', leadId: 'canal', reward: { kind: 'intel', characterId: id, weaknessId: 'old-wound' } }, state).op;
    const mismatched = applyOps(state, [op]);
    assert.equal(mismatched.state.flags.leads[0].status, 'resolved');
    assert.equal(discoveredWeaknesses(mismatched.state, id).length, 0);
    assert.match(mismatched.dropped[0].reason, /mismatch/);

    const good = fixture([openLead({ reward: { kind: 'intel', text: 'her weakness', characterId: id, weaknessId: 'old-wound' } })]);
    const goodOp = normalizeOp({ ...base, kind: 'lead', action: 'resolve', leadId: 'canal', reward: { kind: 'intel', characterId: good.id, weaknessId: 'old-wound' } }, good.state).op;
    const next = applyOps(good.state, [goodOp]);
    assert.deepEqual(discoveredWeaknesses(next.state, good.id).map((entry) => entry.id), ['old-wound']);
    assert.equal(next.dropped.length, 0);
});

test('resolving: an item reward is added; a different kind than promised is dropped', () => {
    const { state } = fixture([openLead({ reward: { kind: 'item', text: 'a key', itemName: 'Brass key' } })]);
    const op = normalizeOp({ ...base, kind: 'lead', action: 'resolve', leadId: 'canal', reward: { kind: 'item', itemName: 'Brass key' } }, state).op;
    const next = applyOps(state, [op]).state;
    assert.deepEqual(readInventory(next).map((item) => item.name), ['Brass key']);
    assert.equal(next.flags.leads[0].status, 'resolved');

    const wrong = normalizeOp({ ...base, kind: 'lead', action: 'resolve', leadId: 'canal', reward: { kind: 'ally', characterId: 'x' } }, state).op;
    const result = applyOps(state, [wrong]);
    assert.equal(readInventory(result.state).length, 0);
    assert.equal(result.state.flags.leads[0].status, 'resolved');
    assert.match(result.dropped[0].reason, /reward-kind-mismatch:item>ally/);
});

test('resolving: an ally reward adds affinity for a custom persona and a canon player', () => {
    const { state, other } = fixture([openLead({ reward: { kind: 'ally', text: 'a friend', characterId: 'placeholder' } })]);
    // Promise names no character here; the resolve supplies one.
    const lead = { ...openLead(), reward: { kind: 'ally', text: 'a friend' } };
    const paid = resolveLeadReward(state, lead, { reward: { kind: 'ally', characterId: other } });
    assert.equal(paid.applied, 'ally');
    assert.deepEqual(paid.events[0], { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: other, affinityDelta: 10, tensionDelta: 0, notes: 'a friend' });
    const after = applyWorldEvents(state, paid.events, CONTEXT);
    assert.ok(after);

    const canon = { ...state, player: { ...state.player, identity: 'canon', characterId: Object.keys(state.characters).find((key) => key !== other) } };
    const canonPaid = resolveLeadReward(canon, lead, { reward: { kind: 'ally', characterId: other } });
    assert.equal(canonPaid.events[0].type, 'RELATIONSHIP_DELTA');
    assert.equal(canonPaid.events[0].a, canon.player.characterId);
    assert.equal(canonPaid.events[0].affinityDelta, 10);

    assert.equal(resolveLeadReward(state, lead, { reward: { kind: 'ally', characterId: 'nobody' } }).dropped, 'unknown-character:nobody');
    const named = { ...lead, reward: { kind: 'ally', text: '', characterId: other } };
    assert.equal(resolveLeadReward(state, named, { reward: { kind: 'ally', characterId: 'nobody' } }).applied, null);
});

test('resolving: a lead reward makes a follow-up lead through appendLead; none pays nothing', () => {
    const { state, there } = fixture([openLead({ reward: { kind: 'lead', text: 'the next trail' } })]);
    const op = normalizeOp({
        ...base, kind: 'lead', action: 'resolve', leadId: 'canal',
        reward: { kind: 'lead', text: 'the next trail' }, title: 'The ferry schedule', destinationId: there, setup: 'A clerk waits.', risk: 'low',
    }, state).op;
    const next = applyOps(state, [op]).state;
    assert.equal(next.flags.leads.length, 2);
    assert.equal(next.flags.leads[0].status, 'resolved');
    const follow = normalizeLead(next.flags.leads[1]);
    assert.equal(follow.title, 'The ferry schedule');
    assert.equal(follow.destinationId, there);
    assert.equal(follow.risk, 'low');
    assert.equal(follow.status, 'open');

    const none = resolveLeadReward(state, openLead(), { reward: { kind: 'none' } });
    assert.deepEqual(none, { events: [], flags: {}, applied: null, dropped: null });
    // A reward that is not promised on a lead promising nothing is dropped (except old-style intel).
    assert.match(resolveLeadReward(state, openLead(), { reward: { kind: 'item', itemName: 'Gem' } }).dropped, /mismatch/);
});

test('an unsure resolve keeps the settle but loses the reward', () => {
    const { state } = fixture([openLead({ reward: { kind: 'item', itemName: 'Brass key' } })]);
    const raw = { kind: 'lead', action: 'resolve', leadId: 'canal', confidence: 0.65, evidence: 'x', reward: { kind: 'item', itemName: 'Brass key' } };
    const plan = planOps({ ops: [raw], state });
    assert.equal(plan.apply.length, 1);
    assert.equal(plan.apply[0].reward, undefined);
});

test('mappableLeads and leadMarkers group several leads at one place; no destination, no marker', () => {
    const { state, there, here } = fixture(({ here, there }) => [
        openLead({ id: 'a', title: 'First', destinationId: there, risk: 'low' }),
        openLead({ id: 'b', title: 'Second', destinationId: there, risk: 'grave' }),
        openLead({ id: 'c', title: 'Third', destinationId: here }),
        openLead({ id: 'd', title: 'Old style' }),
        openLead({ id: 'e', title: 'Closed', destinationId: there, status: 'resolved' }),
        openLead({ id: 'f', title: 'Ghost place', destinationId: 'gone-place' }),
    ]);
    assert.equal(mappableLeads(state).length, 4);
    const markers = leadMarkers(state);
    assert.equal(markers.length, 2);
    const grouped = markers.find((marker) => marker.locationId === there);
    assert.deepEqual(grouped.leads.map((lead) => lead.title), ['First', 'Second']);
    assert.equal(grouped.risk, 'grave');
    assert.equal(grouped.name, state.locations[there].name);
    const html = leadPopupHtml(grouped);
    assert.match(html, /First/);
    assert.match(html, /Grave risk/);
    assert.equal((html.match(/data-neoterra-popup-follow=/g) ?? []).length, 2);
    assert.doesNotMatch(html, /\d/);
});

test('locationPoint finds named and key locations and skips unknown ones', () => {
    const view = { namedLocations: [{ id: 'a', x: 10, y: 20 }], keyLocations: [{ locationId: 'b', x: 1, y: 2 }] };
    assert.deepEqual(locationPoint(view, 'a'), { x: 10, y: 20 });
    assert.deepEqual(locationPoint(view, 'b'), { x: 1, y: 2 });
    assert.equal(locationPoint(view, 'c'), null);
});

test('planFollow: travel when elsewhere, the scene at once when there, nothing otherwise', () => {
    const { state, there, here } = fixture();
    const lead = openLead({ destinationId: there });
    assert.deepEqual(planFollow(state, lead).action, 'travel');
    assert.equal(planFollow(state, lead).to, there);
    assert.equal(planFollow(state, openLead({ destinationId: here })).action, 'scene');
    assert.equal(planFollow(state, openLead()).reason, 'no-destination');
    assert.equal(planFollow(state, openLead({ destinationId: 'gone-place' })).reason, 'unknown-destination');
    assert.equal(planFollow(state, openLead({ destinationId: there, status: 'resolved' })).reason, 'not-open');
    assert.equal(planFollow(state, null).reason, 'unknown-lead');
    const fighting = { ...state, scene: { ...state.scene, combat: { id: 'x' } } };
    assert.equal(planFollow(fighting, lead).reason, 'in-combat');
    assert.equal(followActionLabel(lead), 'Follow: The canal rumour');
});

test('the follow directive speaks in words: setup, risk, stakes, no numbers', () => {
    const { state, there } = fixture();
    const lead = openLead({
        destinationId: there, setup: 'A masked broker waits in the yard.', risk: 'grave',
        reward: { kind: 'intel', text: 'who ordered the raid' },
    });
    const text = buildFollowDirective(state, lead);
    assert.match(text, /masked broker/);
    assert.match(text, /Grave risk/);
    assert.match(text, /At stake: Something to learn: who ordered the raid/);
    assert.match(text, /Do not settle the lead/);
    assert.doesNotMatch(text.replace(/"[^"]*"/g, ''), /\d/);
    assert.equal(rewardWords({ kind: 'none' }), '');
});

test('journal lead rows show destination, setup, risk and reward, and Follow only when it can go', () => {
    const { state, there } = fixture(({ there }) => [
        openLead({ id: 'a', title: 'With place', destinationId: there, setup: 'Someone waits.', risk: 'low', reward: { kind: 'item', text: 'a key' } }),
        openLead({ id: 'b', title: 'Old lead' }),
        openLead({ id: 'c', title: 'Done', destinationId: there, status: 'resolved', resolvedTurn: 3 }),
    ]);
    const rows = buildJournalLeads(state);
    const [withPlace, old, done] = ['a', 'b', 'c'].map((id) => rows.find((row) => row.id === id));
    assert.equal(withPlace.destinationName, state.locations[there].name);
    assert.equal(withPlace.canFollow, true);
    assert.equal(withPlace.riskWord, 'Low risk');
    assert.equal(withPlace.rewardWords, 'Something to find: a key');
    assert.equal(old.canFollow, false);
    assert.equal(old.riskWord, '');
    assert.equal(old.destinationName, '');
    assert.equal(done.canFollow, false);
    const html = renderJournalLeadsMarkup([withPlace, old, done]);
    assert.equal((html.match(/data-neoterra-journal-follow=/g) ?? []).length, 1);
    assert.match(html, /Points to:/);
    assert.match(html, /Low risk/);
});
