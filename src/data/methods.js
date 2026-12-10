/**
 * Corruption methods: the shipped ones from `data/corruption/methods.json`
 * plus any added during play (`flags.methods`). The record shape and its
 * normalizer live in the phase 5 contract (`normalizeMethod`).
 *
 * The loader never throws for a missing file: no shipped methods is a valid
 * (if quiet) world, so every caller can run before the data exists.
 */

import { normalizeMethod } from '../core/phase5-contract.js';

export const METHODS_URL = new URL('../../data/corruption/methods.json', import.meta.url);

let cached = null;
let inFlight = null;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalize a methods document (`{ methods: [...] }`) into shipped methods.
 * Invalid entries and duplicate ids are dropped; `errors` says why.
 */
export function normalizeMethods(document) {
    const errors = [];
    const methods = [];
    const seen = new Set();
    const list = isObject(document) && Array.isArray(document.methods) ? document.methods : [];
    if (!isObject(document) || !Array.isArray(document.methods)) {
        errors.push({ path: 'methods', message: 'must be an array' });
    }
    list.forEach((raw, index) => {
        const method = normalizeMethod({ ...(isObject(raw) ? raw : {}), origin: 'data' });
        if (!method) {
            errors.push({ path: `methods[${index}]`, message: 'needs id or name, ownerId, how and becomes.formKind' });
            return;
        }
        if (seen.has(method.id)) {
            errors.push({ path: `methods[${index}].id`, message: `duplicate id ${method.id}` });
            return;
        }
        seen.add(method.id);
        methods.push(method);
    });
    return { methods, errors };
}

/** Fetch and cache the shipped methods. Resolves to [] when the file is missing or invalid. */
export async function loadShippedMethods({ fetchImpl = globalThis.fetch } = {}) {
    if (cached) return cached;
    if (typeof fetchImpl !== 'function') return [];
    if (!inFlight) {
        inFlight = (async () => {
            try {
                const response = await fetchImpl(METHODS_URL.href);
                if (!response || response.ok === false) return [];
                const { methods } = normalizeMethods(await response.json());
                cached = Object.freeze(methods);
                return cached;
            } catch {
                return [];
            }
        })().finally(() => {
            inFlight = null;
        });
    }
    return inFlight;
}

export function clearMethodsCache() {
    cached = null;
    inFlight = null;
}

/** The cached shipped methods, or [] before the first load. */
export function shippedMethods() {
    return cached ?? [];
}

/** Methods saved in the chat (`flags.methods`), normalized with origin 'chat'. */
export function chatMethods(state) {
    const list = Array.isArray(state?.flags?.methods) ? state.flags.methods : [];
    return list.map((raw) => normalizeMethod({ ...(isObject(raw) ? raw : {}), origin: 'chat' })).filter(Boolean);
}

/** Shipped plus chat methods; a chat method replaces a shipped one with the same id. */
export function allMethods(state, shipped = shippedMethods()) {
    const byId = new Map();
    for (const method of shipped) byId.set(method.id, method);
    for (const method of chatMethods(state)) byId.set(method.id, method);
    return [...byId.values()];
}

function ownerInStory(state, ownerId) {
    if (ownerId === 'player') {
        return state?.player?.identity !== 'canon';
    }
    const character = state?.characters?.[ownerId];
    return isObject(character) && character.alive !== false && character.status !== 'dead';
}

/** Methods whose owner is in the story (exists and is not dead). */
export function methodsInPlay(state, shipped = shippedMethods()) {
    return allMethods(state, shipped).filter((method) => ownerInStory(state, method.ownerId));
}

export function methodById(methods, id) {
    return (Array.isArray(methods) ? methods : []).find((method) => method.id === id) ?? null;
}

export function methodsOwnedBy(methods, ownerId) {
    return (Array.isArray(methods) ? methods : []).filter((method) => method.ownerId === ownerId);
}

/**
 * The season's main method: the first method in play (data order, so
 * methods.json lists each season's main method first) whose owner is not the
 * player. Used to give older chats a source. Null when none is in play.
 */
export function seasonMainMethod(state, shipped = shippedMethods()) {
    const playerId = state?.player?.identity === 'canon' ? state.player.characterId : 'player';
    return methodsInPlay(state, shipped).find((method) => method.ownerId !== playerId) ?? null;
}
