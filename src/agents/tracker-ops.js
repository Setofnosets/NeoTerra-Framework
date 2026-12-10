/**
 * Tracker ops: the typed changes the State Tracker proposes after reading a
 * reply, and the engine rules that decide what happens to each one.
 *
 * The tracker never edits state. It returns ops with `evidence` and
 * `confidence`; this module validates them against the world, drops weak
 * ones, applies the small ones, and holds the big ones for the player to
 * confirm. A pending op that is ignored lapses as rejected.
 *
 * Kinds (closed list, v1):
 *   move          the player goes to a known location (`to`), or into an
 *                 unmapped place inside the current one (`place`: a sub-scene)
 *   present       a character enters or leaves the scene
 *   condition     a player stat path changes (the tracker's player paths)
 *   relationship  standing with a character changes
 *   lead          a lead is found or resolved
 *   item          the player gains, loses, repairs or learns more about an item
 *   faction       a faction's influence shifts, or the player changes side
 *   fate          a character dies, is captured, transformed, knighted, …
 *   intel         the player learned one of a character's hidden weaknesses
 *
 * Engine-made kinds (never in `OP_KINDS`, so the tracker cannot propose them and
 * `normalizeOp` rejects them): `technique`, a finished training goal the player
 * keeps or sets aside (see flows/training.js); `scene-offer`, the scene a
 * relationship crossing offers (see flows/thresholds.js, agents/scene-offer.js);
 * `conversion` and `cure`, an offer to convert someone by a corruption method or
 * to cure them of it (see flows/corruption.js and `queueConversionOffer` below).
 *
 * Pure: no IO, no store. Callers apply the returned state.
 */

import { applyWorldEvents } from '../state/reducer.js';
import { endCombatInState } from '../combat/combat-state.js';
import { findKnightForm } from '../data/knights.js';
import {
    discoveredWeaknessIds,
    normalizeItem,
    normalizeWeakness,
    withDiscoveredWeakness,
} from '../core/attempt-contract.js';
import { clearTraining, TECHNIQUE_PENDING_TURNS } from '../flows/training.js';
import { resolveLeadReward } from '../flows/leads.js';
import { markSceneOffer } from '../flows/thresholds.js';
import { keepChatMethod } from '../flows/methods.js';
import { allMethods, methodById, methodsInPlay } from '../data/methods.js';
import {
    LEAD_REWARD_KINDS,
    LEAD_RISKS,
    SCENE_OFFER_PENDING_TURNS,
    appendLead,
    methodAgents,
    normalizeCrossing,
    normalizeLead,
    normalizeLeadReward,
    normalizeMethod,
    playerOwnerId,
} from '../core/phase5-contract.js';
import {
    canOfferConversion,
    canOfferCure,
    conversionEvents,
    convertedBy,
    cureEvents,
    isPlayerTarget,
} from '../flows/corruption.js';
import { POWER_COSTS, POWER_TYPES } from '../data/powers.js';

export const OP_KINDS = Object.freeze([
    'move', 'present', 'condition', 'relationship', 'lead', 'item', 'faction', 'fate', 'combat', 'intel',
]);

/** Ops the engine makes itself; they never come from the tracker model. */
export const ENGINE_OP_KINDS = Object.freeze(['technique', 'scene-offer', 'conversion', 'cure', 'method']);

export const FATE_OUTCOMES = Object.freeze([
    'dead', 'captured', 'missing', 'corrupted', 'transformed', 'knighted', 'freed', 'recovered',
    'converted', 'cured',
]);

export const DEFAULT_OP_CONFIDENCE = 0.6;
export const DEFAULT_PENDING_TURNS = 3;
const MAX_OPS = 12;
const MAX_TEXT = 240;
const MAX_PENDING = 6;
const MAX_ITEMS = 24;
const MAX_INFLUENCE_STEP = 10;
/** New leads need more certainty than other ops; one per reply at most. */
export const LEAD_CONFIDENCE = 0.75;
const LEAD_OVERLAP = 0.5;
export const MAX_OPEN_LEADS = 8;
const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'at', 'for', 'with', 'from', 's']);

function titleWords(title) {
    return new Set(String(title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP_WORDS.has(word)));
}

/** Share of the shorter title's words that the other title also has. */
export function titleOverlap(a, b) {
    const left = titleWords(a);
    const right = titleWords(b);
    const smaller = Math.min(left.size, right.size);
    if (smaller === 0) return 0;
    let shared = 0;
    for (const word of left) if (right.has(word)) shared += 1;
    return shared / smaller;
}

/** One op as the tracker returns it (flat: fields per kind are optional). */
export const TRACKER_OP_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['kind', 'confidence', 'evidence'],
    properties: {
        kind: { type: 'string', enum: [...OP_KINDS] },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        evidence: { type: 'string', maxLength: MAX_TEXT },
        to: { type: 'string' },
        place: { type: 'string', maxLength: 160 },
        characterId: { type: 'string' },
        action: { type: 'string', enum: ['enter', 'leave', 'add', 'resolve', 'gain', 'lose', 'repair', 'end'] },
        byPlayer: { type: 'boolean' },
        path: { type: 'string' },
        value: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        withCharacterId: { type: 'string' },
        affinityDelta: { type: 'number', minimum: -100, maximum: 100 },
        tensionDelta: { type: 'number', minimum: -100, maximum: 100 },
        affectionDelta: { type: 'number', minimum: -100, maximum: 100 },
        leadId: { type: 'string' },
        title: { type: 'string', maxLength: 120 },
        detail: { type: 'string', maxLength: MAX_TEXT },
        destinationId: { type: 'string' },
        setup: { type: 'string', maxLength: 280 },
        risk: { type: 'string', enum: [...LEAD_RISKS] },
        reward: {
            type: 'object',
            additionalProperties: false,
            required: ['kind'],
            properties: {
                kind: { type: 'string', enum: [...LEAD_REWARD_KINDS] },
                text: { type: 'string', maxLength: 160 },
                characterId: { type: 'string' },
                weaknessId: { type: 'string' },
                itemName: { type: 'string', maxLength: 60 },
            },
        },
        name: { type: 'string', maxLength: 80 },
        description: { type: 'string', maxLength: 160 },
        enables: { type: 'string', maxLength: 160 },
        weaknessId: { type: 'string' },
        factionId: { type: 'string' },
        influenceDelta: { type: 'number', minimum: -MAX_INFLUENCE_STEP, maximum: MAX_INFLUENCE_STEP },
        allegiance: { type: 'string' },
        outcome: { type: 'string', enum: [...FATE_OUTCOMES] },
        formId: { type: 'string' },
        methodId: { type: 'string', maxLength: 120 },
    },
});

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max = MAX_TEXT) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function slug(value) {
    return text(value, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'lead';
}

/**
 * The phase 5 fields of a new lead: where it points (an unknown place is
 * dropped, not a rejection), the scene waiting there, the risk and the
 * reward it promises.
 */
function leadFields(raw, state) {
    const fields = {};
    const destinationId = text(raw.destinationId, 120);
    if (destinationId && state?.locations?.[destinationId]) fields.destinationId = destinationId;
    const setup = text(raw.setup, 280);
    if (setup) fields.setup = setup;
    if (LEAD_RISKS.includes(raw.risk)) fields.risk = raw.risk;
    if (isObject(raw.reward)) {
        const reward = normalizeLeadReward(raw.reward);
        if (reward.kind !== 'none') fields.reward = reward;
    }
    return fields;
}

function playerCharacterId(state) {
    return state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
}

function nameOf(state, characterId) {
    if (characterId === 'player') {
        return state?.player?.displayName ?? 'you';
    }
    return state?.characters?.[characterId]?.displayName ?? characterId;
}

function locationName(state, locationId) {
    return state?.locations?.[locationId]?.name ?? locationId;
}

function districtOf(state, locationId) {
    return state?.locations?.[locationId]?.district ?? null;
}

function nameKey(value) {
    return String(value ?? '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** A known location (not the current one) whose name appears in `text`. */
export function locationNamedIn(state, value, exceptId = null) {
    const haystack = ` ${nameKey(value)} `;
    let best = null;
    for (const [id, location] of Object.entries(state?.locations ?? {})) {
        if (id === exceptId) continue;
        const key = nameKey(location?.name ?? id);
        if (key.length >= 4 && haystack.includes(` ${key} `) && (!best || key.length > best.length)) {
            best = { id, length: key.length };
        }
    }
    return best?.id ?? null;
}

/** A character's undiscovered weakness by id: `{ ok, characterId, weaknessId, weakness }`. */
function checkWeakness(state, characterId, weaknessId) {
    const character = state?.characters?.[characterId];
    if (!character) return { ok: false, reason: `unknown-character:${characterId}` };
    const weakness = asArray(character.weaknesses).map(normalizeWeakness).find((entry) => entry?.id === weaknessId);
    if (!weakness) return { ok: false, reason: `unknown-weakness:${weaknessId}` };
    if (discoveredWeaknessIds(state, characterId).includes(weaknessId)) {
        return { ok: false, reason: 'already-discovered' };
    }
    return { ok: true, characterId, weaknessId, weakness };
}

/**
 * Validate one raw op against the world. Returns `{ ok, op }` with a clean
 * op, or `{ ok: false, reason }`.
 */
export function normalizeOp(raw, state) {
    if (!isObject(raw) || !OP_KINDS.includes(raw.kind)) {
        return { ok: false, reason: 'unknown-kind' };
    }
    const confidence = Number(raw.confidence);
    const base = {
        kind: raw.kind,
        confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
        evidence: text(raw.evidence),
    };
    const characters = isObject(state?.characters) ? state.characters : {};
    const currentLocation = state?.scene?.locationId ?? null;

    switch (raw.kind) {
        case 'move': {
            let to = text(raw.to, 120);
            const place = text(raw.place, 160);
            const byPlayer = raw.byPlayer === true ? { byPlayer: true } : {};
            if (!to && place) {
                // A "room" that names another known location is a trip there.
                const named = locationNamedIn(state, place, currentLocation);
                if (named) to = named;
            }
            if (to) {
                if (!state?.locations?.[to]) return { ok: false, reason: `unknown-location:${to}` };
                if (to === currentLocation) {
                    return place ? { ok: true, op: { ...base, place } } : { ok: false, reason: 'already-there' };
                }
                return { ok: true, op: { ...base, to, ...byPlayer } };
            }
            if (place) return { ok: true, op: { ...base, place } };
            return { ok: false, reason: 'move-needs-to-or-place' };
        }
        case 'present': {
            const characterId = text(raw.characterId, 160);
            const action = raw.action === 'leave' ? 'leave' : raw.action === 'enter' ? 'enter' : null;
            if (!characters[characterId]) return { ok: false, reason: `unknown-character:${characterId}` };
            if (characterId === playerCharacterId(state)) return { ok: false, reason: 'player-presence' };
            if (!action) return { ok: false, reason: 'present-needs-action' };
            const here = asArray(state?.scene?.present).includes(characterId);
            if ((action === 'enter' && here) || (action === 'leave' && !here)) {
                return { ok: false, reason: 'no-change' };
            }
            return { ok: true, op: { ...base, characterId, action } };
        }
        case 'condition': {
            const path = text(raw.path, 60);
            if (!path || raw.value === undefined) return { ok: false, reason: 'condition-needs-path-and-value' };
            return { ok: true, op: { ...base, path, value: raw.value } };
        }
        case 'relationship': {
            const withCharacterId = text(raw.withCharacterId ?? raw.characterId, 160);
            if (!characters[withCharacterId]) return { ok: false, reason: `unknown-character:${withCharacterId}` };
            if (withCharacterId === playerCharacterId(state)) return { ok: false, reason: 'self-target' };
            const affinityDelta = Number.isFinite(raw.affinityDelta) ? Math.max(-100, Math.min(100, raw.affinityDelta)) : 0;
            const tensionDelta = Number.isFinite(raw.tensionDelta) ? Math.max(-100, Math.min(100, raw.tensionDelta)) : 0;
            const affectionDelta = Number.isFinite(raw.affectionDelta) ? Math.max(-100, Math.min(100, raw.affectionDelta)) : 0;
            if (affinityDelta === 0 && tensionDelta === 0 && affectionDelta === 0) return { ok: false, reason: 'no-change' };
            return { ok: true, op: { ...base, withCharacterId, affinityDelta, tensionDelta, ...(affectionDelta !== 0 ? { affectionDelta } : {}), detail: text(raw.detail) } };
        }
        case 'lead': {
            const action = raw.action === 'resolve' ? 'resolve' : 'add';
            const leads = asArray(state?.flags?.leads);
            if (action === 'resolve') {
                const leadId = text(raw.leadId, 80);
                const lead = leads.find((entry) => entry.id === leadId && entry.status === 'open');
                if (!lead) return { ok: false, reason: `unknown-lead:${leadId}` };
                // A resolve may reveal a weakness; a bad pair is dropped, not the resolve.
                const weakness = checkWeakness(state, text(raw.characterId, 160), text(raw.weaknessId, 80));
                // A promised reward may come with the resolve; the engine checks
                // it against the lead when it applies (flows/leads.js).
                const reward = isObject(raw.reward) ? normalizeLeadReward(raw.reward) : null;
                const followUp = reward?.kind === 'lead' ? leadFields(raw, state) : {};
                return {
                    ok: true,
                    op: {
                        ...base,
                        action,
                        leadId,
                        detail: text(raw.detail),
                        ...(weakness.ok ? { characterId: weakness.characterId, weaknessId: weakness.weaknessId } : {}),
                        ...(reward && reward.kind !== 'none' ? { reward } : {}),
                        ...(reward?.kind === 'lead' ? { title: text(raw.title, 120), ...followUp } : {}),
                    },
                };
            }
            const title = text(raw.title, 120);
            if (!title) return { ok: false, reason: 'lead-needs-title' };
            const id = slug(title);
            if (leads.some((entry) => entry.id === id)) return { ok: false, reason: 'duplicate-lead' };
            if (leads.some((entry) => entry.status === 'open' && titleOverlap(entry.title, title) >= LEAD_OVERLAP)) {
                return { ok: false, reason: 'similar-lead' };
            }
            return { ok: true, op: { ...base, action, leadId: id, title, detail: text(raw.detail), ...leadFields(raw, state) } };
        }
        case 'item': {
            const action = raw.action === 'lose' ? 'lose' : raw.action === 'repair' ? 'repair' : 'gain';
            const name = text(raw.name, 80);
            if (!name) return { ok: false, reason: 'item-needs-name' };
            const held = asArray(state?.flags?.inventory).map(normalizeItem).find((item) => item && item.name.toLowerCase() === name.toLowerCase());
            const description = text(raw.description, 160);
            const enables = text(raw.enables, 160);
            if (action === 'gain' && held) {
                // Gaining what is already carried only refreshes its text.
                const changes = (description && description !== held.description) || (enables && enables !== held.enables);
                if (!changes) return { ok: false, reason: 'already-held' };
            }
            if (action !== 'gain' && !held) return { ok: false, reason: 'not-held' };
            if (action === 'repair' && held.status !== 'damaged') return { ok: false, reason: 'no-change' };
            return {
                ok: true,
                op: {
                    ...base,
                    action,
                    name,
                    ...(action === 'gain' && description ? { description } : {}),
                    ...(action === 'gain' && enables ? { enables } : {}),
                },
            };
        }
        case 'intel': {
            const weakness = checkWeakness(state, text(raw.characterId, 160), text(raw.weaknessId, 80));
            if (!weakness.ok) return { ok: false, reason: weakness.reason };
            return { ok: true, op: { ...base, characterId: weakness.characterId, weaknessId: weakness.weaknessId } };
        }
        case 'faction': {
            const factionId = text(raw.factionId, 120);
            if (!state?.factions?.[factionId]) return { ok: false, reason: `unknown-faction:${factionId}` };
            const influenceDelta = Number.isFinite(raw.influenceDelta)
                ? Math.max(-MAX_INFLUENCE_STEP, Math.min(MAX_INFLUENCE_STEP, Math.round(raw.influenceDelta)))
                : 0;
            const allegiance = raw.allegiance === 'join' || raw.allegiance === factionId ? factionId : null;
            if (influenceDelta === 0 && !allegiance) return { ok: false, reason: 'no-change' };
            return { ok: true, op: { ...base, factionId, influenceDelta, ...(allegiance ? { allegiance } : {}) } };
        }
        case 'combat': {
            const active = state?.meta?.inCombat === true || isObject(state?.scene?.combat);
            if (!active) return { ok: false, reason: 'no-combat' };
            // Fights run on action checks: only a check, Surrender or End
            // closes one, never the narration alone.
            if (Array.isArray(state?.scene?.combat?.log) || isObject(state?.scene?.combat?.edges)) {
                return { ok: false, reason: 'engine-owned-fight' };
            }
            return { ok: true, op: { ...base, action: 'end' } };
        }
        case 'fate': {
            const characterId = text(raw.characterId, 160) || 'player';
            const outcome = FATE_OUTCOMES.includes(raw.outcome) ? raw.outcome : null;
            if (!outcome) return { ok: false, reason: 'fate-needs-outcome' };
            const target = characterId === 'player' ? playerCharacterId(state) : characterId;
            if (characterId !== 'player' && !characters[characterId]) {
                return { ok: false, reason: `unknown-character:${characterId}` };
            }
            const formId = text(raw.formId, 160);
            const methodFate = methodFateOp(state, outcome, text(raw.methodId, 120), characterId, target);
            if (methodFate) {
                if (!methodFate.ok) return methodFate;
                return { ok: true, op: { ...base, characterId: target ?? 'player', outcome: methodFate.outcome, methodId: methodFate.methodId } };
            }
            return { ok: true, op: { ...base, characterId: target ?? 'player', outcome, ...(formId ? { formId } : {}) } };
        }
        default:
            return { ok: false, reason: 'unknown-kind' };
    }
}

/**
 * The method that knights people: a method in play whose victims become
 * "knighted", the player's own first (villain seasons), skipping any whose
 * agents include `victimId`. Null when none is loaded (knighting then falls
 * back to the plain knighting rules).
 */
export function knightingMethod(state, victimId = null) {
    const me = playerOwnerId(state);
    const candidates = methodsInPlay(state)
        .filter((method) => method.becomes.formKind === 'knighted' && !methodAgents(method).includes(victimId))
        .sort((a, b) => Number(b.ownerId === me) - Number(a.ownerId === me));
    return candidates[0] ?? null;
}

/**
 * Validate the method behind a `converted` / `cured` fate (or a `knighted` one
 * that maps to `converted`). Returns null when the outcome has nothing to do
 * with methods, else `{ ok, outcome, methodId }` or `{ ok: false, reason }`.
 */
function methodFateOp(state, outcome, methodId, characterId, target) {
    const player = characterId === 'player' || (target && isPlayerTarget(state, target));
    if (outcome === 'knighted') {
        // Knighting is a conversion by the knighting method; with none loaded
        // (or for the player) it keeps its own rules.
        if (player) return null;
        const method = knightingMethod(state, characterId);
        if (!method) return null;
        if (convertedBy(state, characterId) === method.id) return { ok: false, reason: 'already-converted' };
        return { ok: true, outcome: 'converted', methodId: method.id };
    }
    if (outcome !== 'converted' && outcome !== 'cured') return null;
    const method = methodById(methodsInPlay(state), methodId);
    if (!method) return { ok: false, reason: `unknown-method:${methodId || 'none'}` };
    const key = player ? playerOwnerId(state) : characterId;
    if (outcome === 'converted') {
        if (methodAgents(method).includes(key)) return { ok: false, reason: 'method-owner' };
        if (convertedBy(state, player ? 'player' : characterId) === method.id && !player) return { ok: false, reason: 'already-converted' };
        return { ok: true, outcome, methodId: method.id };
    }
    if (!method.cure) return { ok: false, reason: 'no-cure' };
    if (convertedBy(state, player ? 'player' : characterId) !== method.id) return { ok: false, reason: 'not-converted' };
    return { ok: true, outcome, methodId: method.id };
}

/**
 * Validate an engine-made `conversion` or `cure` op: `{ kind, characterId,
 * methodId }`. `characterId` is a character, the canon player, or "player".
 * Returns `{ ok, op }` or `{ ok: false, reason }`. Whether the offer is
 * allowed right now is `canOfferConversion` / `canOfferCure`'s question.
 */
export function normalizeConversionOp(raw, state) {
    if (!isObject(raw) || (raw.kind !== 'conversion' && raw.kind !== 'cure')) {
        return { ok: false, reason: 'unknown-kind' };
    }
    const characterId = text(raw.characterId, 160);
    if (!characterId || (!isPlayerTarget(state, characterId) && !isObject(state?.characters?.[characterId]))) {
        return { ok: false, reason: `unknown-character:${characterId}` };
    }
    const methodId = text(raw.methodId, 120);
    const method = methodById(methodsInPlay(state), methodId);
    if (!method) return { ok: false, reason: `unknown-method:${methodId || 'none'}` };
    return {
        ok: true,
        op: {
            kind: raw.kind,
            confidence: 1,
            evidence: text(raw.evidence) || `${method.name}`,
            characterId,
            methodId: method.id,
        },
    };
}

function queueMethodOffer(state, kind, { characterId, methodId, evidence = '' } = {}) {
    const method = methodById(methodsInPlay(state), methodId);
    if (!method) return { ok: false, state, reason: `unknown-method:${methodId}` };
    const allowed = kind === 'cure' ? canOfferCure(state, method, characterId) : canOfferConversion(state, method, characterId);
    if (!allowed) return { ok: false, state, reason: kind === 'cure' ? 'cure-not-offerable' : 'conversion-not-offerable' };
    const waiting = readPendingOps(state).some((entry) => entry.op?.kind === kind
        && entry.op.characterId === characterId && entry.op.methodId === methodId);
    if (waiting) return { ok: false, state, reason: 'already-offered' };
    const normalized = normalizeConversionOp({ kind, characterId, methodId, evidence }, state);
    if (!normalized.ok) return { ok: false, state, reason: normalized.reason };
    return { ok: true, state: addPendingOps(state, [normalized.op]), op: normalized.op };
}

/**
 * Offer a conversion (Keep / Set aside). Respects `canOfferConversion`.
 * Returns `{ ok: true, state, op }` or `{ ok: false, state, reason }`.
 * The conversion records the turn it is kept, not the turn it was offered.
 */
export function queueConversionOffer(state, { characterId, methodId, evidence = '' } = {}) {
    return queueMethodOffer(state, 'conversion', { characterId, methodId, evidence });
}

/** Offer a cure (Keep / Set aside). Respects `canOfferCure`; same result shape. */
export function queueCureOffer(state, { characterId, methodId, evidence = '' } = {}) {
    return queueMethodOffer(state, 'cure', { characterId, methodId, evidence });
}

/** The record a learned technique is stored as (`learnedPowers[]`). */
export function normalizeLearnedPower(raw, turn = 0) {
    if (!isObject(raw)) return null;
    const name = text(raw.name, 48);
    const description = text(raw.description, 200);
    if (!name || !description) return null;
    return {
        name,
        description,
        type: POWER_TYPES.includes(raw.type) ? raw.type : 'utility',
        cost: POWER_COSTS.includes(raw.cost) ? raw.cost : 'none',
        extendsPower: text(raw.extendsPower, 60) || null,
        learnedTurn: Number.isFinite(turn) ? turn : 0,
    };
}

/**
 * Validate an engine-made technique op: `{ characterId|null, goal, technique }`.
 * `characterId` null means the custom persona on `state.player`. Returns
 * `{ ok, op }` or `{ ok: false, reason }`.
 */
export function normalizeTechniqueOp(raw, state) {
    if (!isObject(raw) || raw.kind !== 'technique') {
        return { ok: false, reason: 'unknown-kind' };
    }
    const characterId = typeof raw.characterId === 'string' && raw.characterId ? raw.characterId : null;
    if (characterId && !isObject(state?.characters?.[characterId])) {
        return { ok: false, reason: `unknown-character:${characterId}` };
    }
    if (!characterId && !isObject(state?.player)) {
        return { ok: false, reason: 'no-player' };
    }
    const technique = normalizeLearnedPower(raw.technique, state?.meta?.turn ?? 0);
    if (!technique) return { ok: false, reason: 'technique-needs-name-and-description' };
    const goal = text(raw.goal, 200);
    return {
        ok: true,
        op: {
            kind: 'technique',
            confidence: 1,
            evidence: text(raw.evidence) || `Training: ${goal}`.slice(0, MAX_TEXT),
            characterId,
            goal,
            technique,
        },
    };
}

/** The player's id in relationship pairs: the canon card, else 'player'. */
function playerRelationshipId(state) {
    return playerCharacterId(state) ?? 'player';
}

/**
 * Validate an engine-made scene-offer op: `{ crossing, lead }` where `lead`
 * is the Scene Offer agent's result (title, setup, destinationId, risk,
 * reward). Returns `{ ok, op }` or `{ ok: false, reason }`.
 */
export function normalizeSceneOfferOp(raw, state) {
    if (!isObject(raw) || raw.kind !== 'scene-offer') {
        return { ok: false, reason: 'unknown-kind' };
    }
    const crossing = normalizeCrossing(raw.crossing);
    if (!crossing) return { ok: false, reason: 'scene-offer-needs-crossing' };
    const me = playerRelationshipId(state);
    if (crossing.a !== me && crossing.b !== me) return { ok: false, reason: 'not-the-players-relationship' };
    const lead = normalizeLead({ ...(isObject(raw.lead) ? raw.lead : {}), id: undefined, status: 'open' });
    if (!lead) return { ok: false, reason: 'scene-offer-needs-lead' };
    const destinationId = lead.destinationId && state?.locations?.[lead.destinationId]
        ? lead.destinationId
        : (state?.scene?.locationId ?? null);
    const { id: _id, status: _status, createdTurn: _created, sessions: _sessions, source: _source, ...fields } = lead;
    return {
        ok: true,
        op: {
            kind: 'scene-offer',
            confidence: 1,
            evidence: text(raw.evidence) || `${crossing.scale} ${crossing.from} to ${crossing.to}`,
            crossing,
            lead: { ...fields, destinationId },
        },
    };
}

/**
 * Validate an engine-made `method` op: `{ method }`, a drafted corruption
 * method (origin 'chat'). The owner must be a character in the story or the
 * player; cure givers must be known characters. Returns `{ ok, op }` or
 * `{ ok: false, reason }`.
 */
export function normalizeMethodOp(raw, state) {
    if (!isObject(raw) || raw.kind !== 'method') {
        return { ok: false, reason: 'unknown-kind' };
    }
    const source = isObject(raw.method) ? raw.method : {};
    const ownerId = text(source.ownerId, 160);
    if (!ownerId || (!isObject(state?.characters?.[ownerId]) && !isPlayerTarget(state, ownerId))) {
        return { ok: false, reason: `unknown-owner:${ownerId || 'none'}` };
    }
    const known = (id) => isObject(state?.characters?.[id]);
    const method = normalizeMethod({
        ...source,
        cure: isObject(source.cure)
            ? { ...source.cure, byIds: asArray(source.cure.byIds).filter(known) }
            : null,
        origin: 'chat',
    });
    if (!method) return { ok: false, reason: 'method-needs-name-how-and-form' };
    return {
        ok: true,
        op: { kind: 'method', confidence: 1, evidence: text(raw.evidence) || `a way of turning people: ${method.name}`, method },
    };
}

/** Big changes the player confirms before they become canon. */
export function isMajorOp(op, state) {
    if (op.kind === 'fate') return true;
    if (op.kind === 'faction' && op.allegiance) return true;
    if (op.kind === 'move' && op.to) {
        // The player chose to go there: nothing to confirm.
        if (op.byPlayer === true) return false;
        if (op.unreachable === true) return true;
        const from = districtOf(state, state?.scene?.locationId);
        const to = districtOf(state, op.to);
        return Boolean(from && to && from !== to);
    }
    return false;
}

function methodNameOf(state, methodId) {
    return methodById(allMethods(state), methodId)?.name ?? methodId;
}

/** One line a person reads on a chip or in the Journal. */
export function describeOp(op, state) {
    switch (op.kind) {
        case 'combat':
            return 'The fight is over';
        case 'move':
            return op.to
                ? `Go to ${locationName(state, op.to)}`
                : `Now in: ${op.place}`;
        case 'present':
            return `${nameOf(state, op.characterId)} ${op.action === 'enter' ? 'joins the scene' : 'leaves the scene'}`;
        case 'condition':
            return `Your ${op.path} changes`;
        case 'relationship':
            return `Standing with ${nameOf(state, op.withCharacterId)} ${(op.affinityDelta || op.affectionDelta || 0) >= 0 ? 'improves' : 'worsens'}`;
        case 'scene-offer': {
            const other = nameOf(state, op.crossing?.a === playerRelationshipId(state) ? op.crossing?.b : op.crossing?.a);
            const conflict = op.crossing?.to === 'hostile' || op.crossing?.to === 'volatile';
            return conflict
                ? `Things come to a head with ${other}: ${op.lead?.title ?? 'a confrontation'}`
                : `${other} has something for you: ${op.lead?.title ?? 'a scene'}`;
        }
        case 'lead':
            return op.action === 'resolve'
                ? `Lead resolved: ${asArray(state?.flags?.leads).find((entry) => entry.id === op.leadId)?.title ?? op.leadId}`
                : `New lead: ${op.title}`;
        case 'item':
            return `${op.action === 'gain' ? 'Gained' : op.action === 'repair' ? 'Repaired' : 'Lost'}: ${op.name}`;
        case 'technique': {
            const gist = text(op.technique?.description, 90).split(/(?<=[.!?])\s/)[0];
            return `Learned: ${op.technique?.name ?? 'a new technique'}${gist ? ` - ${gist}` : ''}`;
        }
        case 'intel': {
            const weakness = asArray(state?.characters?.[op.characterId]?.weaknesses).find((entry) => entry?.id === op.weaknessId);
            return `Learned about ${nameOf(state, op.characterId)}: ${weakness?.name ?? op.weaknessId}`;
        }
        case 'method':
            return `${nameOf(state, op.method?.ownerId)} has a way of turning people: ${op.method?.name ?? 'a method'} - keep it?`;
        case 'conversion':
        case 'cure': {
            const name = methodNameOf(state, op.methodId);
            const player = isPlayerTarget(state, op.characterId);
            if (op.kind === 'cure') {
                return player ? `You are freed of ${name}` : `${nameOf(state, op.characterId)} is cured of ${name}`;
            }
            return player ? `You fall under ${name}` : `${nameOf(state, op.characterId)} is converted by ${name}`;
        }
        case 'faction':
            if (op.characterId && op.allegiance) {
                // An order's Intimidate result: a character turning toward the player's side.
                return `${nameOf(state, op.characterId)} turns toward ${state?.factions?.[op.allegiance]?.name ?? op.allegiance}`;
            }
            return op.allegiance
                ? `You side with ${state?.factions?.[op.factionId]?.name ?? op.factionId}`
                : `${state?.factions?.[op.factionId]?.name ?? op.factionId} ${op.influenceDelta > 0 ? 'gains' : 'loses'} ground`;
        case 'fate': {
            const who = op.characterId === 'player' || op.characterId === playerCharacterId(state)
                ? 'You'
                : nameOf(state, op.characterId);
            const verbs = {
                dead: 'die', captured: 'are captured', missing: 'go missing', corrupted: 'are corrupted',
                transformed: 'transform', knighted: 'are knighted', freed: 'are freed', recovered: 'recover',
                converted: 'are converted', cured: 'are cured',
            };
            const third = {
                dead: 'dies', captured: 'is captured', missing: 'goes missing', corrupted: 'is corrupted',
                transformed: 'transforms', knighted: 'is knighted', freed: 'is freed', recovered: 'recovers',
                converted: 'is converted', cured: 'is cured',
            };
            const by = op.methodId ? ` (${methodNameOf(state, op.methodId)})` : '';
            return `${who} ${who === 'You' ? verbs[op.outcome] : third[op.outcome]}${by}`;
        }
        default:
            return op.kind;
    }
}

/**
 * Sort normalized ops into apply / pending / ignored by confidence and size.
 * `rejected` carries the ops that failed validation.
 */
export function planOps({ ops = [], state, settings = {}, playerMessage = '' } = {}) {
    const threshold = Number.isFinite(Number(settings?.agents?.stateTracker?.opConfidence))
        ? Number(settings.agents.stateTracker.opConfidence)
        : DEFAULT_OP_CONFIDENCE;
    const plan = { apply: [], pending: [], ignored: [], rejected: [] };
    let newLead = null;
    for (const raw of asArray(ops).slice(0, MAX_OPS)) {
        const normalized = normalizeOp(raw, state);
        if (!normalized.ok) {
            plan.rejected.push({ kind: raw?.kind ?? null, reason: normalized.reason });
            continue;
        }
        const op = normalized.op;
        if (op.confidence < threshold) {
            plan.ignored.push({ op, reason: 'low-confidence' });
            continue;
        }
        if (op.kind === 'intel' && op.confidence < LEAD_CONFIDENCE) {
            plan.ignored.push({ op, reason: 'low-confidence' });
            continue;
        }
        if (op.kind === 'lead' && op.action === 'resolve' && op.weaknessId && op.confidence < LEAD_CONFIDENCE) {
            // Too unsure to reveal a weakness: still settle the lead.
            delete op.characterId;
            delete op.weaknessId;
        }
        if (op.kind === 'lead' && op.action === 'resolve' && op.reward && op.confidence < LEAD_CONFIDENCE) {
            // Rewards need the same certainty as a new lead: still settle it.
            delete op.reward;
        }
        if (op.kind === 'lead' && op.action === 'add') {
            if (op.confidence < LEAD_CONFIDENCE) {
                plan.ignored.push({ op, reason: 'low-confidence' });
                continue;
            }
            // One new thread per reply: keep the surest.
            if (newLead) {
                const [keep, drop] = op.confidence > newLead.confidence ? [op, newLead] : [newLead, op];
                plan.ignored.push({ op: drop, reason: 'one-lead-per-reply' });
                if (keep === op) plan.apply.splice(plan.apply.indexOf(newLead), 1, op);
                newLead = keep;
                continue;
            }
            newLead = op;
        }
        // The player's own words named the destination: it is their move.
        if (op.kind === 'move' && op.to && !op.byPlayer && playerMessage
            && locationNamedIn(state, playerMessage) === op.to) {
            op.byPlayer = true;
        }
        (isMajorOp(op, state) ? plan.pending : plan.apply).push(op);
    }
    return plan;
}

/* ------------------------------------------------------------------ */
/* Applying ops                                                         */
/* ------------------------------------------------------------------ */

const FATE_STATUS = Object.freeze({
    dead: 'dead',
    captured: 'captured',
    missing: 'missing',
    corrupted: 'corrupted',
    freed: 'active',
    recovered: 'active',
});

function withFlags(state, patch) {
    return { ...state, flags: { ...(state.flags ?? {}), ...patch } };
}

/**
 * A knighting: mark the character, then move them into a knight form. The
 * tracker rarely names the card, so the engine looks one up in the target's
 * form group; with none, it asks for one to be generated (`followUps`).
 */
function knightEffect(op, state, targetId, context) {
    const followUps = [];
    const knightKind = typeof context?.knightFormKind === 'string' ? context.knightFormKind : null;
    const character = state?.characters?.[targetId] ?? null;
    if (!knightKind || !character) {
        // A season without knights: the named card, else only the status.
        return {
            events: op.formId && character
                ? [{ type: 'TRANSFORM', characterId: targetId, formId: op.formId }]
                : [{ type: 'SET_STATUS', characterId: targetId, status: 'corrupted' }],
            followUps,
        };
    }
    const events = [{ type: 'SET_STATUS', characterId: targetId, status: 'corrupted' }];
    const found = findKnightForm({
        state,
        characterId: targetId,
        registry: context.registry,
        formGroups: context.formGroups,
        formRules: context.formRules,
        formKind: knightKind,
    });
    // The engine finds the card itself; a `formId` the tracker named is only a hint.
    if (found?.source === 'registry' || found?.source === 'generated') {
        if (found.source === 'registry' && found.legal === false) {
            events.push({
                type: 'ADD_EVENT',
                summary: `${nameOf(state, targetId)} is knighted, but no declared path leads from their current form to ${found.entry.displayName ?? found.formId}.`,
                tags: ['fate', 'knight'],
            });
        } else {
            events.unshift({
                type: 'TRANSFORM',
                characterId: targetId,
                formId: found.formId,
                ...(found.source === 'generated' ? { dynamicForm: found.record } : {}),
            });
        }
    } else if (!found) {
        followUps.push({ type: 'generate-knight-form', characterId: targetId, formKind: knightKind });
    }
    return { events, followUps };
}

/** True for a fate or engine op that converts or cures by a method. */
function isMethodOp(op) {
    return op?.kind === 'conversion' || op?.kind === 'cure'
        || (op?.kind === 'fate' && (op.outcome === 'converted' || op.outcome === 'cured'));
}

/** Events for a conversion or cure by a method; throws when the method is unknown. */
function methodEffect(op, state, context, { withForm = true } = {}) {
    const methods = Array.isArray(context?.methods) ? context.methods : allMethods(state);
    const method = methodById(methods, op.methodId);
    if (!method) throw new Error(`unknown method ${op.methodId}`);
    const characterId = op.characterId;
    if (!isPlayerTarget(state, characterId) && !state?.characters?.[characterId]) {
        throw new Error(`unknown character ${characterId}`);
    }
    const cure = op.kind === 'cure' || op.outcome === 'cured';
    const result = cure
        ? cureEvents(state, { characterId, method, withForm }, context)
        : conversionEvents(state, { characterId, method, withForm }, context);
    return { events: result.events, flags: {}, followUps: result.followUps };
}

function intelEvent(state, op) {
    const weakness = asArray(state?.characters?.[op.characterId]?.weaknesses).map(normalizeWeakness).find((entry) => entry?.id === op.weaknessId);
    return {
        type: 'ADD_EVENT',
        summary: `You learned something about ${nameOf(state, op.characterId)}: ${weakness?.name ?? op.weaknessId}.`,
        tags: ['intel'],
    };
}

/** Reducer events plus a flags patch for one op. Throws when it cannot apply. */
function opEffect(op, state, context = {}) {
    const turn = state?.meta?.turn ?? 0;
    const playerId = playerCharacterId(state);
    switch (op.kind) {
        case 'combat':
            return {
                replace: endCombatInState(state, { endReason: 'narrated' }),
                events: [{ type: 'ADD_EVENT', summary: 'The fight ended in the story.', tags: ['combat', 'narrated'] }],
                flags: {},
            };
        case 'move': {
            if (!op.to) {
                return {
                    events: [],
                    flags: {
                        subScene: {
                            locationId: state?.scene?.locationId ?? null,
                            place: op.place,
                            turn,
                        },
                    },
                };
            }
            const events = [];
            if (Number.isInteger(op.travelTick?.turns) && op.travelTick.turns > 0) {
                events.push(op.travelTick);
            }
            events.push({ type: 'SET_LOCATION', locationId: op.to, ...(playerId ? { characterId: playerId } : {}) });
            events.push({
                type: 'ADD_EVENT',
                summary: `Went to ${locationName(state, op.to)}.`,
                locationId: op.to,
                tags: ['travel', 'narrated'],
            });
            return { events, flags: { subScene: null } };
        }
        case 'present': {
            const here = state?.scene?.locationId;
            if (op.action === 'enter') {
                return { events: [{ type: 'MOVE_CHARACTER', characterId: op.characterId, locationId: here }], flags: {} };
            }
            const elsewhere = op.leaveTo
                ?? Object.keys(state?.locations ?? {}).filter((id) => id !== here).sort()[0];
            if (!elsewhere) throw new Error('nowhere to leave to');
            return { events: [{ type: 'MOVE_CHARACTER', characterId: op.characterId, locationId: elsewhere }], flags: {} };
        }
        case 'relationship':
            return {
                events: [playerId
                    ? { type: 'RELATIONSHIP_DELTA', a: playerId, b: op.withCharacterId, affinityDelta: op.affinityDelta, tensionDelta: op.tensionDelta, ...(op.affectionDelta ? { affectionDelta: op.affectionDelta } : {}), ...(op.detail ? { notes: op.detail } : {}) }
                    : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: op.withCharacterId, affinityDelta: op.affinityDelta, tensionDelta: op.tensionDelta, ...(op.affectionDelta ? { affectionDelta: op.affectionDelta } : {}), ...(op.detail ? { notes: op.detail } : {}) }],
                flags: {},
            };
        case 'scene-offer': {
            // Keep: the scene becomes a lead, and the crossing is never offered again.
            const crossing = normalizeCrossing(op.crossing);
            if (!crossing) throw new Error('scene offer has no crossing');
            const added = appendLead(
                state?.flags?.leads,
                { ...op.lead, locationId: op.lead?.locationId ?? state?.scene?.locationId ?? null, source: 'threshold' },
                turn,
            );
            if (!added.lead) throw new Error('scene offer has no usable lead');
            return {
                events: [{ type: 'ADD_EVENT', summary: `New lead: ${added.lead.title}.`, tags: ['lead', 'threshold'] }],
                flags: { leads: added.leads, sceneOffers: markSceneOffer(state, crossing, 'offered').flags.sceneOffers },
            };
        }
        case 'lead': {
            const leads = asArray(state?.flags?.leads).map((entry) => ({ ...entry }));
            if (op.action === 'resolve') {
                const lead = leads.find((entry) => entry.id === op.leadId);
                if (!lead) throw new Error(`unknown lead ${op.leadId}`);
                lead.status = 'resolved';
                lead.resolvedTurn = turn;
                if (op.detail) lead.resolution = op.detail;
                const events = [{ type: 'ADD_EVENT', summary: `Lead resolved: ${lead.title}.`, tags: ['lead'] }];
                const flags = { leads };
                // The reward is applied by kind, only when it matches what the
                // lead promised (a mismatch is dropped; the resolve stands).
                const paid = resolveLeadReward(state, lead, op, { leads, turn });
                events.push(...paid.events);
                Object.assign(flags, paid.flags);
                return { events, flags, ...(paid.dropped ? { dropped: [{ op, reason: paid.dropped }] } : {}) };
            }
            // appendLead keeps the open-lead cap and the newest leads.
            const added = appendLead(leads, {
                id: op.leadId,
                title: op.title,
                detail: op.detail ?? '',
                locationId: state?.scene?.locationId ?? null,
                destinationId: op.destinationId ?? null,
                setup: op.setup,
                risk: op.risk,
                reward: op.reward,
                source: 'tracker',
            }, turn);
            return {
                events: [{ type: 'ADD_EVENT', summary: `New lead: ${op.title}.`, tags: ['lead'] }],
                flags: { leads: added.leads },
            };
        }
        case 'item': {
            const inventory = asArray(state?.flags?.inventory).map(normalizeItem).filter(Boolean);
            const same = (entry) => entry.name.toLowerCase() === op.name.toLowerCase();
            let next;
            if (op.action === 'lose') {
                next = inventory.filter((entry) => !same(entry));
            } else if (op.action === 'repair') {
                next = inventory.map((entry) => (same(entry) ? { ...entry, status: 'ok' } : entry));
            } else if (inventory.some(same)) {
                next = inventory.map((entry) => (same(entry)
                    ? { ...entry, ...(op.description ? { description: op.description } : {}), ...(op.enables ? { enables: op.enables } : {}) }
                    : entry));
            } else {
                const added = normalizeItem({ name: op.name, description: op.description, enables: op.enables, status: 'ok', gainedTurn: turn });
                next = [...inventory, added].slice(-MAX_ITEMS);
            }
            return { events: [], flags: { inventory: next } };
        }
        case 'technique': {
            const learned = normalizeLearnedPower(op.technique, turn);
            if (!learned) throw new Error('technique has no name or description');
            const holder = op.characterId ? state?.characters?.[op.characterId] : state?.player;
            if (!isObject(holder)) throw new Error('nobody to learn the technique');
            const known = asArray(holder.learnedPowers);
            if (known.some((entry) => entry?.name?.toLowerCase() === learned.name.toLowerCase())) {
                throw new Error('technique already learned');
            }
            const updated = { ...holder, learnedPowers: [...known, learned] };
            const replaced = op.characterId
                ? { ...state, characters: { ...state.characters, [op.characterId]: updated } }
                : { ...state, player: updated };
            return {
                replace: clearTraining(replaced),
                events: [{ type: 'ADD_EVENT', summary: `You learned ${learned.name}.`, tags: ['training', 'technique'] }],
                flags: {},
            };
        }
        case 'intel': {
            if (!checkWeakness(state, op.characterId, op.weaknessId).ok) throw new Error('weakness already known or unknown');
            return {
                events: [intelEvent(state, op)],
                flags: { intel: withDiscoveredWeakness(state, op.characterId, op.weaknessId) },
            };
        }
        case 'faction': {
            const events = [];
            if (op.influenceDelta) {
                const current = Number(state?.factions?.[op.factionId]?.influence ?? 50);
                events.push({ type: 'SET_FACTION_INFLUENCE', factionId: op.factionId, influence: Math.max(0, Math.min(100, current + op.influenceDelta)) });
            }
            if (op.allegiance && op.characterId && state?.characters?.[op.characterId]) {
                // Engine-made (an Intimidate order): the character, not the player, changes sides.
                events.push({
                    type: 'SET_CHARACTER_FIELDS',
                    characterId: op.characterId,
                    allegiance: op.allegiance,
                    ...(typeof op.side === 'string' ? { side: op.side } : {}),
                });
                events.push({ type: 'ADD_EVENT', summary: `${nameOf(state, op.characterId)} turned toward ${state?.factions?.[op.allegiance]?.name ?? op.allegiance}.`, tags: ['allegiance'] });
            } else if (op.allegiance) {
                events.push({ type: 'SET_PLAYER_FIELDS', allegiance: op.allegiance });
                events.push({ type: 'ADD_EVENT', summary: `You sided with ${state?.factions?.[op.allegiance]?.name ?? op.allegiance}.`, tags: ['allegiance'] });
            }
            return { events, flags: {} };
        }
        case 'method': {
            // Keep: the drafted method joins flags.methods (a same-id chat method is replaced).
            const kept = keepChatMethod(state, op.method);
            if (kept === state) throw new Error('method is not usable');
            return {
                events: [{ type: 'ADD_EVENT', summary: `${nameOf(state, op.method?.ownerId)} has a way of turning people: ${op.method?.name}.`, tags: ['method', 'corruption'] }],
                flags: { methods: kept.flags.methods },
            };
        }
        case 'conversion':
        case 'cure':
            return methodEffect(op, state, context);
        case 'fate': {
            if (isMethodOp(op)) return methodEffect(op, state, context);
            const targetId = op.characterId === 'player' ? playerId : op.characterId;
            const events = [];
            let followUps = [];
            if (op.outcome === 'knighted' && targetId) {
                const knight = knightEffect(op, state, targetId, context);
                events.push(...knight.events);
                followUps = knight.followUps;
            } else if (op.outcome === 'transformed' || op.outcome === 'knighted') {
                if (op.formId && targetId) {
                    events.push({ type: 'TRANSFORM', characterId: targetId, formId: op.formId });
                }
            } else if (FATE_STATUS[op.outcome]) {
                if (targetId) {
                    events.push({ type: 'SET_STATUS', characterId: targetId, status: FATE_STATUS[op.outcome] });
                } else {
                    events.push({ type: 'SET_PLAYER_FIELDS', status: FATE_STATUS[op.outcome] });
                }
            }
            events.push({
                type: 'ADD_EVENT',
                summary: `${describeOp(op, state)}.`,
                tags: op.outcome === 'knighted' ? ['fate', 'knight'] : ['fate'],
            });
            return { events, flags: {}, followUps };
        }
        default:
            throw new Error(`no effect for ${op.kind}`);
    }
}

/**
 * A knighting whose form change was refused still counts: the character is
 * marked corrupted and the Journal says why they kept their form.
 */
function applyKnightingWithoutForm(state, op, context, cause) {
    try {
        const targetId = op.characterId === 'player' ? playerCharacterId(state) : op.characterId;
        if (!targetId || !state?.characters?.[targetId]) {
            return null;
        }
        return applyWorldEvents(state, [
            { type: 'SET_STATUS', characterId: targetId, status: 'corrupted' },
            { type: 'ADD_EVENT', summary: `${describeOp(op, state)}.`, tags: ['fate', 'knight'] },
            {
                type: 'ADD_EVENT',
                summary: `${nameOf(state, targetId)} keeps their current form (${cause?.message ?? 'the change was refused'}).`,
                tags: ['knight'],
            },
        ], context);
    } catch {
        return null;
    }
}

/**
 * A conversion or cure whose card change was refused still counts: the
 * conversion is recorded (or cleared) and the Journal says why the character
 * keeps their form.
 */
function applyMethodOpWithoutForm(state, op, context, cause) {
    try {
        const effect = methodEffect(op, state, context, { withForm: false });
        return applyWorldEvents(state, [
            ...effect.events,
            {
                type: 'ADD_EVENT',
                summary: `${nameOf(state, op.characterId)} keeps their current form (${cause?.message ?? 'the change was refused'}).`,
                tags: ['fate', 'conversion'],
            },
        ], context);
    } catch {
        return null;
    }
}

/**
 * Apply ops one by one: a failing op is reported and skipped, never sinks
 * the batch. `condition` ops are not handled here (they go through the
 * tracker's player-path normalizer). Returns `{ state, applied, failed,
 * followUps }`; a follow-up is work the engine owes after the state change
 * (a knighted character with no knight card needs one generated).
 *
 * `context` is the reducer's form context (`registry`, `formGroups`,
 * `formRules`) plus `knightFormKind` for villain seasons.
 */
export function applyOps(state, ops, { context = {} } = {}) {
    let working = state;
    const applied = [];
    const failed = [];
    const followUps = [];
    const dropped = [];
    for (const op of asArray(ops)) {
        if (op.kind === 'condition') {
            continue;
        }
        try {
            const effect = opEffect(op, working, context);
            const start = effect.replace ?? working;
            let next = effect.events.length > 0 ? applyWorldEvents(start, effect.events, context) : start;
            if (Object.keys(effect.flags).length > 0) {
                const patch = { ...effect.flags };
                if (patch.subScene === null) {
                    const flags = { ...(next.flags ?? {}) };
                    delete flags.subScene;
                    delete patch.subScene;
                    next = { ...next, flags: { ...flags, ...patch } };
                } else {
                    next = withFlags(next, patch);
                }
            }
            working = next;
            applied.push(op);
            followUps.push(...asArray(effect.followUps));
            for (const entry of asArray(effect.dropped)) {
                dropped.push(entry);

            }
        } catch (error) {
            const retried = op.kind === 'fate' && op.outcome === 'knighted'
                ? applyKnightingWithoutForm(working, op, context, error)
                : (isMethodOp(op) ? applyMethodOpWithoutForm(working, op, context, error) : null);
            if (retried) {
                working = retried;
                applied.push(op);
            } else {
                failed.push({ op, error: error?.message ?? String(error) });
            }
        }
    }
    return { state: working, applied, failed, followUps, dropped };
}

/* ------------------------------------------------------------------ */
/* Pending ops                                                          */
/* ------------------------------------------------------------------ */

export function readPendingOps(state) {
    return asArray(state?.flags?.pendingOps);
}

/** How many turns a pending op waits: a technique and a scene offer wait longer than a routine change. */
function pendingTurns(op, ttl) {
    if (op.kind === 'technique') return Math.max(ttl, TECHNIQUE_PENDING_TURNS);
    if (op.kind === 'scene-offer') return Math.max(ttl, SCENE_OFFER_PENDING_TURNS);
    return ttl;
}

/** Queue big ops for confirmation; they lapse after `ttl` turns. */
export function addPendingOps(state, ops, { ttl = DEFAULT_PENDING_TURNS } = {}) {
    // A finished training goal waits longer than a routine change (see below).
    if (asArray(ops).length === 0) {
        return state;
    }
    const turn = state?.meta?.turn ?? 0;
    const existing = readPendingOps(state);
    const added = ops.map((op, index) => ({
        id: `op-${turn}-${existing.length + index}-${op.kind}`,
        op,
        summary: describeOp(op, state),
        createdTurn: turn,
        // Ops are queued before this reply's clock tick, so count from the
        // next turn: the player gets `ttl` full turns to decide.
        expiresTurn: turn + 1 + pendingTurns(op, ttl),
    }));
    return withFlags(state, { pendingOps: [...existing, ...added].slice(-MAX_PENDING) });
}

/**
 * Accept or reject one pending op. Accepting applies it; a failure to apply
 * removes it anyway and reports the error.
 */
export function resolvePendingOp(state, id, accept, { context = {} } = {}) {
    const pending = readPendingOps(state);
    const entry = pending.find((item) => item.id === id);
    if (!entry) {
        return { ok: false, state, error: 'unknown pending op' };
    }
    const remaining = pending.filter((item) => item.id !== id);
    let next = withFlags(state, { pendingOps: remaining });
    const isTechnique = entry.op?.kind === 'technique';
    if (!accept) {
        const events = [{ type: 'ADD_EVENT', summary: `Set aside: ${entry.summary}.`, tags: ['tracker', 'rejected'] }];
        if (isTechnique) {
            events.push({ type: 'ADD_EVENT', summary: 'The training ended without a new technique.', tags: ['training'] });
            next = clearTraining(next);
        }
        next = applyWorldEvents(next, events, context);
        // A set-aside scene is not offered again until that relationship's stage changes.
        if (entry.op?.kind === 'scene-offer') next = markSceneOffer(next, entry.op.crossing, 'setAside');
        return { ok: true, state: next, accepted: false, entry };
    }
    const result = applyOps(next, [entry.op], { context });
    if (result.failed.length > 0) {
        return { ok: false, state: isTechnique ? clearTraining(next) : next, error: result.failed[0].error, entry };
    }
    return { ok: true, state: result.state, accepted: true, entry, followUps: result.followUps };
}

/** Drop pending ops past their turn; each lapse is noted in the Journal. */
export function expirePendingOps(state, { context = {} } = {}) {
    const turn = state?.meta?.turn ?? 0;
    const pending = readPendingOps(state);
    const lapsed = pending.filter((item) => item.expiresTurn <= turn);
    if (lapsed.length === 0) {
        return { state, lapsed: [] };
    }
    let next = withFlags(state, { pendingOps: pending.filter((item) => item.expiresTurn > turn) });
    // A lapsed technique ends its training; the goal must not stay stuck on "ready".
    if (lapsed.some((item) => item.op?.kind === 'technique')) next = clearTraining(next);
    // A lapsed scene offer counts as set aside.
    for (const item of lapsed) {
        if (item.op?.kind === 'scene-offer') next = markSceneOffer(next, item.op.crossing, 'setAside');
    }
    next = applyWorldEvents(next, lapsed.map((item) => ({
        type: 'ADD_EVENT',
        summary: `Unconfirmed, let go: ${item.summary}.`,
        tags: ['tracker', 'lapsed'],
    })), context);
    return { state: next, lapsed };
}

/** Open leads, newest last. */
export function readOpenLeads(state) {
    return asArray(state?.flags?.leads).filter((lead) => lead?.status === 'open');
}
