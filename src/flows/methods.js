/**
 * Corruption methods added during play (phase 5, step 8).
 *
 * Pure state helpers shared by the drafter hook, the Keep / Set aside op and
 * the Codex editor:
 *
 * - `hasConvertingPower(character)`: does a power read as turning people?
 * - `methodDraftCandidates(state)`: characters worth one draft, each at most
 *   once ever (`flags.methodDrafts.checked[characterId] = true`).
 * - `keepChatMethod` / `dropChatMethod`: write `flags.methods` (origin 'chat').
 * - `validateMethodForm`: the editor's save check, through `normalizeMethod`.
 * - `methodExport`: a method in the shape of `data/corruption/methods.json`.
 *
 * Browser-safe: no IO.
 */

import {
    CONVERSION_FORM_KINDS,
    PLAYER_MAX_STAGE,
    normalizeMethod,
    playerOwnerId,
    slugify,
} from '../core/phase5-contract.js';
import { allMethods, chatMethods, methodsOwnedBy } from '../data/methods.js';

export const MAX_CHAT_METHODS = 40;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function text(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

/** Words that read as converting people. */
export const CONVERTING_PATTERN = new RegExp([
    '\\bconvert(?:s|ed|ing)?\\b',
    '\\benthrall\\w*',
    '\\bbrainwash\\w*',
    '\\bhypnot\\w*',
    '\\bmesmeri[sz]\\w*',
    '\\bmind[- ]?control\\w*',
    '\\bcurs(?:e|es|ed|ing)\\b',
    '\\bthrall\\w*',
    '\\bcorrupt\\w*',
    '\\binfect\\w*',
    '\\benslav\\w*',
    '\\bturns? (?:someone|people|others|anyone|victims?|them|her|him|enemies|foes)\\b',
    '\\bknight(?:s|ed|ing)?\\b',
    '\\bconditioning\\b',
    '\\bindoctrinat\\w*',
].join('|'), 'i');

const CONVERTING_TYPES = new Set(['control', 'transformation']);

/**
 * True when one of the character's powers (type control or transformation),
 * or an untyped ability line, uses converting language.
 */
export function hasConvertingPower(character) {
    if (!isObject(character)) return false;
    const powers = asArray(character.powers).filter(isObject);
    for (const power of powers) {
        if (CONVERTING_TYPES.has(power.type) && CONVERTING_PATTERN.test(`${text(power.name)} ${text(power.description)}`)) {
            return true;
        }
    }
    // Older chats keep only ability lines (no types).
    if (powers.length === 0) {
        return asArray(character.abilities).some((line) => typeof line === 'string' && CONVERTING_PATTERN.test(line));
    }
    return false;
}

/** `flags.methodDrafts`, always `{ checked: {} }` shaped. */
export function readMethodDrafts(state) {
    const raw = state?.flags?.methodDrafts;
    return { checked: isObject(raw?.checked) ? { ...raw.checked } : {} };
}

export function isMethodChecked(state, characterId) {
    return readMethodDrafts(state).checked[characterId] === true;
}

/** Mark a character as checked (kept, set aside or failed: never drafted again). */
export function markMethodChecked(state, characterId) {
    if (!characterId || isMethodChecked(state, characterId)) return state;
    const drafts = readMethodDrafts(state);
    drafts.checked[characterId] = true;
    return { ...state, flags: { ...(state.flags ?? {}), methodDrafts: drafts } };
}

function isInStory(character) {
    return isObject(character) && character.alive !== false && character.status !== 'dead';
}

/**
 * Characters that should get a draft now: in the story, alive, owning no
 * method, never checked, with a converting power. Character order.
 */
export function methodDraftCandidates(state, shipped) {
    const methods = shipped === undefined ? allMethods(state) : allMethods(state, shipped);
    // Owners and helpers both already have a method: a helper of the
    // season's program (Crystal Cat for Claire's) is not drafted their own.
    const agents = new Set(methods.flatMap((method) => [method.ownerId, ...(method.helperIds ?? [])]));
    const drafts = readMethodDrafts(state);
    return Object.entries(isObject(state?.characters) ? state.characters : {})
        .filter(([id, character]) => isInStory(character)
            && !agents.has(id)
            && !agents.has(character?.formId)
            && drafts.checked[id] !== true
            && hasConvertingPower(character))
        .map(([id]) => id);
}

/** True when a drafted method is already waiting for Keep / Set aside. */
export function hasPendingMethod(state) {
    return asArray(state?.flags?.pendingOps).some((entry) => entry?.op?.kind === 'method');
}

/* ------------------------------------------------------------------ */
/* Keep / Set aside                                                    */
/* ------------------------------------------------------------------ */

/**
 * Keep: push the normalized method (origin 'chat') into `flags.methods`; a
 * chat method with the same id is replaced. Returns the same state when the
 * method is unusable.
 */
export function keepChatMethod(state, raw) {
    const method = normalizeMethod({ ...(isObject(raw) ? raw : {}), origin: 'chat' });
    if (!method) return state;
    const list = asArray(state?.flags?.methods).filter(isObject);
    const index = list.findIndex((entry) => (normalizeMethod({ ...entry, origin: 'chat' })?.id) === method.id);
    const next = index >= 0
        ? list.map((entry, at) => (at === index ? method : entry))
        : [...list, method].slice(-MAX_CHAT_METHODS);
    return { ...state, flags: { ...(state.flags ?? {}), methods: next } };
}

/** Remove a chat method by id. */
export function dropChatMethod(state, methodId) {
    const list = asArray(state?.flags?.methods).filter(isObject);
    const next = list.filter((entry) => (normalizeMethod({ ...entry, origin: 'chat' })?.id) !== methodId);
    if (next.length === list.length) return state;
    return { ...state, flags: { ...(state.flags ?? {}), methods: next } };
}

/* ------------------------------------------------------------------ */
/* Editor                                                              */
/* ------------------------------------------------------------------ */

/** The owner id a method of the player carries (canon card id, else 'player'). */
export function playerMethodOwnerId(state) {
    return playerOwnerId(state);
}

/**
 * Validate the editor's fields into a method. `fields`:
 *   { name, how, requirements, formKind, becomesText, cureBy: [ids], cureHow,
 *     noCure, stageWords: [a, b, c] }
 * `existingId` is the id when editing. Returns `{ ok, method }` or
 * `{ ok: false, errors: [string] }`. A cure needs words; with none, the
 * method has no cure (and picked cure-givers are an error, not silently lost).
 */
export function validateMethodForm(fields, { ownerId, state = null, knownIds = null, existingId = null } = {}) {
    const errors = [];
    const input = isObject(fields) ? fields : {};
    const name = text(input.name);
    const how = text(input.how);
    const formKind = text(input.formKind);
    if (!ownerId) errors.push('A method needs an owner.');
    if (!name) errors.push('Give the method a name.');
    if (!how) errors.push('Say how it works.');
    if (!CONVERSION_FORM_KINDS.includes(formKind)) {
        errors.push(`Pick what victims become (${CONVERSION_FORM_KINDS.join(', ')}).`);
    }
    const stageWords = asArray(input.stageWords).map(text);
    const filled = stageWords.filter(Boolean);
    if (filled.length !== 0 && (filled.length !== PLAYER_MAX_STAGE || stageWords.length !== PLAYER_MAX_STAGE)) {
        errors.push(`Give all ${PLAYER_MAX_STAGE} stage words, or none to use the plain ones.`);
    }
    const known = knownIds ? new Set(knownIds) : null;
    const noCure = input.noCure === true;
    const cureBy = noCure ? [] : [...new Set(asArray(input.cureBy).map(text).filter(Boolean))]
        .filter((id) => !known || known.has(id));
    const cureHow = noCure ? '' : text(input.cureHow);
    if (!cureHow && cureBy.length > 0) {
        errors.push('Say how the cure works, or pick no cure.');
    }
    if (errors.length > 0) return { ok: false, errors };

    let id = existingId;
    if (!id) {
        const taken = new Set(allMethods(state).map((method) => method.id));
        const base = slugify(name) || 'method';
        id = base;
        for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    }
    const previous = existingId ? chatMethods(state).find((method) => method.id === existingId) : null;
    const method = normalizeMethod({
        id,
        name,
        ownerId,
        helperIds: previous?.helperIds ?? [],
        factionId: previous?.factionId ?? null,
        how,
        requirements: text(input.requirements),
        becomes: { formKind, text: text(input.becomesText) },
        cure: cureHow ? { byIds: cureBy, how: cureHow } : null,
        stageWords: filled.length === PLAYER_MAX_STAGE ? stageWords : [],
        origin: 'chat',
    });
    if (!method) return { ok: false, errors: ['That method could not be saved.'] };
    return { ok: true, method };
}

/** Editor fields from an existing method (the edit form's starting values). */
export function methodToFormFields(method) {
    return {
        name: method?.name ?? '',
        how: method?.how ?? '',
        requirements: method?.requirements ?? '',
        formKind: method?.becomes?.formKind ?? CONVERSION_FORM_KINDS[0],
        becomesText: method?.becomes?.text ?? '',
        cureBy: [...asArray(method?.cure?.byIds)],
        cureHow: method?.cure?.how ?? '',
        noCure: Boolean(method) && !method.cure,
        stageWords: method?.stageWords?.length === PLAYER_MAX_STAGE ? [...method.stageWords] : ['', '', ''],
    };
}

/** A method in the shape `data/corruption/methods.json` uses: no `origin`. */
export function methodExport(method) {
    if (!isObject(method)) return null;
    const { origin: _origin, ...rest } = method;
    return rest;
}

export function methodExportJson(method) {
    return JSON.stringify(methodExport(method), null, 2);
}

/** Methods one owner holds, shipped or chat. */
export function ownedMethods(state, ownerId, shipped) {
    const all = shipped === undefined ? allMethods(state) : allMethods(state, shipped);
    return methodsOwnedBy(all, ownerId);
}
