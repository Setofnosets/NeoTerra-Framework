import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    GUARD_SLOW,
    INTIMIDATE_TENSION,
    activeOrders,
    buildStrategyView,
    clockMark,
    dawnBaseline,
    dawnDays,
    dawnNarratorLine,
    dawnsCrossed,
    eligibleConverts,
    markReportsTold,
    queueHeldOffers,
    readDawnReports,
    readOrders,
    resistanceStageLeads,
    resolveDawn,
    seedFor,
    seededRandom,
    setOrder,
} from '../src/flows/orders.js';
import { createDawnFlow } from '../src/flows/dawn.js';
import { CHANCE_BY_LABEL, outcomeFor } from '../src/flows/action-check.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { createWorldState, validateWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import { addDays } from '../src/core/world-clock.js';
import {
    DAWN_REPORT_KEEP,
    MAX_DAWNS_RESOLVED,
    normalizeMethod,
    normalizeOrder,
    strategyActive,
} from '../src/core/phase5-contract.js';
import { renderContext } from '../src/context/renderer.js';
import { applyOps, describeOp, readPendingOps } from '../src/agents/tracker-ops.js';
import { diffWorldState } from '../src/ui/toasts.js';
import { methodsInPlay } from '../src/data/methods.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const profiles = readJson('data/characters/profiles.json').profiles;
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const s1dark = readJson('data/seasons/s1dark.json');

const CAROL = 's1dark.carol.bleeding-heart';
const AKUI = 's1dark.akui.koden.cyber.sakura';
const AURELIA = 's1dark.aurelia.season-dark-version';
const JACQUELINE = 's1dark.jacqueline.webb.poisoness';
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const mine = (extra = {}) => normalizeMethod({
    id: 'mine',
    name: 'The Hollow Gift',
    ownerId: 'player',
    helperIds: [],
    factionId: 'clarity',
    how: 'A whispered bargain.',
    becomes: { formKind: 'corrupted', text: 'They kneel.' },
    cure: { byIds: [JACQUELINE], how: 'Light washes it out.' },
    ...extra,
});

function seeded(chatId = 'orders-test') {
    return createWorldState({
        season: s1dark, registry, factions, locations, formGroups, formRules, profiles,
        chatId, player: { identity: 'custom', displayName: 'Alex' }, now: 1,
    });
}

function move(state, characterId, locationId) {
    return applyWorldEvents(state, [{ type: 'MOVE_CHARACTER', characterId, locationId }]);
}

/** A world where the player owns a method and two converts working away from the player. */
function villainWorld({ chatId = 'orders-test', method = mine() } = {}) {
    let state = seeded(chatId);
    state = { ...state, flags: { ...state.flags, methods: [method] } };
    for (const id of [AKUI, CAROL]) {
        state = applyWorldEvents(state, [{
            type: 'SET_CONVERSION', characterId: id, conversion: { methodId: method.id, ownerId: 'player', turn: 0 },
        }]);
    }
    state = move(state, AKUI, 'central-plaza');
    state = move(state, CAROL, 'old-subway');
    // Jacqueline stays out of the way; Aurelia can be hunted.
    state = move(state, AURELIA, 'harbor-docks' in state.locations ? 'harbor-docks' : Object.keys(state.locations)[3]);
    return state;
}

function withOrder(state, convertId, order) {
    const result = setOrder(state, convertId, order);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.state;
}

function patchCharacter(state, id, patch) {
    return { ...state, characters: { ...state.characters, [id]: { ...state.characters[id], ...patch } } };
}

/** A random source whose first draw lands the d100 on `roll`, then yields `rest`. */
function rolling(roll, ...rest) {
    const values = [(roll - 0.5) / 100, ...rest];
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)];
}

const randomFor = (map) => (convertId) => map[convertId] ?? rolling(1);

const DAY = '2037-03-02';

/* ------------------------------------------------------------------ */
/* Orders: normalization and eligibility                               */
/* ------------------------------------------------------------------ */

test('the strategy layer needs a method of the player and a convert', () => {
    const state = villainWorld();
    assert.equal(strategyActive(state, methodsInPlay(state)), true);
    assert.equal(strategyActive(seeded(), [mine()]), false, 'no convert yet');
    assert.equal(strategyActive(state, []), false, 'no method in play');
});

test('an order normalizes: a target-less order is Rest, Rest is the default', () => {
    assert.deepEqual(normalizeOrder({ kind: 'hunt' }), { kind: 'rest', targetId: null, setTurn: 0 });
    assert.deepEqual(normalizeOrder({ kind: 'guard', targetId: 'harbor', setTurn: 4 }), { kind: 'guard', targetId: 'harbor', setTurn: 4 });
    const state = villainWorld();
    assert.deepEqual(Object.values(readOrders(state)).map((order) => order.kind), ['rest', 'rest']);
});

test('setOrder stores one standing order per convert and refuses bad ones', () => {
    const state = villainWorld();
    const set = setOrder(state, AKUI, { kind: 'hunt', targetId: AURELIA }, { turn: 7 });
    assert.equal(set.ok, true);
    assert.deepEqual(set.state.flags.orders[AKUI], { kind: 'hunt', targetId: AURELIA, setTurn: 7 });
    const replaced = setOrder(set.state, AKUI, { kind: 'guard', targetId: 'central-plaza' }, { turn: 8 });
    assert.deepEqual(Object.keys(replaced.state.flags.orders), [AKUI], 'one order per convert');
    assert.equal(replaced.state.flags.orders[AKUI].kind, 'guard');
    assert.equal(setOrder(set.state, AKUI, { kind: 'rest' }).state.flags.orders[AKUI].kind, 'rest');

    assert.equal(setOrder(state, JACQUELINE, { kind: 'rest' }).reason, 'not-a-convert');
    assert.equal(setOrder(state, AKUI, { kind: 'hunt' }).reason, 'needs-target');
    assert.equal(setOrder(state, AKUI, { kind: 'hunt', targetId: 'nobody' }).reason, 'unknown-target');
    assert.equal(setOrder(state, AKUI, { kind: 'hunt', targetId: CAROL }).reason, 'own-convert');
    assert.equal(setOrder(state, AKUI, { kind: 'hunt', targetId: AKUI }).reason, 'self-target');
    assert.equal(setOrder(state, AKUI, { kind: 'guard', targetId: 'nowhere' }).reason, 'unknown-location');
    assert.equal(setOrder(state, AKUI, { kind: 'scout', targetId: 'nowhere' }).reason, 'unknown-district');
    assert.equal(setOrder(state, AKUI, { kind: 'scout', targetId: 'downtown' }).ok, true);
    assert.equal(setOrder(state, AKUI, { kind: 'intimidate', targetId: JACQUELINE }).ok, true);
});

test('a target in the player\'s scene cannot be hunted', () => {
    const state = villainWorld();
    // Carol sits with the player at Clarity HQ; she is also a convert, so use a hero brought here.
    const here = move(state, AURELIA, state.scene.locationId);
    assert.equal(setOrder(here, AKUI, { kind: 'hunt', targetId: AURELIA }).reason, 'target-with-you');
});

test('only converts who are free, away and rested are eligible', () => {
    let state = villainWorld();
    assert.deepEqual(eligibleConverts(state, { day: DAY }), [AKUI, CAROL].sort());
    assert.deepEqual(eligibleConverts(move(state, AKUI, state.scene.locationId), { day: DAY }), [CAROL], 'in the player\'s scene');
    state = applyWorldEvents(state, [{ type: 'SET_STATUS', characterId: AKUI, status: 'captured' }]);
    assert.deepEqual(eligibleConverts(state, { day: DAY }), [CAROL], 'captured');
    state = applyWorldEvents(state, [{ type: 'SET_STATUS', characterId: CAROL, status: 'dead' }]);
    assert.deepEqual(eligibleConverts(state, { day: DAY }), [], 'dead');
    const hurt = { ...villainWorld(), flags: { ...villainWorld().flags, orderRest: { [CAROL]: '2037-03-04' } } };
    assert.deepEqual(eligibleConverts(hurt, { day: '2037-03-03' }), [AKUI], 'recovering');
    assert.deepEqual(eligibleConverts(hurt, { day: '2037-03-04' }), [AKUI, CAROL].sort(), 'rested');
});

test('Rest does nothing and is not judged', () => {
    const state = villainWorld();
    assert.deepEqual(activeOrders(state, { day: DAY }), []);
    const plan = resolveDawn(state, { day: DAY, methods: [mine()] });
    assert.equal(plan.report, null);
    assert.deepEqual(plan.events, []);
});

/* ------------------------------------------------------------------ */
/* Dawns                                                                */
/* ------------------------------------------------------------------ */

function atClock(date, timeOfDay, storyTurn) {
    return { meta: { inGameDate: date, timeOfDay, storyTurn, turn: storyTurn } };
}

test('dawns crossed: slots within a day, one wrap, and multi-day jumps', () => {
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'dawn', 0), atClock('2037-03-01', 'night', 4)), 0);
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'night', 4), atClock('2037-03-02', 'dawn', 5)), 1);
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'evening', 3), atClock('2037-03-02', 'morning', 6)), 1);
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'evening', 3), atClock('2037-03-04', 'evening', 18)), 3, 'a long rest');
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'dawn', 0), atClock('2037-03-06', 'dawn', 25)), 5);
    assert.equal(dawnsCrossed(atClock('2037-03-01', 'evening', 3), atClock('2037-03-01', 'evening', 3)), 0, 'time held');
    assert.equal(dawnsCrossed(null, atClock('2037-03-01', 'dawn', 0)), 0);
});

test('dawns crossed without a usable date count the slots', () => {
    assert.equal(dawnsCrossed(atClock(null, 'evening', 3), atClock(null, 'dawn', 5)), 1);
    assert.equal(dawnsCrossed(atClock(null, 'evening', 3), atClock(null, 'night', 4)), 0);
    assert.equal(dawnsCrossed(atClock(null, 'dawn', 0), atClock(null, 'dawn', 10)), 2);
});

test('each dawn crossed has its own day, counted from the day before', () => {
    const days = dawnDays(atClock('2037-03-01', 'evening', 3), atClock('2037-03-04', 'morning', 16));
    assert.deepEqual(days, ['2037-03-02', '2037-03-03', '2037-03-04']);
    assert.deepEqual(dawnDays(atClock(null, 'evening', 3), atClock(null, 'dawn', 5)), [1 + 0]);
});

test('the clock mark catches a dawn crossed between replies', () => {
    const state = { ...atClock('2037-03-03', 'morning', 11), flags: { dawnMark: clockMark(atClock('2037-03-01', 'evening', 3)) } };
    const beforeThisTurn = atClock('2037-03-03', 'morning', 11);
    assert.equal(dawnsCrossed(dawnBaseline(state, beforeThisTurn), state), 2);
    assert.equal(dawnsCrossed(dawnBaseline({ ...state, flags: {} }, beforeThisTurn), state), 0, 'no mark: this turn only');
    // A mark from a rolled-back future is ignored.
    const future = { ...state, flags: { dawnMark: clockMark(atClock('2037-03-09', 'evening', 40)) } };
    assert.equal(dawnsCrossed(dawnBaseline(future, beforeThisTurn), future), 0);
});

/* ------------------------------------------------------------------ */
/* Seeded rolls                                                         */
/* ------------------------------------------------------------------ */

test('a seed gives the same sequence; another seed gives another', () => {
    const a = seededRandom(seedFor('chat', DAY, AKUI));
    const b = seededRandom(seedFor('chat', DAY, AKUI));
    const c = seededRandom(seedFor('chat', '2037-03-03', AKUI));
    const first = [a(), a(), a()];
    assert.deepEqual([b(), b(), b()], first);
    assert.notDeepEqual([c(), c(), c()], first);
    assert.ok(first.every((value) => value >= 0 && value < 1));
});

test('resolving a dawn twice from the same world gives the same results (a swipe)', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const judgments = { [AKUI]: { odds: 'risky' } };
    const first = resolveDawn(state, { day: DAY, judgments, methods: [mine()] });
    const second = resolveDawn(state, { day: DAY, judgments, methods: [mine()] });
    assert.deepEqual(second, first);
    assert.equal(first.entries.length, 1);
});

test('a roll uses the phase 4 bands for the judged odds', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    for (const [odds, roll, expected] of [['likely', 1, 'success'], ['likely', 60, 'cost'], ['likely', 100, 'failure'], ['desperate', 50, 'failure'], ['risky', 1, 'success']]) {
        assert.equal(outcomeFor(CHANCE_BY_LABEL[odds], roll), expected);
        const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(roll, 0) }) });
        const outcome = plan.entries[0].outcome;
        assert.equal(expected === 'failure' ? ['hurt', 'captured', 'cured'].includes(outcome) : outcome === expected, true, `${odds}@${roll}: ${outcome}`);
    }
});

test('an impossible order is not attempted: no roll, no consequence', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    let drawn = 0;
    const plan = resolveDawn(state, {
        day: DAY, judgments: { [AKUI]: { odds: 'impossible' } }, methods: [mine()],
        random: () => () => { drawn += 1; return 0; },
    });
    assert.equal(drawn, 0);
    assert.equal(plan.entries[0].outcome, 'declined');
    assert.equal(plan.events.filter((event) => event.type !== 'ADD_EVENT').length, 0);
    assert.equal(plan.flagsPatch.orderRest[AKUI], undefined);
});

/* ------------------------------------------------------------------ */
/* Outcomes                                                             */
/* ------------------------------------------------------------------ */

test('Hunt success: the target is captured and held where the player is, with a lead', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    assert.equal(plan.entries[0].outcome, 'success');
    const held = applyWorldEvents(state, plan.events);
    assert.equal(held.characters[AURELIA].status, 'captured');
    assert.equal(held.characters[AURELIA].locationId, 'clarity-hq', 'the player\'s side holds the player\'s place');
    const lead = plan.flagsPatch.leads.find((entry) => entry.source === 'order');
    assert.ok(lead);
    assert.equal(lead.destinationId, 'clarity-hq');
    assert.match(lead.setup, /is held at .*, waiting for you\./);
    assert.deepEqual(Object.keys(plan.flagsPatch.heldPrisoners), [AURELIA]);
    assert.match(plan.entries[0].text, /held at/);
});

test('Hunt: a captive is held where the player\'s side holds when the player is elsewhere', () => {
    let state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    state = applyWorldEvents(state, [{ type: 'SET_LOCATION', locationId: 'petrabyte-tower' }]);
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    const held = applyWorldEvents(state, plan.events);
    // The player's scene (Petrabyte Tower) is not Clarity's; the captive goes to Clarity's seat.
    assert.notEqual(held.characters[AURELIA].locationId, 'petrabyte-tower');
    assert.equal(held.characters[AURELIA].locationId, state.factions.clarity.headquartersLocationId, 'the faction\'s seat');
});

test('Hunt: a hunted target already taken the same dawn is not taken twice', () => {
    let state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    state = withOrder(state, CAROL, { kind: 'hunt', targetId: AURELIA });
    const plan = resolveDawn(state, { day: DAY, judgments: {}, methods: [mine()], random: () => rolling(1) });
    const outcomes = plan.entries.map((entry) => entry.outcome).sort();
    assert.deepEqual(outcomes, ['declined', 'success']);
    assert.equal(plan.events.filter((event) => event.type === 'SET_STATUS').length, 1);
});

test('the conversion offer is queued once the player is where the captive is held', () => {
    let state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    state = { ...applyWorldEvents(state, plan.events), flags: { ...applyWorldEvents(state, plan.events).flags, ...plan.flagsPatch } };
    const offered = queueHeldOffers(state, { methods: [mine()] });
    assert.deepEqual(offered.queued, [AURELIA]);
    const pending = readPendingOps(offered.state);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].op.kind, 'conversion');
    assert.equal(pending[0].op.characterId, AURELIA);
    assert.equal(pending[0].op.methodId, 'mine');
    assert.equal(offered.state.flags.heldPrisoners[AURELIA].offered, true);
    // Offered once: a second look queues nothing.
    assert.deepEqual(queueHeldOffers(offered.state, { methods: [mine()] }).queued, []);
    // Elsewhere: nothing is offered.
    const away = applyWorldEvents(state, [{ type: 'SET_LOCATION', locationId: 'central-plaza' }]);
    assert.deepEqual(queueHeldOffers(away, { methods: [mine()] }).queued, []);
    // A captive who is freed drops out of the record.
    const freed = applyWorldEvents(away, [{ type: 'SET_STATUS', characterId: AURELIA, status: 'active' }]);
    assert.deepEqual(queueHeldOffers(freed, { methods: [mine()] }).flagsPatch.heldPrisoners, {});
});

test('Guard success slows the Resistance; a capture at the guarded place becomes a hurt', () => {
    let state = withOrder(villainWorld(), AKUI, { kind: 'guard', targetId: 'old-subway' });
    state = withOrder(state, CAROL, { kind: 'hunt', targetId: AURELIA });
    const before = state.threats.find((threat) => threat.id === 's1dark.threat.resistance').progress;
    const plan = resolveDawn(state, {
        day: DAY, judgments: { [AKUI]: { odds: 'likely' }, [CAROL]: { odds: 'desperate' } }, methods: [mine()], season: s1dark,
        // Akui rolls clean; Carol fails and, unguarded, this pick would be "captured" (second of three).
        random: randomFor({ [AKUI]: rolling(1), [CAROL]: rolling(100, 0.4) }),
    });
    const slow = plan.events.find((event) => event.type === 'ADVANCE_THREAT');
    assert.deepEqual(slow, { type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: -GUARD_SLOW });
    const after = applyWorldEvents(state, plan.events).threats.find((threat) => threat.id === 's1dark.threat.resistance').progress;
    assert.equal(after, before - GUARD_SLOW);
    assert.equal(plan.flagsPatch.guarded['old-subway'], DAY);
    // Carol is at the same place Akui guards (old-subway): she cannot be captured tonight.
    assert.equal(state.characters[CAROL].locationId, 'old-subway');
    assert.equal(plan.entries.find((entry) => entry.convertId === CAROL).outcome, 'hurt');
    assert.equal(plan.flagsPatch.orderRest[CAROL], addDays(DAY, 2));
    // Without the guard the same roll is a capture.
    const unguarded = resolveDawn(withOrder(villainWorld(), CAROL, { kind: 'hunt', targetId: AURELIA }), {
        day: DAY, judgments: { [CAROL]: { odds: 'desperate' } }, methods: [mine()], random: randomFor({ [CAROL]: rolling(100, 0.4) }),
    });
    assert.equal(unguarded.entries[0].outcome, 'captured');
});

test('Guard success with nothing to slow is a quiet night', () => {
    const state = withOrder({ ...villainWorld(), threats: [] }, AKUI, { kind: 'guard', targetId: 'central-plaza' });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    assert.equal(plan.events.some((event) => event.type === 'ADVANCE_THREAT'), false, 'no Resistance to slow');
    assert.match(plan.entries[0].text, /quietly/);
});

test('Scout success: a lead in the district; intel names a weakness not yet discovered', () => {
    let state = villainWorld();
    state = patchCharacter(state, JACQUELINE, {
        weaknesses: [{ id: 'cold-iron', name: 'Cold iron', description: 'It burns her.', hint: 'She avoids the foundry.' }],
        locationId: state.characters[JACQUELINE].locationId,
    });
    state = withOrder(state, AKUI, { kind: 'scout', targetId: 'downtown' });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1, 0, 0, 0) }) });
    const lead = plan.flagsPatch.leads.find((entry) => entry.source === 'order');
    assert.ok(lead);
    assert.equal(lead.reward.kind, 'intel');
    assert.ok(lead.reward.characterId && lead.reward.weaknessId);
    const owner = state.characters[lead.reward.characterId];
    assert.ok(owner.weaknesses.some((weakness) => weakness.id === lead.reward.weaknessId));
    assert.equal(state.locations[lead.destinationId].district, 'Downtown');
    // The weakness itself is not revealed: no intel flag, no weakness name in the text.
    assert.equal(plan.flagsPatch.intel, undefined);
    assert.doesNotMatch(`${lead.title} ${lead.setup} ${plan.entries[0].text}`, /Cold iron/);

    // Once discovered, a plain lead instead.
    const known = { ...state, flags: { ...state.flags, intel: { weaknesses: Object.fromEntries(Object.values(state.characters).map((c) => [c.charId, (c.weaknesses ?? []).map((w) => w.id)])) } } };
    const plain = resolveDawn(known, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1, 0, 0, 0) }) });
    const plainLead = plain.flagsPatch.leads.find((entry) => entry.source === 'order');
    assert.equal(plainLead.reward.kind, 'lead');
});

test('Intimidate success raises tension; the best result also offers the target turning', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'intimidate', targetId: AURELIA });
    const clean = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    const tension = clean.events.find((event) => event.type === 'PLAYER_RELATIONSHIP_DELTA');
    assert.equal(tension.withCharacterId, AURELIA);
    assert.equal(tension.tensionDelta, INTIMIDATE_TENSION);
    const after = applyWorldEvents(state, clean.events);
    assert.equal(after.player.relationships.find((entry) => entry.withCharacterId === AURELIA).tension, INTIMIDATE_TENSION);
    // The best result queues a major change for Keep / Set aside.
    const pending = clean.flagsPatch.pendingOps;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].op.kind, 'faction');
    assert.equal(pending[0].op.characterId, AURELIA);
    assert.equal(pending[0].op.allegiance, 'clarity');
    assert.match(pending[0].summary, /turns toward/);
    assert.match(clean.entries[0].text, /may turn to your side/);

    // A success at a cost raises tension but does not offer the change.
    const costly = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(60) }) });
    assert.equal(costly.entries[0].outcome, 'cost');
    assert.equal(costly.flagsPatch.pendingOps, undefined);
    assert.ok(costly.events.some((event) => event.type === 'PLAYER_RELATIONSHIP_DELTA'));
    assert.equal(costly.flagsPatch.orderRest[AKUI], addDays(DAY, 2), 'and the convert is hurt');
});

test('the kept turn changes the target\'s allegiance, not the player\'s', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'intimidate', targetId: AURELIA });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    const op = plan.flagsPatch.pendingOps[0].op;
    const applied = applyOps(state, [op]);
    assert.equal(applied.failed.length, 0);
    assert.equal(applied.state.characters[AURELIA].allegiance, 'clarity');
    assert.notEqual(applied.state.player.allegiance, 'clarity');
    assert.match(describeOp(op, state), /turns toward/);
});

test('a failure is hurt, captured (with a rescue lead) or cured, chosen by the seed', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const run = (pick) => resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'desperate' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(100, pick) }) });

    const hurt = run(0);
    assert.equal(hurt.entries[0].outcome, 'hurt');
    assert.equal(hurt.flagsPatch.orderRest[AKUI], addDays(DAY, 2));
    assert.equal(hurt.events.some((event) => event.type === 'SET_STATUS'), false);

    const captured = run(0.5);
    assert.equal(captured.entries[0].outcome, 'captured');
    const lost = applyWorldEvents(state, captured.events);
    assert.equal(lost.characters[AKUI].status, 'captured');
    const rescue = captured.flagsPatch.leads.find((entry) => entry.source === 'order');
    assert.match(rescue.title, /^Rescue /);
    assert.equal(rescue.reward.kind, 'ally');
    assert.equal(rescue.reward.characterId, AKUI);
    assert.ok(rescue.destinationId);

    const cured = run(0.99);
    assert.equal(cured.entries[0].outcome, 'cured');
    const free = applyWorldEvents(state, cured.events);
    assert.equal(free.characters[AKUI].conversion, undefined);
    assert.match(cured.entries[0].text, /no longer yours/);
});

test('a cure is possible only when the method has one and a curer is in the story', () => {
    const none = villainWorld({ method: mine({ cure: null }) });
    const noCure = resolveDawn(withOrder(none, AKUI, { kind: 'hunt', targetId: AURELIA }), {
        day: DAY, judgments: { [AKUI]: { odds: 'desperate' } }, methods: [mine({ cure: null })], random: randomFor({ [AKUI]: rolling(100, 0.99) }),
    });
    assert.equal(noCure.entries[0].outcome, 'captured', 'two options only: the last pick is captured');
    const gone = applyWorldEvents(villainWorld(), [{ type: 'SET_STATUS', characterId: JACQUELINE, status: 'dead' }]);
    const noCurer = resolveDawn(withOrder(gone, AKUI, { kind: 'hunt', targetId: AURELIA }), {
        day: DAY, judgments: { [AKUI]: { odds: 'desperate' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(100, 0.99) }),
    });
    assert.equal(noCurer.entries[0].outcome, 'captured');
});

test('a resolved dawn applies as one valid batch', () => {
    const state = withOrder(withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA }), CAROL, { kind: 'intimidate', targetId: JACQUELINE });
    const plan = resolveDawn(state, { day: DAY, judgments: {}, methods: [mine()], season: s1dark, random: () => rolling(1) });
    const next = { ...applyWorldEvents(state, plan.events) };
    next.flags = { ...next.flags, ...plan.flagsPatch };
    assert.equal(validateWorldState(next).ok, true);
    assert.equal(readDawnReports(next).length, 1);
    assert.ok(next.recentEvents.some((event) => event.tags.includes('dawn')));
});

/* ------------------------------------------------------------------ */
/* The Dawn Report                                                      */
/* ------------------------------------------------------------------ */

test('the report text is words only: no digits anywhere', () => {
    let state = withOrder(withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA }), CAROL, { kind: 'scout', targetId: 'downtown' });
    for (const odds of ['likely', 'risky', 'desperate']) {
        for (const roll of [1, 55, 100]) {
            const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds }, [CAROL]: { odds } }, methods: [mine()], season: s1dark, skipped: 2, random: () => rolling(roll, 0.4) });
            assert.doesNotMatch(plan.report.summary, /\d/, `${odds}@${roll}`);
            for (const entry of plan.entries) assert.doesNotMatch(entry.text, /\d/);
            for (const event of plan.events) if (event.type === 'ADD_EVENT') assert.doesNotMatch(event.summary, /\d/);
            const next = { ...state, flags: { ...state.flags, ...plan.flagsPatch } };
            assert.doesNotMatch(dawnNarratorLine(next) ?? '', /\d/);
        }
    }
});

test('the report keeps the newest few and shapes its entries', () => {
    let state = withOrder(villainWorld(), AKUI, { kind: 'guard', targetId: 'central-plaza' });
    for (let day = 0; day < DAWN_REPORT_KEEP + 3; day += 1) {
        const plan = resolveDawn(state, { day: addDays('2037-03-02', day), judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: () => rolling(1) });
        state = { ...state, flags: { ...state.flags, ...plan.flagsPatch } };
    }
    const reports = readDawnReports(state);
    assert.equal(reports.length, DAWN_REPORT_KEEP);
    assert.equal(reports[reports.length - 1].day, addDays('2037-03-02', DAWN_REPORT_KEEP + 2));
    const entry = reports[0].entries[0];
    assert.deepEqual(Object.keys(entry).sort(), ['convertId', 'order', 'outcome', 'targetId', 'text']);
});

test('the narrator hears last night once: shown for the next reply, then gone', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const plan = resolveDawn(state, { day: DAY, judgments: { [AKUI]: { odds: 'likely' } }, methods: [mine()], random: randomFor({ [AKUI]: rolling(1) }) });
    let next = applyWorldEvents(state, plan.events);
    next = { ...next, flags: { ...next.flags, ...plan.flagsPatch } };
    const line = dawnNarratorLine(next);
    assert.match(line, /^Last night your people/);
    const rendered = renderContext(next).text;
    assert.match(rendered, /Last night your people/);
    // Same turn: nothing to mark. A reply later: marked heard.
    assert.equal(markReportsTold(next), null);
    const later = applyWorldEvents(next, [{ type: 'TICK_TIME', turns: 1 }]);
    const told = markReportsTold(later);
    assert.ok(told);
    const heard = { ...later, flags: { ...later.flags, dawnReports: told } };
    assert.equal(dawnNarratorLine(heard), null);
    assert.doesNotMatch(renderContext(heard).text, /Last night your people/);
});

/* ------------------------------------------------------------------ */
/* The dawn flow (store-bound)                                          */
/* ------------------------------------------------------------------ */

function makeStore(state) {
    const store = createWorldStateStore({ metadata: {}, chatId: state.chatId, storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT });
    store.replace(state);
    return store;
}

/** A chat id for which each of the given days is a clean success at "likely" (so the order stays valid). */
function cleanChat(days, convertId) {
    for (let index = 0; index < 5000; index += 1) {
        const chatId = `chat-${index}`;
        if (days.every((day) => outcomeFor(CHANCE_BY_LABEL.likely, 1 + Math.floor(seededRandom(seedFor(chatId, day, convertId))() * 100)) === 'success')) {
            return chatId;
        }
    }
    throw new Error('no clean chat found');
}

function earlier(state, days) {
    return {
        ...state,
        meta: {
            ...state.meta,
            inGameDate: addDays(state.meta.inGameDate, -days),
            storyTurn: Math.max(0, state.meta.storyTurn - days * 5),
        },
    };
}

test('the flow resolves at most three dawns and sums up the rest without rolls', async () => {
    const chatId = cleanChat(['2037-02-24', '2037-02-25', '2037-02-26'], AKUI);
    let state = withOrder(villainWorld({ chatId }), AKUI, { kind: 'guard', targetId: 'central-plaza' });
    const before = earlier(state, 5);
    const store = makeStore(state);
    const judged = [];
    const flow = createDawnFlow({
        store,
        adjudicateOrders: async (request) => {
            judged.push(request.orders.map((order) => order.convertId));
            return { ok: true, judgments: Object.fromEntries(request.orders.map((order) => [order.convertId, { odds: 'likely', reason: 'ok', fallback: false }])) };
        },
    });
    const report = await flow.run({ before });
    assert.equal(report.dawns, 5);
    assert.equal(report.resolved, MAX_DAWNS_RESOLVED);
    assert.equal(report.skipped, 2);
    assert.equal(judged.length, MAX_DAWNS_RESOLVED, 'one batch call per dawn');
    const reports = readDawnReports(store.get());
    assert.equal(reports.length, MAX_DAWNS_RESOLVED);
    const last = reports[reports.length - 1];
    assert.match(last.summary, /Two more nights passed/);
    assert.equal(last.skippedDawns, 2);
    assert.doesNotMatch(last.summary, /\d/);
    assert.equal(store.get().flags.dawnMark.storyTurn, store.get().meta.storyTurn, 'the clock mark is kept');
    assert.equal(validateWorldState(store.get()).ok, true);
});

test('a judgment is remembered: a swipe reproduces the same dawn', async () => {
    const chatId = cleanChat(['2037-03-01'], AKUI);
    const state = withOrder(villainWorld({ chatId }), AKUI, { kind: 'guard', targetId: 'central-plaza' });
    const before = earlier(state, 1);
    let calls = 0;
    const adjudicateOrders = async (request) => {
        calls += 1;
        // The first answer is "likely"; any later answer would be "desperate".
        return { ok: true, judgments: Object.fromEntries(request.orders.map((order) => [order.convertId, { odds: calls === 1 ? 'likely' : 'desperate', fallback: false }])) };
    };
    const store = makeStore(state);
    const flow = createDawnFlow({ store, adjudicateOrders });
    await flow.run({ before });
    const first = readDawnReports(store.get())[0];
    assert.equal(first.entries[0].outcome, 'success');
    // The reply is swiped: the world rolls back and the same flow runs again.
    store.replace(state);
    await flow.run({ before });
    assert.equal(calls, 1, 'the second run used the remembered judgment');
    assert.deepEqual(readDawnReports(store.get())[0], first);
});

test('the agent off or failing means "risky": the flow still resolves', async () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'guard', targetId: 'central-plaza' });
    const before = earlier(state, 1);
    for (const adjudicateOrders of [null, async () => { throw new Error('boom'); }, async () => null]) {
        const store = makeStore(state);
        const flow = createDawnFlow({ store, adjudicateOrders });
        const report = await flow.run({ before });
        assert.equal(report.resolved, 1);
        assert.equal(readDawnReports(store.get()).length, 1);
    }
});

test('an abort leaves the world as it was', async () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'guard', targetId: 'central-plaza' });
    const store = makeStore(state);
    const flow = createDawnFlow({ store, adjudicateOrders: async () => ({ ok: false, reason: 'aborted' }) });
    const report = await flow.run({ before: earlier(state, 1) });
    assert.equal(report.resolved, 0);
    assert.equal(readDawnReports(store.get()).length, 0);
});

test('with no converts the flow does nothing and writes no mark', async () => {
    const state = seeded();
    const store = makeStore(state);
    const report = await createDawnFlow({ store }).run({ before: earlier(state, 3) });
    assert.equal(report.ran, false);
    assert.equal(store.get().flags.dawnMark, undefined);
});

test('the flow queues the conversion offer when the player reaches the captive', async () => {
    const chatId = cleanChat(['2037-03-01'], AKUI);
    const state = withOrder(villainWorld({ chatId }), AKUI, { kind: 'hunt', targetId: AURELIA });
    const store = makeStore(state);
    const flow = createDawnFlow({ store, adjudicateOrders: async (request) => ({ ok: true, judgments: Object.fromEntries(request.orders.map((order) => [order.convertId, { odds: 'likely' }])) }) });
    await flow.run({ before: earlier(state, 1) });
    assert.equal(store.get().characters[AURELIA].status, 'captured');
    assert.equal(readPendingOps(store.get()).filter((entry) => entry.op.kind === 'conversion').length, 1, 'the player is at the place');
});

/* ------------------------------------------------------------------ */
/* Resistance stage leads                                               */
/* ------------------------------------------------------------------ */

test('a lead appears once per new Resistance stage, in a watched district', async () => {
    let state = seeded();
    const baseline = resistanceStageLeads(state, s1dark);
    assert.deepEqual(baseline.events, [], 'the first look only records the stage');
    state = { ...state, flags: { ...state.flags, ...baseline.flagsPatch } };

    state = applyWorldEvents(state, [{ type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: 30 }]);
    const rise = resistanceStageLeads(state, s1dark);
    assert.equal(rise.events.length, 1);
    const lead = rise.flagsPatch.leads.find((entry) => entry.source === 'resistance');
    assert.match(lead.title, /^The Resistance is moving on /);
    assert.ok(['Downtown', 'Fashion Row', 'Harbor'].includes(lead.title.replace('The Resistance is moving on ', '')));
    assert.ok(state.locations[lead.destinationId], 'a known destination');
    assert.ok(['downtown', 'fashion-row', 'harbor'].includes(String(state.locations[lead.destinationId].district).toLowerCase().replace(/ /g, '-')));
    state = { ...state, flags: { ...state.flags, ...rise.flagsPatch } };

    // The same stage again: nothing new.
    assert.deepEqual(resistanceStageLeads(state, s1dark).events, []);
    state = applyWorldEvents(state, [{ type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: 3 }]);
    assert.deepEqual(resistanceStageLeads(state, s1dark).events, [], 'still the same stage');

    // A Guard that pushes the threat back below does not repeat a lead when it rises again.
    state = applyWorldEvents(state, [{ type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: -30 }]);
    state = { ...state, flags: { ...state.flags, ...resistanceStageLeads(state, s1dark).flagsPatch } };
    state = applyWorldEvents(state, [{ type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: 30 }]);
    assert.deepEqual(resistanceStageLeads(state, s1dark).events, [], 'the stage was already reached');

    // The next stage is another lead.
    state = applyWorldEvents(state, [{ type: 'ADVANCE_THREAT', threatId: 's1dark.threat.resistance', amount: 30 }]);
    const next = resistanceStageLeads(state, s1dark);
    assert.equal(next.events.length, 1);
    assert.equal(next.flagsPatch.leads.filter((entry) => entry.source === 'resistance').length, 2);
});

test('a hero season has no Resistance leads', () => {
    const state = seeded();
    assert.deepEqual(resistanceStageLeads(state, { ...s1dark, playerRole: 'hero' }), { events: [], flagsPatch: {} });
    assert.deepEqual(resistanceStageLeads(state, null), { events: [], flagsPatch: {} });
});

/* ------------------------------------------------------------------ */
/* The strategy view and the toast                                      */
/* ------------------------------------------------------------------ */

test('the strategy view lists each convert with the order in words and the target pickers', () => {
    const state = withOrder(villainWorld(), AKUI, { kind: 'hunt', targetId: AURELIA });
    const view = buildStrategyView(state, { methods: [mine()] });
    assert.equal(view.active, true);
    assert.deepEqual(view.converts.map((convert) => convert.id).sort(), [AKUI, CAROL].sort());
    const akui = view.converts.find((convert) => convert.id === AKUI);
    assert.equal(akui.methodName, 'The Hollow Gift');
    assert.equal(akui.order.kind, 'hunt');
    assert.match(akui.order.words, /^Hunting /);
    assert.equal(akui.status, 'ready');
    assert.equal(akui.canOrder, true);
    const targetIds = view.targets.characters.map((character) => character.id);
    assert.ok(targetIds.includes(AURELIA));
    assert.ok(!targetIds.includes(AKUI) && !targetIds.includes(CAROL), 'not the player\'s converts');
    assert.ok(view.targets.locations.length > 0 && view.targets.districts.some((district) => district.id === 'downtown'));
    assert.equal(buildStrategyView(seeded(), { methods: [mine()] }).active, false);
});

test('a convert held by the enemy is shown in words and cannot take an order', () => {
    const state = applyWorldEvents(villainWorld(), [{ type: 'SET_STATUS', characterId: AKUI, status: 'captured' }]);
    const akui = buildStrategyView(state, { methods: [mine()] }).converts.find((convert) => convert.id === AKUI);
    assert.equal(akui.status, 'captured');
    assert.equal(akui.canOrder, false);
    assert.equal(akui.statusWords, 'held by the enemy');
});

test('a dawn Journal event toasts as a dawn notice', () => {
    const state = seeded();
    const after = applyWorldEvents(state, [{ type: 'ADD_EVENT', summary: 'Akui stood watch.', headline: 'At dawn', actors: [], tags: ['dawn', 'order'] }]);
    const toast = diffWorldState(state, after).find((entry) => entry.type === 'dawn');
    assert.ok(toast);
    assert.equal(toast.title, 'At dawn');
    assert.equal(toast.message, 'Akui stood watch.');
});
