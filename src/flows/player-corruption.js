/**
 * The player's corruption and Ascension (phase 5, decisions M7 and M8).
 *
 * Pure helpers shared by the action check, the combat flow, the bad-end flow
 * and the UI:
 *
 * - who converts the player when a fight is lost (`converterForDefeat`) and
 *   what a capture by a converter offers (`conversionOfferForCapture`);
 * - the corruption and Ascension meters as the player sees them
 *   (`corruptionView`, `ascensionView`), with the source method's name and
 *   stage word;
 * - the events a pushed corruption-cost power writes, which differ in villain
 *   seasons (Ascension instead of corruption);
 * - the season's villain-victory lead that full Ascension adds once.
 *
 * Words only toward the narrator: nothing here puts a number in a directive.
 */

import {
    DEFEAT_CORRUPTION,
    PLAYER_MAX_STAGE,
    PROGRESS_PER_STAGE,
    corruptionStageWord,
    methodAgents,
} from '../core/phase5-contract.js';
import { PUSH_CORRUPTION } from '../core/attempt-contract.js';
import { allMethods, methodById, methodsInPlay } from '../data/methods.js';
import { getLoadedSeason } from '../data/seasons.js';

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

/** Villain seasons relabel the meters; the same test as `src/ui/resource-labels.js`. */
export function isVillainSeason(state) {
    return state?.playerRole === 'villain';
}

/** The id the player acts under in a fight: the canon card, else 'player'. */
export function playerActorId(state) {
    return state?.player?.identity === 'canon' && state.player.characterId
        ? state.player.characterId
        : 'player';
}

/** The player's owner id in the method registry (`playerOwnerId` in the contract). */
function playerOwner(state) {
    return state?.player?.identity === 'canon' ? (state.player.characterId ?? 'player') : 'player';
}

/* ------------------------------------------------------------------ */
/* Meters as the player sees them                                      */
/* ------------------------------------------------------------------ */

/**
 * The player's corruption: stage, progress, the source method (or null), the
 * stage word and the name to show on the bar.
 */
export function corruptionView(state, methods = null, holder = null) {
    const source0 = isObject(holder) ? holder : state?.player;
    const corruption = isObject(source0?.corruption) ? source0.corruption : {};
    const stage = Number.isInteger(corruption.stage) ? Math.max(0, corruption.stage) : 0;
    const progress = Math.min(100, Math.max(0, Number(corruption.progress) || 0));
    const source = typeof corruption.source === 'string' ? corruption.source : null;
    const list = Array.isArray(methods) ? methods : allMethods(state);
    const method = source ? methodById(list, source) : null;
    return {
        stage,
        progress,
        source,
        method,
        sourceName: method?.name ?? null,
        word: corruptionStageWord(stage, method),
    };
}

/** The player's Ascension (villain seasons): progress 0..100. */
export function ascensionView(state, holder = null) {
    const value = Number((isObject(holder) ? holder : state?.player)?.ascension?.progress);
    const progress = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
    return { progress, full: progress >= PROGRESS_PER_STAGE };
}

/* ------------------------------------------------------------------ */
/* Defeat by a converter's side                                        */
/* ------------------------------------------------------------------ */

/** The opponents in a fight (or a `flags.lastCombat` record): the other side from the player's. */
export function opponentsOf(state, combat) {
    const actorId = playerActorId(state);
    const participants = asArray(combat?.participants);
    const sides = isObject(combat?.sides) ? combat.sides : null;
    return participants.filter((id) => id !== actorId && (!sides || sides[id] !== sides[actorId]));
}

function opponentServes(state, method, opponentId) {
    const character = state?.characters?.[opponentId];
    if (!isObject(character)) {
        return false;
    }
    // Converted by this method (step 2 records `character.conversion`).
    if (isObject(character.conversion)
        && (character.conversion.methodId === method.id || character.conversion.ownerId === method.ownerId)) {
        return true;
    }
    // Sworn to the method's faction.
    return Boolean(method.factionId)
        && (character.allegiance === method.factionId || character.factionId === method.factionId);
}

/**
 * The method whose owner, helper, convert or faction is among the opponents,
 * or null. The first match in `methods` order wins. A method the player owns
 * never converts the player.
 *
 * @param {object} state
 * @param {{participants?: string[], sides?: object}} combat a fight or `flags.lastCombat`
 * @param {object[]} [methods] methods in play (default: `methodsInPlay(state)`)
 */
export function converterForDefeat(state, combat, methods = null, opponentIds = null) {
    const opponents = Array.isArray(opponentIds) ? opponentIds : opponentsOf(state, combat);
    if (opponents.length === 0) {
        return null;
    }
    const owner = playerOwner(state);
    const list = Array.isArray(methods) ? methods : methodsInPlay(state);
    return list.find((method) => method.ownerId !== owner
        && (opponents.some((id) => methodAgents(method).includes(id))
            || opponents.some((id) => opponentServes(state, method, id)))) ?? null;
}

/** The sentence the directive and the Journal use (words only). */
export function defeatMarkLine(method) {
    return method ? `The defeat leaves ${method.name}'s mark on them.` : '';
}

/**
 * What losing a fight to a converter's side does: the corruption event and the
 * words for the directive. Null when no method's side is among the opponents.
 *
 *   { method, events: [ADD_PLAYER_CORRUPTION], words }
 */
export function defeatCorruptionPlan({ state, combat = null, opponentIds = null, methods = null } = {}) {
    const method = converterForDefeat(state, combat, methods, opponentIds);
    if (!method) {
        return null;
    }
    return {
        method,
        events: [{ type: 'ADD_PLAYER_CORRUPTION', amount: DEFEAT_CORRUPTION, methodId: method.id }],
        words: defeatMarkLine(method),
    };
}

/**
 * A capture by a converter: the player (a canon card, so there is a card to
 * convert) is captured after a lost fight against a converter's side. Returns
 * `{ characterId, methodId, ownerId }` for `queueConversionOffer`, else null.
 */
export function conversionOfferForCapture(state, methods = null) {
    const player = state?.player;
    if (player?.identity !== 'canon' || typeof player.characterId !== 'string') {
        return null;
    }
    const status = state?.characters?.[player.characterId]?.status ?? player.status;
    if (status !== 'captured') {
        return null;
    }
    const last = state?.flags?.lastCombat;
    if (!isObject(last) || (last.result !== 'defeat' && last.endReason !== 'surrender')) {
        return null;
    }
    const method = converterForDefeat(state, last, methods);
    return method ? { characterId: player.characterId, methodId: method.id, ownerId: method.ownerId } : null;
}

/* ------------------------------------------------------------------ */
/* Pushing a corruption-cost power                                     */
/* ------------------------------------------------------------------ */

/**
 * Why a corruption push is refused, or null. A push that would reach the last
 * stage (and so end the story) is refused; villain seasons feed Ascension,
 * which never blocks.
 */
export function corruptionPushBlock(state) {
    if (isVillainSeason(state)) {
        return null;
    }
    const { stage, progress } = corruptionView(state, []);
    const reaches = stage >= PLAYER_MAX_STAGE
        || (stage === PLAYER_MAX_STAGE - 1 && progress + PUSH_CORRUPTION >= PROGRESS_PER_STAGE);
    return reaches ? 'Pushing further would cost too much of yourself.' : null;
}

/** The season's villain-victory scene as a lead (words only). */
export function ascensionVictoryLead(state, season = null) {
    const beats = asArray(season?.canonBeats);
    const beat = beats.find((entry) => entry?.act === 'resolution') ?? null;
    let destinationId = null;
    for (const predicate of asArray(beat?.completion?.predicates)) {
        if (typeof predicate?.locationId === 'string' && isObject(state?.locations?.[predicate.locationId])) {
            destinationId = predicate.locationId;
            break;
        }
    }
    const scene = clip(beat?.description, 180);
    return {
        id: 'ascension-victory',
        title: clip(beat?.title, 60) || 'The victory within reach',
        detail: 'Your ascension is complete. Nothing stands between you and the season\'s end on your terms.',
        setup: clip(`Your hold is complete and the way is open. ${scene}`.trim(), 280),
        destinationId,
        risk: 'grave',
        reward: { kind: 'none', text: '' },
        source: 'ascension',
    };
}

/**
 * The events for pushing a corruption-cost power. Hero seasons add
 * corruption progress; villain seasons add Ascension instead and, when it
 * reaches the top, carry the victory lead (added once by the reducer).
 *
 * @param {object} state
 * @param {{ amount?: number, season?: object|null }} [options]
 */
export function pushCorruptionEvents(state, { amount = PUSH_CORRUPTION, season = null } = {}) {
    if (!isVillainSeason(state)) {
        return [{ type: 'ADD_PLAYER_CORRUPTION', amount }];
    }
    const reaches = ascensionView(state).progress + amount >= PROGRESS_PER_STAGE;
    const event = { type: 'ADD_PLAYER_ASCENSION', amount };
    if (reaches) {
        event.lead = ascensionVictoryLead(state, season ?? getLoadedSeason(state?.seasonId));
    }
    return [event];
}
