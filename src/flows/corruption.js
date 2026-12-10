/**
 * Conversion and cures for characters (phase 5: decisions M4, M5, M6).
 *
 * A corruption method (see `core/phase5-contract.js` and `data/methods.js`)
 * can convert a victim: they move to their card of the method's kind, join the
 * converter's side, and carry `character.conversion = { methodId, ownerId,
 * turn }`. A cure undoes it. For NPCs corruption is binary (converted or not);
 * for the player it is one corruption stage per conversion (the player's
 * `corruption` record, see `addCorruption`).
 *
 * This module is pure: it decides who may be offered a conversion, finds the
 * victim's card and reference cards, and builds the reducer events. Queueing
 * offers (Keep / Set aside) lives in `agents/tracker-ops.js`; writing a card
 * that does not exist yet is the Form Architect's job (`agents/knight-forms.js`).
 */

import { applyWorldEvents } from '../state/reducer.js';
import {
    PLAYER_MAX_STAGE,
    PROGRESS_PER_STAGE,
    addCorruption,
    clearedCorruption,
    methodAgents,
    normalizeConversion,
    playerOwnerId,
} from '../core/phase5-contract.js';
import { allMethods, methodById } from '../data/methods.js';
import { findFormOfKind } from '../data/knights.js';
import { buildFormIndex, isLegalTransform } from '../data/forms.js';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const GONE_STATUSES = Object.freeze(['dead', 'missing', 'lost', 'retired']);
const HELD_STATUSES = Object.freeze(['captured', 'imprisoned']);

/* ------------------------------------------------------------------ */
/* Who is who                                                          */
/* ------------------------------------------------------------------ */

/** True when `characterId` names the player ("player" or the canon character). */
export function isPlayerTarget(state, characterId) {
    if (characterId === 'player') return true;
    return state?.player?.identity === 'canon' && state.player.characterId === characterId;
}

/** The record that holds the player's corruption (canon card or custom persona). */
function playerRecord(state) {
    const player = state?.player;
    if (!isObject(player)) return null;
    return player.identity === 'canon' && player.characterId
        ? (state.characters?.[player.characterId] ?? player)
        : player;
}

function recordOf(state, characterId) {
    return isPlayerTarget(state, characterId) ? playerRecord(state) : (state?.characters?.[characterId] ?? null);
}

/** A display name for a character id, owner id or "player". */
export function ownerName(state, ownerId) {
    if (ownerId === 'player') return state?.player?.displayName ?? 'the player';
    return state?.characters?.[ownerId]?.displayName ?? ownerId;
}

/** The side a method's owner is on (the player's side for the player), or null. */
export function methodOwnerSide(state, method) {
    if (!method) return null;
    const record = method.ownerId === playerOwnerId(state) ? playerRecord(state) : state?.characters?.[method.ownerId];
    return typeof record?.side === 'string' ? record.side : null;
}

function isHere(state, id) {
    return asArray(state?.scene?.present).includes(id);
}

function agentAlive(state, id) {
    if (id === 'player') return true;
    const character = state?.characters?.[id];
    return !isObject(character) || (character.alive !== false && character.status !== 'dead');
}

/** The method id a character was converted by, or null (the player: their corruption source). */
/** Affection stages that count as a bond strong enough for a `byAffection` cure. */
export const AFFECTION_CURE_STAGES = Object.freeze(['close', 'smitten']);

/**
 * Cure offers owed to relationship crossings: a character converted by a
 * method whose cure is `byAffection`, whose affection with the player just
 * rose to close or smitten. Returns `[{ characterId, methodId }]`. Pure.
 */
export function affectionCureOffers(state, crossings, methods = null) {
    const list = Array.isArray(methods) ? methods : allMethods(state);
    const offers = [];
    for (const crossing of Array.isArray(crossings) ? crossings : []) {
        if (crossing?.scale !== 'affection' || !AFFECTION_CURE_STAGES.includes(crossing.to)) continue;
        for (const characterId of [crossing.a, crossing.b]) {
            if (isPlayerTarget(state, characterId)) continue;
            const methodId = convertedBy(state, characterId);
            const method = methodId ? methodById(list, methodId) : null;
            if (!method?.cure?.byAffection) continue;
            if (offers.some((offer) => offer.characterId === characterId)) continue;
            offers.push({ characterId, methodId });
        }
    }
    return offers;
}

export function convertedBy(state, characterId) {
    if (isPlayerTarget(state, characterId)) {
        const corruption = playerRecord(state)?.corruption;
        return corruption?.stage > 0 ? (corruption.source ?? null) : null;
    }
    return normalizeConversion(state?.characters?.[characterId]?.conversion)?.methodId ?? null;
}

/**
 * Is the victim held by the method's side? A captured (or imprisoned) victim
 * counts when they are kept somewhere the method's faction holds, or in the
 * same place as one of the method's agents.
 */
function heldByMethodSide(state, method, victim) {
    if (!HELD_STATUSES.includes(victim.status)) return false;
    const location = state?.locations?.[victim.locationId] ?? null;
    if (method.factionId && location?.factionId === method.factionId) return true;
    const me = playerOwnerId(state);
    return methodAgents(method).some((agentId) => (agentId === me
        ? victim.locationId === state?.scene?.locationId
        : state?.characters?.[agentId]?.locationId === victim.locationId));
}

/* ------------------------------------------------------------------ */
/* Offers                                                              */
/* ------------------------------------------------------------------ */

/**
 * May a conversion by `method` be offered for `victimId`? Only when the owner
 * or a helper is in the scene (the player counts when they own or help with
 * the method and the victim is in the player's scene), or the victim is
 * captured and held by the method's side. Never for the owner or a helper
 * themself, never for someone already converted by that method.
 */
export function canOfferConversion(state, method, victimId) {
    if (!method || !isObject(state) || typeof victimId !== 'string') return false;
    const player = isPlayerTarget(state, victimId);
    const victim = recordOf(state, victimId);
    if (!victim) return false;
    const me = playerOwnerId(state);
    const agents = methodAgents(method);
    if (agents.includes(player ? me : victimId)) return false;
    if (victim.alive === false || GONE_STATUSES.includes(victim.status)) return false;
    if (player) {
        const corruption = victim.corruption;
        if (corruption?.source === method.id && corruption.stage >= PLAYER_MAX_STAGE) return false;
    } else if (normalizeConversion(victim.conversion)?.methodId === method.id) {
        return false;
    }
    const agentHere = agents.some((agentId) => {
        if (agentId === me) return !player && isHere(state, victimId);
        return isHere(state, agentId) && agentAlive(state, agentId);
    });
    if (agentHere) return true;
    return !player && heldByMethodSide(state, method, victim);
}

/**
 * May a cure be offered for `victimId` under `method`? The method must have a
 * cure, the victim must be converted by it, and (when the cure names curers)
 * one of them must be in the scene, the player counting when they are one.
 */
export function canOfferCure(state, method, victimId) {
    if (!method?.cure || !isObject(state) || typeof victimId !== 'string') return false;
    const victim = recordOf(state, victimId);
    if (!victim || victim.alive === false || GONE_STATUSES.includes(victim.status)) return false;
    if (convertedBy(state, victimId) !== method.id) return false;
    const byIds = method.cure.byIds ?? [];
    if (byIds.length === 0) return true;
    const player = isPlayerTarget(state, victimId);
    const me = playerOwnerId(state);
    return byIds.some((curerId) => {
        if (curerId === (player ? me : victimId)) return false;
        if (curerId === me) return !player && isHere(state, victimId);
        return isHere(state, curerId) && agentAlive(state, curerId);
    });
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

/**
 * The victim's card of the method's kind: an authored card in their form
 * group, or one the Form Architect wrote earlier in this chat. Result shapes
 * are those of `findFormOfKind` (`source` 'active' | 'registry' | 'generated').
 * Null when none exists.
 */
export function conversionTargetCard(state, characterId, method, { registry = null, formGroups = null, formRules = null } = {}) {
    if (!method?.becomes?.formKind || isPlayerTarget(state, characterId)) return null;
    return findFormOfKind({
        state, characterId, registry, formGroups, formRules, formKind: method.becomes.formKind,
    });
}

/**
 * Other characters' cards of the method's kind, to show the Form Architect as
 * reference when the victim has no card of their own. Victims recorded with
 * the same method come first, then authored cards of that kind (this season's
 * first). Each is `{ id, name, side, formKind, description, methodId }`.
 */
export function referenceCards(state, characterId, method, { registry = null, profiles = null, limit = 3 } = {}) {
    const kind = method?.becomes?.formKind;
    if (!kind) return [];
    const out = [];
    const seen = new Set([characterId]);
    const described = (character) => clip(
        [character.appearance, character.outfit].filter(Boolean).join(' '),
        280,
    );
    for (const character of Object.values(isObject(state?.characters) ? state.characters : {})) {
        if (!isObject(character) || seen.has(character.charId)) continue;
        if (normalizeConversion(character.conversion)?.methodId !== method.id) continue;
        seen.add(character.charId);
        out.push({
            id: character.formId,
            name: character.displayName ?? character.charId,
            side: character.side ?? null,
            formKind: kind,
            description: described(character),
            methodId: method.id,
        });
    }
    const victim = state?.characters?.[characterId] ?? null;
    const own = new Set([victim?.formGroup, victim?.formId].filter(Boolean));
    const entries = asArray(registry?.entries)
        .filter((entry) => isObject(entry) && entry.formKind === kind && !own.has(entry.formGroup) && !own.has(entry.id))
        .sort((a, b) => Number(b.seasonId === state?.seasonId) - Number(a.seasonId === state?.seasonId)
            || String(a.id).localeCompare(String(b.id)));
    for (const entry of entries) {
        if (out.length >= limit) break;
        if (out.some((card) => card.id === entry.id)) continue;
        const live = Object.values(state?.characters ?? {}).find((character) => character?.formId === entry.id);
        out.push({
            id: entry.id,
            name: entry.displayName ?? entry.id,
            side: entry.side ?? null,
            formKind: kind,
            description: live ? described(live) : clip(profiles?.[entry.id]?.appearance, 280),
            methodId: null,
        });
    }
    return out.slice(0, limit);
}

/** The card a cure sends someone back to, or null when they are already there or none is reachable. */
function cureTargetCard(character, method, { registry, formGroups, formRules }) {
    if (!registry || !formGroups) return { entry: null, base: null };
    const index = buildFormIndex(registry, formGroups);
    const group = index.groupByMemberId?.[character.formId] ?? (character.formGroup ? index.byGroup?.[character.formGroup] : null);
    const base = group?.base ?? null;
    const candidates = [];
    if (method?.becomes?.formKind !== 'cleansed') {
        for (const member of asArray(group?.members)) {
            if (member?.formKind === 'cleansed') candidates.push(member);
        }
    }
    if (base) candidates.push(base);
    // A cure returns them to their own card (cleansed or base) in the same
    // group. Most conversions declare no rule back, so a cure does not need
    // one: the reducer accepts a `cure` TRANSFORM to a base or cleansed card
    // of the character's group.
    const usable = candidates.filter((card) => card.id !== character.formId);
    return { entry: usable[0] ?? null, base };
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function nameOf(state, characterId) {
    return isPlayerTarget(state, characterId) ? 'You' : (state?.characters?.[characterId]?.displayName ?? characterId);
}

/**
 * Reducer events (and follow-ups the caller owes) for converting a victim.
 *
 * `context` is the reducer's form context (`registry`, `formGroups`,
 * `formRules`). With `withForm: false` the character keeps their card (used
 * when moving to it was refused). A follow-up `{ type: 'generate-conversion-form',
 * characterId, methodId, formKind }` asks for a card to be written.
 */
export function conversionEvents(state, { characterId, method, turn = null, withForm = true } = {}, context = {}) {
    const events = [];
    const followUps = [];
    const when = Number.isInteger(turn) ? turn : (state?.meta?.turn ?? 0);
    if (isPlayerTarget(state, characterId)) {
        const next = addCorruption(playerRecord(state)?.corruption, PROGRESS_PER_STAGE, method.id);
        events.push({ type: 'SET_CONVERSION', characterId: 'player', corruption: next });
        events.push({
            type: 'ADD_EVENT',
            summary: `${method.name} takes hold of you.`,
            tags: ['fate', 'conversion'],
        });
        return { events, followUps };
    }
    const character = state?.characters?.[characterId] ?? null;
    if (!character) return { events, followUps };
    if (withForm) {
        const found = conversionTargetCard(state, characterId, method, context);
        if (found?.source === 'registry' || found?.source === 'generated') {
            if (found.source === 'registry' && found.legal === false) {
                events.push({
                    type: 'ADD_EVENT',
                    summary: `${nameOf(state, characterId)} is converted, but no declared path leads from their current form to ${found.entry.displayName ?? found.formId}.`,
                    tags: ['fate', 'conversion'],
                });
            } else {
                events.push({
                    type: 'TRANSFORM',
                    characterId,
                    formId: found.formId,
                    ...(found.source === 'generated' ? { dynamicForm: found.record } : {}),
                });
            }
        } else if (!found) {
            followUps.push({
                type: 'generate-conversion-form',
                characterId,
                methodId: method.id,
                formKind: method.becomes.formKind,
            });
        }
    }
    const side = methodOwnerSide(state, method);
    events.push({
        type: 'SET_CONVERSION',
        characterId,
        conversion: { methodId: method.id, ownerId: method.ownerId, turn: when },
        ...(side ? { side } : {}),
    });
    if (character.status === 'corrupted' || HELD_STATUSES.includes(character.status)) {
        events.push({ type: 'SET_STATUS', characterId, status: 'active' });
    }
    events.push({
        type: 'ADD_EVENT',
        summary: `${nameOf(state, characterId)} is converted by ${method.name}.`,
        tags: ['fate', 'conversion', ...(method.becomes.formKind === 'knighted' ? ['knight'] : [])],
    });
    return { events, followUps };
}

/** Reducer events for curing a victim: conversion cleared, card and side restored. */
export function cureEvents(state, { characterId, method, withForm = true } = {}, context = {}) {
    const events = [];
    if (isPlayerTarget(state, characterId)) {
        events.push({ type: 'SET_CONVERSION', characterId: 'player', corruption: clearedCorruption() });
        events.push({ type: 'ADD_EVENT', summary: `${method.name} loosens its hold on you.`, tags: ['fate', 'cure'] });
        return { events, followUps: [] };
    }
    const character = state?.characters?.[characterId] ?? null;
    if (!character) return { events, followUps: [] };
    const { entry, base } = withForm ? cureTargetCard(character, method, context) : { entry: null, base: null };
    const formRules = context?.formRules ?? null;
    if (entry) {
        const declared = !formRules || isLegalTransform(formRules, character.formId, entry.id);
        events.push({ type: 'TRANSFORM', characterId, formId: entry.id, ...(declared ? {} : { cure: true }) });
    }
    const restored = entry?.side ?? base?.side ?? null;
    events.push({
        type: 'SET_CONVERSION',
        characterId,
        conversion: null,
        ...(restored ? { side: restored } : {}),
    });
    events.push({
        type: 'ADD_EVENT',
        summary: entry || !withForm || !base
            ? `${nameOf(state, characterId)} is cured of ${method.name}.`
            : `${nameOf(state, characterId)} is cured of ${method.name} but keeps their current form (no declared way back).`,
        tags: ['fate', 'cure'],
    });
    return { events, followUps: [] };
}

function resolveMethod(state, methodId, methods) {
    return methodById(Array.isArray(methods) ? methods : allMethods(state), methodId);
}

/**
 * Convert a character (or the player) by a method. Returns `{ ok, state,
 * followUps }` or `{ ok: false, reason }`; never throws for an unknown method
 * or character. `methods` overrides the registry (tests).
 */
export function applyConversion(state, { characterId, methodId, turn = null, methods = null } = {}, context = {}) {
    const method = resolveMethod(state, methodId, methods);
    if (!method) return { ok: false, reason: `unknown-method:${methodId}` };
    if (!recordOf(state, characterId)) return { ok: false, reason: `unknown-character:${characterId}` };
    const { events, followUps } = conversionEvents(state, { characterId, method, turn }, context);
    return { ok: true, state: applyWorldEvents(state, events, context), followUps, method };
}

/** Cure a character (or the player) of a method; same result shape as `applyConversion`. */
export function applyCure(state, { characterId, methodId, turn = null, methods = null } = {}, context = {}) {
    const method = resolveMethod(state, methodId, methods);
    if (!method) return { ok: false, reason: `unknown-method:${methodId}` };
    if (!recordOf(state, characterId)) return { ok: false, reason: `unknown-character:${characterId}` };
    const { events } = cureEvents(state, { characterId, method, turn }, context);
    return { ok: true, state: applyWorldEvents(state, events, context), followUps: [], method };
}
