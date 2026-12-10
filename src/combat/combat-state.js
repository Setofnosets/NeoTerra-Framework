/**
 * Combat state flow: start, apply an attempt, end.
 *
 * A fight is a run of action checks (`src/flows/action-check.js`). The flow is
 * the authority for the fight's bookkeeping: it opens the fight (optionally
 * with an opening edge), applies the fight part of each resolved check (edges
 * gained and consumed, the failure streak, injuries, the attempt log, defeat,
 * a finisher's win, an escape, the stalemate cap), and closes it, carrying the
 * injuries taken into the player's `injuries` list. There are no hit points
 * and no enemy turns: opponents act through the player's failures and costs.
 * The narrator only describes what the engine already decided.
 */

import { applyWorldEvents } from '../state/reducer.js';
import { cloneWorldState, validateWorldState } from '../state/world-state.js';
import { playerRole } from '../core/attempt-contract.js';
import { FIGHT_ROUND_CAP } from '../flows/action-check.js';
import { methodsInPlay } from '../data/methods.js';
import { conversionOfferForCapture, defeatCorruptionPlan } from '../flows/player-corruption.js';
// Only called at run time, so the import cycle with tracker-ops is harmless.
import { queueConversionOffer } from '../agents/tracker-ops.js';

const SERIOUS_SUFFIX = ' (serious)';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function failure(reason, message) {
    return { ok: false, reason, message: message ?? reason };
}

/**
 * A capture by a converter after a lost fight offers the player a conversion.
 * Returns the offer (`{ characterId, methodId, ownerId }`) or null.
 */
/**
 * A converter who captured the player offers a conversion scene (Keep / Set
 * aside). Returns the offer and the state with it queued (unchanged when the
 * offer cannot be made).
 */
function captureOffer(state) {
    const offer = conversionOfferForCapture(state, methodsInPlay(state));
    if (!offer) {
        return { offer: null, state };
    }
    const queued = queueConversionOffer(state, {
        characterId: offer.characterId,
        methodId: offer.methodId,
        evidence: 'Captured after a lost fight.',
    });
    return { offer, state: queued?.ok ? queued.state : state };
}

function logWarning(log, message, error) {
    try {
        if (typeof log === 'function') {
            log(message, error);
        } else if (log && typeof log.warn === 'function') {
            log.warn(message, error);
        }
    } catch {
        // Logging must never break a combat action.
    }
}

function characterName(state, characterId) {
    if (characterId === 'player' && state?.player?.identity !== 'canon') {
        return state?.player?.displayName ?? 'The Player';
    }
    const character = state?.characters?.[characterId];
    return character?.displayName ?? character?.charId ?? characterId;
}

function defaultActorId(state) {
    if (state?.player?.identity === 'canon' && state.player.characterId) {
        return state.player.characterId;
    }
    return 'player';
}

/** Combat auto-hold setting; a settings read failure defaults to holding. */
function combatAutoHoldFrom(getSettings) {
    try {
        const settings = typeof getSettings === 'function' ? getSettings() : null;
        // A disabled clock has nothing to freeze; recording a hold would only
        // mislabel the chip and the scene block as frozen.
        if (settings?.clock?.enabled === false) {
            return false;
        }
        return settings?.clock?.autoHold?.combat !== false;
    } catch {
        return true;
    }
}

function sidesFor(participants, sides) {
    if (isObject(sides)) {
        return { ...sides };
    }
    const out = {};
    participants.forEach((participantId, index) => {
        out[participantId] = index % 2 === 0 ? 'a' : 'b';
    });
    return out;
}

function inferWinnerSide(participants, sides, loserIds) {
    if (!Array.isArray(loserIds) || loserIds.length === 0 || !isObject(sides)) {
        return null;
    }
    const loserSides = new Set(loserIds.map((id) => sides[id]).filter(Boolean));
    const allSides = new Set(participants.map((id) => sides[id]).filter(Boolean));
    if (loserSides.size !== 1 || allSides.size !== 2) {
        return null;
    }
    const losing = [...loserSides][0];
    return [...allSides].find((side) => side !== losing) ?? null;
}

/** The injuries a fight took, as the plain strings the player's list holds. */
function injuryStrings(combat) {
    return (Array.isArray(combat?.injuries) ? combat.injuries : [])
        .filter((injury) => isObject(injury) && typeof injury.text === 'string' && injury.text.trim())
        .map((injury) => (injury.serious ? `${injury.text}${SERIOUS_SUFFIX}` : injury.text));
}

/** The event that carries a fight's injuries into the player's list (or null). */
function carryInjuriesEvent(state, combat) {
    const taken = injuryStrings(combat);
    if (taken.length === 0) {
        return null;
    }
    const role = playerRole(state);
    const held = Array.isArray(role.injuries) ? role.injuries : [];
    const merged = [...held];
    for (const injury of taken) {
        if (!merged.includes(injury)) merged.push(injury);
    }
    return merged.length === held.length ? null : { type: 'SET_PLAYER_FIELDS', injuries: merged };
}

/** End the active fight in a state copy (the story ended it). Pure. */
export function endCombatInState(state, { endReason = 'narrated', loserIds = [] } = {}) {
    return finishCombat({ ...state }, { endReason, loserIds });
}

function finishCombat(state, { endReason, loserIds = [], extra = {} } = {}) {
    const combat = isObject(state.scene?.combat) ? state.scene.combat : {};
    const participants = Array.isArray(combat.participants) ? combat.participants.slice() : [];
    const lastCombat = {
        id: combat.id ?? null,
        kind: combat.kind ?? 'skirmish',
        stakes: combat.stakes ?? '',
        intent: combat.intent ?? '',
        participants,
        sides: isObject(combat.sides) ? { ...combat.sides } : null,
        round: Number.isInteger(combat.round) ? combat.round : 0,
        maxRounds: Number.isInteger(combat.maxRounds) ? combat.maxRounds : FIGHT_ROUND_CAP,
        endReason,
        reason: endReason,
        endedTurn: state.meta?.turn ?? 0,
        winnerSide: inferWinnerSide(participants, combat.sides, loserIds),
        loserIds: loserIds.slice(),
        injuries: injuryStrings(combat),
        summary: `${combat.kind ?? 'skirmish'} ended: ${endReason}`,
        ...extra,
    };
    state.flags = {
        ...(isObject(state.flags) ? state.flags : {}),
        lastCombat,
    };
    const events = [];
    const carry = carryInjuriesEvent(state, combat);
    if (carry) {
        events.push(carry);
    }
    events.push({ type: 'COMBAT_END' });
    return applyWorldEvents(state, events);
}

/**
 * Add the fight to a state: the COMBAT_START event with the new fight fields.
 * Pure; returns `{ ok, state }` or a failure.
 */
function startInState(state, {
    participants,
    sides = null,
    stakes = '',
    intent = '',
    kind = 'skirmish',
    locationId = null,
    seed = null,
    openingEdge = null,
    hold = true,
    now = Date.now,
} = {}) {
    if (!isObject(state)) {
        return failure('no-state', 'No seeded WorldState');
    }
    if (isObject(state.scene?.combat)) {
        return failure('combat-active', 'A conflict is already active');
    }
    if (!Array.isArray(participants) || participants.length < 2) {
        return failure('invalid-participants', 'A conflict requires at least two participants');
    }
    const unique = [];
    for (const participantId of participants) {
        if (typeof participantId !== 'string' || participantId.length === 0) {
            return failure('invalid-participants', 'Participant ids must be non-empty strings');
        }
        if (unique.includes(participantId)) {
            return failure('duplicate-participant', `Duplicate participant "${participantId}"`);
        }
        if (participantId === 'player') {
            if (state.player?.identity !== 'custom') {
                return failure(
                    'invalid-participant',
                    'The "player" participant is only valid for a custom persona; use the canon character id',
                );
            }
        } else if (!state.characters?.[participantId]) {
            return failure('unknown-participant', `Unknown participant "${participantId}"`);
        }
        unique.push(participantId);
    }

    let resolvedSides;
    if (sides !== null && sides !== undefined) {
        if (!isObject(sides)) {
            return failure('invalid-sides', 'sides must map participant ids to "a" or "b"');
        }
        resolvedSides = {};
        for (const participantId of unique) {
            const side = sides[participantId];
            if (side !== 'a' && side !== 'b') {
                return failure(
                    'unknown-side',
                    `Participant "${participantId}" has no valid side`,
                );
            }
            resolvedSides[participantId] = side;
        }
        const values = new Set(Object.values(resolvedSides));
        if (!values.has('a') || !values.has('b')) {
            return failure('invalid-sides', 'Both sides must have at least one participant');
        }
    } else {
        resolvedSides = sidesFor(unique, null);
    }

    const resolvedSeed = Number.isFinite(Number(seed)) && seed !== null ? Number(seed) : now();
    const edges = { player: [], opponents: [] };
    if (isObject(openingEdge) && typeof openingEdge.text === 'string' && openingEdge.text.trim()) {
        const side = openingEdge.side === 'opponents' ? 'opponents' : 'player';
        edges[side].push({ id: `${side === 'player' ? 'p' : 'o'}0-1`, text: openingEdge.text.trim() });
    }
    try {
        return {
            ok: true,
            state: applyWorldEvents(state, [{
                type: 'COMBAT_START',
                participants: unique,
                kind: typeof kind === 'string' && kind.length > 0 ? kind : 'skirmish',
                locationId: locationId ?? state.scene?.locationId ?? null,
                id: `combat-${resolvedSeed}`,
                stakes: typeof stakes === 'string' ? stakes : '',
                intent: typeof intent === 'string' ? intent : '',
                seed: resolvedSeed,
                sides: resolvedSides,
                round: 0,
                maxRounds: FIGHT_ROUND_CAP,
                status: 'active',
                edges,
                failStreak: 0,
                injuries: [],
                log: [],
                hold,
            }]),
        };
    } catch (error) {
        return failure('rejected', error?.message ?? String(error));
    }
}

/**
 * Create a combat flow bound to one WorldState store.
 *
 *   start({ participants, sides?, stakes?, intent?, kind?, locationId?, seed?, openingEdge? })
 *       -> { ok, combat, state } | { ok: false, reason, message }
 *       `openingEdge` is `{ side: 'player'|'opponents', text }`.
 *   applyAttempt({ checkResult })
 *       -> { ok, before, state, started, ended, endReason, result, combat }
 *       Applies a whole `resolveCheck` result in one write: its events, its
 *       flags patch, and the fight part (combat patch, a started fight, an
 *       ended fight with injuries carried out).
 *   surrender({ characterId? }) -> { ok, ended, endReason, state }
 *   end({ reason? })            -> { ok, ended, endReason, state }
 *   activeCombat()              -> scene.combat | null
 *
 * @param {{
 *   store: { get(): object, replace(state: object): object },
 *   getSettings?: (() => object) | null,
 *   now?: () => number,
 *   log?: ((message: string, error?: unknown) => void) | null,
 * }} options
 */
export function createCombatFlow({ store, getSettings = null, now = Date.now, log = null } = {}) {
    if (!store || typeof store.get !== 'function' || typeof store.replace !== 'function') {
        throw new TypeError('createCombatFlow requires a WorldState store');
    }

    function activeCombat() {
        const state = store.get();
        return isObject(state?.scene?.combat) ? state.scene.combat : null;
    }

    function start(options = {}) {
        const state = store.get();
        const result = startInState(state, {
            ...options,
            hold: combatAutoHoldFrom(getSettings),
            now,
        });
        if (!result.ok) {
            if (result.reason === 'rejected') {
                logWarning(log, 'Combat start rejected; state unchanged', result.message);
            }
            return result;
        }
        store.replace(result.state);
        return { ok: true, combat: store.get().scene.combat, state: store.get() };
    }

    function applyAttempt({ checkResult = null } = {}) {
        const state = store.get();
        if (!isObject(state)) {
            return failure('no-state', 'No seeded WorldState');
        }
        if (!isObject(checkResult) || !isObject(checkResult.record) || checkResult.blocked) {
            return failure('invalid-check', 'There is no resolved check to apply');
        }
        try {
            let next = applyWorldEvents(state, Array.isArray(checkResult.events) ? checkResult.events : []);
            const flagsPatch = isObject(checkResult.flagsPatch) ? checkResult.flagsPatch : {};
            if (Object.keys(flagsPatch).length > 0) {
                next = { ...next, flags: { ...(isObject(next.flags) ? next.flags : {}), ...flagsPatch } };
            }
            const fight = isObject(checkResult.fight) ? checkResult.fight : {};
            const patch = isObject(checkResult.combatPatch) ? checkResult.combatPatch : null;
            let started = false;
            let ended = false;
            let conversionOffer = null;
            if (isObject(next.scene?.combat)) {
                if (patch) {
                    next = {
                        ...next,
                        scene: { ...next.scene, combat: { ...next.scene.combat, ...structuredClone(patch) } },
                    };
                }
            } else if (fight.started === true && isObject(fight.start)) {
                const opened = startInState(next, { ...fight.start, hold: combatAutoHoldFrom(getSettings), now });
                if (!opened.ok) {
                    return opened;
                }
                next = opened.state;
                started = true;
            }
            // A fight can end on the check that opened it (the player was
            // already spent), so this runs after the start as well.
            if (fight.ended === true && isObject(next.scene?.combat)) {
                const combat = next.scene.combat;
                const actorId = defaultActorId(next);
                const opponents = (Array.isArray(combat.participants) ? combat.participants : [])
                    .filter((id) => id !== actorId
                        && (!isObject(combat.sides) || combat.sides[id] !== combat.sides[actorId]));
                const result = typeof fight.result === 'string' ? fight.result : 'defeat';
                next = finishCombat({ ...next }, {
                    endReason: fight.endReason ?? 'ended',
                    loserIds: result === 'victory' ? opponents : (result === 'defeat' ? [actorId] : []),
                    extra: { result },
                });
                ended = true;
                if (result === 'defeat') {
                    const captured = captureOffer(next);
                    conversionOffer = captured.offer;
                    next = captured.state;
                }
            }
            const validation = validateWorldState(next);
            if (!validation.ok) {
                throw new Error(validation.errors.map((error) => `${error.path}: ${error.message}`).join('; '));
            }
            store.replace(next);
            return {
                ok: true,
                before: state,
                state: store.get(),
                started,
                ended,
                endReason: ended ? (fight.endReason ?? 'ended') : null,
                result: ended ? (fight.result ?? null) : null,
                combat: store.get().scene?.combat ?? null,
                ...(conversionOffer ? { conversionOffer } : {}),
            };
        } catch (error) {
            logWarning(log, 'Combat attempt rejected; state unchanged', error);
            return failure('rejected', error?.message ?? String(error));
        }
    }

    function surrender({ characterId = null } = {}) {
        const state = store.get();
        const combat = state?.scene?.combat;
        if (!isObject(combat)) {
            return failure('no-combat', 'No conflict is active');
        }
        const actorId = characterId ?? defaultActorId(state);
        const participants = Array.isArray(combat.participants) ? combat.participants : [];
        if (!participants.includes(actorId)) {
            return failure('unknown-actor', `"${String(actorId)}" is not a participant`);
        }
        try {
            // Yielding to a converter's side leaves its mark (phase 5, M7).
            const player = actorId === defaultActorId(state);
            const plan = player
                ? defeatCorruptionPlan({ state, combat, methods: methodsInPlay(state) })
                : null;
            let next = applyWorldEvents(state, [{
                type: 'ADD_EVENT',
                summary: `${characterName(state, actorId)} yields, ending the conflict.`,
                actors: [actorId].filter((id) => Boolean(state.characters?.[id])),
                tags: ['combat', 'surrender'],
            }, ...(plan ? plan.events : [])]);
            if (state.player?.identity === 'canon'
                && actorId === state.player.characterId
                && state.characters?.[actorId]) {
                next = applyWorldEvents(next, [{
                    type: 'SET_STATUS',
                    characterId: actorId,
                    status: 'captured',
                }]);
            }
            next = finishCombat({ ...next }, {
                endReason: 'surrender',
                loserIds: [actorId],
                extra: { lastAction: 'surrender', result: 'defeat' },
            });
            const captured = captureOffer(next);
            const conversionOffer = captured.offer;
            store.replace(captured.state);
            return {
                ok: true,
                ended: true,
                endReason: 'surrender',
                state: store.get(),
                ...(conversionOffer ? { conversionOffer } : {}),
            };
        } catch (error) {
            logWarning(log, 'Combat surrender rejected; state unchanged', error);
            return failure('rejected', error?.message ?? String(error));
        }
    }

    function end({ reason = 'ended' } = {}) {
        const state = store.get();
        if (!isObject(state?.scene?.combat)) {
            return failure('no-combat', 'No conflict is active');
        }
        try {
            const next = finishCombat(cloneWorldState(state), {
                endReason: typeof reason === 'string' && reason.length > 0 ? reason : 'ended',
            });
            store.replace(next);
            return {
                ok: true,
                ended: true,
                endReason: next.flags?.lastCombat?.endReason ?? reason,
                state: store.get(),
            };
        } catch (error) {
            logWarning(log, 'Combat end rejected; state unchanged', error);
            return failure('rejected', error?.message ?? String(error));
        }
    }

    return {
        start,
        applyAttempt,
        surrender,
        end,
        activeCombat,
        getState: () => store.get(),
    };
}
