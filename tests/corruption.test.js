import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    affectionCureOffers,
    applyConversion,
    applyCure,
    canOfferConversion,
    canOfferCure,
    conversionTargetCard,
    convertedBy,
    referenceCards,
} from '../src/flows/corruption.js';
import {
    addPendingOps,
    applyOps,
    describeOp,
    knightingMethod,
    normalizeConversionOp,
    normalizeOp,
    planOps,
    queueConversionOffer,
    queueCureOffer,
    resolvePendingOp,
} from '../src/agents/tracker-ops.js';
import { buildStateTrackerPrompt } from '../src/agents/state-tracker.js';
import { createFormArchitect, buildFormArchitectPrompt } from '../src/agents/form-architect.js';
import { generateKnightForm, knightFormId } from '../src/agents/knight-forms.js';
import { adoptCorruptedConversions } from '../src/state/migrations.js';
import { createWorldTick } from '../src/flows/world-tick.js';
import { createWorldStateStore } from '../src/state/store.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { createWorldState, validateWorldState } from '../src/state/world-state.js';
import { addDays } from '../src/core/world-clock.js';
import { normalizeMethod } from '../src/core/phase5-contract.js';
import { findFormOfKind, findKnightForm } from '../src/data/knights.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const profiles = readJson('data/characters/profiles.json').profiles;
const formGroups = readJson('data/form-groups.json');
const baseRules = readJson('data/form-rules.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const agendas = readJson('data/agendas.json');
const s1 = readJson('data/seasons/s1.json');
const s1dark = readJson('data/seasons/s1dark.json');

const CLAIRE = 's1.claire.atropos';
const AURELIA = 's1.aurelia.longshot';
const AURELIA_CORRUPTED = 's1.redraw.corrupted.longshot';
const TINDUR = 's1.tindur.sharkbite';
const VAIVA = 's1.vaiva.colorgarde';
const CAT = 's1.crystal.cat';
const CLAIRE_CLEANSED = 's1.claire.lachesis.cleansed.claire.atropos';

/** The declared rules plus a way back for Aurelia (the data has none). */
const formRules = {
    ...baseRules,
    rules: [...baseRules.rules, {
        id: 'test.aurelia.back', from: AURELIA_CORRUPTED, to: AURELIA, trigger: 'cleansed', sourceFaction: null, reversibleBy: null, permanent: false,
    }],
};
const CONTEXT = { registry, formGroups, formRules };

const method = (extra = {}) => normalizeMethod({
    id: 'redraw',
    name: 'Redraw Corruption',
    ownerId: CLAIRE,
    helperIds: [CAT],
    factionId: 'clarity',
    how: 'A hypnotic redraw of the victim, applied up close.',
    requirements: 'Needs the victim within reach.',
    becomes: { formKind: 'corrupted', text: 'Their colours bleed to black and they obey.' },
    cure: { byIds: [VAIVA], how: 'Colorgarde washes the redraw out with light.' },
    stageWords: ['tinted', 'bleeding', 'redrawn'],
    ...extra,
});

function world(season = s1, player = { identity: 'custom', displayName: 'Alex' }) {
    return createWorldState({
        season, registry, factions, locations, formGroups, formRules, profiles, chatId: 'corruption-test', player, now: 1,
    });
}

function withMethods(state, ...methods) {
    return { ...state, flags: { ...state.flags, methods } };
}

function present(state, ...ids) {
    return { ...state, scene: { ...state.scene, present: ids } };
}

function setCharacter(state, id, patch) {
    return { ...state, characters: { ...state.characters, [id]: { ...state.characters[id], ...patch } } };
}

const redraw = method();

/* ------------------------------------------------------------------ */
/* canOfferConversion / canOfferCure                                    */
/* ------------------------------------------------------------------ */

test('a conversion is offered only when the owner or a helper is in the scene', () => {
    const base = world();
    assert.equal(canOfferConversion(present(base, AURELIA), redraw, AURELIA), false, 'nobody from the method is here');
    assert.equal(canOfferConversion(present(base, AURELIA, CLAIRE), redraw, AURELIA), true, 'the owner is here');
    assert.equal(canOfferConversion(present(base, AURELIA, CAT), redraw, AURELIA), true, 'a helper is here');
    assert.equal(canOfferConversion(present(base, CLAIRE), redraw, CLAIRE), false, 'never for the owner');
    assert.equal(canOfferConversion(present(base, CAT, CLAIRE), redraw, CAT), false, 'never for a helper');
    assert.equal(canOfferConversion(present(base, CLAIRE), redraw, 'nobody'), false);
    assert.equal(canOfferConversion(present(base, CLAIRE), null, AURELIA), false);
});

test('a victim already converted by the method, or gone, is not offered again', () => {
    const base = present(world(), AURELIA, CLAIRE);
    const converted = setCharacter(base, AURELIA, { conversion: { methodId: 'redraw', ownerId: CLAIRE, turn: 0 } });
    assert.equal(canOfferConversion(converted, redraw, AURELIA), false);
    const other = setCharacter(base, AURELIA, { conversion: { methodId: 'other', ownerId: VAIVA, turn: 0 } });
    assert.equal(canOfferConversion(other, redraw, AURELIA), true, 'a different method may convert them');
    assert.equal(canOfferConversion(setCharacter(base, AURELIA, { status: 'dead', alive: false }), redraw, AURELIA), false);
});

test('a captured victim held by the method\'s side can be offered without the owner present', () => {
    const base = world();
    // Clarity HQ belongs to Clarity, the method's faction.
    const held = setCharacter(base, AURELIA, { status: 'captured', locationId: 'clarity-hq' });
    assert.equal(canOfferConversion(present(held, AURELIA), redraw, AURELIA), true);
    // Captured somewhere else, nobody of the method near: no.
    const elsewhere = setCharacter(base, AURELIA, { status: 'captured', locationId: 'old-subway' });
    assert.equal(canOfferConversion(present(elsewhere), redraw, AURELIA), false);
    // Not captured and nobody here: no.
    assert.equal(canOfferConversion(present(setCharacter(base, AURELIA, { locationId: 'clarity-hq' })), redraw, AURELIA), false);
});

test('the player owns a method: the victim must be in the player\'s scene', () => {
    const mine = method({ id: 'mine', ownerId: 'player', helperIds: [], factionId: null, cure: null });
    const base = withMethods(world(), mine);
    assert.equal(canOfferConversion(present(base, AURELIA), mine, AURELIA), true);
    assert.equal(canOfferConversion(present(base), mine, AURELIA), false);
    assert.equal(canOfferConversion(present(base, AURELIA), mine, 'player'), false, 'never for the owner themself');
});

test('the player as a victim: a method\'s owner must be present, and stage three is the end', () => {
    const base = present(world(), CLAIRE);
    assert.equal(canOfferConversion(base, redraw, 'player'), true);
    assert.equal(canOfferConversion(present(world()), redraw, 'player'), false);
    const deep = { ...base, player: { ...base.player, corruption: { stage: 3, progress: 100, source: 'redraw' } } };
    assert.equal(canOfferConversion(deep, redraw, 'player'), false);
    // The canon player counts as the player too.
    const canon = present(world(s1, { identity: 'canon', characterId: VAIVA }), CLAIRE);
    assert.equal(canOfferConversion(canon, redraw, VAIVA), true);
    assert.equal(canOfferConversion(canon, redraw, 'player'), true);
});

test('a cure needs a cure, a conversion by the method, and a curer in the scene', () => {
    const converted = setCharacter(world(), AURELIA, { conversion: { methodId: 'redraw', ownerId: CLAIRE, turn: 0 } });
    assert.equal(canOfferCure(present(converted, AURELIA), redraw, AURELIA), false, 'the named curer is not here');
    assert.equal(canOfferCure(present(converted, AURELIA, VAIVA), redraw, AURELIA), true);
    assert.equal(canOfferCure(present(world(), AURELIA, VAIVA), redraw, AURELIA), false, 'not converted');
    const noCure = method({ cure: null });
    assert.equal(canOfferCure(present(converted, AURELIA, VAIVA), noCure, AURELIA), false);
    const anyone = method({ cure: { byIds: [], how: 'Time and kindness.' } });
    assert.equal(canOfferCure(present(converted, AURELIA), anyone, AURELIA), true, 'no named curer: always possible');
    assert.equal(convertedBy(converted, AURELIA), 'redraw');
});

/* ------------------------------------------------------------------ */
/* Cards                                                                */
/* ------------------------------------------------------------------ */

test('conversionTargetCard finds the victim\'s card of the method\'s kind, or nothing', () => {
    const state = world();
    const found = conversionTargetCard(state, AURELIA, redraw, CONTEXT);
    assert.equal(found.source, 'registry');
    assert.equal(found.formId, AURELIA_CORRUPTED);
    assert.equal(found.legal, true);
    assert.equal(conversionTargetCard(state, AURELIA, method({ becomes: { formKind: 'infected', text: 'x' } }), CONTEXT), null);
    assert.equal(conversionTargetCard(state, 'player', redraw, CONTEXT), null);
    // findKnightForm still works, and is the same lookup.
    assert.equal(findKnightForm({ state, characterId: AURELIA, registry, formGroups, formRules, formKind: 'corrupted' }).formId, AURELIA_CORRUPTED);
    assert.equal(findFormOfKind({ state, characterId: AURELIA, registry, formGroups, formRules, formKind: 'corrupted' }).formId, AURELIA_CORRUPTED);
});

test('referenceCards prefers victims of the same method, then authored cards of the kind', () => {
    const infect = method({ id: 'infect', name: 'Infection', becomes: { formKind: 'infected', text: 'They carry the infection.' } });
    let state = world(s1dark, { identity: 'custom', displayName: 'Alex' });
    const jacqueline = 's1dark.jacqueline.webb.poisoness';
    state = setCharacter(state, jacqueline, {
        conversion: { methodId: 'infect', ownerId: CLAIRE, turn: 1 },
        appearance: 'Sickly green veins under pale skin.',
    });
    const cards = referenceCards(state, 's1dark.aurelia.season-dark-version', infect, { registry, profiles });
    assert.equal(cards[0].methodId, 'infect');
    assert.equal(cards[0].name, state.characters[jacqueline].displayName);
    assert.match(cards[0].description, /green veins/);
    assert.ok(cards.some((card) => card.id === 's1dark.carol.infected.bleeding.heart'), 'an authored infected card');
    assert.ok(cards.length <= 3);
    assert.deepEqual(referenceCards(state, AURELIA, method({ becomes: { formKind: 'poisoned', text: 'x' } }), { registry }).every((card) => card.formKind === 'poisoned'), true);
});

/* ------------------------------------------------------------------ */
/* Applying a conversion / cure                                         */
/* ------------------------------------------------------------------ */

test('applyConversion moves the victim to their card, onto the converter\'s side, still active', () => {
    const state = withMethods(world(), redraw);
    const result = applyConversion(state, { characterId: AURELIA, methodId: 'redraw', turn: 7 }, CONTEXT);
    assert.equal(result.ok, true);
    assert.deepEqual(result.followUps, []);
    const aurelia = result.state.characters[AURELIA];
    assert.equal(aurelia.formId, AURELIA_CORRUPTED);
    assert.deepEqual(aurelia.conversion, { methodId: 'redraw', ownerId: CLAIRE, turn: 7 });
    assert.equal(aurelia.side, 'villain');
    assert.equal(aurelia.status, 'active');
    assert.equal(validateWorldState(result.state).ok, true, JSON.stringify(validateWorldState(result.state).errors));
    assert.equal(result.state.recentEvents.at(-1).tags.includes('conversion'), true);
});

test('a captured victim becomes active once converted', () => {
    const state = withMethods(setCharacter(world(), AURELIA, { status: 'captured' }), redraw);
    const result = applyConversion(state, { characterId: AURELIA, methodId: 'redraw' }, CONTEXT);
    assert.equal(result.state.characters[AURELIA].status, 'active');
});

test('without a card of the kind the conversion is recorded and a card is requested', () => {
    const infect = method({ id: 'infect', becomes: { formKind: 'infected', text: 'x' } });
    const state = withMethods(world(), infect);
    const result = applyConversion(state, { characterId: AURELIA, methodId: 'infect' }, CONTEXT);
    assert.equal(result.ok, true);
    assert.deepEqual(result.followUps, [{ type: 'generate-conversion-form', characterId: AURELIA, methodId: 'infect', formKind: 'infected' }]);
    assert.equal(result.state.characters[AURELIA].formId, AURELIA, 'form unchanged until the card exists');
    assert.equal(result.state.characters[AURELIA].conversion.methodId, 'infect');
    assert.equal(result.state.characters[AURELIA].side, 'villain');
});

test('an unknown method or character is a reason, not an exception', () => {
    const state = withMethods(world(), redraw);
    assert.match(applyConversion(state, { characterId: AURELIA, methodId: 'nope' }, CONTEXT).reason, /unknown-method/);
    assert.match(applyConversion(state, { characterId: 'nobody', methodId: 'redraw' }, CONTEXT).reason, /unknown-character/);
    assert.match(applyCure(state, { characterId: AURELIA, methodId: 'nope' }, CONTEXT).reason, /unknown-method/);
});

test('applyCure clears the conversion and goes back to the base card and side', () => {
    const state = withMethods(world(), redraw);
    const converted = applyConversion(state, { characterId: AURELIA, methodId: 'redraw' }, CONTEXT).state;
    const cured = applyCure(converted, { characterId: AURELIA, methodId: 'redraw' }, CONTEXT);
    assert.equal(cured.ok, true);
    const aurelia = cured.state.characters[AURELIA];
    assert.equal(aurelia.formId, AURELIA);
    assert.equal(aurelia.conversion, undefined);
    assert.equal(aurelia.side, 'hero');
    assert.equal(aurelia.status, 'active');
    assert.equal(validateWorldState(cured.state).ok, true);
});

test('a cure with no declared way back still returns them to their own card', () => {
    const state = withMethods(world(), redraw);
    const noWayBack = { registry, formGroups, formRules: baseRules };
    const converted = applyConversion(state, { characterId: AURELIA, methodId: 'redraw' }, noWayBack).state;
    assert.equal(converted.characters[AURELIA].formId, AURELIA_CORRUPTED);
    const cured = applyCure(converted, { characterId: AURELIA, methodId: 'redraw' }, noWayBack).state;
    assert.equal(cured.characters[AURELIA].conversion, undefined);
    assert.equal(cured.characters[AURELIA].side, 'hero');
    assert.equal(cured.characters[AURELIA].formId, AURELIA);
    assert.match(cured.recentEvents.at(-1).summary, /is cured of/);
});

test('a cure TRANSFORM without a rule only reaches a base or cleansed card of the same group', () => {
    const state = withMethods(world(), redraw);
    const noWayBack = { registry, formGroups, formRules: baseRules };
    const converted = applyConversion(state, { characterId: AURELIA, methodId: 'redraw' }, noWayBack).state;
    // Without the cure flag the reducer still refuses an undeclared move back.
    assert.throws(() => applyWorldEvents(converted, [{ type: 'TRANSFORM', characterId: AURELIA, formId: AURELIA }], noWayBack), /no declared rule/);
    // A cure flag does not open a move to another group's card.
    assert.throws(() => applyWorldEvents(converted, [{ type: 'TRANSFORM', characterId: AURELIA, formId: CLAIRE, cure: true }], noWayBack));
});

test('a cure prefers the group\'s cleansed card where one exists', () => {
    const state = withMethods(world(), redraw);
    const ctx = { registry, formGroups, formRules };
    const marked = setCharacter(state, CLAIRE, { conversion: { methodId: 'redraw', ownerId: VAIVA, turn: 0 } });
    const cured = applyCure(marked, { characterId: CLAIRE, methodId: 'redraw' }, ctx).state;
    assert.equal(cured.characters[CLAIRE].formId, CLAIRE_CLEANSED);
    assert.equal(cured.characters[CLAIRE].side, 'hero');
    assert.equal(cured.characters[CLAIRE].conversion, undefined);
});

test('a method that makes cleansed cards is cured back to the base card, not the cleansed one', () => {
    const cleanse = method({ id: 'cleanse', name: 'Cleansing', ownerId: VAIVA, helperIds: [], becomes: { formKind: 'cleansed', text: 'Purified.' }, cure: { byIds: [], how: 'Recorrupt them.' } });
    const state = withMethods(world(), cleanse);
    const converted = applyConversion(state, { characterId: CLAIRE, methodId: 'cleanse' }, CONTEXT).state;
    assert.equal(converted.characters[CLAIRE].formId, CLAIRE_CLEANSED);
    assert.equal(converted.characters[CLAIRE].side, 'hero');
    const cured = applyCure(converted, { characterId: CLAIRE, methodId: 'cleanse' }, CONTEXT).state;
    assert.equal(cured.characters[CLAIRE].formId, CLAIRE);
    assert.equal(cured.characters[CLAIRE].side, 'villain');
});

test('the player as a victim: one stage per conversion, a cure resets it', () => {
    const state = withMethods(world(), redraw);
    for (const target of ['player']) {
        const once = applyConversion(state, { characterId: target, methodId: 'redraw' }, CONTEXT);
        assert.deepEqual(once.state.player.corruption, { stage: 1, progress: 0, source: 'redraw' });
        const twice = applyConversion(once.state, { characterId: target, methodId: 'redraw' }, CONTEXT);
        assert.equal(twice.state.player.corruption.stage, 2);
        const cured = applyCure(twice.state, { characterId: target, methodId: 'redraw' }, CONTEXT);
        assert.deepEqual(cured.state.player.corruption, { stage: 0, progress: 0, source: null });
    }
});

test('the canon player is converted through their corruption, and the mirror follows', () => {
    const state = withMethods(world(s1, { identity: 'canon', characterId: VAIVA }), redraw);
    const result = applyConversion(state, { characterId: VAIVA, methodId: 'redraw' }, CONTEXT);
    assert.equal(result.state.characters[VAIVA].corruption.stage, 1);
    assert.equal(result.state.player.corruption.source, 'redraw');
    assert.equal(result.state.characters[VAIVA].conversion, undefined, 'the player has no NPC conversion record');
    assert.equal(result.state.characters[VAIVA].formId, VAIVA, 'the card is left to the bad end');
    assert.equal(validateWorldState(result.state).ok, true);
});

test('SET_CONVERSION validates what it is given, and the document validator checks the record', () => {
    const state = world();
    assert.throws(() => applyWorldEvents(state, [{ type: 'SET_CONVERSION', characterId: AURELIA, conversion: { methodId: 'x' } }], CONTEXT), /conversion must be/);
    assert.throws(() => applyWorldEvents(state, [{ type: 'SET_CONVERSION', characterId: AURELIA, side: 'nope' }], CONTEXT), /not a side/);
    assert.throws(() => applyWorldEvents(state, [{ type: 'SET_CONVERSION', characterId: 'nobody', conversion: null }], CONTEXT), /Unknown character/);
    assert.throws(() => applyWorldEvents(state, [{ type: 'SET_CONVERSION', characterId: 'player', corruption: { stage: 'x' } }], CONTEXT), /corruption must be/);
    const bad = setCharacter(state, AURELIA, { conversion: { methodId: 'x' } });
    assert.equal(validateWorldState(bad).ok, false);
    assert.equal(validateWorldState(setCharacter(state, AURELIA, { conversion: null })).ok, true);
});

/* ------------------------------------------------------------------ */
/* Tracker ops                                                          */
/* ------------------------------------------------------------------ */

const fate = (characterId, outcome, extra = {}) => ({
    kind: 'fate', characterId, outcome, confidence: 0.9, evidence: 'the redraw takes', ...extra,
});

test('converted and cured need a methodId of a method in play', () => {
    const state = withMethods(world(), redraw);
    assert.match(normalizeOp(fate(AURELIA, 'converted'), state).reason, /unknown-method/);
    assert.match(normalizeOp(fate(AURELIA, 'converted', { methodId: 'nope' }), state).reason, /unknown-method/);
    assert.equal(normalizeOp(fate(AURELIA, 'converted', { methodId: 'redraw' }), state).ok, true);
    assert.equal(normalizeOp(fate(CLAIRE, 'converted', { methodId: 'redraw' }), state).reason, 'method-owner');
    // A dead owner takes the method out of play.
    const gone = setCharacter(state, CLAIRE, { status: 'dead', alive: false });
    assert.match(normalizeOp(fate(AURELIA, 'converted', { methodId: 'redraw' }), gone).reason, /unknown-method/);

    assert.equal(normalizeOp(fate(AURELIA, 'cured', { methodId: 'redraw' }), state).reason, 'not-converted');
    const converted = setCharacter(state, AURELIA, { conversion: { methodId: 'redraw', ownerId: CLAIRE, turn: 0 } });
    assert.equal(normalizeOp(fate(AURELIA, 'cured', { methodId: 'redraw' }), converted).ok, true);
    assert.equal(normalizeOp(fate(AURELIA, 'converted', { methodId: 'redraw' }), converted).reason, 'already-converted');
    const noCure = withMethods(world(), method({ cure: null }));
    assert.equal(normalizeOp(fate(AURELIA, 'cured', { methodId: 'redraw' }), noCure).reason, 'no-cure');
});

test('converted and cured are major ops: held, then applied on Keep, dropped on Set aside', () => {
    const state = withMethods(world(), redraw);
    const plan = planOps({ ops: [fate(AURELIA, 'converted', { methodId: 'redraw' })], state });
    assert.equal(plan.pending.length, 1);
    assert.equal(plan.apply.length, 0);
    const held = addPendingOps(state, plan.pending);
    assert.match(held.flags.pendingOps[0].summary, /Aurelia|Longshot/i);
    assert.match(held.flags.pendingOps[0].summary, /converted/);

    const kept = resolvePendingOp(held, held.flags.pendingOps[0].id, true, { context: CONTEXT });
    assert.equal(kept.ok, true);
    assert.equal(kept.state.characters[AURELIA].formId, AURELIA_CORRUPTED);
    assert.equal(kept.state.characters[AURELIA].conversion.methodId, 'redraw');
    assert.equal(kept.state.characters[AURELIA].conversion.ownerId, CLAIRE);

    const aside = resolvePendingOp(held, held.flags.pendingOps[0].id, false, { context: CONTEXT });
    assert.equal(aside.accepted, false);
    assert.equal(aside.state.characters[AURELIA].conversion, undefined);

    const curePlan = planOps({ ops: [fate(AURELIA, 'cured', { methodId: 'redraw' })], state: kept.state });
    assert.equal(curePlan.pending.length, 1);
    const heldCure = addPendingOps(kept.state, curePlan.pending);
    const cured = resolvePendingOp(heldCure, heldCure.flags.pendingOps[0].id, true, { context: CONTEXT });
    assert.equal(cured.state.characters[AURELIA].conversion, undefined);
    assert.equal(cured.state.characters[AURELIA].formId, AURELIA);
});

test('a conversion whose card cannot be reached still counts and says why they keep their form', () => {
    const state = withMethods(world(), redraw);
    // Cards known but no rules supplied: the move is refused by the reducer.
    const result = applyOps(state, [normalizeOp(fate(AURELIA, 'converted', { methodId: 'redraw' }), state).op], { context: { registry, formGroups } });
    assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
    assert.equal(result.state.characters[AURELIA].conversion.methodId, 'redraw');
    assert.equal(result.state.characters[AURELIA].formId, AURELIA);
    assert.match(result.state.recentEvents.at(-1).summary, /keeps their current form/);
});

test('a conversion whose method vanished fails cleanly', () => {
    const state = world();
    const result = applyOps(state, [{ kind: 'conversion', characterId: AURELIA, methodId: 'gone', confidence: 1, evidence: '' }], { context: CONTEXT });
    assert.equal(result.failed.length, 1);
    assert.match(result.failed[0].error, /unknown method/);
});

test('knighted maps to converted by the knighting method; without one it keeps its old rules', () => {
    const knighting = method({
        id: 'rose-knighting', name: 'Rose Knighting', ownerId: 's1dark.carol.bleeding-heart', helperIds: [], factionId: 'clarity',
        becomes: { formKind: 'knighted', text: 'A rose knight.' }, cure: null,
    });
    const dark = withMethods(world(s1dark), knighting);
    const AKUI = 's1dark.akui.koden.cyber.sakura';
    const HEART_ATTACK = 's1dark.heart.attack.knighted.cyber.sakura';
    assert.equal(knightingMethod(dark, AKUI).id, 'rose-knighting');
    assert.equal(knightingMethod(dark, 's1dark.carol.bleeding-heart'), null, 'the owner cannot be knighted by their own method');
    const op = normalizeOp(fate(AKUI, 'knighted'), dark);
    assert.equal(op.op.outcome, 'converted');
    assert.equal(op.op.methodId, 'rose-knighting');
    const result = applyOps(dark, [op.op], { context: { registry, formGroups, formRules: baseRules, knightFormKind: 'knighted' } });
    assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
    assert.equal(result.state.characters[AKUI].formId, HEART_ATTACK);
    assert.equal(result.state.characters[AKUI].conversion.methodId, 'rose-knighting');
    assert.equal(result.state.characters[AKUI].status, 'active');
    assert.equal(result.state.recentEvents.at(-1).tags.includes('knight'), true);

    // No method loaded: the old knighting rules.
    const legacy = normalizeOp(fate(AKUI, 'knighted'), world(s1dark));
    assert.equal(legacy.op.outcome, 'knighted');
    assert.equal(legacy.op.methodId, undefined);
});

test('conversion and cure offers: gated by the scene, queued once, kept or set aside', () => {
    const state = withMethods(world(), redraw);
    const away = queueConversionOffer(present(state, AURELIA), { characterId: AURELIA, methodId: 'redraw' });
    assert.equal(away.ok, false);
    assert.equal(away.reason, 'conversion-not-offerable');
    assert.match(queueConversionOffer(present(state, AURELIA, CLAIRE), { characterId: AURELIA, methodId: 'nope' }).reason, /unknown-method/);

    const near = present(state, AURELIA, CLAIRE);
    const queued = queueConversionOffer(near, { characterId: AURELIA, methodId: 'redraw' });
    assert.equal(queued.ok, true);
    assert.equal(queued.state.flags.pendingOps.length, 1);
    assert.equal(queued.state.flags.pendingOps[0].op.kind, 'conversion');
    assert.match(queued.state.flags.pendingOps[0].summary, /is converted by Redraw Corruption/);
    assert.equal(queueConversionOffer(queued.state, { characterId: AURELIA, methodId: 'redraw' }).reason, 'already-offered');

    const kept = resolvePendingOp(queued.state, queued.state.flags.pendingOps[0].id, true, { context: CONTEXT });
    assert.equal(kept.ok, true);
    assert.equal(kept.state.characters[AURELIA].formId, AURELIA_CORRUPTED);
    assert.equal(kept.state.characters[AURELIA].side, 'villain');

    const aside = resolvePendingOp(queued.state, queued.state.flags.pendingOps[0].id, false, { context: CONTEXT });
    assert.equal(aside.state.characters[AURELIA].conversion, undefined);
    assert.equal(aside.state.flags.pendingOps.length, 0);

    // The cure needs a curer here.
    assert.equal(queueCureOffer(present(kept.state, AURELIA), { characterId: AURELIA, methodId: 'redraw' }).reason, 'cure-not-offerable');
    const cureQueued = queueCureOffer(present(kept.state, AURELIA, VAIVA), { characterId: AURELIA, methodId: 'redraw' });
    assert.equal(cureQueued.ok, true);
    assert.match(cureQueued.state.flags.pendingOps[0].summary, /is cured of Redraw Corruption/);
    const cured = resolvePendingOp(cureQueued.state, cureQueued.state.flags.pendingOps[0].id, true, { context: CONTEXT });
    assert.equal(cured.state.characters[AURELIA].conversion, undefined);
    assert.equal(cured.state.characters[AURELIA].formId, AURELIA);
});

test('an offer aimed at the player adds a corruption stage on Keep', () => {
    const state = present(withMethods(world(), redraw), CLAIRE);
    const queued = queueConversionOffer(state, { characterId: 'player', methodId: 'redraw' });
    assert.equal(queued.ok, true);
    assert.match(queued.state.flags.pendingOps[0].summary, /You fall under Redraw Corruption/);
    const kept = resolvePendingOp(queued.state, queued.state.flags.pendingOps[0].id, true, { context: CONTEXT });
    assert.equal(kept.state.player.corruption.stage, 1);
    assert.equal(kept.state.player.corruption.source, 'redraw');
    const cureQueued = queueCureOffer(present(kept.state, VAIVA), { characterId: 'player', methodId: 'redraw' });
    assert.equal(cureQueued.ok, true);
    assert.match(cureQueued.state.flags.pendingOps[0].summary, /You are freed of Redraw Corruption/);
});

test('normalizeConversionOp rejects bad shapes and describeOp reads well', () => {
    const state = withMethods(world(), redraw);
    assert.equal(normalizeConversionOp({ kind: 'fate' }, state).ok, false);
    assert.match(normalizeConversionOp({ kind: 'cure', characterId: 'nobody', methodId: 'redraw' }, state).reason, /unknown-character/);
    assert.match(normalizeConversionOp({ kind: 'cure', characterId: AURELIA, methodId: 'x' }, state).reason, /unknown-method/);
    const ok = normalizeConversionOp({ kind: 'cure', characterId: AURELIA, methodId: 'redraw' }, state);
    assert.equal(ok.ok, true);
    assert.equal(describeOp(ok.op, state), `${state.characters[AURELIA].displayName} is cured of Redraw Corruption`);
});

test('the tracker prompt lists the methods in play, words only', () => {
    const state = withMethods(world(), redraw);
    const prompt = buildStateTrackerPrompt({ state, message: 'x' });
    assert.match(prompt, /Corruption methods in play/);
    assert.match(prompt, /- redraw \(Redraw Corruption, by .*\): A hypnotic redraw/);
    assert.match(prompt, /requires: Needs the victim within reach/);
    assert.match(prompt, /cure: Colorgarde washes/);
    assert.match(prompt, /converted, cured/);
    assert.doesNotMatch(buildStateTrackerPrompt({ state: world(), message: 'x' }), /Corruption methods in play/);
});

/* ------------------------------------------------------------------ */
/* The Form Architect                                                   */
/* ------------------------------------------------------------------ */

const generatedForm = {
    displayName: 'Whatever The Agent Called Her',
    side: 'hero',
    formKind: 'something-else',
    appearance: 'Skin traced with sickly green veins.',
    attire: 'Torn white lab coat.',
    personality: 'Feverish.',
    speech: 'Hoarse.',
    abilities: ['Spread'],
    skills: ['Chemistry'],
    traits: ['Carrier'],
    likes: ['Company'],
    dislikes: ['Cures'],
    goals: ['Spread'],
    notes: 'Changed.',
    transformationSummary: 'The infection remade her',
};

function storeFor(state) {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'corruption-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.setInitial(state);
    return store;
}

test('with no card the Form Architect is given the method, its owner, and reference cards, and pins the owner\'s side', async () => {
    const infect = method({ id: 'infect', name: 'Infection', how: 'A bite that carries the infection.', becomes: { formKind: 'infected', text: 'They carry the infection and spread it.' } });
    let state = withMethods(world(), infect);
    state = setCharacter(state, TINDUR, { conversion: { methodId: 'infect', ownerId: CLAIRE, turn: 0 }, appearance: 'Grey gills and a bitten grin.' });
    const converted = applyConversion(state, { characterId: AURELIA, methodId: 'infect' }, CONTEXT);
    const store = storeFor(converted.state);
    let seenPrompt = '';
    const formArchitect = createFormArchitect({
        runner: { runAgent: async ({ prompt }) => { seenPrompt = prompt; return generatedForm; } },
        getSettings: () => ({ agents: { formArchitect: { enabled: true } }, contentTone: 'restrained' }),
    });
    const outcome = await generateKnightForm({
        store, formArchitect, followUp: converted.followUps[0], season: s1, context: { ...CONTEXT, profiles },
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const aurelia = store.get().characters[AURELIA];
    assert.equal(aurelia.formId, knightFormId(AURELIA, 'infected'));
    assert.equal(aurelia.formKind, 'infected');
    assert.equal(aurelia.side, 'villain', 'the owner\'s side, not what the agent wrote');
    assert.match(aurelia.displayName, /\(Infected\)$/);
    assert.equal(aurelia.conversion.methodId, 'infect', 'the conversion stays recorded');

    assert.match(seenPrompt, /## Corruption method/);
    assert.match(seenPrompt, /They carry the infection and spread it/);
    assert.match(seenPrompt, /A bite that carries the infection/);
    assert.match(seenPrompt, new RegExp(state.characters[CLAIRE].displayName));
    assert.match(seenPrompt, /## Reference cards/);
    assert.match(seenPrompt, /Grey gills and a bitten grin/);
    assert.match(seenPrompt, /Content tone: restrained/);
});

test('the Form Architect prompt carries the content tone, and the method block only for conversions', () => {
    assert.match(buildFormArchitectPrompt({ settings: {} }), /Content tone: suggestive/);
    assert.match(buildFormArchitectPrompt({ settings: { contentTone: 'mature' } }), /Content tone: mature/);
    assert.doesNotMatch(buildFormArchitectPrompt({ settings: {} }), /## Corruption method/);
    assert.match(buildFormArchitectPrompt({ settings: {}, method: { name: 'X' }, references: [] }), /## Corruption method/);
});

test('a generation for a method that is gone leaves a note and no form', async () => {
    const store = storeFor(world());
    const outcome = await generateKnightForm({
        store,
        formArchitect: createFormArchitect({ runner: { runAgent: async () => generatedForm }, getSettings: () => ({}) }),
        followUp: { type: 'generate-conversion-form', characterId: AURELIA, methodId: 'gone', formKind: 'infected' },
        season: s1,
        context: CONTEXT,
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'unknown-method');
    assert.equal(store.get().characters[AURELIA].formId, AURELIA);
});

/* ------------------------------------------------------------------ */
/* The world tick                                                        */
/* ------------------------------------------------------------------ */

test('a converted character keeps moving off-screen; "corrupted" alone stays terminal', async () => {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'corruption-tick', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season: s1, registry, factions, locations, formGroups, formRules, chatId: 'corruption-tick', player: { identity: 'custom' }, now: 1700000000000,
    });
    const more = structuredClone(agendas);
    more.defaults.maxNpcMovesPerTick = 10;
    const tick = createWorldTick({
        store,
        getSeason: () => s1,
        getSettings: () => ({}),
        loadData: async () => ({ agendas: more, locations }),
        log: () => {},
    });
    await tick.run();
    // Everyone else is out of the picture; Vaiva is converted, Tindur is plain corrupted.
    let state = store.get();
    const characters = { ...state.characters };
    for (const id of Object.keys(characters)) {
        if (![VAIVA, TINDUR].includes(id)) characters[id] = { ...characters[id], status: 'dead', alive: false };
    }
    characters[VAIVA] = { ...characters[VAIVA], status: 'corrupted', conversion: { methodId: 'redraw', ownerId: CLAIRE, turn: 0 } };
    characters[TINDUR] = { ...characters[TINDUR], status: 'corrupted' };
    state = {
        ...state,
        characters,
        scene: { ...state.scene, present: [] },
        meta: {
            ...state.meta,
            inGameDate: addDays(state.meta.inGameDate, 1),
            storyTurn: state.meta.storyTurn + 5,
            turn: state.meta.turn + 5,
        },
    };
    store.replace(state);
    const result = await tick.run();
    const moved = result.events.filter((event) => event.type === 'MOVE_CHARACTER').map((event) => event.characterId);
    assert.deepEqual(moved, [VAIVA]);
});

/* ------------------------------------------------------------------ */
/* Older chats                                                           */
/* ------------------------------------------------------------------ */

test('older chats: a corrupted character is given the conversion of the method that matches their card', () => {
    const knighting = method({ id: 'knighting', ownerId: CLAIRE, helperIds: [], becomes: { formKind: 'knighted', text: 'x' } });
    const main = method({ id: 'main', ownerId: CLAIRE, helperIds: [], becomes: { formKind: 'infected', text: 'x' } });
    let state = world();
    state = setCharacter(state, AURELIA, { formId: AURELIA_CORRUPTED, status: 'corrupted' });
    state = setCharacter(state, TINDUR, { status: 'corrupted' });
    const result = adoptCorruptedConversions(state, { registry, methods: [main, redraw, knighting] });
    assert.equal(result.changed, true);
    assert.deepEqual(result.adopted.sort(), [AURELIA, TINDUR].sort());
    assert.equal(result.state.characters[AURELIA].conversion.methodId, 'redraw', 'the card kind (corrupted) picks the method');
    assert.equal(result.state.characters[TINDUR].conversion.methodId, 'main', 'no matching card: the main method');
    assert.equal(result.state.characters[AURELIA].status, 'active');
    assert.equal(result.state.characters[AURELIA].conversion.ownerId, CLAIRE);
    assert.equal(state.characters[AURELIA].status, 'corrupted', 'the input is not mutated');
    assert.equal(validateWorldState(result.state).ok, true);

    const again = adoptCorruptedConversions(result.state, { registry, methods: [main, redraw, knighting] });
    assert.equal(again.changed, false, 'idempotent');
    assert.equal(again.state, result.state);
});

test('the migration waits for the methods and leaves the player and healthy characters alone', () => {
    let state = world(s1, { identity: 'canon', characterId: VAIVA });
    state = setCharacter(state, TINDUR, { status: 'corrupted' });
    state = setCharacter(state, VAIVA, { status: 'corrupted' });
    const waiting = adoptCorruptedConversions(state, { registry, methods: [] });
    assert.equal(waiting.changed, false);
    assert.equal(waiting.pending, true);
    const done = adoptCorruptedConversions(state, { registry, methods: [redraw] });
    assert.deepEqual(done.adopted, [TINDUR]);
    assert.equal(done.state.characters[VAIVA].status, 'corrupted', 'the player is not an NPC conversion');
    const clean = adoptCorruptedConversions(world(), { registry, methods: [redraw] });
    assert.equal(clean.changed, false);
    assert.equal(clean.pending, false);
});

test('with the registry loaded the migration uses the shipped methods in play', () => {
    // No shipped data on this branch: nothing is in play and the run stays pending.
    const state = setCharacter(world(), TINDUR, { status: 'corrupted' });
    const result = adoptCorruptedConversions(state, { registry });
    assert.equal(result.changed, false);
    assert.equal(result.pending, true);
    const withChat = adoptCorruptedConversions(withMethods(state, redraw), { registry });
    assert.equal(withChat.state.characters[TINDUR].conversion.methodId, 'redraw');
});

test('a byAffection cure is offered when the affection of a victim with the player rises to close', () => {
    const thaw = method({ id: 'thaw', cure: { byIds: [], how: 'A close bond thaws them.', byAffection: true } });
    assert.equal(thaw.cure.byAffection, true);
    assert.equal(method().cure.byAffection, undefined);
    const state = setCharacter(withMethods(world(), thaw, redraw), AURELIA, { conversion: { methodId: 'thaw', ownerId: CLAIRE, turn: 0 } });
    const up = { a: 'player', b: AURELIA, scale: 'affection', from: 'fond', to: 'close' };
    assert.deepEqual(affectionCureOffers(state, [up]), [{ characterId: AURELIA, methodId: 'thaw' }]);
    // Another scale, a lower stage, or a method without the flag offers nothing.
    assert.deepEqual(affectionCureOffers(state, [{ ...up, scale: 'affinity', from: 'uncertain', to: 'loyal' }]), []);
    assert.deepEqual(affectionCureOffers(state, [{ ...up, from: 'indifferent', to: 'fond' }]), []);
    const redrawn = setCharacter(state, AURELIA, { conversion: { methodId: 'redraw', ownerId: CLAIRE, turn: 0 } });
    assert.deepEqual(affectionCureOffers(redrawn, [up]), []);
    // The offer queues with no curer present, since the bond is the cure.
    const queued = queueCureOffer(state, { characterId: AURELIA, methodId: 'thaw' });
    assert.equal(queued.ok, true);
});
