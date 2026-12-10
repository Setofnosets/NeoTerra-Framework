import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    crossingKey,
    DEFAULT_CONTENT_TONE,
    SCENE_OFFER_PENDING_TURNS,
    normalizeCrossing,
    stageFor,
} from '../src/core/phase5-contract.js';
import {
    describeAffection,
    describeAffinity,
    describeTension,
    relationshipStageLine,
} from '../src/context/descriptors.js';
import {
    evaluateThresholds,
    hasPendingOffer,
    markSceneOffer,
    pairKey,
    pickOffer,
    playerRelationshipRecords,
    readSceneOffers,
} from '../src/flows/thresholds.js';
import {
    addPendingOps,
    applyOps,
    describeOp,
    expirePendingOps,
    normalizeOp,
    normalizeSceneOfferOp,
    resolvePendingOp,
} from '../src/agents/tracker-ops.js';
import { normalizeStateTrackerResult, STATE_TRACKER_SCHEMA } from '../src/agents/state-tracker.js';
import { validateJsonSchema } from '../src/agents/client.js';
import { migrateWorldState, normalizeRelationshipAffection } from '../src/state/migrations.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { validateWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import { renderContext } from '../src/context/renderer.js';
import { buildNarrationRules } from '../src/context/interceptor.js';
import { DEFAULT_SETTINGS } from '../src/core/defaults.js';
import { AGENT_IDS } from '../src/core/constants.js';
import { DEFAULT_AGENT_PROMPTS } from '../src/agents/prompts.js';
import {
    SCENE_OFFER_SCHEMA,
    buildSceneOfferPrompt,
    createSceneOffer,
    normalizeSceneOffer,
} from '../src/agents/scene-offer.js';
import { createTechniqueWriter } from '../src/agents/technique-writer.js';
import { buildPlayerSheet } from '../src/ui/player-panel.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const ME = 's1.vaiva.colorgarde';
const AURELIA = 's1.aurelia.longshot';
const TINDUR = 's1.tindur.sharkbite';

function seeded(player = { identity: 'custom', displayName: 'Alex' }) {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'thresholds-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'thresholds-test', player, now: 1700000000000,
    });
    return store.get();
}

const canon = () => seeded({ identity: 'canon', characterId: ME });

/** Apply events through the real reducer. */
function run(state, ...events) {
    return applyWorldEvents(state, events, CONTEXT);
}

/** A relationship delta between the player and someone, for either kind of player. */
function delta(state, withId, deltas) {
    return state.player.identity === 'canon'
        ? { type: 'RELATIONSHIP_DELTA', a: ME, b: withId, ...deltas }
        : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: withId, ...deltas };
}

function recordOf(state, otherId) {
    return playerRelationshipRecords(state).find((entry) => entry.otherId === otherId)?.record ?? null;
}

/** An evaluated turn: baseline first, so the next call can offer. */
function baselined(state) {
    const first = evaluateThresholds(state);
    assert.equal(first.baseline, true);
    assert.equal(first.offer, null);
    return first.state;
}

/* ------------------------------------------------------------------ */
/* Stage words                                                          */
/* ------------------------------------------------------------------ */

test('stage words follow the contract bands for all three scales', () => {
    assert.equal(describeAffinity(60), 'devoted');
    assert.equal(describeAffinity(25), 'loyal');
    assert.equal(describeAffinity(0), 'uncertain');
    assert.equal(describeAffinity(-50), 'resentful');
    assert.equal(describeAffinity(-100), 'hostile');
    assert.equal(describeTension(-40), 'calm');
    assert.equal(describeTension(30), 'strained');
    assert.equal(describeTension(65), 'volatile');
    assert.equal(describeAffection(0), 'indifferent');
    assert.equal(describeAffection(25), 'fond');
    assert.equal(describeAffection(50), 'close');
    assert.equal(describeAffection(75), 'smitten');
    // The plain words agree with the contract's un-hysteresis'd stages.
    for (const value of [-100, -51, -10, 24, 25, 59, 60, 100]) {
        assert.equal(describeAffinity(value), stageFor('affinity', value));
    }
});

test('the stage line is words only', () => {
    const line = relationshipStageLine({ affinity: 70, tension: 40, affection: 80 });
    assert.equal(line, 'trust devoted, friction strained, warmth smitten');
    assert.equal(/\d/.test(line), false);
    // An old record with no affection reads indifferent.
    assert.equal(relationshipStageLine({ affinity: 0, tension: 0 }), 'trust uncertain, friction calm, warmth indifferent');
});

/* ------------------------------------------------------------------ */
/* Affection: reducer, validator, migration                             */
/* ------------------------------------------------------------------ */

test('affection starts at 0 and the deltas clamp to 0..100 on both shapes', () => {
    const world = run(canon(), delta(canon(), AURELIA, { affinityDelta: 5 }));
    assert.equal(recordOf(world, AURELIA).affection, 0);
    const up = run(world, delta(world, AURELIA, { affectionDelta: 70 }), delta(world, AURELIA, { affectionDelta: 70 }));
    assert.equal(recordOf(up, AURELIA).affection, 100);
    const down = run(up, delta(up, AURELIA, { affectionDelta: -500 }));
    assert.equal(recordOf(down, AURELIA).affection, 0);
    assert.equal(validateWorldState(down).ok, true);

    const custom = seeded();
    const raised = run(custom, delta(custom, AURELIA, { affectionDelta: 33 }));
    assert.equal(recordOf(raised, AURELIA).affection, 33);
    assert.equal(validateWorldState(raised).ok, true);
    assert.throws(() => run(custom, delta(custom, AURELIA, { affectionDelta: 'a lot' })), /numbers/);
});

test('the validator rejects an affection outside 0..100 but accepts a record without one', () => {
    const state = run(canon(), delta(canon(), AURELIA, { affinityDelta: 5, affectionDelta: 10 }));
    const bad = structuredClone(state);
    bad.relationships.find((entry) => entry.a === ME || entry.b === ME).affection = 120;
    const result = validateWorldState(bad);
    assert.equal(result.ok, false);
    assert.match(result.errors.map((error) => error.path).join(' '), /affection/);
    const old = structuredClone(state);
    for (const record of old.relationships) delete record.affection;
    assert.equal(validateWorldState(old).ok, true);
});

test('the migration defaults affection to 0 on every relationship shape and is idempotent', () => {
    const state = run(canon(), delta(canon(), AURELIA, { affinityDelta: 5 }));
    const old = structuredClone(state);
    for (const record of old.relationships) delete record.affection;
    old.player.relationships = [{ withCharacterId: AURELIA, type: 'ally', affinity: 5, tension: 0, notes: '', sinceTurn: 0 }];
    old.characters[ME].relationships = [{ withCharacterId: AURELIA, affinity: 5, tension: 0, affection: 250 }];
    const once = migrateWorldState(old);
    assert.ok(once.relationships.every((record) => record.affection === 0 || Number.isFinite(record.affection)));
    assert.equal(once.player.relationships[0].affection, 0);
    assert.equal(once.characters[ME].relationships[0].affection, 100);
    assert.equal(validateWorldState(once).ok, true);
    const twice = migrateWorldState(once);
    assert.deepEqual(twice, once);
    assert.deepEqual(normalizeRelationshipAffection(structuredClone(once)), once);
});

/* ------------------------------------------------------------------ */
/* Tracker op and state tracker                                         */
/* ------------------------------------------------------------------ */

test('the relationship op carries a bounded affectionDelta and applies it', () => {
    const state = seeded();
    const op = normalizeOp({ kind: 'relationship', confidence: 0.9, evidence: 'a long look', withCharacterId: AURELIA, affectionDelta: 400 }, state);
    assert.equal(op.ok, true);
    assert.equal(op.op.affectionDelta, 100);
    assert.equal(op.op.affinityDelta, 0);
    assert.equal(normalizeOp({ kind: 'relationship', confidence: 0.9, evidence: 'x', withCharacterId: AURELIA }, state).reason, 'no-change');
    const applied = applyOps(state, [{ ...op.op, affectionDelta: 30 }], { context: CONTEXT });
    assert.equal(applied.failed.length, 0);
    assert.equal(recordOf(applied.state, AURELIA).affection, 30);
    assert.match(describeOp({ ...op.op, affectionDelta: 30 }, state), /improves/);
    const canonOp = applyOps(canon(), [{ ...op.op, affectionDelta: 40 }], { context: CONTEXT });
    assert.equal(recordOf(canonOp.state, AURELIA).affection, 40);
});

test('the state tracker schema and result handle affectionDelta', () => {
    const output = {
        changes: [],
        relationships: [{ withCharacterId: AURELIA, affectionDelta: 12 }],
        rationale: 'warm moment',
    };
    assert.equal(validateJsonSchema(output, STATE_TRACKER_SCHEMA).ok, true);
    const state = seeded();
    const result = normalizeStateTrackerResult({ result: output, state });
    const event = result.events.find((entry) => entry.type === 'PLAYER_RELATIONSHIP_DELTA');
    assert.equal(event.affectionDelta, 12);
    const next = run(state, event);
    assert.equal(recordOf(next, AURELIA).affection, 12);
});

/* ------------------------------------------------------------------ */
/* Thresholds: hysteresis through real deltas                           */
/* ------------------------------------------------------------------ */

test('the first run only records the stages and offers nothing', () => {
    let state = run(canon(), delta(canon(), AURELIA, { affinityDelta: 80, tensionDelta: 90, affectionDelta: 90 }));
    const first = evaluateThresholds(state);
    assert.equal(first.baseline, true);
    assert.equal(first.offer, null);
    assert.deepEqual(first.crossings, []);
    assert.deepEqual(first.state.flags.relationshipStages[pairKey(ME, AURELIA)], {
        affinity: 'devoted', tension: 'volatile', affection: 'smitten',
    });
    // A second run with nothing new changes nothing.
    const second = evaluateThresholds(first.state);
    assert.equal(second.state, first.state);
    assert.deepEqual(second.crossings, []);
});

test('a stage changes only 5 points past its boundary, in both directions', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 5 })));
    // 27 is past the loyal line (25) but not by the margin: still uncertain.
    state = run(state, delta(state, AURELIA, { affinityDelta: 22 }));
    let step = evaluateThresholds(state);
    assert.equal(recordOf(state, AURELIA).affinity, 27);
    assert.deepEqual(step.crossings, []);
    state = step.state;
    // 31 clears it: one crossing into loyal.
    state = run(state, delta(state, AURELIA, { affinityDelta: 4 }));
    step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => [c.scale, c.from, c.to, c.direction]), [['affinity', 'uncertain', 'loyal', 'up']]);
    assert.deepEqual(step.offer && [step.offer.scale, step.offer.to], ['affinity', 'loyal']);
    state = step.state;
    // Back to 22: below the line but inside the margin, so it holds.
    state = run(state, delta(state, AURELIA, { affinityDelta: -9 }));
    step = evaluateThresholds(state);
    assert.equal(recordOf(state, AURELIA).affinity, 22);
    assert.deepEqual(step.crossings, []);
    state = step.state;
    // 19: past the margin, it falls.
    state = run(state, delta(state, AURELIA, { affinityDelta: -3 }));
    step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => [c.scale, c.from, c.to, c.direction]), [['affinity', 'loyal', 'uncertain', 'down']]);
    assert.equal(step.offer, null, 'falling out of loyalty is not a scene');
});

test('only pairs that include the player cross; an NPC pair is ignored', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, { type: 'RELATIONSHIP_DELTA', a: AURELIA, b: TINDUR, affinityDelta: -90, tensionDelta: 90 });
    const step = evaluateThresholds(state);
    assert.deepEqual(step.crossings, []);
    assert.equal(step.offer, null);
    assert.equal(step.state.flags.relationshipStages[pairKey(AURELIA, TINDUR)], undefined);
    // The same swing on the player's own pair does cross.
    state = run(step.state, delta(state, TINDUR, { affinityDelta: -90, tensionDelta: 90 }));
    const mine = evaluateThresholds(state);
    assert.deepEqual(mine.crossings.map((c) => c.scale).sort(), ['affinity', 'tension']);
    const pair = normalizeCrossing({ a: ME, b: TINDUR, scale: 'tension', from: 'calm', to: 'volatile' });
    assert.ok(mine.crossings.some((c) => crossingKey(c) === crossingKey(pair)));
});

test('a custom persona crosses through its own relationship list', () => {
    let state = baselined(run(seeded(), delta(seeded(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { affectionDelta: 60 }));
    const step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => [c.a < c.b ? c.a : c.b, c.scale, c.to]), [['player', 'affection', 'close']]);
    assert.equal(step.offer.scale, 'affection');
    assert.ok(step.state.flags.relationshipStages[pairKey('player', AURELIA)]);
});

test('at most one crossing is offered per turn, conflict first', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { tensionDelta: 80, affectionDelta: 90, affinityDelta: 40 }));
    const step = evaluateThresholds(state);
    assert.equal(step.crossings.length, 3);
    assert.deepEqual([step.offer.scale, step.offer.from, step.offer.to], ['tension', 'calm', 'volatile']);
    // Without the conflict the warmest crossing wins over loyalty.
    const calm = run(baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 }))), delta(canon(), AURELIA, { affectionDelta: 90, affinityDelta: 40 }));
    const second = evaluateThresholds(calm);
    assert.equal(second.crossings.length, 2);
    assert.equal(second.offer.scale, 'affection');
});

test('crossings that are not a scene (resentful, fond, strained) offer nothing', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { affinityDelta: -30, affectionDelta: 30, tensionDelta: 40 }));
    const step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => c.to).sort(), ['fond', 'resentful', 'strained']);
    assert.equal(step.offer, null);
});

test('a crossing is offered once: kept ones never repeat', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { tensionDelta: 80 }));
    let step = evaluateThresholds(state);
    const crossing = step.offer;
    assert.ok(crossing);
    state = markSceneOffer(step.state, crossing, 'offered');
    assert.deepEqual(readSceneOffers(state).offered, [crossingKey(crossing)]);
    // The tension cools and flares again: the same crossing is not offered twice.
    state = run(state, delta(state, AURELIA, { tensionDelta: -80 }));
    step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => c.direction), ['down']);
    state = run(step.state, delta(state, AURELIA, { tensionDelta: 80 }));
    step = evaluateThresholds(state);
    assert.deepEqual(step.crossings.map((c) => c.to), ['volatile']);
    assert.equal(step.offer, null);
});

test('a set-aside crossing is held back, then released once the stage changes again', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { tensionDelta: 80 }));
    let step = evaluateThresholds(state);
    const crossing = step.offer;
    state = markSceneOffer(step.state, crossing, 'setAside');
    assert.deepEqual(readSceneOffers(state).setAside, [crossingKey(crossing)]);
    assert.equal(pickOffer(state, [crossing]), null, 'set aside: not offered');
    // The stage changes again (it cools): the entry for that pair and scale is dropped.
    state = run(state, delta(state, AURELIA, { tensionDelta: -80 }));
    step = evaluateThresholds(state);
    assert.deepEqual(readSceneOffers(step.state).setAside, []);
    // ...so the next flare-up is offered again.
    state = run(step.state, delta(state, AURELIA, { tensionDelta: 80 }));
    step = evaluateThresholds(state);
    assert.deepEqual([step.offer?.scale, step.offer?.to], ['tension', 'volatile']);
    // Other scales and pairs keep their entries.
    const other = markSceneOffer(step.state, { a: ME, b: TINDUR, scale: 'affinity', from: 'uncertain', to: 'loyal' }, 'setAside');
    assert.equal(readSceneOffers(other).setAside.length, 1);
});

test('no new offer while one is waiting, and a dead character offers nothing', () => {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { tensionDelta: 80 }));
    const crossing = evaluateThresholds(state).offer;
    const op = normalizeSceneOfferOp({ kind: 'scene-offer', crossing, lead: { title: 'Words at the plaza', setup: 'She waits by the fountain.' } }, state);
    const waiting = addPendingOps(state, [op.op], { ttl: 3 });
    assert.equal(hasPendingOffer(waiting), true);
    assert.equal(pickOffer(waiting, [crossing]), null);
    const dead = { ...state, characters: { ...state.characters, [AURELIA]: { ...state.characters[AURELIA], alive: false } } };
    assert.equal(pickOffer(dead, [crossing]), null);
});

/* ------------------------------------------------------------------ */
/* Scene offers: Keep / Set aside                                       */
/* ------------------------------------------------------------------ */

function waitingOffer() {
    let state = baselined(run(canon(), delta(canon(), AURELIA, { affinityDelta: 1 })));
    state = run(state, delta(state, AURELIA, { tensionDelta: 80 }));
    const step = evaluateThresholds(state);
    const here = step.state.scene.locationId;
    const elsewhere = Object.keys(step.state.locations).find((id) => id !== here);
    const op = normalizeSceneOfferOp({
        kind: 'scene-offer',
        crossing: step.offer,
        lead: {
            title: 'What happened at the docks',
            setup: 'Aurelia wants it out in the open, tonight.',
            destinationId: elsewhere,
            risk: 'grave',
            reward: { kind: 'ally', text: 'She stands with you.', characterId: AURELIA },
        },
    }, step.state);
    assert.equal(op.ok, true);
    return { state: addPendingOps(step.state, [op.op], { ttl: 3 }), op: op.op, crossing: step.offer, elsewhere };
}

test('the scene-offer op validates, summarizes in words, and waits the longer lifetime', () => {
    const { state, op, elsewhere } = waitingOffer();
    assert.equal(op.lead.destinationId, elsewhere);
    assert.equal(op.lead.risk, 'grave');
    const entry = state.flags.pendingOps.at(-1);
    assert.equal(entry.expiresTurn, state.meta.turn + 1 + SCENE_OFFER_PENDING_TURNS);
    assert.match(entry.summary, /head with .*What happened at the docks/);
    assert.equal(/\d/.test(entry.summary.replace(/What happened at the docks/, '')), false);
    // A crossing that is not the player's, or with no lead, is refused.
    assert.equal(normalizeSceneOfferOp({ kind: 'scene-offer', crossing: { a: AURELIA, b: TINDUR, scale: 'tension', from: 'calm', to: 'volatile' }, lead: { title: 'x', setup: 'y' } }, state).ok, false);
    assert.equal(normalizeSceneOfferOp({ kind: 'scene-offer', crossing: op.crossing, lead: {} }, state).ok, false);
    // The tracker model can never propose it.
    assert.equal(normalizeOp({ kind: 'scene-offer', confidence: 1, evidence: 'x', crossing: op.crossing, lead: op.lead }, state).reason, 'unknown-kind');
});

test('Keep adds the lead as a threshold lead and marks the crossing offered', () => {
    const { state, crossing, elsewhere } = waitingOffer();
    const id = state.flags.pendingOps.at(-1).id;
    const result = resolvePendingOp(state, id, true, { context: CONTEXT });
    assert.equal(result.ok, true);
    assert.equal(result.accepted, true);
    const lead = result.state.flags.leads.at(-1);
    assert.equal(lead.title, 'What happened at the docks');
    assert.equal(lead.source, 'threshold');
    assert.equal(lead.status, 'open');
    assert.equal(lead.destinationId, elsewhere);
    assert.equal(lead.locationId, state.scene.locationId);
    assert.equal(lead.risk, 'grave');
    assert.equal(lead.reward.kind, 'ally');
    assert.equal(lead.reward.characterId, AURELIA);
    assert.deepEqual(readSceneOffers(result.state).offered, [crossingKey(crossing)]);
    assert.equal(hasPendingOffer(result.state), false);
    assert.equal(validateWorldState(result.state).ok, true);
});

test('Set aside and a lapse mark the crossing set aside and add no lead', () => {
    const { state, crossing } = waitingOffer();
    const id = state.flags.pendingOps.at(-1).id;
    const before = (state.flags.leads ?? []).length;
    const aside = resolvePendingOp(state, id, false, { context: CONTEXT });
    assert.equal(aside.accepted, false);
    assert.deepEqual(readSceneOffers(aside.state).setAside, [crossingKey(crossing)]);
    assert.equal((aside.state.flags.leads ?? []).length, before);

    const later = { ...state, meta: { ...state.meta, turn: state.meta.turn + SCENE_OFFER_PENDING_TURNS + 2 } };
    const lapsed = expirePendingOps(later, { context: CONTEXT });
    assert.equal(lapsed.lapsed.length, 1);
    assert.deepEqual(readSceneOffers(lapsed.state).setAside, [crossingKey(crossing)]);
    assert.equal((lapsed.state.flags.leads ?? []).length, before);
});

/* ------------------------------------------------------------------ */
/* The Scene Offer agent                                                */
/* ------------------------------------------------------------------ */

function runnerReturning(value) {
    return { calls: [], async runAgent(request) { this.calls.push(request); return { value }; } };
}

const CROSSING = { a: ME, b: AURELIA, scale: 'tension', from: 'calm', to: 'volatile' };

test('normalizeSceneOffer keeps a known destination and falls back to the current location', () => {
    const options = { locationIds: ['plaza', 'docks'], currentLocationId: 'plaza', characterIds: [AURELIA] };
    const good = normalizeSceneOffer({
        title: '  The   docks  ', setup: 'A long, quiet argument waits. It may turn ugly.', destinationId: 'docks', risk: 'grave',
        reward: { kind: 'ally', text: 'A friend', characterId: AURELIA },
    }, options);
    assert.equal(good.title, 'The docks');
    assert.equal(good.destinationId, 'docks');
    assert.equal(good.risk, 'grave');
    assert.equal(good.reward.characterId, AURELIA);
    const unknown = normalizeSceneOffer({ title: 'x', setup: 'Somewhere imaginary.', destinationId: 'atlantis', risk: 'huge', reward: { kind: 'item', text: 'a thing' } }, options);
    assert.equal(unknown.destinationId, 'plaza');
    assert.equal(unknown.risk, 'real');
    assert.deepEqual(unknown.reward, { kind: 'none', text: '' });
    const stranger = normalizeSceneOffer({ title: 'x', setup: 'y', reward: { kind: 'ally', text: 'z', characterId: 'nobody' } }, options);
    assert.equal(stranger.reward.characterId, undefined);
    assert.equal(normalizeSceneOffer({ title: '', setup: 'y' }, options), null);
    assert.equal(normalizeSceneOffer({ title: 'x' }, options), null);
    assert.equal(normalizeSceneOffer('nope', options), null);
});

test('the agent writes through the runner with the tone line, and offers nothing on failure', async () => {
    const state = canon();
    const elsewhere = Object.keys(state.locations).find((id) => id !== state.scene.locationId);
    const runner = runnerReturning({
        title: 'Words at the plaza', setup: 'She has been waiting to speak her mind.', destinationId: elsewhere, risk: 'low', reward: { kind: 'lead', text: 'A new thread.' },
    });
    const settings = { ...DEFAULT_SETTINGS, contentTone: 'mature' };
    const agent = createSceneOffer({ runner, getSettings: () => settings });
    const result = await agent.write({ state, crossing: CROSSING });
    assert.equal(result.ok, true);
    assert.equal(result.offer.destinationId, elsewhere);
    assert.equal(result.key, crossingKey(normalizeCrossing(CROSSING)));
    assert.equal(runner.calls[0].agentId, 'sceneOffer');
    assert.match(runner.calls[0].overrides.prompt, /Neo Terra Scene Offer/);
    assert.match(runner.calls[0].overrides.prompt, /Content tone: mature/);
    // The prompt names both characters and carries the words, not numbers.
    assert.match(runner.calls[0].prompt, /"from":"calm"/);
    assert.match(runner.calls[0].prompt, /confrontation or a betrayal/);

    const off = createSceneOffer({ runner: runnerReturning({}), getSettings: () => ({ agents: { sceneOffer: { enabled: false } } }) });
    assert.deepEqual(await off.write({ state, crossing: CROSSING }), { ok: false, reason: 'disabled' });
    const junk = createSceneOffer({ runner: runnerReturning({ nope: true }), getSettings: () => DEFAULT_SETTINGS });
    assert.deepEqual(await junk.write({ state, crossing: CROSSING }), { ok: false, reason: 'invalid-output' });
    const broken = createSceneOffer({ runner: { runAgent: async () => { throw new Error('net'); } }, getSettings: () => DEFAULT_SETTINGS, log: () => {} });
    assert.deepEqual(await broken.write({ state, crossing: CROSSING }), { ok: false, reason: 'error' });
    assert.deepEqual(await off.write({ state, crossing: null }), { ok: false, reason: 'disabled' });
    const none = createSceneOffer({ runner: runnerReturning({}), getSettings: () => DEFAULT_SETTINGS });
    assert.deepEqual(await none.write({ state, crossing: { a: ME } }), { ok: false, reason: 'no-crossing' });
    const norunner = createSceneOffer({ getSettings: () => DEFAULT_SETTINGS });
    assert.deepEqual(await norunner.write({ state, crossing: CROSSING }), { ok: false, reason: 'no-runner' });
});

test('the scene prompt reads by crossing: betrayal for conflict, personal for affection', () => {
    const state = canon();
    const conflict = buildSceneOfferPrompt({ state, crossing: CROSSING });
    assert.match(conflict, /confrontation or a betrayal/);
    const warm = buildSceneOfferPrompt({ state, crossing: { a: ME, b: AURELIA, scale: 'affection', from: 'fond', to: 'close' } });
    assert.match(warm, /personal scene/);
    assert.match(warm, /content tone rules apply/);
    assert.deepEqual(SCENE_OFFER_SCHEMA.required, ['title', 'setup', 'destinationId', 'risk', 'reward']);
});

test('the agent is registered like the other agents', () => {
    assert.ok(AGENT_IDS.includes('sceneOffer'));
    assert.match(DEFAULT_AGENT_PROMPTS.sceneOffer, /read-only/);
    assert.equal(DEFAULT_SETTINGS.agents.sceneOffer.enabled, true);
    assert.equal(DEFAULT_SETTINGS.agents.sceneOffer.cadence, 'onRequest');
});

/* ------------------------------------------------------------------ */
/* Content tone                                                         */
/* ------------------------------------------------------------------ */

test('the content tone defaults to suggestive and reaches the narrator and the Technique Writer', async () => {
    assert.equal(DEFAULT_SETTINGS.contentTone, DEFAULT_CONTENT_TONE);
    assert.equal(DEFAULT_SETTINGS.contentTone, 'suggestive');
    assert.match(buildNarrationRules({ tone: DEFAULT_SETTINGS }), /Tone: suggestive at most, never explicit\./);
    assert.match(buildNarrationRules({ tone: { contentTone: 'restrained' } }), /off-screen/);
    assert.match(buildNarrationRules({ tone: { contentTone: 'mature' } }), /Tone: mature/);
    assert.doesNotMatch(buildNarrationRules(), /Tone:/);

    const runner = runnerReturning({ name: 'Second Wind', description: 'A steadying breath that buys a moment.', type: 'defense', cost: 'none' });
    const writer = createTechniqueWriter({ runner, getSettings: () => ({ ...DEFAULT_SETTINGS, contentTone: 'restrained' }) });
    const result = await writer.write({ state: canon(), characterId: ME, goal: 'steady myself' });
    assert.equal(result.ok, true);
    assert.match(runner.calls[0].overrides.prompt, /Technique Writer/);
    assert.match(runner.calls[0].overrides.prompt, /Content tone: restrained/);
});

/* ------------------------------------------------------------------ */
/* Where the words show                                                 */
/* ------------------------------------------------------------------ */

test('the narrator reads three stage words per relationship, never the numbers', () => {
    let state = canon();
    const present = state.scene.present.find((id) => id !== ME);
    const other = Object.keys(state.characters).find((id) => id !== present && id !== ME);
    state = run(state, { type: 'RELATIONSHIP_DELTA', a: present, b: other, affinityDelta: 41, tensionDelta: 70, affectionDelta: 61 });
    const words = renderContext(state, { descriptive: true }).text;
    assert.match(words, /trust loyal, friction volatile, warmth close/);
    assert.doesNotMatch(words, /affinity|affection 61|tension 70|\b41\b/);
    const agentText = renderContext(state, { descriptive: false }).text;
    assert.match(agentText, /affinity 41, tension 70, affection 61/);
});

test('the narrator keeps a stage inside the margin once it has been seen', () => {
    let state = canon();
    const present = state.scene.present.find((id) => id !== ME);
    state = run(state, delta(state, present, { affinityDelta: 31 }));
    state = evaluateThresholds(baselined(state)).state;
    state = run(state, delta(state, present, { affinityDelta: -8 }));
    assert.equal(recordOf(state, present).affinity, 23);
    // Past the line, inside the margin: the stored stage holds.
    assert.equal(relationshipStageLine(recordOf(state, present), state.flags.relationshipStages[pairKey(ME, present)]).startsWith('trust loyal'), true);
});

test('the Player tab lists the stage words next to the numbers', () => {
    const state = run(canon(), delta(canon(), AURELIA, { affinityDelta: 70, tensionDelta: 40, affectionDelta: 80 }));
    const sheet = buildPlayerSheet({ state });
    const row = sheet.relationships.find((entry) => entry.stages === 'trust devoted, friction strained, warmth smitten');
    assert.ok(row);
    assert.equal(row.affection, 80);
});

test('the settings window offers the content tone and the shell runs the threshold pass once per new turn', () => {
    const html = readFileSync(join(ROOT, 'src/ui/settings.html'), 'utf8');
    assert.match(html, /data-neoterra-path="contentTone"/);
    for (const value of ['restrained', 'suggestive', 'mature']) {
        assert.match(html, new RegExp(`<option value="${value}">`));
    }
    const shell = readFileSync(join(ROOT, 'src/ui/shell.js'), 'utf8');
    assert.match(shell, /runRelationshipThresholds\(runtime, live, chatId\);/);
    assert.ok(shell.indexOf('runRelationshipThresholds(runtime, live, chatId);') > shell.indexOf('runTurnPipeline({'));
    assert.match(shell, /createSceneOffer\(\{/);
});

test('the relations graph carries the stage words and affection per edge', async () => {
    const { buildRelationshipGraph } = await import('../src/ui/relationship-graph.js');
    const state = run(canon(), delta(canon(), AURELIA, { affinityDelta: 70, tensionDelta: 5, affectionDelta: 55 }));
    const graph = buildRelationshipGraph({ state, registry });
    const edge = graph.edges.find((entry) => entry.a === AURELIA || entry.b === AURELIA);
    assert.equal(edge.affection, 55);
    assert.equal(edge.stageLine, 'trust devoted, friction calm, warmth close');
});
