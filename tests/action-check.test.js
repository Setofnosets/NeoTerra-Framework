import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CHANCE_BY_LABEL,
    FIGHT_ROUND_CAP,
    outcomeBands,
    outcomeFor,
    previewCheck,
    previousCheck,
    readFight,
    resolveCheck,
} from '../src/flows/action-check.js';
import {
    PUSH_COST,
    fallbackAdjudication,
    normalizeAdjudication,
} from '../src/core/attempt-contract.js';
import { encounterKey } from '../src/flows/encounter.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { validateWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import { buildEncounterBarModel } from '../src/ui/encounter-bar.js';
import { collectPendingDirectives } from '../src/ui/chat-output.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

function seeded() {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'check-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'check-test', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    return store.get();
}

function withEncounter(state, count = 1) {
    const ids = Object.keys(state.characters)
        .filter((id) => state.characters[id].alive !== false && state.characters[id].controlledBy !== 'player')
        .slice(0, count);
    const encounter = { locationId: state.scene.locationId, characterIds: ids, threatNames: [], source: 'scene' };
    return { state: { ...state, scene: { ...state.scene, encounter } }, encounter, ids };
}

/** A fight in the state, as the combat flow would have started it. */
function inFight(state, ids, extra = {}) {
    return {
        ...state,
        meta: { ...state.meta, inCombat: true },
        scene: {
            ...state.scene,
            combat: {
                id: 'combat-test',
                kind: 'skirmish',
                locationId: state.scene.locationId,
                participants: ['player', ...ids],
                sides: { player: 'a', ...Object.fromEntries(ids.map((id) => [id, 'b'])) },
                round: 0,
                maxRounds: FIGHT_ROUND_CAP,
                edges: { player: [], opponents: [] },
                failStreak: 0,
                injuries: [],
                log: [],
                ...extra,
            },
        },
    };
}

/** A random source that returns the given values in turn. */
function sequence(...values) {
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)];
}

/** The random value that makes the d100 land on `roll`. */
const at = (roll) => (roll - 0.5) / 100;

function judged(raw = {}, allowed = {}) {
    return normalizeAdjudication({
        odds: 'risky',
        reason: 'Worth a try.',
        kind: 'other',
        strain: 'body',
        stakes: { success: 'It works.', failure: 'It does not.' },
        ...raw,
    }, allowed);
}

function steps(preview) {
    return Object.fromEntries(preview.factors.map((factor) => [factor.name, factor.steps]));
}

/* ------------------------------------------------------------------ */
/* previewCheck                                                         */
/* ------------------------------------------------------------------ */

test('a plain attempt keeps the Adjudicator label and maps it to a chance', () => {
    const { state, encounter } = withEncounter(seeded());
    for (const [odds, chance] of [['likely', 0.75], ['risky', 0.5], ['desperate', 0.25]]) {
        const preview = previewCheck({ state, encounter, adjudication: judged({ odds, kind: 'talk' }) });
        assert.equal(preview.label, odds);
        assert.equal(preview.baseLabel, odds);
        assert.equal(preview.chance, chance);
        assert.deepEqual(preview.factors, []);
        assert.equal(preview.blocked, null);
    }
    assert.deepEqual({ ...CHANCE_BY_LABEL }, { impossible: 0, desperate: 0.25, risky: 0.5, likely: 0.75 });
});

test('impossible never rolls: the preview is blocked and cannot be pushed', () => {
    const { state, encounter } = withEncounter(seeded());
    const preview = previewCheck({ state, encounter, adjudication: judged({ odds: 'impossible' }), push: true });
    assert.equal(preview.label, 'impossible');
    assert.equal(preview.chance, 0);
    assert.match(preview.blocked, /Rethink/);
    assert.equal(preview.canPush, false);
    assert.equal(preview.pushed, false);
    const result = resolveCheck({ state, encounter, adjudication: judged({ odds: 'impossible' }), random: () => 0 });
    assert.equal(result.blocked, preview.blocked);
    assert.equal(result.record, null);
    assert.deepEqual(result.events, []);
    assert.equal(result.directive, '');
});

test('a fight move outside a fight is blocked', () => {
    const { state, encounter } = withEncounter(seeded());
    const adjudication = { ...judged(), kind: 'finisher' };
    assert.match(previewCheck({ state, encounter, adjudication }).blocked, /no fight/i);
});

test('noticed first costs a step for avoid and escape only', () => {
    const { state, encounter } = withEncounter(seeded());
    const noticed = { ...state, flags: { ...state.flags, encounter: { noticed: { key: encounterKey(encounter) } } } };
    const avoid = previewCheck({ state: noticed, encounter, adjudication: judged({ kind: 'avoid' }) });
    assert.equal(avoid.label, 'desperate');
    assert.equal(steps(avoid)['noticed first'], -1);
    const talk = previewCheck({ state: noticed, encounter, adjudication: judged({ kind: 'talk' }) });
    assert.equal(talk.label, 'risky');

    // Escape inside the fight reads the same noticed flag through the fight's opponents.
    const fight = inFight(noticed, encounter.characterIds, {});
    const key = encounterKey({ locationId: fight.scene.combat.locationId, characterIds: encounter.characterIds, threatNames: [] });
    const flagged = { ...fight, flags: { ...fight.flags, encounter: { noticed: { key } } } };
    const escape = previewCheck({ state: flagged, adjudication: judged({ kind: 'escape' }, { inFight: true }) });
    assert.equal(escape.label, 'desperate');
});

test('two extra opponents outnumber the player; one extra does not', () => {
    const base = seeded();
    const two = withEncounter(base, 2);
    const three = withEncounter(base, 3);
    assert.equal(previewCheck({ state: two.state, encounter: two.encounter, adjudication: judged({ kind: 'talk' }) }).label, 'risky');
    const crowd = previewCheck({ state: three.state, encounter: three.encounter, adjudication: judged({ kind: 'talk' }) });
    assert.equal(crowd.label, 'desperate');
    assert.equal(steps(crowd).outnumbered, -1);
});

test('hostile ground hurts avoid only', () => {
    const { state, encounter } = withEncounter(seeded());
    const hostile = {
        ...state,
        locations: { ...state.locations, [state.scene.locationId]: { ...state.locations[state.scene.locationId], status: 'hostile' } },
    };
    const avoid = previewCheck({ state: hostile, encounter, adjudication: judged({ kind: 'avoid' }) });
    assert.equal(steps(avoid)['hostile ground'], -1);
    assert.equal(previewCheck({ state: hostile, encounter, adjudication: judged({ kind: 'talk' }) }).label, 'risky');
});

test('a serious injury and a spent resource each cost a step, on the strain resource', () => {
    const { state, encounter } = withEncounter(seeded());
    const hurt = { ...state, player: { ...state.player, injuries: ['Cracked ribs (serious)'] } };
    assert.equal(steps(previewCheck({ state: hurt, encounter, adjudication: judged() }))['seriously hurt'], -1);
    const light = { ...state, player: { ...state.player, injuries: ['Cracked ribs'] } };
    assert.equal(previewCheck({ state: light, encounter, adjudication: judged() }).label, 'risky');

    const tired = { ...state, player: { ...state.player, stamina: { current: PUSH_COST - 1, max: 100 } } };
    assert.equal(steps(previewCheck({ state: tired, encounter, adjudication: judged({ strain: 'body' }) })).spent, -1);
    // Willpower is what a mental attempt needs; a tired body does not matter.
    assert.equal(previewCheck({ state: tired, encounter, adjudication: judged({ strain: 'mind' }) }).label, 'risky');
    const drained = { ...state, player: { ...state.player, willpower: { current: 0, max: 100 } } };
    assert.equal(steps(previewCheck({ state: drained, encounter, adjudication: judged({ strain: 'mind' }) })).spent, -1);

    const both = { ...hurt, player: { ...hurt.player, stamina: { current: 5, max: 100 } } };
    const double = previewCheck({ state: both, encounter, adjudication: judged() });
    assert.equal(double.label, 'desperate', 'the ladder clamps at desperate');
});

test('edges help once however many are used; a known weakness helps only when discovered', () => {
    const { state, ids } = withEncounter(seeded());
    const fight = inFight(state, ids, {
        edges: { player: [{ id: 'p1-1', text: 'off balance' }, { id: 'p2-1', text: 'blinded' }], opponents: [] },
    });
    const allowed = { inFight: true, edges: fight.scene.combat.edges.player };
    const one = previewCheck({ state: fight, adjudication: judged({ kind: 'finisher', edgesUsed: ['p1-1'] }, allowed) });
    assert.equal(one.label, 'likely');
    assert.equal(steps(one)['an edge'], 1);
    const two = previewCheck({ state: fight, adjudication: judged({ kind: 'finisher', odds: 'desperate', edgesUsed: ['p1-1', 'p2-1'] }, allowed) });
    assert.equal(two.label, 'risky', 'capped at one step');
    // An edge the player does not hold gives nothing even if a caller forces it.
    const forged = { ...judged({ kind: 'finisher' }, { inFight: true }), edgesUsed: ['p9-9'] };
    assert.equal(previewCheck({ state: fight, adjudication: forged }).label, 'risky');

    const target = ids[0];
    const weakness = { id: 'dislikes-light', name: 'Dislikes light', description: 'x', hint: 'y' };
    const withWeakness = { ...state, characters: { ...state.characters, [target]: { ...state.characters[target], weaknesses: [weakness] } } };
    const adjudication = judged({ weaknessId: 'dislikes-light' }, { weaknesses: { [target]: [weakness] } });
    assert.equal(adjudication.weaknessOf, target);
    assert.equal(previewCheck({ state: withWeakness, adjudication }).label, 'risky', 'undiscovered: no help');
    const known = { ...withWeakness, flags: { ...withWeakness.flags, intel: { weaknesses: { [target]: ['dislikes-light'] } } } };
    const helped = previewCheck({ state: known, adjudication });
    assert.equal(helped.label, 'likely');
    assert.equal(steps(helped)['a known weakness'], 1);
});

test('a push is one step better, costs a resource, and is refused below the cost', () => {
    const { state, encounter } = withEncounter(seeded());
    const plain = previewCheck({ state, encounter, adjudication: judged({ odds: 'desperate' }) });
    assert.equal(plain.canPush, true);
    assert.deepEqual(plain.push, { resource: 'stamina', amount: PUSH_COST });
    assert.equal(plain.pushed, false);
    const pushed = previewCheck({ state, encounter, adjudication: judged({ odds: 'desperate' }), push: true });
    assert.equal(pushed.label, 'risky');
    assert.equal(pushed.pushed, true);
    assert.equal(steps(pushed).pushing, 1);

    const mind = previewCheck({ state, encounter, adjudication: judged({ strain: 'mind' }) });
    assert.equal(mind.push.resource, 'willpower');

    const low = { ...state, player: { ...state.player, stamina: { current: PUSH_COST - 1, max: 100 } } };
    const blocked = previewCheck({ state: low, encounter, adjudication: judged({ odds: 'likely' }), push: true });
    // spent (-1) leaves risky; the push is refused because the resource is below the cost.
    assert.equal(blocked.canPush, false);
    assert.match(blocked.pushBlocked, /stamina/);
    assert.equal(blocked.pushed, false);
    assert.equal(blocked.label, 'risky');
    const exact = { ...state, player: { ...state.player, stamina: { current: PUSH_COST, max: 100 } } };
    assert.equal(previewCheck({ state: exact, encounter, adjudication: judged() }).canPush, true);
});

test('pushing a power spends that power\'s resource; corruption powers add corruption', () => {
    const { state, encounter } = withEncounter(seeded());
    const powers = [
        { name: 'Calm Voice', description: 'Soothes.', type: 'utility', cost: 'willpower' },
        { name: 'Dark Surge', description: 'Borrowed strength.', type: 'combat', cost: 'corruption' },
        { name: 'Plain Strength', description: 'Strong.', type: 'combat', cost: 'none' },
    ];
    const custom = { ...state, player: { ...state.player, powers } };
    const allowed = { powers };
    const will = previewCheck({ state: custom, encounter, adjudication: judged({ powersUsed: ['Calm Voice'] }, allowed) });
    assert.deepEqual(will.push, { resource: 'willpower', amount: PUSH_COST });
    const dark = previewCheck({ state: custom, encounter, adjudication: judged({ powersUsed: ['Dark Surge'] }, allowed) });
    assert.deepEqual(dark.push, { resource: 'corruption', amount: 10 });
    // A power with no cost falls back to the strain resource.
    const none = previewCheck({ state: custom, encounter, adjudication: judged({ powersUsed: ['Plain Strength'], strain: 'mind' }, allowed) });
    assert.deepEqual(none.push, { resource: 'willpower', amount: PUSH_COST });

    const pushed = resolveCheck({
        state: custom, encounter, push: true, random: sequence(at(1)),
        attempt: { text: 'Lean on the dark', source: 'free', approach: null },
        adjudication: judged({ powersUsed: ['Dark Surge'], odds: 'desperate' }, allowed),
    });
    // Corruption arrives through the roll-over event, not a raw progress set.
    const corruption = pushed.events.find((event) => event.type === 'ADD_PLAYER_CORRUPTION');
    assert.equal(corruption.amount, 10);
    assert.equal(pushed.events.some((event) => event.path === 'corruption.progress'), false);
    assert.equal(pushed.events.some((event) => event.path === 'stamina.current'), false);
    assert.deepEqual(pushed.record.push, { resource: 'corruption', amount: 10 });

    // A push that would reach the last stage is refused.
    const gone = { ...custom, player: { ...custom.player, corruption: { ...custom.player.corruption, stage: 2, progress: 95 } } };
    const refused = previewCheck({ state: gone, encounter, adjudication: judged({ powersUsed: ['Dark Surge'] }, allowed), push: true });
    assert.equal(refused.canPush, false);
    assert.equal(refused.pushed, false);
});

test('a push cannot improve the best odds', () => {
    const { state, encounter } = withEncounter(seeded());
    const preview = previewCheck({ state, encounter, adjudication: judged({ odds: 'likely' }), push: true });
    assert.equal(preview.canPush, false);
    assert.equal(preview.label, 'likely');
});

/* ------------------------------------------------------------------ */
/* Bands                                                                */
/* ------------------------------------------------------------------ */

test('the roll maps onto success, success at a cost, and failure bands', () => {
    const bands = outcomeBands(0.5);
    assert.ok(Math.abs(bands.success + bands.cost + bands.failure - 1) < 0.02);
    assert.equal(outcomeFor(0.5, 1), 'success');
    assert.equal(outcomeFor(0.5, 40), 'cost');
    assert.equal(outcomeFor(0.5, 100), 'failure');
    assert.equal(outcomeFor(0.75, 48), 'success', 'good odds widen the clean band');
    assert.equal(outcomeFor(0.5, 48), 'cost');
    assert.equal(outcomeFor(0.25, 20), 'cost', 'poor odds shrink it');
    assert.equal(outcomeFor(0.25, 70), 'failure');
});

/* ------------------------------------------------------------------ */
/* resolveCheck outside a fight                                         */
/* ------------------------------------------------------------------ */

test('a clean Avoid hides the encounter and leaves the roll on record', () => {
    const { state, encounter } = withEncounter(seeded());
    const attempt = { text: 'avoid', source: 'chip', approach: 'avoid' };
    const check = resolveCheck({
        state, encounter, attempt, adjudication: fallbackAdjudication(attempt), random: sequence(0),
    });
    assert.equal(check.record.roll, 1);
    assert.equal(check.record.outcome, 'success');
    assert.equal(check.record.cost, null);
    assert.equal(check.record.kind, 'avoid');
    assert.equal(check.flagsPatch.encounter.avoidedKey, encounterKey(encounter));
    assert.match(check.directive, /Outcome: success\./);
    assert.match(check.directive, /Narrate exactly this outcome\. Do not soften, reverse, or re-roll it, and never mention dice, odds or numbers\.$/);

    let next = applyWorldEvents(state, check.events, {});
    next = { ...next, flags: { ...next.flags, ...check.flagsPatch } };
    assert.equal(validateWorldState(next).ok, true);
    assert.equal(previousCheck(next, encounter, 'avoid').roll, 1);
    assert.equal(buildEncounterBarModel({ state: next }).visible, false);
});

test('a failed Avoid means they noticed you; the bar locks Avoid', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const attempt = { text: 'avoid', source: 'chip', approach: 'avoid' };
    const check = resolveCheck({
        state, encounter, attempt, adjudication: fallbackAdjudication(attempt), random: sequence(0.99, 0.1),
    });
    assert.equal(check.record.outcome, 'failure');
    assert.ok(check.record.cost, 'a failure still costs something');
    assert.equal(check.flagsPatch.encounter.noticed.actorId, ids[0]);

    let next = applyWorldEvents(state, check.events, {});
    next = { ...next, flags: { ...next.flags, ...check.flagsPatch } };
    assert.equal(validateWorldState(next).ok, true);
    const model = buildEncounterBarModel({ state: next });
    assert.equal(model.visible, true);
    assert.equal(model.noticedFirst, true);
    const avoid = model.actions.find((action) => action.id === 'avoid');
    assert.equal(avoid.enabled, false);
    assert.equal(avoid.label, 'Avoid · tried');
    assert.match(model.actions.find((action) => action.id === 'talk').label, /^Talk · (likely|risky|desperate)$/);
});

test('talk defuses on success and stirs them up on failure', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const attempt = { text: 'Reason with the guards', source: 'free', approach: null };
    const adjudication = judged({ kind: 'talk', strain: 'mind' });
    const won = resolveCheck({ state, encounter, attempt, adjudication, random: sequence(at(1)) });
    assert.equal(won.flagsPatch.encounter.avoidedKey, encounterKey(encounter));
    const shift = won.events.find((event) => event.type === 'PLAYER_RELATIONSHIP_DELTA');
    assert.equal(shift.withCharacterId, ids[0]);
    assert.ok(shift.affinityDelta > 0);

    const lost = resolveCheck({ state, encounter, attempt, adjudication, random: sequence(at(99), 0.1) });
    assert.equal(lost.flagsPatch.encounter.avoidedKey, undefined);
    assert.equal(lost.record.outcome, 'failure');
    assert.ok(lost.events.some((event) => event.tension === undefined && event.tensionDelta === 10));
    // Talk is a mind attempt: the drain comes off willpower.
    assert.equal(lost.events.find((event) => event.path === 'willpower.current').value, state.player.willpower.current - 15);
});

test('costs are real state changes', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const run = (kind, values, raw = {}) => {
        const check = resolveCheck({
            state, encounter,
            attempt: { text: `try to ${kind}`, source: 'free', approach: null },
            adjudication: judged({ kind, ...raw }),
            random: sequence(...values),
        });
        let next = applyWorldEvents(state, check.events, {});
        next = { ...next, flags: { ...next.flags, ...check.flagsPatch } };
        return { check, next };
    };
    // Roll 40 = the cost band at these odds; the second value picks the consequence.
    const time = run('avoid', [at(40), 0.1]);
    assert.equal(time.check.record.cost.kind, 'time');
    assert.ok(time.next.meta.turn > state.meta.turn);
    assert.equal(time.next.player.stamina.current, state.player.stamina.current - 10, 'a cost drains the strain resource');

    const exposure = run('avoid', [at(40), 0.5]);
    assert.equal(exposure.check.record.cost.kind, 'exposure');
    assert.match(exposure.next.recentEvents.at(-2).summary, /You were seen/);

    const injury = run('avoid', [at(40), 0.9]);
    assert.equal(injury.check.record.cost.kind, 'injury');
    assert.deepEqual(injury.next.player.injuries, ['Twisted ankle']);

    const standing = run('talk', [at(40), 0.1], { strain: 'mind' });
    assert.equal(standing.check.record.cost.kind, 'standing');
    assert.ok(standing.check.events.some((event) => event.withCharacterId === ids[0] && event.affinityDelta === -10));

    const failed = run('other', [at(99), 0.1]);
    assert.equal(failed.next.player.stamina.current, state.player.stamina.current - 15, 'a failure drains more than a cost');
});

test('damaged gear: only the used item, only once it is in the pack', () => {
    const { state, encounter } = withEncounter(seeded());
    const inventory = [
        { name: 'Grappling hook', description: 'A hook.', enables: 'climb walls', status: 'ok', gainedTurn: 1 },
        { name: 'Torch', description: 'A torch.', enables: 'light', status: 'ok', gainedTurn: 2 },
    ];
    const geared = { ...state, flags: { ...state.flags, inventory } };
    const adjudication = judged({ kind: 'avoid', itemUsed: 'Grappling hook' }, { items: inventory });
    // Avoid weights: time .35, exposure .4, injury .25, gear .35 (of 1.35); 0.99 lands on gear.
    const check = resolveCheck({
        state: geared, encounter,
        attempt: { text: 'Swing over the wall', source: 'free', approach: null },
        adjudication, random: sequence(at(40), 0.99),
    });
    assert.equal(check.record.cost.kind, 'gear');
    assert.match(check.directive, /Grappling hook is damaged/);
    assert.deepEqual(check.flagsPatch.inventory.map((item) => item.status), ['damaged', 'ok']);
    assert.equal(check.record.item, 'Grappling hook');

    // No item used: gear is never picked.
    const bare = resolveCheck({
        state: geared, encounter,
        attempt: { text: 'Slip away', source: 'free', approach: null },
        adjudication: judged({ kind: 'avoid' }), random: sequence(at(40), 0.99),
    });
    assert.notEqual(bare.record.cost.kind, 'gear');
    assert.equal(bare.flagsPatch.inventory, undefined);
});

test('a push spends the resource on top of any drain', () => {
    const { state, encounter } = withEncounter(seeded());
    const check = resolveCheck({
        state, encounter, push: true, random: sequence(at(99), 0.1),
        attempt: { text: 'Smash through', source: 'free', approach: null },
        adjudication: judged({ odds: 'desperate', kind: 'other' }),
    });
    assert.equal(check.record.push.resource, 'stamina');
    assert.equal(check.events.filter((event) => event.path === 'stamina.current').length, 1);
    assert.equal(check.events.find((event) => event.path === 'stamina.current').value, state.player.stamina.current - 20 - 15);
    assert.match(check.directive, /pushed past their usual limits/);
    assert.equal(check.record.label, 'risky');
});

test('an Engage opens the fight: success gives the player the edge, failure the opposition', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const attempt = { text: 'engage', source: 'chip', approach: 'engage' };
    const adjudication = fallbackAdjudication(attempt);
    const win = resolveCheck({ state, encounter, attempt, adjudication, random: sequence(at(1)) });
    assert.equal(win.fight.started, true);
    assert.equal(win.fight.opening.side, 'player');
    assert.deepEqual(win.fight.start.participants, ['player', ...ids]);
    assert.equal(win.fight.start.sides.player, 'a');
    assert.equal(win.fight.start.sides[ids[0]], 'b');
    assert.equal(win.fight.start.openingEdge.side, 'player');

    const lose = resolveCheck({ state, encounter, attempt, adjudication, random: sequence(at(99), 0.1) });
    assert.equal(lose.fight.opening.side, 'opponents');
    assert.match(lose.directive, /get the jump on you|upper hand/);
    assert.match(lose.directive, /They now have the upper hand/);

    // A threat-only encounter has nobody to fight: no fight opens.
    const threat = { locationId: state.scene.locationId, characterIds: [], threatNames: ['Smoke'], source: 'scene' };
    const none = resolveCheck({ state, encounter: threat, attempt, adjudication, random: sequence(at(1)) });
    assert.equal(none.fight.started, false);
});

test('an Engage that drains the last stamina opens the fight and loses it at once', async () => {
    const { createCombatFlow } = await import('../src/combat/combat-state.js');
    const base = withEncounter(seeded());
    const state = { ...base.state, player: { ...base.state.player, stamina: { ...base.state.player.stamina, current: 4 } } };
    const attempt = { text: 'engage', source: 'chip', approach: 'engage' };
    const check = resolveCheck({
        state, encounter: base.encounter, attempt, adjudication: fallbackAdjudication(attempt), random: sequence(at(99), 0.1),
    });
    assert.equal(check.fight.started, true);
    assert.equal(check.fight.ended, true);
    assert.equal(check.fight.endReason, 'knocked-out');
    assert.equal(check.fight.result, 'defeat');
    assert.deepEqual(check.record.fight, { round: 0, endReason: 'knocked-out' });
    assert.match(check.directive, /knocked out and has lost the fight/);

    let current = state;
    const store = { get: () => current, replace: (next) => { current = next; return next; } };
    const applied = createCombatFlow({ store }).applyAttempt({ checkResult: check });
    assert.equal(applied.ok, true, applied.message);
    assert.equal(applied.started, true);
    assert.equal(applied.ended, true);
    assert.equal(current.scene.combat ?? null, null);
    assert.equal(current.player.stamina.current, 0);
});

test('a standing cost names one person in the singular', () => {
    const { state, encounter } = withEncounter(seeded(), 1);
    const attempt = { text: 'engage', source: 'chip', approach: 'engage' };
    for (let draw = 0; draw < 1; draw += 0.05) {
        const check = resolveCheck({ state, encounter, attempt, adjudication: fallbackAdjudication(attempt), random: sequence(at(60), draw) });
        if (check.record.cost?.kind === 'standing') {
            assert.match(check.record.cost.text, / thinks less of you$/);
            return;
        }
    }
    assert.fail('no standing cost was drawn');
});

/* ------------------------------------------------------------------ */
/* The directive                                                        */
/* ------------------------------------------------------------------ */

test('the directive is words only: no digits, no dice, no odds', () => {
    const { state, encounter, ids } = withEncounter(seeded(), 3);
    const attempt = { text: 'Bring the shelf down on them', source: 'free', approach: null };
    const adjudications = [
        judged({ kind: 'engage', odds: 'desperate', stakes: { success: 'The shelf falls between you.', failure: 'They are on you.' } }),
        judged({ kind: 'avoid' }),
        judged({ kind: 'talk', strain: 'mind' }),
    ];
    const seen = [];
    for (const adjudication of adjudications) {
        for (const roll of [1, 40, 99]) {
            for (const push of [false, true]) {
                const check = resolveCheck({
                    state, encounter, attempt, adjudication, push,
                    random: sequence(at(roll), 0.1),
                });
                assert.doesNotMatch(check.directive, /\d/, check.directive);
                assert.doesNotMatch(check.directive, /\bd100\b|\bd20\b|\brolled\b|percent|%/i);
                assert.match(check.directive, /Bring the shelf down on them/);
                assert.match(check.directive, /never mention dice, odds or numbers\.$/);
                seen.push(check.record.outcome);
            }
        }
    }
    assert.deepEqual([...new Set(seen)].sort(), ['cost', 'failure', 'success']);
    assert.ok(ids.length === 3);
});

test('the outcome rides on the action line, so a swipe narrates the same result', () => {
    const { state, encounter } = withEncounter(seeded());
    const attempt = { text: 'talk', source: 'chip', approach: 'talk' };
    const check = resolveCheck({ state, encounter, attempt, adjudication: fallbackAdjudication(attempt), random: sequence(0) });
    const chat = [
        { is_user: false, mes: 'Earlier reply.' },
        { is_user: true, mes: '*[Talk]*', extra: { neoterra: { action: { kind: 'encounter', open: false, directives: [{ kind: 'encounter', text: check.directive }], keys: [] }, check: check.record } } },
    ];
    const first = collectPendingDirectives(chat);
    chat.push({ is_user: false, mes: 'Swiped reply.' });
    chat.pop();
    assert.deepEqual(collectPendingDirectives(chat), first);
    assert.match(first[0], /Outcome: success/);
    assert.match(first[0], /talk .* down/);
});

test('readFight defaults the new fields of an older fight', () => {
    const state = seeded();
    const old = { ...state, scene: { ...state.scene, combat: { id: 'c', participants: ['player', 'x'], round: 2 } } };
    const fight = readFight(old);
    assert.equal(fight.active, true);
    assert.deepEqual(fight.edges, { player: [], opponents: [] });
    assert.equal(fight.failStreak, 0);
    assert.deepEqual(fight.injuries, []);
    assert.equal(readFight(state).active, false);
});
