import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCombatFlow, endCombatInState } from '../src/combat/combat-state.js';
import { FIGHT_ROUND_CAP, readFight, resolveCheck } from '../src/flows/action-check.js';
import { fallbackAdjudication, normalizeAdjudication } from '../src/core/attempt-contract.js';
import { detectEncounter } from '../src/flows/encounter.js';
import {
    endEncounterCombat,
    encounterActorId,
    startEncounterCombat,
} from '../src/ui/encounter-bar.js';
import { createWorldStateStore } from '../src/state/store.js';
import { validateWorldState } from '../src/state/world-state.js';
import { LEGACY_FIGHT_NOTE, closeLegacyFight } from '../src/state/migrations.js';
import { cloneDefaults } from '../src/core/defaults.js';
import { renderContext } from '../src/context/renderer.js';
import { isTravelBlockedByCombat } from '../src/flows/travel.js';
import {
    buildStateTrackerPrompt,
    normalizeStateTrackerResult,
} from '../src/agents/state-tracker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = 1700000000000;

function readJson(path) {
    return JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
}

const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const seasons = {
    s1: readJson('data/seasons/s1.json'),
};
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const HERO = 's1.vaiva.colorgarde';
const VILLAIN = 's1.aurelia.longshot';
// Aurelia is a hero card; encounters need an opposing-side (villain) NPC.
const ENCOUNTER_VILLAIN = 's1.claire.atropos';

function makeStore({ seasonId = 's1', player = { identity: 'custom' }, settings = null } = {}) {
    const metadata = {};
    const store = createWorldStateStore({
        metadata,
        chatId: 'combat-test-chat',
        storage: null,
        schedule: () => 1,
        cancel: () => {},
        context: CONTEXT,
    });
    store.seed({
        season: seasons[seasonId],
        registry,
        factions,
        locations,
        formGroups,
        formRules,
        chatId: 'combat-test-chat',
        player,
        now: NOW,
    });
    const getSettings = settings === null ? null : () => settings;
    const flow = createCombatFlow({
        store,
        getSettings,
        now: () => NOW,
    });
    return { store, flow };
}

function makeCanonStore(characterId = HERO) {
    return makeStore({ player: { identity: 'canon', characterId } });
}

function byId(result, id) {
    return result.blocks.find((block) => block.id === id) ?? null;
}

/** A random source that returns the given values in turn. */
function sequence(...values) {
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)];
}

/** The random value that makes the d100 land on `roll`. */
const at = (roll) => (roll - 0.5) / 100;
const WIN = at(1);
const COST = at(40);
const LOSE = at(99);

/** Play one attempt inside the active fight: resolve it, then apply it through the flow. */
function attempt(ctx, raw, ...rolls) {
    const state = ctx.store.get();
    const fight = readFight(state);
    const adjudication = normalizeAdjudication({
        odds: 'risky',
        reason: 'Worth a try.',
        kind: 'setup',
        strain: 'body',
        stakes: { success: 'It lands.', failure: 'They press in.' },
        edgeGained: 'a gap in their guard',
        ...raw,
    }, { inFight: true, edges: fight.edges?.player ?? [] });
    const check = resolveCheck({
        state,
        attempt: { text: raw.text ?? 'Try something', source: 'message', approach: null },
        adjudication,
        random: sequence(...rolls),
    });
    const applied = ctx.flow.applyAttempt({ checkResult: check });
    assert.equal(applied.ok, true, applied.message);
    return { check, applied };
}

function startFight(ctx, options = {}) {
    const result = ctx.flow.start({ participants: ['player', VILLAIN], ...options });
    assert.equal(result.ok, true, result.message);
    return result;
}

/* ------------------------------------------------------------------ */
/* Start and validation                                                 */
/* ------------------------------------------------------------------ */

test('start validates participants, sides, and rejects an active conflict without state change', () => {
    const { store, flow } = makeStore();
    const before = structuredClone(store.get());

    assert.equal(flow.start({ participants: ['player'] }).ok, false);
    assert.equal(flow.start({ participants: [VILLAIN, VILLAIN] }).reason, 'duplicate-participant');
    assert.equal(flow.start({ participants: ['player', 'nobody'] }).reason, 'unknown-participant');
    assert.equal(
        flow.start({
            participants: ['player', VILLAIN],
            sides: { player: 'a', [VILLAIN]: 'c' },
        }).reason,
        'unknown-side',
    );
    assert.equal(
        flow.start({
            participants: ['player', VILLAIN],
            sides: { player: 'a', [VILLAIN]: 'a' },
        }).reason,
        'invalid-sides',
    );
    assert.deepEqual(store.get(), before);

    assert.equal(flow.start({ participants: ['player', VILLAIN] }).ok, true);
    const active = structuredClone(store.get());
    const second = flow.start({ participants: [VILLAIN, HERO] });
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'combat-active');
    assert.deepEqual(store.get(), active);
});

test('a new fight carries the edge, streak, injury, and log fields, and may open with an edge', () => {
    const plain = makeStore();
    const started = startFight(plain);
    assert.deepEqual(started.combat.edges, { player: [], opponents: [] });
    assert.equal(started.combat.failStreak, 0);
    assert.deepEqual(started.combat.injuries, []);
    assert.deepEqual(started.combat.log, []);
    assert.equal(started.combat.round, 0);
    assert.equal(started.combat.maxRounds, FIGHT_ROUND_CAP);
    assert.equal(validateWorldState(plain.store.get()).ok, true);

    const mine = makeStore();
    const player = startFight(mine, { openingEdge: { side: 'player', text: 'the initiative' } });
    assert.deepEqual(player.combat.edges.player.map((edge) => edge.text), ['the initiative']);
    assert.deepEqual(player.combat.edges.opponents, []);

    const theirs = makeStore();
    const opponents = startFight(theirs, { openingEdge: { side: 'opponents', text: 'they struck first' } });
    assert.deepEqual(opponents.combat.edges.opponents.map((edge) => edge.text), ['they struck first']);
});

test('a bad fight shape fails validation, an old fight without the fields stays valid', () => {
    const { store } = makeStore();
    startFight({ store, flow: createCombatFlow({ store }) });
    const state = store.get();
    assert.equal(validateWorldState(state).ok, true);
    const broken = structuredClone(state);
    broken.scene.combat.edges = { player: [{ id: 3 }], opponents: 'nope' };
    broken.scene.combat.failStreak = -1;
    broken.scene.combat.injuries = [{ text: 'x' }];
    broken.scene.combat.log = {};
    const paths = validateWorldState(broken).errors.map((error) => error.path);
    assert.ok(paths.includes('scene.combat.edges.player[0]'));
    assert.ok(paths.includes('scene.combat.edges.opponents'));
    assert.ok(paths.includes('scene.combat.failStreak'));
    assert.ok(paths.includes('scene.combat.injuries[0]'));
    assert.ok(paths.includes('scene.combat.log'));
    const legacy = structuredClone(state);
    delete legacy.scene.combat.edges;
    delete legacy.scene.combat.injuries;
    assert.equal(validateWorldState(legacy).ok, true);
});

/* ------------------------------------------------------------------ */
/* Fight transitions                                                    */
/* ------------------------------------------------------------------ */

test('a setup that works gives the player an edge; at a cost it adds a consequence', () => {
    const ctx = makeStore();
    startFight(ctx);
    const win = attempt(ctx, { kind: 'setup' }, WIN);
    const combat = ctx.store.get().scene.combat;
    assert.deepEqual(combat.edges.player.map((edge) => edge.text), ['a gap in their guard']);
    assert.equal(combat.round, 1);
    assert.equal(combat.failStreak, 0);
    assert.equal(combat.log.length, 1);
    assert.equal(combat.log[0].outcome, 'success');
    assert.equal(win.applied.ended, false);
    assert.match(win.check.directive, /The player now has an advantage: a gap in their guard\./);

    // Cost: the edge is still gained, one light injury lands in the fight, the strain drains.
    const stamina = ctx.store.get().player.stamina.current;
    const cost = attempt(ctx, { kind: 'setup', edgeGained: 'their footing' }, COST, 0.1);
    const after = ctx.store.get().scene.combat;
    assert.equal(after.edges.player.length, 2);
    assert.equal(cost.check.record.cost.kind, 'injury');
    assert.deepEqual(after.injuries.map((injury) => injury.serious), [false]);
    assert.equal(ctx.store.get().player.stamina.current, stamina - 10);
    assert.deepEqual(ctx.store.get().player.injuries ?? [], [], 'injuries wait in the fight until it ends');
});

test('a failed setup hands the opposition an edge; failing again with theirs held is a serious injury', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, LOSE);
    let combat = ctx.store.get().scene.combat;
    assert.deepEqual(combat.edges.opponents.map((edge) => edge.text), ['They press in.']);
    assert.equal(combat.failStreak, 1);
    assert.deepEqual(combat.injuries, []);

    const second = attempt(ctx, { kind: 'setup' }, LOSE);
    combat = ctx.store.get().scene.combat;
    assert.deepEqual(combat.edges.opponents, [], 'their edge is used up');
    assert.deepEqual(combat.injuries.map((injury) => injury.serious), [true]);
    assert.equal(combat.failStreak, 2);
    assert.match(second.check.directive, /seriously hurt/);
    assert.equal(ctx.store.get().player.stamina.current, 100 - 15 - 15);
});

test('used edges are consumed, and they help the roll', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, WIN);
    const edge = ctx.store.get().scene.combat.edges.player[0];
    const used = attempt(ctx, { kind: 'finisher', odds: 'desperate', edgesUsed: [edge.id] }, at(99));
    assert.equal(used.check.record.label, 'risky');
    assert.deepEqual(used.check.record.edges.used, [{ id: edge.id, text: edge.text }]);
    assert.deepEqual(ctx.store.get().scene.combat.edges.player, []);
});

test('a finisher that works wins the fight and carries the injuries out', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, COST, 0.1); // a light injury
    attempt(ctx, { kind: 'finisher' }, WIN);
    const state = ctx.store.get();
    assert.equal(state.scene.combat, null);
    assert.equal(state.meta.inCombat, false);
    assert.equal(state.flags.lastCombat.endReason, 'victory');
    assert.equal(state.flags.lastCombat.result, 'victory');
    assert.deepEqual(state.flags.lastCombat.loserIds, [VILLAIN]);
    assert.equal(state.player.injuries.length, 1);
    assert.equal(state.player.injuries[0], 'Cut along the forearm');
});

test('a finisher at a cost still wins, with the consequence', () => {
    const ctx = makeStore();
    startFight(ctx);
    const result = attempt(ctx, { kind: 'finisher' }, COST, 0.1);
    assert.equal(result.applied.ended, true);
    assert.equal(result.applied.result, 'victory');
    assert.equal(result.check.record.cost.kind, 'injury');
    assert.match(result.check.directive, /has won/);
    assert.equal(ctx.store.get().player.injuries.length, 1);
});

test('a failed finisher does not end the fight', () => {
    const ctx = makeStore();
    startFight(ctx);
    const result = attempt(ctx, { kind: 'finisher' }, LOSE);
    assert.equal(result.applied.ended, false);
    assert.ok(ctx.store.get().scene.combat);
});

test('an escape that works ends the fight and the player gets away', () => {
    const ctx = makeStore();
    startFight(ctx);
    const result = attempt(ctx, { kind: 'escape' }, WIN);
    assert.equal(result.applied.ended, true);
    assert.equal(result.applied.endReason, 'escaped');
    assert.equal(result.applied.result, 'escape');
    assert.equal(ctx.store.get().scene.combat, null);
    assert.deepEqual(ctx.store.get().flags.lastCombat.loserIds, []);
    assert.match(result.check.directive, /gets away/);
});

test('two serious injuries knock the player out', () => {
    const ctx = makeStore();
    startFight(ctx, { openingEdge: { side: 'opponents', text: 'they struck first' } });
    attempt(ctx, { kind: 'setup' }, LOSE); // their edge is spent: serious injury one
    assert.equal(ctx.store.get().scene.combat.injuries.filter((injury) => injury.serious).length, 1);
    attempt(ctx, { kind: 'setup' }, WIN); // the streak resets
    attempt(ctx, { kind: 'setup' }, LOSE); // they gain an edge
    const last = attempt(ctx, { kind: 'setup' }, LOSE); // serious injury two
    assert.equal(last.applied.ended, true);
    assert.equal(last.applied.endReason, 'knocked-out');
    assert.equal(last.applied.result, 'defeat');
    assert.match(last.check.directive, /knocked out/);
    const state = ctx.store.get();
    assert.equal(state.scene.combat, null);
    assert.deepEqual(state.flags.lastCombat.loserIds, ['player']);
    assert.deepEqual(state.player.injuries, ['Cracked ribs (serious)', 'A wrenched shoulder (serious)']);
});

test('three failures in a row overwhelm the player', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, LOSE);
    attempt(ctx, { kind: 'setup' }, LOSE);
    const last = attempt(ctx, { kind: 'setup' }, LOSE);
    assert.equal(last.applied.ended, true);
    assert.equal(last.applied.endReason, 'overwhelmed');
    assert.equal(last.applied.result, 'defeat');
    assert.match(last.check.directive, /overwhelmed/);
});

test('a success in between resets the failure streak', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, LOSE);
    attempt(ctx, { kind: 'setup' }, LOSE);
    attempt(ctx, { kind: 'setup' }, WIN);
    assert.equal(ctx.store.get().scene.combat.failStreak, 0);
    const next = attempt(ctx, { kind: 'setup' }, LOSE);
    assert.equal(next.applied.ended, false);
});

test('running out of stamina knocks the player out; running out of willpower overwhelms them', () => {
    const body = makeStore();
    startFight(body);
    body.store.dispatch({ type: 'SET_PLAYER_STAT', path: 'stamina.current', value: 12 });
    const knocked = attempt(body, { kind: 'setup', strain: 'body' }, LOSE);
    assert.equal(body.store.get().player.stamina.current, 0);
    assert.equal(knocked.applied.endReason, 'knocked-out');

    const mind = makeStore();
    startFight(mind);
    mind.store.dispatch({ type: 'SET_PLAYER_STAT', path: 'willpower.current', value: 10 });
    const broken = attempt(mind, { kind: 'setup', strain: 'mind' }, LOSE);
    assert.equal(mind.store.get().player.willpower.current, 0);
    assert.equal(broken.applied.endReason, 'overwhelmed');
});

test('a fight that goes on too long ends as a stalemate', () => {
    const ctx = makeStore();
    startFight(ctx);
    const state = ctx.store.get();
    ctx.store.replace({
        ...state,
        scene: { ...state.scene, combat: { ...state.scene.combat, round: FIGHT_ROUND_CAP - 1 } },
    });
    const result = attempt(ctx, { kind: 'setup' }, WIN);
    assert.equal(result.applied.ended, true);
    assert.equal(result.applied.endReason, 'stalemate');
    assert.equal(result.applied.result, 'stalemate');
    assert.equal(ctx.store.get().flags.lastCombat.endReason, 'stalemate');
    assert.match(result.check.directive, /Neither side can finish it/);
});

test('the fight log is capped', () => {
    const ctx = makeStore();
    startFight(ctx);
    const state = ctx.store.get();
    const log = Array.from({ length: 25 }, (_, index) => ({ round: index, attempt: 'x', odds: 'risky', roll: 1, outcome: 'success', kind: 'setup' }));
    ctx.store.replace({
        ...state,
        scene: { ...state.scene, combat: { ...state.scene.combat, log, round: 1 } },
    });
    attempt(ctx, { kind: 'setup' }, WIN);
    assert.equal(ctx.store.get().scene.combat.log.length, 20);
});

test('injuries reach the canon character and the player mirror, serious ones marked', () => {
    const ctx = makeCanonStore(HERO);
    const started = ctx.flow.start({
        participants: [HERO, ENCOUNTER_VILLAIN],
        openingEdge: { side: 'opponents', text: 'they struck first' },
    });
    assert.equal(started.ok, true, started.message);
    attempt(ctx, { kind: 'setup' }, LOSE); // serious injury
    attempt(ctx, { kind: 'setup' }, COST, 0.1); // a light one
    const done = attempt(ctx, { kind: 'finisher' }, WIN);
    assert.equal(done.applied.endReason, 'victory');
    const state = ctx.store.get();
    assert.deepEqual(state.characters[HERO].injuries, ['Cracked ribs (serious)', 'Cut along the forearm']);
    assert.deepEqual(state.player.injuries, state.characters[HERO].injuries);
    assert.deepEqual(state.flags.lastCombat.loserIds, [ENCOUNTER_VILLAIN]);
});

test('a result that cannot apply leaves the state untouched', () => {
    const ctx = makeStore();
    startFight(ctx);
    const before = structuredClone(ctx.store.get());
    assert.equal(ctx.flow.applyAttempt({ checkResult: null }).reason, 'invalid-check');
    assert.equal(ctx.flow.applyAttempt({ checkResult: { record: null, blocked: 'x' } }).ok, false);
    const bad = ctx.flow.applyAttempt({ checkResult: { record: {}, events: [{ type: 'NOPE' }], fight: {} } });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'rejected');
    assert.deepEqual(ctx.store.get(), before);
});

/* ------------------------------------------------------------------ */
/* Opening a fight from an engage check                                 */
/* ------------------------------------------------------------------ */

test('an engage check opens the fight through the flow, with the opening edge', () => {
    const ctx = makeStore();
    const state = ctx.store.get();
    ctx.store.dispatch({ type: 'MOVE_CHARACTER', characterId: ENCOUNTER_VILLAIN, locationId: state.scene.locationId });
    const moved = ctx.store.get();
    const encounter = detectEncounter({ state: moved, present: [ENCOUNTER_VILLAIN] });
    const attemptRaw = { text: 'engage', source: 'chip', approach: 'engage' };
    const win = resolveCheck({
        state: moved, encounter, attempt: attemptRaw, adjudication: fallbackAdjudication(attemptRaw), random: sequence(WIN),
    });
    const applied = ctx.flow.applyAttempt({ checkResult: win });
    assert.equal(applied.ok, true, applied.message);
    assert.equal(applied.started, true);
    const combat = ctx.store.get().scene.combat;
    assert.deepEqual(combat.participants, ['player', ENCOUNTER_VILLAIN]);
    assert.deepEqual(combat.edges.player.map((edge) => edge.text), ['the initiative']);
    assert.equal(ctx.store.get().flags.encounter.checks[win.record.key].engage.outcome, 'success');
    assert.equal(isTravelBlockedByCombat(ctx.store.get()), true);

    // The other way round: a failure gives the opposition the edge.
    const lost = makeStore();
    lost.store.dispatch({ type: 'MOVE_CHARACTER', characterId: ENCOUNTER_VILLAIN, locationId: state.scene.locationId });
    const lostState = lost.store.get();
    const lose = resolveCheck({
        state: lostState,
        encounter: detectEncounter({ state: lostState, present: [ENCOUNTER_VILLAIN] }),
        attempt: attemptRaw,
        adjudication: fallbackAdjudication(attemptRaw),
        random: sequence(LOSE, 0.1),
    });
    assert.equal(lost.flow.applyAttempt({ checkResult: lose }).ok, true);
    assert.equal(lost.store.get().scene.combat.edges.opponents.length, 1);
    assert.deepEqual(lost.store.get().scene.combat.edges.player, []);
});

/* ------------------------------------------------------------------ */
/* End, surrender, narrated end                                         */
/* ------------------------------------------------------------------ */

test('surrender and End close the fight and carry its injuries', () => {
    const surrender = makeStore();
    startFight(surrender);
    attempt(surrender, { kind: 'setup' }, COST, 0.1);
    const yielded = surrender.flow.surrender();
    assert.equal(yielded.ok, true);
    assert.equal(yielded.endReason, 'surrender');
    assert.equal(surrender.store.get().scene.combat, null);
    assert.equal(surrender.store.get().meta.inCombat, false);
    assert.equal(surrender.store.get().flags.lastCombat.endReason, 'surrender');
    assert.deepEqual(surrender.store.get().player.injuries, ['Cut along the forearm']);

    const ended = makeStore();
    startFight(ended);
    attempt(ended, { kind: 'setup' }, COST, 0.1);
    const result = ended.flow.end({ reason: 'scene-end' });
    assert.equal(result.ok, true);
    assert.deepEqual(ended.store.get().player.injuries, ['Cut along the forearm']);
    assert.equal(ended.flow.end().reason, 'no-combat');

    const canon = makeCanonStore(HERO);
    canon.flow.start({ participants: [HERO, ENCOUNTER_VILLAIN] });
    canon.flow.surrender();
    assert.equal(canon.store.get().characters[HERO].status, 'captured');
});

test('the story can end a fight in a state copy and its injuries still carry out', () => {
    const ctx = makeStore();
    startFight(ctx);
    attempt(ctx, { kind: 'setup' }, COST, 0.1);
    const next = endCombatInState(ctx.store.get(), { endReason: 'narrated' });
    assert.equal(next.scene.combat, null);
    assert.equal(next.meta.inCombat, false);
    assert.deepEqual(next.player.injuries, ['Cut along the forearm']);
    assert.equal(next.flags.lastCombat.endReason, 'narrated');
});

/* ------------------------------------------------------------------ */
/* Old fights                                                           */
/* ------------------------------------------------------------------ */

test('an unfinished fight from an older version is closed on load with a Journal note', () => {
    const { store } = makeStore();
    store.dispatch({
        type: 'COMBAT_START',
        participants: ['player', VILLAIN],
        id: 'combat-old',
        sides: { player: 'a', [VILLAIN]: 'b' },
        round: 2,
        maxRounds: 8,
        actions: [{ round: 1, tier: 'success' }],
    });
    const old = store.get();
    assert.ok(old.scene.combat);
    assert.equal(old.scene.combat.edges, undefined);
    assert.equal(old.flags.clock.hold.active, true);

    const closed = closeLegacyFight(old);
    assert.equal(closed.changed, true);
    assert.equal(closed.state.scene.combat, null);
    assert.equal(closed.state.meta.inCombat, false);
    assert.equal(closed.state.flags.clock.hold.active, false);
    assert.equal(closed.state.recentEvents.at(-1).summary, LEGACY_FIGHT_NOTE);
    assert.equal(validateWorldState(closed.state).ok, true);

    // Idempotent, and a new-format fight or no fight is left alone.
    assert.equal(closeLegacyFight(closed.state).changed, false);
    const fresh = makeStore();
    startFight(fresh);
    const untouched = closeLegacyFight(fresh.store.get());
    assert.equal(untouched.changed, false);
    assert.equal(untouched.state, fresh.store.get());
});

/* ------------------------------------------------------------------ */
/* Context and the rest of the engine                                   */
/* ------------------------------------------------------------------ */

test('the combat block renders only while active', () => {
    const { store, flow } = makeStore();
    const inactive = renderContext(store.get(), { settings: cloneDefaults() });
    assert.equal(byId(inactive, 'combat'), null);
    assert.doesNotMatch(byId(inactive, 'scene').text, /Combat: active/);

    flow.start({
        participants: ['player', VILLAIN],
        stakes: 'Keep the bridge',
        intent: 'Stop the courier',
    });
    const active = renderContext(store.get(), { settings: cloneDefaults() });
    const block = byId(active, 'combat');
    assert.ok(block);
    assert.match(block.text, /\[NEOTERRA_COMBAT\]/);
    assert.match(block.text, /stakes: Keep the bridge/);
    // Words only: no round counter, no resource numbers.
    assert.doesNotMatch(block.text, /Round:/);
    assert.doesNotMatch(block.text, /\d/);
    assert.match(block.text, /Neither side has the upper hand/);
    assert.match(block.text, /Do not decide outcomes/);

    flow.end({ reason: 'test-over' });
    const ended = renderContext(store.get(), { settings: cloneDefaults() });
    assert.equal(byId(ended, 'combat'), null);
    assert.equal(store.get().meta.inCombat, false);
});

test('travel is blocked during combat and allowed after COMBAT_END', () => {
    const { store, flow } = makeStore();
    assert.equal(isTravelBlockedByCombat(store.get()), false);
    flow.start({ participants: ['player', VILLAIN] });
    assert.equal(isTravelBlockedByCombat(store.get()), true);
    flow.end({ reason: 'test-over' });
    assert.equal(isTravelBlockedByCombat(store.get()), false);
    assert.equal(store.get().scene.combat, null);
});

test('the state tracker suppresses engine-owned resources during combat only', () => {
    const { store, flow } = makeStore();
    flow.start({ participants: ['player', VILLAIN] });
    const combatState = store.get();
    const suppressed = normalizeStateTrackerResult({
        result: {
            changes: [
                { path: 'stamina.current', value: 5, reason: 'hit' },
                { path: 'willpower.max', value: 50, reason: 'hit' },
                { path: 'mood', value: 'angry', reason: 'hit' },
            ],
            relationships: [],
            rationale: '',
        },
        state: combatState,
    });
    const engineOwned = suppressed.suppressed.filter((entry) => entry.reason === 'combat-engine-owned');
    assert.deepEqual(engineOwned.map((entry) => entry.path), ['stamina.current', 'willpower.max']);
    assert.equal(
        suppressed.events.some((event) => event.type === 'SET_PLAYER_STAT'
            && ['stamina.current', 'stamina.max', 'willpower.current', 'willpower.max', 'corruption.stage', 'corruption.progress'].includes(event.path)),
        false,
    );
    assert.equal(suppressed.events.some((event) => event.path === 'mood'), true);

    const prompt = buildStateTrackerPrompt({ state: combatState });
    assert.match(prompt, /## Combat/);
    assert.match(prompt, /action checks own stamina/);

    const calm = makeStore();
    const normal = normalizeStateTrackerResult({
        result: {
            changes: [{ path: 'stamina.current', value: 42, reason: 'rest' }],
            relationships: [],
            rationale: '',
        },
        state: calm.store.get(),
    });
    assert.equal(normal.suppressed.length, 0);
    assert.equal(normal.events[0].type, 'SET_PLAYER_STAT');
    assert.equal(normal.events[0].value, 42);
});

test('Engage from a detected encounter starts combat, blocks travel, and End clears it', () => {
    const { store, flow } = makeStore();
    const state = store.get();
    store.dispatch({
        type: 'MOVE_CHARACTER',
        characterId: ENCOUNTER_VILLAIN,
        locationId: state.scene.locationId,
    });
    const moved = store.get();
    const encounter = detectEncounter({ state: moved, present: [ENCOUNTER_VILLAIN] });
    assert.ok(encounter, 'the villain at the player location is an encounter');

    const result = startEncounterCombat({ flow, state: moved, encounter });
    assert.equal(result.ok, true);
    assert.ok(flow.activeCombat(), 'the conflict is active');
    assert.equal(flow.activeCombat().id, result.combat.id);
    assert.equal(isTravelBlockedByCombat(store.get()), true);

    const ended = endEncounterCombat(flow, { reason: 'scene-end' });
    assert.equal(ended.ok, true);
    assert.equal(store.get().scene.combat, null);
    assert.equal(isTravelBlockedByCombat(store.get()), false);
});

test('an ambush opens the fight with the opposition holding the edge', () => {
    const { store, flow } = makeStore();
    const state = store.get();
    store.dispatch({ type: 'MOVE_CHARACTER', characterId: ENCOUNTER_VILLAIN, locationId: state.scene.locationId });
    const moved = store.get();
    const encounter = detectEncounter({ state: moved, present: [ENCOUNTER_VILLAIN] });
    const result = startEncounterCombat({
        flow, state: moved, encounter, openingEdge: { side: 'opponents', text: 'they struck first' },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(flow.activeCombat().edges.opponents.map((edge) => edge.text), ['they struck first']);
});

test('a canon player engages as the canon character id', () => {
    const { store, flow } = makeCanonStore(HERO);
    const state = store.get();
    store.dispatch({
        type: 'MOVE_CHARACTER',
        characterId: ENCOUNTER_VILLAIN,
        locationId: state.scene.locationId,
    });
    const moved = store.get();
    const encounter = detectEncounter({ state: moved, present: [ENCOUNTER_VILLAIN] });
    assert.ok(encounter);
    assert.equal(encounterActorId(moved), HERO);

    const result = startEncounterCombat({ flow, state: moved, encounter });
    assert.equal(result.ok, true);
    assert.deepEqual(result.participants, [HERO, ENCOUNTER_VILLAIN]);
    assert.deepEqual(flow.activeCombat().participants, [HERO, ENCOUNTER_VILLAIN]);
});

test('a reply that narrates an action check does not charge stamina again', () => {
    const { store } = makeStore();
    const result = {
        changes: [
            { path: 'stamina.current', value: 50, reason: 'exhausted by the failed cloak' },
            { path: 'mood', value: 'rattled', reason: 'spotted' },
        ],
        relationships: [],
        rationale: '',
    };
    const charged = normalizeStateTrackerResult({ result, state: store.get(), engineCharged: true });
    assert.deepEqual(charged.suppressed.map((entry) => entry.reason), ['check-engine-owned']);
    assert.equal(charged.events.some((event) => event.path === 'mood'), true);
    const plain = normalizeStateTrackerResult({ result, state: store.get() });
    assert.equal(plain.suppressed.length, 0);
});

test('injuries from a fight or a check are not added again by the tracker', () => {
    const { store, flow } = makeStore();
    const result = { changes: [{ path: 'injuries', value: ['Crystal blade cut on the forearm'], reason: 'cut' }], relationships: [], rationale: '' };
    const checked = normalizeStateTrackerResult({ result, state: store.get(), engineCharged: true });
    assert.deepEqual(checked.suppressed.map((entry) => entry.path), ['injuries']);
    flow.start({ participants: ['player', VILLAIN] });
    const fighting = normalizeStateTrackerResult({ result, state: store.get() });
    assert.deepEqual(fighting.suppressed.map((entry) => entry.path), ['injuries']);
});
