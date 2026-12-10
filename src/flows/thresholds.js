/**
 * Relationship thresholds (phase 5, R1 and R2): the stage words of every
 * relationship that includes the player, remembered turn to turn, and the
 * scene a crossing can offer.
 *
 * Once per turn (after the tracker's ops are applied) the engine compares the
 * stages now with the stages last seen (`flags.relationshipStages[pairKey]`).
 * A stage changes only HYSTERESIS past its boundary (the contract's
 * `stageFor`), so a value hovering on a line does not flicker. Each change in
 * a pair with the player is a crossing; at most ONE is picked to offer per
 * reply, never one already offered (kept) or set aside, and never when a
 * scene offer is already waiting.
 *
 * `flags.sceneOffers = { offered: [crossingKey], setAside: [crossingKey] }`.
 * A set-aside entry is dropped once the same pair and scale change stage
 * again.
 *
 * Pure: no IO, no store. Callers apply the returned state. Words only; the
 * numbers stay in state.
 */

import {
    RELATIONSHIP_SCALES,
    crossingKey,
    normalizeCrossing,
    relationshipStages,
} from '../core/phase5-contract.js';

export const MAX_OFFERED_KEYS = 80;
export const MAX_SET_ASIDE_KEYS = 40;

/** Crossings worth a scene, best first: conflict, then closeness. */
const CONFLICT_STAGES = Object.freeze({ affinity: ['hostile'], tension: ['volatile'], affection: [] });
const CLOSE_STAGES = Object.freeze({ affinity: ['devoted', 'loyal'], tension: [], affection: ['smitten', 'close'] });

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function withFlags(state, patch) {
    return { ...state, flags: { ...(isObject(state?.flags) ? state.flags : {}), ...patch } };
}

/** One stable key for an unordered pair of character ids. */
export function pairKey(a, b) {
    return [String(a), String(b)].sort().join('|');
}

/** The player's id in relationship pairs: the canon card's id, else 'player'. */
export function playerPairId(state) {
    return state?.player?.identity === 'canon' && state.player.characterId ? state.player.characterId : 'player';
}

/** `flags.relationshipStages`: `{ [pairKey]: { affinity, tension, affection } }`, or null before the first run. */
export function readRelationshipStages(state) {
    const stored = state?.flags?.relationshipStages;
    return isObject(stored) ? stored : null;
}

/** Stored stages for one pair (or null). */
export function storedStagesFor(state, a, b) {
    const stored = readRelationshipStages(state)?.[pairKey(a, b)];
    return isObject(stored) ? stored : null;
}

/**
 * The relationship records that include the player: the canon card's world
 * pairs, or the custom persona's own list. Each is
 * `{ a, b, otherId, record }` with `a` the player.
 */
export function playerRelationshipRecords(state) {
    const me = playerPairId(state);
    const out = new Map();
    for (const record of asArray(state?.relationships)) {
        if (!isObject(record) || (record.a !== me && record.b !== me)) continue;
        const otherId = record.a === me ? record.b : record.a;
        if (typeof otherId === 'string' && otherId && otherId !== me) {
            out.set(otherId, { a: me, b: otherId, otherId, record });
        }
    }
    // The player's own list (the only one a custom persona has; a canon
    // card's mirror of the world pairs is already covered above).
    for (const record of asArray(state?.player?.relationships)) {
        const otherId = record?.withCharacterId;
        if (typeof otherId === 'string' && otherId && otherId !== me && !out.has(otherId)) {
            out.set(otherId, { a: me, b: otherId, otherId, record });
        }
    }
    return [...out.values()];
}

/** The stages of a pair nobody has written to yet: every value 0. */
function zeroStages() {
    return relationshipStages({}, {});
}

/** Crossings (normalized) between two stage sets of one pair. */
export function diffStages(a, b, before, after) {
    const crossings = [];
    for (const scale of RELATIONSHIP_SCALES) {
        if (!before?.[scale] || !after?.[scale] || before[scale] === after[scale]) continue;
        const crossing = normalizeCrossing({ a, b, scale, from: before[scale], to: after[scale] });
        if (crossing) crossings.push(crossing);
    }
    return crossings;
}

/** Read `flags.sceneOffers` as `{ offered: [], setAside: [] }`. */
export function readSceneOffers(state) {
    const raw = state?.flags?.sceneOffers;
    return {
        offered: asArray(raw?.offered).filter((key) => typeof key === 'string'),
        setAside: asArray(raw?.setAside).filter((key) => typeof key === 'string'),
    };
}

/** True when a scene offer is already waiting for Keep / Set aside. */
export function hasPendingOffer(state) {
    return asArray(state?.flags?.pendingOps).some((entry) => entry?.op?.kind === 'scene-offer');
}

function characterGone(state, characterId) {
    const character = state?.characters?.[characterId];
    return isObject(character) && (character.alive === false || character.status === 'dead');
}

/** Rank a crossing for an offer: lower is better; null means "no scene". */
export function crossingRank(crossing) {
    const conflict = CONFLICT_STAGES[crossing.scale] ?? [];
    if (conflict.includes(crossing.to)) return 0;
    const close = CLOSE_STAGES[crossing.scale] ?? [];
    const at = close.indexOf(crossing.to);
    if (at < 0) return null;
    // Affection first (smitten, close), then loyalty.
    return 1 + (crossing.scale === 'affection' ? 0 : 2) + at;
}

/**
 * Pick the one crossing to offer: the best-ranked that was not already
 * offered or set aside. `state` supplies the memory and the pending offers.
 */
export function pickOffer(state, crossings) {
    // One offer waits at a time; the stages are still recorded.
    if (hasPendingOffer(state)) return null;
    const memory = readSceneOffers(state);
    let best = null;
    for (const crossing of asArray(crossings)) {
        const rank = crossingRank(crossing);
        if (rank === null) continue;
        const key = crossingKey(crossing);
        if (memory.offered.includes(key) || memory.setAside.includes(key)) continue;
        const other = crossing.a === playerPairId(state) ? crossing.b : crossing.a;
        if (characterGone(state, other)) continue;
        if (!best || rank < best.rank) best = { crossing, rank };
    }
    return best?.crossing ?? null;
}

/**
 * The end-of-turn pass. Compute the stages now, diff them against the stored
 * ones, store the new ones, and pick at most one crossing to offer.
 *
 * The first run on a chat (nothing stored yet) only records the stages: an
 * older chat must not offer scenes for relationships that already existed.
 *
 *   evaluateThresholds(state) -> { state, crossings, offer, baseline }
 */
export function evaluateThresholds(state) {
    if (!isObject(state)) {
        return { state, crossings: [], offer: null, baseline: false };
    }
    const stored = readRelationshipStages(state);
    const baseline = stored === null;
    const next = { ...(stored ?? {}) };
    const crossings = [];
    for (const entry of playerRelationshipRecords(state)) {
        const key = pairKey(entry.a, entry.b);
        const previous = isObject(stored?.[key]) ? stored[key] : null;
        const stages = relationshipStages(entry.record, previous ?? {});
        next[key] = stages;
        if (baseline) continue;
        // A pair with nothing stored began at zero: a big first delta counts.
        crossings.push(...diffStages(entry.a, entry.b, previous ?? zeroStages(), stages));
    }
    const offer = baseline ? null : pickOffer(state, crossings);

    // Drop set-aside entries whose pair and scale just changed stage again.
    const memory = readSceneOffers(state);
    const changed = crossings.map((crossing) => `${crossing.a}|${crossing.b}|${crossing.scale}|`);
    const setAside = memory.setAside.filter((key) => !changed.some((prefix) => key.startsWith(prefix)));
    const unchangedStages = stored !== null && JSON.stringify(stored) === JSON.stringify(next);
    const unchangedMemory = setAside.length === memory.setAside.length;
    if (unchangedStages && unchangedMemory) {
        return { state, crossings, offer, baseline };
    }
    const patch = { relationshipStages: next };
    if (!unchangedMemory) {
        patch.sceneOffers = { offered: memory.offered, setAside };
    }
    return { state: withFlags(state, patch), crossings, offer, baseline };
}

/**
 * Remember how an offer ended: 'offered' (kept, never repeated) or
 * 'setAside' (set aside or lapsed, repeated only after the stage changes
 * again). Pure.
 */
export function markSceneOffer(state, crossingLike, kind) {
    const crossing = normalizeCrossing(crossingLike);
    if (!crossing || (kind !== 'offered' && kind !== 'setAside')) return state;
    const key = crossingKey(crossing);
    const memory = readSceneOffers(state);
    const other = kind === 'offered' ? 'setAside' : 'offered';
    const list = memory[kind].includes(key) ? memory[kind] : [...memory[kind], key];
    const next = {
        ...memory,
        [kind]: list.slice(-(kind === 'offered' ? MAX_OFFERED_KEYS : MAX_SET_ASIDE_KEYS)),
        [other]: memory[other].filter((entry) => entry !== key),
    };
    return withFlags(state, { sceneOffers: next });
}

/** Direction in words for a prompt or a log line ("into hostile"). */
export function describeCrossing(crossing) {
    return `${crossing.scale} ${crossing.direction === 'up' ? 'rose' : 'fell'} from ${crossing.from} to ${crossing.to}`;
}
