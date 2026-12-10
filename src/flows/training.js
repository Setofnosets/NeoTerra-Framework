/**
 * Training: getting stronger is a story event, never a number.
 *
 * The player picks Train in downtime with a goal in their own words ("extend
 * my cloak to someone next to me"). Each Train session adds one; the goal
 * needs 3 sessions, or 2 with a mentor or at a training facility. When the
 * sessions are done the Technique Writer writes the technique and it goes
 * through the Keep / Set aside strip (a `technique` pending op).
 *
 *   flags.training = {
 *     goal, characterId|null, mentorId|null, facility, sessions, needed,
 *     startedTurn, status: 'active' | 'writing' | 'ready' | 'failed',
 *   }
 *
 * Pure: every function takes a state and returns a new one. The counts are
 * for the player's own UI only; they never reach the narrator.
 */

import { playerCharacterId } from '../core/attempt-contract.js';

export const TRAINING_STATUSES = Object.freeze(['active', 'writing', 'ready', 'failed']);
export const SESSIONS_SOLO = 3;
export const SESSIONS_ASSISTED = 2;
export const MAX_GOAL = 200;
/** A technique waiting for Keep / Set aside stays longer than a routine op. */
export const TECHNIQUE_PENDING_TURNS = 6;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function withFlags(state, patch) {
    return { ...state, flags: { ...(state?.flags ?? {}), ...patch } };
}

/**
 * Words that mark a place as somewhere people train. Whole-word matches on
 * the location's name and tags, so "Training Grounds", "Hero Academy",
 * "dojo" and "sparring-hall" count while "Strain Lab" does not.
 */
const FACILITY_WORDS = /\b(training|trainee|dojo|gym|gymnasium|academy|barracks|boot\s?camp|drill|sparring|workout|proving\s?grounds?|obstacle|firing\s?range|practice)\b/i;
/** A looser phrase test for the description and a sub-scene place. */
const FACILITY_PHRASES = /\b(training (?:room|hall|ground|grounds|facility|yard|centre|center|floor|ring)|sparring|dojo|gym\b|gymnasium|practice (?:room|range|yard)|firing range|drill (?:yard|hall|ground))/i;
/** A hero or villain base (kind "base") keeps a training room. */
const BASE_TAGS = new Set(['hero-base', 'villain-base']);

/**
 * Does the current location look like a training place? True when the name or
 * a tag names training ("Training Grounds", "gym", "dojo", "academy"), when
 * the description or the sub-scene place the player is in describes a
 * training room, or when it is a hero or villain base (kind "base" tagged hero-base or villain-base,
 * which keeps training rooms). Explicit `training: true` or the
 * `training` tag on a location always wins. Conservative on purpose: a
 * hospital or a plaza is not a facility.
 */
export function isTrainingFacility(state) {
    const place = clip(state?.flags?.subScene?.place, 160);
    if (place && FACILITY_PHRASES.test(place)) {
        return true;
    }
    const location = state?.locations?.[state?.scene?.locationId];
    if (!isObject(location)) {
        return false;
    }
    if (location.training === true) {
        return true;
    }
    const tags = asArray(location.tags).filter((tag) => typeof tag === 'string');
    if (FACILITY_WORDS.test(String(location.name ?? '')) || tags.some((tag) => FACILITY_WORDS.test(tag))) {
        return true;
    }
    if (FACILITY_PHRASES.test(String(location.description ?? ''))) {
        return true;
    }
    return location.kind === 'base' && tags.some((tag) => BASE_TAGS.has(tag));
}

/** Sessions a goal needs. */
export function sessionsNeeded({ mentorId = null, facility = false } = {}) {
    return mentorId || facility ? SESSIONS_ASSISTED : SESSIONS_SOLO;
}

/** The stored training record, or null. */
export function readTraining(state) {
    const raw = state?.flags?.training;
    if (!isObject(raw) || typeof raw.goal !== 'string' || !raw.goal) {
        return null;
    }
    return {
        goal: raw.goal,
        characterId: typeof raw.characterId === 'string' ? raw.characterId : null,
        mentorId: typeof raw.mentorId === 'string' ? raw.mentorId : null,
        facility: raw.facility === true,
        sessions: Number.isInteger(raw.sessions) && raw.sessions > 0 ? raw.sessions : 0,
        needed: Number.isInteger(raw.needed) && raw.needed > 0 ? raw.needed : SESSIONS_SOLO,
        startedTurn: Number.isFinite(raw.startedTurn) ? raw.startedTurn : 0,
        status: TRAINING_STATUSES.includes(raw.status) ? raw.status : 'active',
    };
}

/** True while a goal is being trained toward (sessions can still be added). */
export function isTrainingActive(state) {
    return readTraining(state)?.status === 'active';
}

/** Characters who can mentor: present in the scene, not the player. */
export function mentorCandidates(state) {
    const playerId = playerCharacterId(state);
    // Nobody trains you from the other side of the fight: a mentor is on
    // your side or neutral.
    const mySide = (playerId && state?.characters?.[playerId]?.side) || state?.player?.side || 'neutral';
    const opposed = (side) => mySide !== 'neutral' && side && side !== 'neutral' && side !== mySide;
    return asArray(state?.scene?.present)
        .filter((id) => typeof id === 'string' && id !== playerId && isObject(state?.characters?.[id]))
        .filter((id) => !opposed(state.characters[id].side))
        .map((id) => ({ id, name: state.characters[id].displayName ?? id }));
}

/**
 * Begin a goal. Fails when one is already running, the goal is empty, or the
 * mentor is not present. Does not add a session (the Train action does).
 */
export function startTraining(state, { goal, mentorId = null } = {}) {
    if (!isObject(state)) {
        return { ok: false, reason: 'no-state', state };
    }
    if (readTraining(state)) {
        return { ok: false, reason: 'already-training', state };
    }
    const text = clip(goal, MAX_GOAL);
    if (!text) {
        return { ok: false, reason: 'no-goal', state };
    }
    const mentor = mentorId && mentorCandidates(state).some((entry) => entry.id === mentorId) ? mentorId : null;
    if (mentorId && !mentor) {
        return { ok: false, reason: 'mentor-not-present', state };
    }
    const facility = isTrainingFacility(state);
    const training = {
        goal: text,
        characterId: playerCharacterId(state),
        mentorId: mentor,
        facility,
        sessions: 0,
        needed: sessionsNeeded({ mentorId: mentor, facility }),
        startedTurn: state?.meta?.turn ?? 0,
        status: 'active',
    };
    return { ok: true, state: withFlags(state, { training }), training };
}

/**
 * One Train session. `needed` is fixed when the goal starts (a mentor or
 * facility at that moment), so the count the player sees never moves under
 * them. Reaching `needed` moves the status to 'writing'.
 * Returns `{ ok, state, training, complete }`.
 */
export function addTrainingSession(state) {
    const training = readTraining(state);
    if (!training || training.status !== 'active') {
        return { ok: false, reason: training ? 'not-active' : 'no-training', state };
    }
    const sessions = training.sessions + 1;
    const complete = sessions >= training.needed;
    const next = { ...training, sessions, status: complete ? 'writing' : 'active' };
    return { ok: true, state: withFlags(state, { training: next }), training: next, complete };
}

/** Set the status (writing, ready, failed, active); unchanged when no goal. */
export function setTrainingStatus(state, status) {
    const training = readTraining(state);
    if (!training || !TRAINING_STATUSES.includes(status)) {
        return state;
    }
    return withFlags(state, { training: { ...training, status } });
}

/** Drop the goal (abandoned, kept or set aside). */
export function clearTraining(state) {
    if (!isObject(state?.flags) || !('training' in state.flags)) {
        return state;
    }
    const flags = { ...state.flags };
    delete flags.training;
    return { ...state, flags };
}

/** Walk away from the goal. Allowed in every status except while writing. */
export function abandonTraining(state) {
    const training = readTraining(state);
    if (!training) {
        return { ok: false, reason: 'no-training', state };
    }
    if (training.status === 'writing') {
        return { ok: false, reason: 'writing', state };
    }
    return { ok: true, state: clearTraining(state), training };
}

/** A failed write goes back to 'writing' so it can run again. */
export function retryTraining(state) {
    const training = readTraining(state);
    if (!training || training.status !== 'failed') {
        return { ok: false, reason: 'not-failed', state };
    }
    return { ok: true, state: setTrainingStatus(state, 'writing'), training };
}

/** The pending `technique` op for a finished goal (engine-made, never from the tracker). */
export function buildTechniqueOp({ training, technique }) {
    return {
        kind: 'technique',
        confidence: 1,
        evidence: `Training: ${training.goal}`.slice(0, 240),
        characterId: training.characterId ?? null,
        goal: training.goal,
        technique,
    };
}
