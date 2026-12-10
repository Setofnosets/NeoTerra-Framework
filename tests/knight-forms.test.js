import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findKnightForm, knightFormsFor, knightKindOf } from '../src/data/knights.js';
import { buildDomainView } from '../src/data/domain.js';
import {
    applyOps,
    addPendingOps,
    planOps,
    resolvePendingOp,
} from '../src/agents/tracker-ops.js';
import {
    buildKnightFormRequest,
    generateKnightForm,
    knightFormId,
} from '../src/agents/knight-forms.js';
import { createFormArchitect } from '../src/agents/form-architect.js';
import { buildStateTrackerPrompt } from '../src/agents/state-tracker.js';
import { createWorldState, validateWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const profiles = readJson('data/characters/profiles.json').profiles;
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const s1dark = readJson('data/seasons/s1dark.json');
const s1 = readJson('data/seasons/s1.json');

const AKUI = 's1dark.akui.koden.cyber.sakura';
const HEART_ATTACK = 's1dark.heart.attack.knighted.cyber.sakura';
const CAROL = 's1dark.carol.bleeding-heart';
const CONTEXT = { registry, formGroups, formRules, knightFormKind: 'knighted' };

function darkWorld(chatId = 'knight-chat') {
    return createWorldState({
        season: s1dark,
        registry,
        factions,
        locations,
        formGroups,
        formRules,
        profiles,
        chatId,
        player: { identity: 'canon', characterId: CAROL },
        now: 1,
    });
}

function makeStore(state = darkWorld()) {
    const store = createWorldStateStore({
        metadata: {},
        chatId: 'knight-chat',
        storage: null,
        schedule: () => 1,
        cancel: () => {},
        context: CONTEXT,
    });
    store.setInitial(state);
    return store;
}

const knightOp = (characterId, extra = {}) => ({
    kind: 'fate', characterId, outcome: 'knighted', confidence: 0.9, evidence: 'she kneels', ...extra,
});

const generatedForm = {
    displayName: 'Whatever The Agent Called Her',
    side: 'hero',
    formKind: 'something-else',
    appearance: 'Thorned armour over a scarlet sash.',
    attire: 'A rose-red cuirass.',
    personality: 'Devoted and brittle.',
    speech: 'Formal, with a tremor.',
    abilities: ['Thorn lash'],
    skills: ['Fencing'],
    traits: ['Loyal'],
    likes: ['Orders'],
    dislikes: ['Doubt'],
    goals: ['Serve the Queen'],
    notes: 'Bent, not broken.',
    transformationSummary: 'The crown remade her into a knight',
};

test('the season names its knight kind; hero seasons have none', () => {
    assert.equal(knightKindOf(s1dark), 'knighted');
    assert.equal(knightKindOf(s1), null);
    assert.equal(knightKindOf(null), null);
});

test('findKnightForm: finds the authored knight card in the form group', () => {
    const state = darkWorld();
    const found = findKnightForm({ state, characterId: AKUI, registry, formGroups, formRules, formKind: 'knighted' });
    assert.equal(found.source, 'registry');
    assert.equal(found.formId, HEART_ATTACK);
    assert.equal(found.legal, true, 'a declared rule reaches it from the base form');
});

test('findKnightForm: nothing when the group has no knight card', () => {
    const state = darkWorld();
    assert.equal(findKnightForm({ state, characterId: CAROL, registry, formGroups, formRules, formKind: 'knighted' }), null);
    assert.equal(findKnightForm({ state, characterId: 'nobody', registry, formKind: 'knighted' }), null);
});

test("findKnightForm: another season's kind does not match, and a season with no kind finds nothing", () => {
    const state = darkWorld();
    // Akui has a knighted card, not a corrupted one.
    assert.equal(findKnightForm({ state, characterId: AKUI, registry, formGroups, formRules, formKind: 'corrupted' }), null);
    assert.equal(findKnightForm({ state, characterId: AKUI, registry, formGroups, formRules, formKind: null }), null);
});

test('findKnightForm: already a knight, and a form generated earlier', () => {
    const store = makeStore();
    const moved = applyOps(store.get(), [knightOp(AKUI)], { context: CONTEXT }).state;
    assert.equal(findKnightForm({ state: moved, characterId: AKUI, registry, formGroups, formRules, formKind: 'knighted' }).source, 'active');

    const withGenerated = {
        ...store.get(),
        flags: {
            ...store.get().flags,
            generatedForms: { [CAROL]: { [knightFormId(CAROL, 'knighted')]: { formKind: 'knighted', displayName: 'x', overlay: {} } } },
        },
    };
    const found = findKnightForm({ state: withGenerated, characterId: CAROL, registry, formGroups, formRules, formKind: 'knighted' });
    assert.equal(found.source, 'generated');
    assert.equal(found.formId, knightFormId(CAROL, 'knighted'));
});

test('knightFormsFor lists the authored knight card of each character in the scene', () => {
    const state = { ...darkWorld(), scene: { ...darkWorld().scene, present: [AKUI, CAROL] } };
    const forms = knightFormsFor({ state, registry, formGroups, formRules, formKind: 'knighted' });
    assert.deepEqual(forms, { [AKUI]: HEART_ATTACK });
    assert.deepEqual(knightFormsFor({ state, registry, formKind: null }), {});
});

test('the tracker prompt names the knight forms of characters in the scene', () => {
    const state = darkWorld();
    const prompt = buildStateTrackerPrompt({ state, message: 'x', knightForms: { [AKUI]: HEART_ATTACK } });
    assert.match(prompt, new RegExp(`Knight forms .*${AKUI} -> ${HEART_ATTACK}`));
    assert.doesNotMatch(buildStateTrackerPrompt({ state, message: 'x' }), /Knight forms/);
});

test('a knighting without a formId transforms the target into the knight card the engine found', () => {
    const state = darkWorld();
    const result = applyOps(state, [knightOp(AKUI)], { context: CONTEXT });
    assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
    assert.deepEqual(result.followUps, []);
    const akui = result.state.characters[AKUI];
    assert.equal(akui.formId, HEART_ATTACK);
    assert.equal(akui.status, 'corrupted');
    assert.equal(akui.displayName, 'Heart Attack');
    assert.equal(akui.profileSource, 'card', 'the authored profile is applied');
    assert.equal(result.state.recentEvents.at(-1).tags.includes('knight'), true);
    assert.equal(validateWorldState(result.state).ok, true);
});

test('a formId the tracker names is only a hint: a bogus one does not sink the knighting', () => {
    const result = applyOps(darkWorld(), [knightOp(AKUI, { formId: 'not.a.real.form' })], { context: CONTEXT });
    assert.equal(result.failed.length, 0);
    assert.equal(result.state.characters[AKUI].formId, HEART_ATTACK);
});

test('with no knight card the character is still knighted and a generation is requested', () => {
    const state = darkWorld();
    const result = applyOps(state, [knightOp(CAROL)], { context: CONTEXT });
    assert.equal(result.failed.length, 0);
    assert.deepEqual(result.followUps, [{ type: 'generate-knight-form', characterId: CAROL, formKind: 'knighted' }]);
    assert.equal(result.state.characters[CAROL].status, 'corrupted');
    assert.equal(result.state.characters[CAROL].formId, state.characters[CAROL].formId, 'form unchanged until the card exists');
    assert.match(result.state.recentEvents.at(-1).summary, /knighted/);
});

test('a season without knights keeps the old behaviour (status only, or the named form)', () => {
    const state = darkWorld();
    const plain = applyOps(state, [knightOp(CAROL)], { context: { registry, formGroups, formRules } });
    assert.equal(plain.state.characters[CAROL].status, 'corrupted');
    assert.deepEqual(plain.followUps, []);
    assert.equal(plain.state.characters[CAROL].formId, state.characters[CAROL].formId);
});

test('a refused form change still records the knighting', () => {
    // No form context at all, and the tracker named a form: the TRANSFORM throws.
    const result = applyOps(darkWorld(), [knightOp(AKUI, { formId: HEART_ATTACK })], { context: {} });
    assert.equal(result.failed.length, 0);
    assert.equal(result.state.characters[AKUI].status, 'corrupted');
    assert.equal(result.state.characters[AKUI].formId, AKUI);
    assert.match(result.state.recentEvents.at(-1).summary, /keeps their current form/);
});

test('accepting a held knighting moves the character and reports follow-ups', () => {
    const state = darkWorld();
    const plan = planOps({ ops: [knightOp(AKUI), knightOp(CAROL, { confidence: 0.8 })], state });
    assert.equal(plan.pending.length, 2);
    const held = addPendingOps(state, plan.pending);
    const [first, second] = held.flags.pendingOps;
    const kept = resolvePendingOp(held, first.id, true, { context: CONTEXT });
    assert.equal(kept.ok, true);
    assert.equal(kept.state.characters[AKUI].formId, HEART_ATTACK);
    assert.deepEqual(kept.followUps, []);
    const keptSecond = resolvePendingOp(kept.state, second.id, true, { context: CONTEXT });
    assert.equal(keptSecond.followUps[0].type, 'generate-knight-form');
});

test('the generation request is the Form Architect call for a "<Name> (Knighted)" form', () => {
    const state = darkWorld();
    const request = buildKnightFormRequest({ state, characterId: CAROL, formKind: 'knighted', season: s1dark });
    assert.equal(request.targetFormId, knightFormId(CAROL, 'knighted'));
    assert.equal(request.formLabel, `${state.characters[CAROL].displayName} (Knighted)`);
    assert.equal(request.character.charId, CAROL);
    assert.equal(request.trigger.kind, 'knighted');
    assert.equal(buildKnightFormRequest({ state, characterId: 'nobody', formKind: 'knighted' }), null);
});

function architectReturning(value) {
    return createFormArchitect({
        runner: { runAgent: async () => value },
        getSettings: () => ({ agents: { formArchitect: { enabled: true } } }),
    });
}

test('generateKnightForm writes the form, pins the kind and label, and the Domain lists the knight', async () => {
    const store = makeStore();
    const afterKnighting = applyOps(store.get(), [knightOp(CAROL)], { context: CONTEXT });
    store.replace(afterKnighting.state);

    const outcome = await generateKnightForm({
        store,
        formArchitect: architectReturning(generatedForm),
        followUp: afterKnighting.followUps[0],
        season: s1dark,
        context: CONTEXT,
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const state = store.get();
    const carol = state.characters[CAROL];
    const formId = knightFormId(CAROL, 'knighted');
    assert.equal(carol.formId, formId);
    assert.equal(carol.formKind, 'knighted');
    assert.equal(carol.status, 'corrupted');
    assert.match(carol.displayName, /\(Knighted\)$/);
    assert.equal(carol.side, 'villain');
    assert.match(carol.appearance, /Thorned armour/);
    const record = state.flags.generatedForms[CAROL][formId];
    assert.equal(record.formKind, 'knighted');
    assert.equal(record.overlay.formKind, 'knighted');
    assert.equal(record.generated, true);

    const view = buildDomainView({ state, season: s1dark, registry, locations, districts: readJson('data/districts.json') });
    const knight = view.knights.find((entry) => entry.id === formId);
    assert.ok(knight, 'the generated knight is listed');
    assert.equal(knight.generated, true);
    assert.equal(knight.active, true);
    assert.equal(knight.baseCharacterId, CAROL);
    assert.equal(view.court.some((member) => member.id === CAROL), false, 'a knight is not also in the court');
});

test('a generated knight form is reused when the character is knighted again', async () => {
    const store = makeStore();
    const first = applyOps(store.get(), [knightOp(CAROL)], { context: CONTEXT });
    store.replace(first.state);
    await generateKnightForm({ store, formArchitect: architectReturning(generatedForm), followUp: first.followUps[0], season: s1dark, context: CONTEXT });
    // Back to the base form, then knighted again.
    const reverted = structuredClone(store.get());
    reverted.characters[CAROL].formId = CAROL;
    reverted.characters[CAROL].formKind = null;
    const again = applyOps(reverted, [knightOp(CAROL)], { context: CONTEXT });
    assert.deepEqual(again.followUps, [], 'nothing new to generate');
    assert.equal(again.state.characters[CAROL].formId, knightFormId(CAROL, 'knighted'));
});

test('a failed generation leaves the knighting, a note, and no crash', async () => {
    const store = makeStore();
    const knighted = applyOps(store.get(), [knightOp(CAROL)], { context: CONTEXT });
    store.replace(knighted.state);
    const before = store.get().characters[CAROL].formId;

    for (const runner of [
        { runAgent: async () => { throw new Error('upstream is down'); } },
        { runAgent: async () => ({ nope: true }) },
    ]) {
        const outcome = await generateKnightForm({
            store,
            formArchitect: createFormArchitect({ runner, getSettings: () => ({ agents: { formArchitect: { enabled: true } } }) }),
            followUp: knighted.followUps[0],
            season: s1dark,
            context: CONTEXT,
        });
        assert.equal(outcome.ok, false);
        assert.equal(store.get().characters[CAROL].formId, before);
        assert.equal(store.get().characters[CAROL].status, 'corrupted');
        assert.match(store.get().recentEvents.at(-1).summary, /Could not write .*knighted form/);
    }
});

test('a disabled Form Architect, and a thrown agent, both fall back to a note', async () => {
    const store = makeStore();
    const knighted = applyOps(store.get(), [knightOp(CAROL)], { context: CONTEXT });
    store.replace(knighted.state);
    const disabled = await generateKnightForm({
        store,
        formArchitect: createFormArchitect({ runner: { runAgent: async () => generatedForm }, getSettings: () => ({ agents: { formArchitect: { enabled: false } } }) }),
        followUp: knighted.followUps[0],
        season: s1dark,
        context: CONTEXT,
    });
    assert.equal(disabled.ok, false);
    assert.match(store.get().recentEvents.at(-1).summary, /Form Architect is off/);

    const thrown = await generateKnightForm({
        store,
        formArchitect: { run: async () => { throw new Error('boom'); } },
        followUp: knighted.followUps[0],
        season: s1dark,
        context: CONTEXT,
    });
    assert.equal(thrown.ok, false);
    assert.equal(store.get().characters[CAROL].status, 'corrupted');
});

test('a result that no longer belongs (chat moved on) is dropped without a write', async () => {
    const store = makeStore();
    const knighted = applyOps(store.get(), [knightOp(CAROL)], { context: CONTEXT });
    store.replace(knighted.state);
    const before = store.get();
    const stale = await generateKnightForm({
        store,
        formArchitect: architectReturning(generatedForm),
        followUp: knighted.followUps[0],
        season: s1dark,
        context: CONTEXT,
        shouldApply: () => false,
    });
    assert.equal(stale.reason, 'stale');
    assert.equal(store.get(), before);

    let committed = 0;
    const refused = await generateKnightForm({
        store,
        formArchitect: architectReturning(generatedForm),
        followUp: knighted.followUps[0],
        season: s1dark,
        context: CONTEXT,
        commit: () => { committed += 1; return false; },
    });
    assert.equal(refused.reason, 'stale');
    assert.equal(committed, 1);
    assert.equal(store.get(), before);
});

test('the Domain lists authored knights too, and a registry knight is not duplicated by a generated one', () => {
    const state = darkWorld();
    const view = buildDomainView({ state, season: s1dark, registry, locations, districts: readJson('data/districts.json') });
    assert.ok(view.knights.some((knight) => knight.id === HEART_ATTACK));
    assert.equal(view.knights.some((knight) => knight.generated === true), false);
});
