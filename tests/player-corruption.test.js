import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ascensionVictoryLead,
    ascensionView,
    conversionOfferForCapture,
    converterForDefeat,
    corruptionPushBlock,
    corruptionView,
    defeatCorruptionPlan,
    defeatMarkLine,
    pushCorruptionEvents,
} from '../src/flows/player-corruption.js';
import { createCombatFlow } from '../src/combat/combat-state.js';
import { FIGHT_ROUND_CAP, previewCheck, resolveCheck } from '../src/flows/action-check.js';
import { DEFEAT_CORRUPTION } from '../src/core/phase5-contract.js';
import { normalizeAdjudication } from '../src/core/attempt-contract.js';
import { applyWorldEvent, applyWorldEvents } from '../src/state/reducer.js';
import { validateWorldState } from '../src/state/world-state.js';
import { backfillPlayerCorruptionSource, migrateWorldState } from '../src/state/migrations.js';
import { normalizeMethods } from '../src/data/methods.js';
import { normalizeStateTrackerResult } from '../src/agents/state-tracker.js';
import { describeCorruption } from '../src/context/descriptors.js';
import { renderContext } from '../src/context/renderer.js';
import { buildPlayerSheet, renderPlayerPanelMarkup } from '../src/ui/player-panel.js';
import { buildHudView, renderHudMarkup } from '../src/ui/hud.js';
import { buildPushView } from '../src/ui/attempt-card.js';
import { createWorldStateStore } from '../src/state/store.js';
import {
    buildBadEndEpiloguePrompt,
    createBadEndDetector,
    evaluateBadEndCandidates,
} from '../src/agents/bad-end.js';
import { createBadEndFlow, listContinuationOptionsFor } from '../src/flows/bad-end.js';
import { buildBadEndView, renderBadEndMarkup } from '../src/ui/bad-end.js';
import { cloneDefaults } from '../src/core/defaults.js';
import { resourceLabels } from '../src/ui/resource-labels.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = 1700000000000;
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const seasons = { s1: readJson('data/seasons/s1.json'), s1dark: readJson('data/seasons/s1dark.json') };
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const CLAIRE = 's1.claire.atropos';
const AURELIA = 's1.aurelia.longshot';
const VAIVA = 's1.vaiva.colorgarde';
const AKUI = 's1dark.akui.koden.cyber.sakura';

/** A fixture method: the shipped data does not exist on this branch. */
function method(overrides = {}) {
    return {
        id: 'beast-program',
        name: 'Beast Conversion Program',
        ownerId: CLAIRE,
        helperIds: [],
        factionId: 'clarity',
        how: 'A serum and a leash.',
        requirements: 'The victim is held.',
        becomes: { formKind: 'corrupted', text: 'a leashed beast of the program' },
        cure: null,
        stageWords: ['marked', 'tamed', 'kept'],
        ...overrides,
    };
}

function makeStore({ seasonId = 's1', player = { identity: 'custom', displayName: 'Alex' }, methods = [method()] } = {}) {
    const store = createWorldStateStore({
        metadata: {}, chatId: `pc-${seasonId}`, storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season: seasons[seasonId], registry, factions, locations, formGroups, formRules,
        chatId: `pc-${seasonId}`, player, now: NOW,
    });
    if (methods.length > 0) {
        store.replace({ ...store.get(), flags: { ...store.get().flags, methods } });
    }
    return store;
}

function mutate(store, mutator) {
    const next = structuredClone(store.get());
    mutator(next);
    store.replace(next);
    return next;
}

const sequence = (...values) => { let i = 0; return () => values[Math.min(i++, values.length - 1)]; };
const at = (roll) => (roll - 0.5) / 100;

/* ------------------------------------------------------------------ */
/* Rollover and source                                                  */
/* ------------------------------------------------------------------ */

test('ADD_PLAYER_CORRUPTION rolls 100 progress into a stage, caps at stage 3 and keeps the first source', () => {
    let state = makeStore().get();
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 60, methodId: 'beast-program' });
    assert.deepEqual(state.player.corruption, { stage: 0, progress: 60, source: 'beast-program' });
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 60, methodId: 'other-method' });
    assert.deepEqual(state.player.corruption, { stage: 1, progress: 20, source: 'beast-program' });
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 150 });
    assert.deepEqual(state.player.corruption, { stage: 2, progress: 70, source: 'beast-program' });
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 150 });
    assert.equal(state.player.corruption.stage, 3);
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 500 });
    assert.deepEqual(state.player.corruption, { stage: 3, progress: 100, source: 'beast-program' });
    assert.equal(validateWorldState(state).ok, true);
});

test('a push without a method leaves the source empty; a later method becomes the source', () => {
    let state = makeStore().get();
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 10 });
    assert.equal(state.player.corruption.source, null);
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 50, methodId: 'beast-program' });
    assert.equal(state.player.corruption.source, 'beast-program');
});

test('ADD_PLAYER_CORRUPTION validates its amount and method id and mirrors onto a canon card', () => {
    const state = makeStore().get();
    assert.throws(() => applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 'lots' }), /numeric amount/);
    assert.throws(() => applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 5, methodId: 7 }), /method id/);
    assert.throws(() => applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 5, methodId: '  ' }), /method id/);

    const canon = makeStore({ player: { identity: 'canon', characterId: AURELIA } }).get();
    const next = applyWorldEvent(canon, { type: 'ADD_PLAYER_CORRUPTION', amount: 150, methodId: 'beast-program' });
    assert.deepEqual(next.characters[AURELIA].corruption, { stage: 1, progress: 50, source: 'beast-program' });
    assert.deepEqual(next.player.corruption, next.characters[AURELIA].corruption);
});

test('manual edits keep SET_PLAYER_STAT: no roll-over, and the source can be set or cleared', () => {
    let state = makeStore().get();
    state = applyWorldEvent(state, { type: 'SET_PLAYER_STAT', path: 'corruption.progress', value: 100 });
    assert.deepEqual(state.player.corruption, { stage: 0, progress: 100, source: null });
    state = applyWorldEvent(state, { type: 'SET_PLAYER_STAT', path: 'corruption.source', value: 'beast-program' });
    assert.equal(state.player.corruption.source, 'beast-program');
    assert.equal(validateWorldState(state).ok, true);
    state = applyWorldEvent(state, { type: 'SET_PLAYER_STAT', path: 'corruption.source', value: null });
    assert.equal(state.player.corruption.source, null);
    assert.throws(() => applyWorldEvent(state, { type: 'SET_PLAYER_STAT', path: 'corruption.source', value: 12 }), /method id or null/);

    const broken = structuredClone(state);
    broken.player.corruption.source = 12;
    assert.equal(validateWorldState(broken).ok, false);
});

test('the tracker reports corruption increases through the roll-over; decreases stay plain sets', () => {
    const state = makeStore().get();
    const base = { ...state, player: { ...state.player, corruption: { stage: 0, progress: 80, source: null } } };
    const risen = normalizeStateTrackerResult({
        result: { changes: [{ path: 'corruption.progress', value: 100, reason: 'a close brush' }] },
        state: base,
    });
    assert.deepEqual(risen.events, [{ type: 'ADD_PLAYER_CORRUPTION', amount: 20, methodId: null }]);
    const applied = applyWorldEvents(base, risen.events);
    assert.deepEqual(applied.player.corruption, { stage: 1, progress: 0, source: null });

    const both = normalizeStateTrackerResult({
        result: { changes: [
            { path: 'corruption.stage', value: 2, reason: 'deep' },
            { path: 'corruption.progress', value: 30, reason: 'deep' },
        ] },
        state: base,
    });
    const after = applyWorldEvents(base, both.events);
    assert.deepEqual(after.player.corruption, { stage: 2, progress: 30, source: null });

    const fell = normalizeStateTrackerResult({
        result: { changes: [{ path: 'corruption.progress', value: 10, reason: 'rest' }] },
        state: base,
    });
    assert.deepEqual(fell.events, [{ type: 'SET_PLAYER_STAT', path: 'corruption.progress', value: 10 }]);
});

/* ------------------------------------------------------------------ */
/* Defeat by a converter's side                                         */
/* ------------------------------------------------------------------ */

test('converterForDefeat finds the method whose owner, helper, convert or faction is on the other side', () => {
    const state = makeStore().get();
    const combat = { participants: ['player', CLAIRE], sides: { player: 'a', [CLAIRE]: 'b' } };
    assert.equal(converterForDefeat(state, combat, [method()]).id, 'beast-program');
    // A helper counts.
    const helped = method({ ownerId: 's1dark.carol.bleeding-heart', helperIds: [CLAIRE] });
    assert.equal(converterForDefeat(state, combat, [helped]).id, 'beast-program');
    // Someone the method already converted counts.
    const withConvert = structuredClone(state);
    withConvert.characters[CLAIRE].conversion = { methodId: 'beast-program', ownerId: 'someone-else', turn: 0 };
    assert.equal(converterForDefeat(withConvert, combat, [method({ ownerId: 'someone-else' })]).id, 'beast-program');
    // Sworn to the faction counts.
    const sworn = structuredClone(state);
    sworn.characters[CLAIRE].allegiance = 'clarity';
    assert.equal(converterForDefeat(sworn, combat, [method({ ownerId: 'nobody-here' })]).id, 'beast-program');
    // The first method in order wins.
    const second = method({ id: 'second', name: 'Second Method' });
    assert.equal(converterForDefeat(state, combat, [second, method()]).id, 'second');
});

test('converterForDefeat ignores allies, the player\'s own methods and a world with no methods', () => {
    const state = makeStore().get();
    const sameSide = { participants: ['player', CLAIRE], sides: { player: 'a', [CLAIRE]: 'a' } };
    assert.equal(converterForDefeat(state, sameSide, [method()]), null);
    const combat = { participants: ['player', AURELIA], sides: { player: 'a', [AURELIA]: 'b' } };
    assert.equal(converterForDefeat(state, combat, [method()]), null);
    assert.equal(converterForDefeat(state, { participants: ['player', CLAIRE] }, [method({ ownerId: 'player' })]), null);
    assert.equal(converterForDefeat(state, combat, []), null);
    // No methods anywhere: the default lookup is empty and nothing throws.
    const bare = makeStore({ methods: [] }).get();
    assert.equal(converterForDefeat(bare, { participants: ['player', CLAIRE] }), null);
    assert.equal(defeatCorruptionPlan({ state: bare, opponentIds: [CLAIRE] }), null);
});

test('defeatCorruptionPlan adds the defeat amount toward the first converter, in words for the narrator', () => {
    const state = makeStore().get();
    const plan = defeatCorruptionPlan({ state, opponentIds: [CLAIRE], methods: [method()] });
    assert.deepEqual(plan.events, [{ type: 'ADD_PLAYER_CORRUPTION', amount: DEFEAT_CORRUPTION, methodId: 'beast-program' }]);
    assert.equal(plan.words, defeatMarkLine(method()));
    assert.match(plan.words, /Beast Conversion Program/);
    assert.doesNotMatch(plan.words, /\d/);
});

function loseCheck(state, ids, extra = {}) {
    const fighting = {
        ...state,
        meta: { ...state.meta, inCombat: true },
        scene: {
            ...state.scene,
            combat: {
                id: 'combat-test', kind: 'skirmish', locationId: state.scene.locationId,
                participants: ['player', ...ids],
                sides: { player: 'a', ...Object.fromEntries(ids.map((id) => [id, 'b'])) },
                round: 0, maxRounds: FIGHT_ROUND_CAP, edges: { player: [], opponents: [] },
                failStreak: 0, injuries: [], log: [], ...extra,
            },
        },
        player: { ...state.player, stamina: { current: 1, max: 100 } },
    };
    const adjudication = normalizeAdjudication({
        odds: 'risky', reason: 'Worth a try.', kind: 'setup', strain: 'body',
        stakes: { success: 'It lands.', failure: 'They press in.' },
    }, { inFight: true, edges: [] });
    return {
        fighting,
        check: resolveCheck({
            state: fighting,
            attempt: { text: 'Hold the line', source: 'message', approach: null },
            adjudication,
            random: sequence(at(99), 0.1),
        }),
    };
}

test('losing a fight to a converter\'s side adds the defeat corruption and says so in words', () => {
    const state = makeStore().get();
    const { check } = loseCheck(state, [CLAIRE]);
    assert.equal(check.fight.result, 'defeat');
    const add = check.events.find((event) => event.type === 'ADD_PLAYER_CORRUPTION');
    assert.deepEqual(add, { type: 'ADD_PLAYER_CORRUPTION', amount: 50, methodId: 'beast-program' });
    assert.match(check.directive, /Beast Conversion Program's mark/);
    assert.doesNotMatch(check.directive, /\d/);
    const after = applyWorldEvents(state, [add]);
    assert.deepEqual(after.player.corruption, { stage: 0, progress: 50, source: 'beast-program' });
});

test('a lost fight against someone with no method, a won fight and a pass with no methods add nothing', () => {
    const state = makeStore().get();
    const { check } = loseCheck(state, [AURELIA]);
    assert.equal(check.fight.result, 'defeat');
    assert.equal(check.events.some((event) => event.type === 'ADD_PLAYER_CORRUPTION'), false);
    assert.doesNotMatch(check.directive, /mark on them/);

    const bare = makeStore({ methods: [] }).get();
    assert.equal(loseCheck(bare, [CLAIRE]).check.events.some((event) => event.type === 'ADD_PLAYER_CORRUPTION'), false);

    // An explicit methods list overrides the chat's.
    const via = loseCheck(bare, [CLAIRE]);
    const again = resolveCheck({
        state: via.fighting, methods: [method()],
        attempt: { text: 'Hold the line', source: 'message', approach: null },
        adjudication: normalizeAdjudication({ odds: 'risky', reason: 'Try.', kind: 'setup', strain: 'body', stakes: { success: 'a', failure: 'b' } }, { inFight: true, edges: [] }),
        random: sequence(at(99), 0.1),
    });
    assert.equal(again.events.some((event) => event.type === 'ADD_PLAYER_CORRUPTION'), true);
});

test('surrender to a converter adds the defeat corruption and a canon capture offers a conversion', () => {
    const store = makeStore({ player: { identity: 'canon', characterId: AURELIA } });
    const flow = createCombatFlow({ store, now: () => NOW });
    const started = flow.start({ participants: [AURELIA, CLAIRE] });
    assert.equal(started.ok, true, started.message);
    const yielded = flow.surrender();
    assert.equal(yielded.ok, true);
    const state = store.get();
    assert.deepEqual(state.player.corruption, { stage: 0, progress: 50, source: 'beast-program' });
    assert.equal(state.characters[AURELIA].status, 'captured');
    assert.deepEqual(yielded.conversionOffer, { characterId: AURELIA, methodId: 'beast-program', ownerId: CLAIRE });
    assert.deepEqual(conversionOfferForCapture(state), yielded.conversionOffer);
    // The offer is queued for Keep / Set aside when the converter is there.
    // Claire is not in the player's scene here, so nothing is queued.
    assert.equal((state.flags.pendingOps ?? []).some((entry) => entry.op?.kind === 'conversion'), false);

    // With the converter there, the capture queues the offer for Keep / Set aside.
    const present = makeStore({ player: { identity: 'canon', characterId: AURELIA } });
    present.replace({ ...present.get(), scene: { ...present.get().scene, present: [CLAIRE] } });
    const flow2 = createCombatFlow({ store: present, now: () => NOW });
    assert.equal(flow2.start({ participants: [AURELIA, CLAIRE] }).ok, true);
    flow2.surrender();
    const pending = (present.get().flags.pendingOps ?? []).filter((entry) => entry.op?.kind === 'conversion');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].op.methodId, 'beast-program');
});

test('no conversion offer for a custom persona, a free player or a capture by someone with no method', () => {
    const custom = makeStore();
    const flow = createCombatFlow({ store: custom, now: () => NOW });
    flow.start({ participants: ['player', CLAIRE] });
    const yielded = flow.surrender();
    assert.equal(yielded.conversionOffer, undefined);
    assert.equal(custom.get().player.corruption.progress, 50);
    assert.equal(conversionOfferForCapture(custom.get()), null);

    const canon = makeStore({ player: { identity: 'canon', characterId: AURELIA }, methods: [] });
    const flow2 = createCombatFlow({ store: canon, now: () => NOW });
    flow2.start({ participants: [AURELIA, CLAIRE] });
    assert.equal(flow2.surrender().conversionOffer, undefined);
    assert.equal(canon.get().player.corruption.progress, 0);

    const free = makeStore({ player: { identity: 'canon', characterId: AURELIA } });
    assert.equal(conversionOfferForCapture(free.get()), null);
});

/* ------------------------------------------------------------------ */
/* Words                                                                */
/* ------------------------------------------------------------------ */

test('describeCorruption uses the method\'s words, the generic ones, and has no stage 4', () => {
    assert.equal(describeCorruption(0, method()), 'untouched');
    assert.deepEqual([1, 2, 3].map((stage) => describeCorruption(stage, method())), ['marked', 'tamed', 'kept']);
    assert.deepEqual([1, 2, 3].map((stage) => describeCorruption(stage)), ['touched', 'spreading', 'deep']);
    assert.equal(describeCorruption(4), 'deep');
    assert.equal(describeCorruption('x'), '');
});

test('the narrator context names the corruption by the source method\'s stage word, never a number', () => {
    const store = makeStore({ player: { identity: 'canon', characterId: AURELIA } });
    mutate(store, (state) => {
        for (const holder of [state.player, state.characters[AURELIA]]) {
            holder.corruption = { stage: 2, progress: 40, source: 'beast-program' };
        }
    });
    const text = renderContext(store.get(), { descriptive: true }).text;
    assert.match(text, /Corruption: tamed/);
    assert.doesNotMatch(text, /Corruption: [^\n]*\d/);
    mutate(store, (state) => { state.characters[AURELIA].corruption.source = null; });
    assert.match(renderContext(store.get(), { descriptive: true }).text, /Corruption: spreading/);
});

test('the Player tab and the HUD name the bar for the source method and show its stage word', () => {
    const store = makeStore();
    mutate(store, (state) => { state.player.corruption = { stage: 1, progress: 30, source: 'beast-program' }; });
    const sheet = buildPlayerSheet({ state: store.get(), season: seasons.s1, registry });
    assert.equal(sheet.corruption.label, 'Beast Conversion Program');
    assert.equal(sheet.corruption.word, 'marked');
    assert.equal(sheet.ascension, null);
    assert.match(renderPlayerPanelMarkup(sheet), /Beast Conversion Program/);
    assert.match(renderPlayerPanelMarkup(sheet), /marked — stage 1 — 30%/);
    const view = buildHudView({ state: store.get(), season: seasons.s1, registry, locations });
    assert.equal(view.corruption.label, 'Beast Conversion Program');
    assert.equal(view.corruption.word, 'marked');
    assert.equal(view.ascension, null);
    assert.match(renderHudMarkup(view), /Beast Conversion Program/);

    mutate(store, (state) => { state.player.corruption.source = null; });
    const plain = buildPlayerSheet({ state: store.get(), season: seasons.s1, registry });
    assert.equal(plain.corruption.label, 'Corruption');
    assert.equal(plain.corruption.word, 'touched');
});

/* ------------------------------------------------------------------ */
/* Bad end by a method                                                  */
/* ------------------------------------------------------------------ */

function settingsOn() {
    const settings = cloneDefaults();
    settings.badEnds.enabled = true;
    return settings;
}

function makeBadEndFlow(store, settings = settingsOn()) {
    return createBadEndFlow({
        store,
        detector: createBadEndDetector({ getSettings: () => settings }),
        getSettings: () => settings,
        season: seasons.s1,
        context: CONTEXT,
        log: () => {},
        now: () => NOW,
    });
}

test('stage 3 by a method records its bad end with the method, owner, faction and what victims become', async () => {
    const store = makeStore();
    mutate(store, (state) => { state.characters[VAIVA].corruption = { stage: 3, progress: 100, source: 'beast-program' }; });
    const found = evaluateBadEndCandidates({ state: store.get() }).candidates.find((entry) => entry.characterId === VAIVA);
    assert.equal(found.badEndType, 'corruption');
    assert.equal(found.methodId, 'beast-program');
    assert.equal(found.sourceCharacterId, CLAIRE);
    assert.equal(found.sourceFactionId, 'clarity');
    assert.deepEqual(found.becomes, { formKind: 'corrupted', text: 'a leashed beast of the program' });
    assert.match(found.cause, /Beast Conversion Program/);

    const result = await makeBadEndFlow(store).detectAndRecord({ message: '' });
    const record = store.get().badEnds[VAIVA];
    assert.equal(result.recorded.length, 1);
    assert.equal(record.methodId, 'beast-program');
    assert.equal(record.methodName, 'Beast Conversion Program');
    assert.equal(record.sourceCharacterId, CLAIRE);
    assert.equal(record.sourceFactionId, 'clarity');
    assert.equal(record.becomes.formKind, 'corrupted');

    const prompt = buildBadEndEpiloguePrompt({ state: store.get(), record, settings: settingsOn() });
    assert.match(prompt, /Beast Conversion Program/);
    assert.match(prompt, /a leashed beast of the program/);
});

test('a bad end with no known method stays generic, and treated forms are permanent bad ends', () => {
    const store = makeStore({ methods: [] });
    mutate(store, (state) => { state.characters[VAIVA].corruption = { stage: 3, progress: 100, source: 'gone' }; });
    const found = evaluateBadEndCandidates({ state: store.get() }).candidates.find((entry) => entry.characterId === VAIVA);
    assert.equal(found.methodId, undefined);
    assert.equal(found.sourceCharacterId, null);
    assert.equal(found.sourceFactionId, null);

    const rules = { rules: [{ id: 'r', from: 'a', to: 'b', trigger: 'treated', reversibleBy: null }] };
    const treated = makeStore({ methods: [] });
    mutate(treated, (state) => { state.characters[VAIVA].formId = 'b'; });
    const result = evaluateBadEndCandidates({ state: treated.get(), formRules: rules });
    assert.equal(result.candidates.some((entry) => entry.characterId === VAIVA && /treated/.test(entry.evidence.join(' '))), true);
});

test('Continue as your converted self: switches side and takes the card of the method\'s kind', async () => {
    const store = makeStore();
    mutate(store, (state) => { state.characters[VAIVA].corruption = { stage: 3, progress: 100, source: 'beast-program' }; });
    const flow = makeBadEndFlow(store);
    await flow.detectAndRecord({ message: '' });

    const options = flow.listContinuationOptions({ characterId: VAIVA });
    assert.equal(options.converted.available, true);
    assert.equal(options.converted.methodName, 'Beast Conversion Program');

    const view = buildBadEndView({ state: store.get(), characterId: VAIVA, settings: settingsOn() });
    const markup = renderBadEndMarkup(view);
    assert.match(markup, /Continue as your converted self/);
    assert.match(markup, /data-neoterra-bad-end-choice="converted"/);
    assert.match(markup, /Continue as someone else/);
    assert.doesNotMatch(markup, /data-neoterra-bad-end-choice="self"/);

    const result = flow.continueAsConvertedSelf({ characterId: VAIVA });
    const state = store.get();
    assert.equal(result.ok, true);
    assert.equal(result.side, 'villain');
    assert.equal(result.formId, 's1.light.shade.corrupted.colorgarde');
    assert.equal(state.player.characterId, VAIVA);
    assert.equal(state.characters[VAIVA].formId, 's1.light.shade.corrupted.colorgarde');
    assert.equal(state.characters[VAIVA].side, 'villain');
    assert.equal(state.player.side, 'villain');
    assert.equal(state.characters[VAIVA].allegiance, 'villain');
    assert.deepEqual(state.flags.badEndContinuation, { characterId: VAIVA, choice: 'converted', turn: state.meta.turn, methodId: 'beast-program' });
    assert.equal(validateWorldState(state).ok, true);
});

test('Continue as your converted self keeps the card when the kind has no card, changing only the side', async () => {
    const store = makeStore({ methods: [method({ becomes: { formKind: 'knighted', text: 'a knight of the court' } })] });
    mutate(store, (state) => { state.characters[VAIVA].corruption = { stage: 3, progress: 100, source: 'beast-program' }; });
    const flow = makeBadEndFlow(store);
    await flow.detectAndRecord({ message: '' });
    const before = store.get().characters[VAIVA];
    const result = flow.continueAsConvertedSelf({ characterId: VAIVA });
    const after = store.get().characters[VAIVA];
    assert.equal(result.formId, null);
    assert.equal(after.formId, before.formId);
    assert.equal(after.side, 'villain');
    assert.equal(store.get().player.characterId, VAIVA);
});

test('the converted continuation needs a method on the record; Continue as someone else is unchanged', async () => {
    const store = makeStore({ methods: [] });
    mutate(store, (state) => { state.characters[VAIVA].corruption = { stage: 3, progress: 100, source: null }; });
    const flow = makeBadEndFlow(store);
    await flow.detectAndRecord({ message: '' });
    const options = listContinuationOptionsFor({ state: store.get(), characterId: VAIVA, settings: settingsOn() });
    assert.equal(options.converted.available, false);
    assert.equal(options.self.available, true);
    assert.throws(() => flow.continueAsConvertedSelf({ characterId: VAIVA }), /no corruption method/);
    assert.match(renderBadEndMarkup(buildBadEndView({ state: store.get(), characterId: VAIVA, settings: settingsOn() })), /data-neoterra-bad-end-choice="self"/);
    const switched = flow.continueAsSomeoneElse({ identity: 'canon', characterId: AURELIA });
    assert.equal(switched.ok, true);
});

/* ------------------------------------------------------------------ */
/* Ascension (villain seasons)                                          */
/* ------------------------------------------------------------------ */

function dark() {
    return makeStore({ seasonId: 's1dark', player: { identity: 'custom', displayName: 'Carol' }, methods: [method({ id: 'infection', name: 'Akui\'s Infection', ownerId: AKUI, factionId: null, becomes: { formKind: 'infected', text: 'carriers' } })] });
}

test('villain seasons push into Ascension, not corruption; hero seasons into corruption', () => {
    const villain = dark().get();
    assert.deepEqual(pushCorruptionEvents(villain), [{ type: 'ADD_PLAYER_ASCENSION', amount: 10 }]);
    assert.equal(corruptionPushBlock(villain), null);
    const hero = makeStore().get();
    assert.deepEqual(pushCorruptionEvents(hero), [{ type: 'ADD_PLAYER_CORRUPTION', amount: 10 }]);

    const powers = [{ name: 'Dark Surge', description: 'Borrowed strength.', type: 'combat', cost: 'corruption' }];
    const withPower = { ...villain, player: { ...villain.player, powers } };
    const encounter = { locationId: villain.scene.locationId, characterIds: [AKUI], threatNames: [], source: 'scene' };
    const adjudication = normalizeAdjudication({ odds: 'risky', reason: 'Try.', kind: 'engage', strain: 'body', powersUsed: ['Dark Surge'], stakes: { success: 'a', failure: 'b' } }, { powers });
    const preview = previewCheck({ state: withPower, encounter, adjudication, push: true });
    assert.equal(preview.push.resource, 'corruption');
    assert.equal(preview.pushMeter, 'ascension');
    assert.equal(preview.pushed, true);
    assert.match(buildPushView(preview).label, /ascension/);
    const checked = resolveCheck({ state: withPower, encounter, adjudication, push: true, random: sequence(at(1)) });
    assert.equal(checked.events.some((event) => event.type === 'ADD_PLAYER_ASCENSION'), true);
    assert.equal(checked.events.some((event) => event.type === 'ADD_PLAYER_CORRUPTION'), false);
    assert.equal(checked.record.push.resource, 'corruption');
});

test('a hero push that would reach the last stage is refused', () => {
    const state = makeStore().get();
    const near = { ...state, player: { ...state.player, corruption: { stage: 2, progress: 95, source: null } } };
    assert.match(corruptionPushBlock(near), /too much of yourself/);
    const mid = { ...state, player: { ...state.player, corruption: { stage: 1, progress: 95, source: null } } };
    assert.equal(corruptionPushBlock(mid), null);
    const last = { ...state, player: { ...state.player, corruption: { stage: 3, progress: 100, source: null } } };
    assert.match(corruptionPushBlock(last), /too much of yourself/);
});

test('Ascension is its own meter and the villain sheet labels both', () => {
    const store = dark();
    let state = store.get();
    assert.deepEqual(state.player.ascension, { progress: 0 });
    state = applyWorldEvent(state, { type: 'ADD_PLAYER_ASCENSION', amount: 40 });
    assert.deepEqual(state.player.ascension, { progress: 40 });
    assert.deepEqual(state.player.corruption, { stage: 0, progress: 0, source: null });
    state = applyWorldEvent(state, { type: 'SET_PLAYER_STAT', path: 'ascension.progress', value: 55 });
    assert.equal(ascensionView(state).progress, 55);
    assert.equal(validateWorldState(state).ok, true);
    assert.throws(() => applyWorldEvent(state, { type: 'ADD_PLAYER_ASCENSION', amount: 'x' }), /numeric amount/);

    const labels = resourceLabels('villain');
    assert.equal(labels.corruption, 'Corruption');
    assert.equal(labels.ascension, 'Ascension');
    const sheet = buildPlayerSheet({ state, season: seasons.s1dark, registry });
    assert.equal(sheet.corruption.label, 'Corruption');
    assert.equal(sheet.ascension.label, 'Ascension');
    assert.equal(sheet.ascension.progress, 55);
    assert.match(renderPlayerPanelMarkup(sheet), /data-neoterra-player-ascension/);
    const view = buildHudView({ state, season: seasons.s1dark, registry, locations });
    assert.equal(view.ascension.progress, 55);
    assert.match(renderHudMarkup(view), /data-neoterra-hud-ascension/);

    // Methods aimed at the villain feed the corruption bar, named for the method.
    const hit = applyWorldEvent(state, { type: 'ADD_PLAYER_CORRUPTION', amount: 50, methodId: 'infection' });
    const infected = buildPlayerSheet({ state: hit, season: seasons.s1dark, registry });
    assert.equal(infected.corruption.label, 'Akui\'s Infection');
    assert.equal(infected.ascension.label, 'Ascension');
    assert.equal(corruptionView(hit).sourceName, 'Akui\'s Infection');
});

test('full Ascension adds the season\'s villain-victory lead once, in words, pointing at its location', () => {
    const state = dark().get();
    const lead = ascensionVictoryLead(state, seasons.s1dark);
    assert.equal(lead.id, 'ascension-victory');
    assert.equal(lead.title, 'Dominion Secured');
    assert.equal(lead.destinationId, 'petrabyte-tower');
    assert.equal(lead.source, 'ascension');
    assert.doesNotMatch(`${lead.title} ${lead.detail} ${lead.setup}`, /\d/);

    const events = (amount) => pushCorruptionEvents({ ...state, player: { ...state.player, ascension: { progress: 95 } } }, { amount, season: seasons.s1dark });
    const [event] = events(10);
    assert.equal(event.lead.destinationId, 'petrabyte-tower');
    let next = applyWorldEvent({ ...state, player: { ...state.player, ascension: { progress: 95 } } }, event);
    assert.equal(next.player.ascension.progress, 100);
    const leads = next.flags.leads;
    assert.equal(leads.length, 1);
    assert.equal(leads[0].source, 'ascension');
    assert.equal(leads[0].status, 'open');
    assert.equal(leads[0].destinationId, 'petrabyte-tower');
    assert.equal(next.flags.ascension.victoryLead, true);

    // Pushing again never adds a second lead, even after the first was settled.
    next = { ...next, flags: { ...next.flags, leads: next.flags.leads.map((entry) => ({ ...entry, status: 'resolved' })) } };
    next = applyWorldEvent(next, { type: 'ADD_PLAYER_ASCENSION', amount: 10, lead });
    assert.equal(next.flags.leads.length, 1);
    assert.equal(validateWorldState(next).ok, true);

    // Short of the top, no lead rides along; without a season the lead is generic.
    assert.equal(pushCorruptionEvents(state, { amount: 10 })[0].lead, undefined);
    const generic = ascensionVictoryLead(state, null);
    assert.equal(generic.destinationId, null);
    assert.ok(generic.title.length > 0);
});

test('a villain who loses to a method aimed at them is corrupted, not ascended', () => {
    const store = dark();
    const { check } = loseCheck(store.get(), [AKUI]);
    const add = check.events.find((event) => event.type === 'ADD_PLAYER_CORRUPTION');
    assert.equal(add.methodId, 'infection');
    const next = applyWorldEvents(store.get(), [add]);
    assert.equal(next.player.corruption.source, 'infection');
    assert.equal(next.player.ascension.progress, 0);
    assert.equal(corruptionView(next).sourceName, 'Akui\'s Infection');
    const sheet = buildPlayerSheet({ state: next, season: seasons.s1dark, registry });
    assert.equal(sheet.corruption.label, 'Akui\'s Infection');
});

/* ------------------------------------------------------------------ */
/* Migration                                                            */
/* ------------------------------------------------------------------ */

test('older chats get Ascension 0 on load; the migration is idempotent', () => {
    const state = structuredClone(makeStore().get());
    delete state.player.ascension;
    for (const character of Object.values(state.characters)) delete character.ascension;
    const migrated = migrateWorldState(state);
    assert.deepEqual(migrated.player.ascension, { progress: 0 });
    assert.deepEqual(Object.values(migrated.characters)[0].ascension, { progress: 0 });
    assert.deepEqual(migrateWorldState(migrated), migrated);
    const kept = structuredClone(migrated);
    kept.player.ascension.progress = 70;
    assert.equal(migrateWorldState(kept).player.ascension.progress, 70);
});

test('a corrupted player with no source gets the season\'s main method, once methods are loaded', () => {
    const shipped = normalizeMethods({ methods: [method({ id: 'main-method', name: 'Main Method', ownerId: CLAIRE }), method({ id: 'later', name: 'Later', ownerId: 's1.tindur.sharkbite' })] }).methods;
    const store = makeStore({ methods: [] });
    mutate(store, (state) => { state.player.corruption = { stage: 1, progress: 10, source: null }; });
    const result = backfillPlayerCorruptionSource(store.get(), shipped);
    assert.equal(result.changed, true);
    assert.equal(result.state.player.corruption.source, 'main-method');
    // Idempotent.
    const again = backfillPlayerCorruptionSource(result.state, shipped);
    assert.equal(again.changed, false);
    // Harmless before the methods load.
    assert.equal(backfillPlayerCorruptionSource(store.get(), []).changed, false);
    // Only when the stage is above 0; a held source is never replaced.
    const untouched = makeStore({ methods: [] }).get();
    assert.equal(backfillPlayerCorruptionSource(untouched, shipped).changed, false);
    const held = structuredClone(store.get());
    held.player.corruption.source = 'mine';
    assert.equal(backfillPlayerCorruptionSource(held, shipped).changed, false);
    // A canon player's card follows.
    const canon = makeStore({ player: { identity: 'canon', characterId: AURELIA }, methods: [] });
    mutate(canon, (state) => {
        state.player.corruption = { stage: 2, progress: 0, source: null };
        state.characters[AURELIA].corruption = { stage: 2, progress: 0, source: null };
    });
    assert.equal(backfillPlayerCorruptionSource(canon.get(), shipped).state.characters[AURELIA].corruption.source, 'main-method');
});
