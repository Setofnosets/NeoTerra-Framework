import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    encounterOdds,
    oddsLabel,
    outcomeBands,
    outcomeFor,
    pickCost,
    previousCheck,
    recordCheckFlags,
    resolveEncounterCheck,
} from '../src/flows/encounter-check.js';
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

/** A random source that returns the given values in turn. */
function sequence(...values) {
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)];
}

test('odds read the situation: condition, numbers, ground, who noticed whom, disposition', () => {
    const { state, encounter, ids } = withEncounter(seeded(), 3);
    const base = encounterOdds({ state, encounter, approach: 'avoid' });
    assert.ok(base.factors.some((factor) => factor.name === 'outnumbered'));

    const noticed = { ...state, flags: { ...state.flags, encounter: { noticed: { key: encounterKey(encounter) } } } };
    assert.ok(encounterOdds({ state: noticed, encounter, approach: 'avoid' }).chance < base.chance);

    const tired = { ...state, player: { ...state.player, stamina: { current: 5, max: 100 } } };
    assert.ok(encounterOdds({ state: tired, encounter, approach: 'engage' }).chance
        < encounterOdds({ state, encounter, approach: 'engage' }).chance);

    const friendly = { ...state, player: { ...state.player, relationships: ids.map((id) => ({ withCharacterId: id, affinity: 80, tension: 0 })) } };
    const hostile = { ...state, player: { ...state.player, relationships: ids.map((id) => ({ withCharacterId: id, affinity: -80, tension: 60 })) } };
    assert.equal(encounterOdds({ state: friendly, encounter, approach: 'talk' }).label, 'likely');
    assert.equal(encounterOdds({ state: hostile, encounter, approach: 'talk' }).label, 'desperate');

    assert.throws(() => encounterOdds({ state, encounter, approach: 'dance' }));
    assert.deepEqual([oddsLabel(0.9), oddsLabel(0.5), oddsLabel(0.2)], ['likely', 'risky', 'desperate']);
});

test('the roll maps onto success, success at a cost, and failure bands', () => {
    const bands = outcomeBands(0.5);
    assert.ok(Math.abs(bands.success + bands.cost + bands.failure - 1) < 0.02);
    assert.equal(outcomeFor(0.5, 1), 'success');
    assert.equal(outcomeFor(0.5, 40), 'cost');
    assert.equal(outcomeFor(0.5, 100), 'failure');
    assert.equal(outcomeFor(0.9, 50), 'success', 'good odds widen the clean band');
});

test('a clean Avoid hides the encounter and leaves the roll on record', () => {
    const { state, encounter } = withEncounter(seeded());
    const check = resolveEncounterCheck({ state, encounter, approach: 'avoid', random: sequence(0) });
    assert.equal(check.record.roll, 1);
    assert.equal(check.record.outcome, 'success');
    assert.equal(check.record.cost, null);
    assert.equal(check.encounterFlags.avoidedKey, encounterKey(encounter));
    assert.match(check.directive, /Engine check — Avoid: success\./);
    assert.match(check.directive, /never mention dice/);

    const next = applyWorldEvents(state, check.events, {});
    const flagged = { ...next, flags: { ...next.flags, encounter: recordCheckFlags(next, check) } };
    assert.equal(validateWorldState(flagged).ok, true);
    assert.equal(previousCheck(flagged, encounter, 'avoid').roll, 1);
    assert.equal(buildEncounterBarModel({ state: flagged }).visible, false);
});

test('a failed Avoid means they noticed you; the bar locks Avoid and worsens the next try', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const check = resolveEncounterCheck({ state, encounter, approach: 'avoid', random: sequence(0.99, 0.1) });
    assert.equal(check.record.outcome, 'failure');
    assert.ok(check.record.cost, 'a failure still costs something');
    assert.equal(check.encounterFlags.noticed.actorId, ids[0]);

    const next = applyWorldEvents(state, check.events, {});
    const flagged = { ...next, flags: { ...next.flags, encounter: recordCheckFlags(next, check) } };
    assert.equal(validateWorldState(flagged).ok, true);
    const model = buildEncounterBarModel({ state: flagged });
    assert.equal(model.visible, true);
    assert.equal(model.noticedFirst, true);
    const avoid = model.actions.find((action) => action.id === 'avoid');
    assert.equal(avoid.enabled, false);
    assert.equal(avoid.label, 'Avoid · tried');
    assert.match(model.actions.find((action) => action.id === 'talk').label, /^Talk · (likely|risky|desperate)$/);
});

test('costs are real state changes', () => {
    const { state, encounter, ids } = withEncounter(seeded());
    const apply = (approach, values) => {
        const check = resolveEncounterCheck({ state, encounter, approach, random: sequence(...values) });
        return { check, next: applyWorldEvents(state, check.events, {}) };
    };
    // Roll 40 = the cost band at these odds; the second value picks the cost.
    const stamina = apply('engage', [0.45, 0.1]);
    assert.equal(stamina.check.record.cost.kind, 'stamina');
    assert.equal(stamina.next.player.stamina.current, state.player.stamina.current - 15);

    const time = apply('engage', [0.45, 0.95]);
    assert.equal(time.check.record.cost.kind, 'time');
    assert.ok(time.next.meta.turn > state.meta.turn);

    const standing = apply('talk', [0.45, 0.1]);
    assert.equal(standing.check.record.cost.kind, 'standing');
    const record = standing.next.player.relationships.find((entry) => entry.withCharacterId === ids[0]);
    assert.ok(record.tension >= 0);

    const exposure = apply('avoid', [0.45, 0.6]);
    assert.equal(exposure.check.record.cost.kind, 'exposure');
    assert.match(exposure.next.recentEvents.at(-2).summary, /You were seen/);

    const worn = { ...state, player: { ...state.player, stamina: { current: 10, max: 100 } } };
    assert.equal(pickCost({ state: worn, encounter, approach: 'engage', random: () => 0.1 }), 'injury');
});

test('an Engage failure hands them the opening', () => {
    const { state, encounter } = withEncounter(seeded());
    const check = resolveEncounterCheck({ state, encounter, approach: 'engage', random: sequence(0.99, 0.1) });
    assert.equal(check.openingSurprised, true);
    assert.match(check.directive, /get the jump on you/);
});

test('the outcome rides on the action line, so a swipe narrates the same result', () => {
    const { state, encounter } = withEncounter(seeded());
    const check = resolveEncounterCheck({ state, encounter, approach: 'talk', random: sequence(0) });
    const chat = [
        { is_user: false, mes: 'Earlier reply.' },
        { is_user: true, mes: '*[Talk]*', extra: { neoterra: { action: { kind: 'encounter', open: false, directives: [{ kind: 'encounter', text: check.directive }], keys: [] }, check: check.record } } },
    ];
    const first = collectPendingDirectives(chat);
    // A swipe replaces the reply after the action line; the directives are the same.
    chat.push({ is_user: false, mes: 'Swiped reply.' });
    chat.pop();
    assert.deepEqual(collectPendingDirectives(chat), first);
    assert.match(first[0], /Talk: success/);
});

test('a swipe of the reply still gets its action line directives', async () => {
    const { directiveSource } = await import('../src/context/interceptor.js');
    const chat = [
        { is_user: false, mes: 'Earlier reply.' },
        { is_user: true, mes: '*[Avoid]*', extra: { neoterra: { action: { kind: 'encounter', open: false, directives: [{ text: 'Engine check — Avoid: success.' }], keys: [] } } } },
        { is_user: false, mes: 'The reply being swiped.' },
    ];
    assert.deepEqual(collectPendingDirectives(directiveSource(chat, [], 'swipe')), ['Engine check — Avoid: success.']);
    assert.deepEqual(collectPendingDirectives(directiveSource(chat, [], 'regenerate')), ['Engine check — Avoid: success.']);
    assert.deepEqual(collectPendingDirectives(directiveSource(chat, [], 'normal')), [], 'a new turn has nothing pending');
    assert.deepEqual(collectPendingDirectives(directiveSource(chat.slice(0, 2), [], 'normal')), ['Engine check — Avoid: success.']);
});
