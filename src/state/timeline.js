/**
 * Message-anchored world timeline.
 *
 * Every change to WorldState is recorded as a small patch ("delta") on the chat
 * message that was last when the change happened. A swipe carries its own
 * delta, so the world is always:
 *
 *     state = base (season start) + the deltas of the messages on the active
 *             timeline, in order
 *
 * Swiping, deleting, editing, and branching therefore roll the world back by
 * rebuilding from the base. This module is pure: no SillyTavern, no DOM.
 *
 * Storage:
 * - `chatMetadata.neoterra.timeline = { version, baseIndex, base }`
 * - `message.extra.neoterra.delta = { v, swipe, ops, turn? }` and, for
 *   messages with swipes, the same object under
 *   `message.swipe_info[swipe].extra.neoterra.delta`. A delta whose `swipe`
 *   does not match the message's active swipe is ignored (SillyTavern copies
 *   `extra` between swipes).
 *
 * - `message.extra.neoterra.snapshot = { v, swipe, index, state }`: the full
 *   world after that message, written every SNAPSHOT_INTERVAL messages so a
 *   rebuild replays at most that many deltas. It is valid only for the same
 *   swipe at the same index; rewriting the message's delta drops it.
 *
 * Patch ops (compact arrays, paths are key arrays):
 * - `['s', path, value]`        set
 * - `['d', path]`               delete
 * - `['a', path, values]`       append to an array
 * - `['t', path, drop, values]` drop `drop` items from the front, then append
 */

export const TIMELINE_VERSION = 1;
export const DELTA_VERSION = 1;
export const SNAPSHOT_VERSION = 1;
/** A full world snapshot at most this many messages apart. */
export const SNAPSHOT_INTERVAL = 50;
const METADATA_KEY = 'neoterra';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
    if (value === undefined) {
        return undefined;
    }
    return typeof structuredClone === 'function'
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value));
}

function sameJson(a, b) {
    if (a === b) {
        return true;
    }
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
        return false;
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

/* ------------------------------------------------------------------ */
/* Diff / patch                                                         */
/* ------------------------------------------------------------------ */

function diffArrays(prev, next, path, ops) {
    if (prev.length === next.length) {
        // Same length: element-wise, so a changed field in one entry stays small.
        for (let index = 0; index < next.length; index += 1) {
            diffValues(prev[index], next[index], [...path, index], ops);
        }
        return;
    }
    const prevKeys = prev.map((item) => JSON.stringify(item));
    const nextKeys = next.map((item) => JSON.stringify(item));
    // Pure append.
    if (next.length > prev.length && prevKeys.every((key, index) => key === nextKeys[index])) {
        ops.push(['a', path, clone(next.slice(prev.length))]);
        return;
    }
    // Capped log: dropped from the front, then appended.
    for (let drop = 1; drop <= prev.length; drop += 1) {
        const kept = prev.length - drop;
        if (kept > next.length) {
            continue;
        }
        let match = true;
        for (let index = 0; index < kept; index += 1) {
            if (prevKeys[drop + index] !== nextKeys[index]) {
                match = false;
                break;
            }
        }
        if (match) {
            ops.push(['t', path, drop, clone(next.slice(kept))]);
            return;
        }
    }
    ops.push(['s', path, clone(next)]);
}

function diffValues(prev, next, path, ops) {
    if (prev === next) {
        return;
    }
    if (isObject(prev) && isObject(next)) {
        for (const key of Object.keys(prev)) {
            if (!Object.hasOwn(next, key) || next[key] === undefined) {
                if (prev[key] !== undefined) {
                    ops.push(['d', [...path, key]]);
                }
            }
        }
        for (const key of Object.keys(next)) {
            if (next[key] === undefined) {
                continue;
            }
            if (!Object.hasOwn(prev, key) || prev[key] === undefined) {
                ops.push(['s', [...path, key], clone(next[key])]);
            } else {
                diffValues(prev[key], next[key], [...path, key], ops);
            }
        }
        return;
    }
    if (Array.isArray(prev) && Array.isArray(next)) {
        diffArrays(prev, next, path, ops);
        return;
    }
    if (sameJson(prev, next)) {
        return;
    }
    ops.push(['s', path, clone(next)]);
}

/** Patch ops that turn `prev` into `next`. An empty list means "no change". */
export function diffState(prev, next) {
    const ops = [];
    if (!isObject(prev) || !isObject(next)) {
        if (!sameJson(prev, next)) {
            ops.push(['s', [], clone(next)]);
        }
        return ops;
    }
    diffValues(prev, next, [], ops);
    return ops;
}

function parentOf(root, path, create) {
    let node = root;
    for (let index = 0; index < path.length - 1; index += 1) {
        const key = path[index];
        if (node[key] === undefined || node[key] === null || typeof node[key] !== 'object') {
            if (!create) {
                return null;
            }
            node[key] = typeof path[index + 1] === 'number' ? [] : {};
        }
        node = node[key];
    }
    return node;
}

/**
 * Apply patch ops to `state` and return the result. The input is not mutated;
 * a replaced root (`['s', [], value]`) returns the new value.
 */
export function applyOps(state, ops) {
    let root = clone(state);
    if (!Array.isArray(ops)) {
        return root;
    }
    for (const op of ops) {
        if (!Array.isArray(op) || !Array.isArray(op[1])) {
            continue;
        }
        const [kind, path] = op;
        if (path.length === 0) {
            if (kind === 's') {
                root = clone(op[2]);
            }
            continue;
        }
        const key = path[path.length - 1];
        if (kind === 's') {
            const parent = parentOf(root, path, true);
            parent[key] = clone(op[2]);
        } else if (kind === 'd') {
            const parent = parentOf(root, path, false);
            if (parent) {
                if (Array.isArray(parent) && typeof key === 'number') {
                    parent.splice(key, 1);
                } else {
                    delete parent[key];
                }
            }
        } else if (kind === 'a' || kind === 't') {
            const parent = parentOf(root, path, true);
            const current = Array.isArray(parent[key]) ? parent[key] : [];
            const drop = kind === 't' && Number.isInteger(op[2]) ? op[2] : 0;
            const values = kind === 't' ? op[3] : op[2];
            parent[key] = [...current.slice(drop), ...clone(Array.isArray(values) ? values : [])];
        }
    }
    return root;
}

/* ------------------------------------------------------------------ */
/* Message anchoring                                                    */
/* ------------------------------------------------------------------ */

/** The active swipe id of a message (0 for messages without swipes). */
export function activeSwipeOf(message) {
    return Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
}

function hasSwipeInfo(message) {
    return Array.isArray(message?.swipe_info)
        && isObject(message.swipe_info[activeSwipeOf(message)]);
}

/** The delta stored for the message's active swipe, or null. */
export function readMessageDelta(message) {
    if (!isObject(message)) {
        return null;
    }
    const swipe = activeSwipeOf(message);
    const candidates = [];
    if (hasSwipeInfo(message)) {
        candidates.push(message.swipe_info[swipe]?.extra?.[METADATA_KEY]?.delta);
    }
    candidates.push(message.extra?.[METADATA_KEY]?.delta);
    for (const delta of candidates) {
        if (isObject(delta) && Array.isArray(delta.ops) && (delta.swipe ?? 0) === swipe) {
            return delta;
        }
    }
    return null;
}

function writeInto(holder, delta) {
    holder.extra = isObject(holder.extra) ? holder.extra : {};
    holder.extra[METADATA_KEY] = isObject(holder.extra[METADATA_KEY]) ? holder.extra[METADATA_KEY] : {};
    if (delta) {
        holder.extra[METADATA_KEY].delta = delta;
    } else {
        delete holder.extra[METADATA_KEY].delta;
    }
}

/**
 * Store a delta for the message's active swipe (both on the message and on its
 * swipe_info entry, so SillyTavern's swipe sync keeps it). `null` clears it.
 */
export function writeMessageDelta(message, ops, { turn = undefined } = {}) {
    if (!isObject(message)) {
        return null;
    }
    const swipe = activeSwipeOf(message);
    const previous = readMessageDelta(message);
    const delta = Array.isArray(ops)
        ? {
            v: DELTA_VERSION,
            swipe,
            ops,
            ...((turn ?? previous?.turn) ? { turn: true } : {}),
        }
        : null;
    writeInto(message, delta);
    // The world after this message changed: its snapshot no longer holds.
    if (isObject(message.extra?.[METADATA_KEY]?.snapshot)) {
        delete message.extra[METADATA_KEY].snapshot;
    }
    if (hasSwipeInfo(message)) {
        writeInto(message.swipe_info[swipe], delta ? clone(delta) : null);
    }
    return delta;
}

/** True when the turn pipeline already ran for the message's active swipe. */
export function wasTurnProcessed(message) {
    return readMessageDelta(message)?.turn === true;
}

/* ------------------------------------------------------------------ */
/* Timeline metadata and rebuild                                        */
/* ------------------------------------------------------------------ */

export function readTimeline(metadata) {
    const timeline = metadata?.[METADATA_KEY]?.timeline;
    if (!isObject(timeline) || !isObject(timeline.base) || !Number.isInteger(timeline.baseIndex)) {
        return null;
    }
    return timeline;
}

export function writeTimeline(metadata, { base, baseIndex }) {
    if (!isObject(metadata)) {
        return null;
    }
    metadata[METADATA_KEY] = isObject(metadata[METADATA_KEY]) ? metadata[METADATA_KEY] : {};
    const timeline = {
        version: TIMELINE_VERSION,
        baseIndex: Math.max(0, Math.floor(baseIndex)),
        base: clone(base),
    };
    metadata[METADATA_KEY].timeline = timeline;
    return timeline;
}

/* ------------------------------------------------------------------ */
/* Snapshots                                                            */
/* ------------------------------------------------------------------ */

/** The world after message `index`, when a valid snapshot is stored on it. */
export function readMessageSnapshot(message, index) {
    const snapshot = message?.extra?.[METADATA_KEY]?.snapshot;
    if (!isObject(snapshot) || !isObject(snapshot.state)
        || snapshot.index !== index || (snapshot.swipe ?? 0) !== activeSwipeOf(message)) {
        return null;
    }
    return snapshot.state;
}

/** Store (or, with `null`, clear) the world after message `index` on it. */
export function writeMessageSnapshot(message, state, index) {
    if (!isObject(message)) {
        return null;
    }
    message.extra = isObject(message.extra) ? message.extra : {};
    message.extra[METADATA_KEY] = isObject(message.extra[METADATA_KEY]) ? message.extra[METADATA_KEY] : {};
    if (!isObject(state)) {
        delete message.extra[METADATA_KEY].snapshot;
        return null;
    }
    const snapshot = { v: SNAPSHOT_VERSION, swipe: activeSwipeOf(message), index, state: clone(state) };
    message.extra[METADATA_KEY].snapshot = snapshot;
    return snapshot;
}

/**
 * The index the rebuild of message `upTo` starts after: the nearest message at
 * or before it with a valid snapshot, else `baseIndex - 1` (the base).
 */
export function nearestSnapshotIndex(timeline, chat, upTo) {
    const messages = Array.isArray(chat) ? chat : [];
    const floor = Math.max(0, timeline?.baseIndex ?? 0);
    for (let index = Math.min(upTo, messages.length - 1); index >= floor; index -= 1) {
        if (readMessageSnapshot(messages[index], index)) {
            return index;
        }
    }
    return floor - 1;
}

/** True when message `index` is due a snapshot (far enough from the last). */
export function needsSnapshot(timeline, chat, index, interval = SNAPSHOT_INTERVAL) {
    if (!timeline || !Number.isInteger(index) || index < Math.max(0, timeline.baseIndex)) {
        return false;
    }
    return index - nearestSnapshotIndex(timeline, chat, index) >= interval;
}

/**
 * Rebuild the state after message `upTo` (inclusive; `-1` = before any
 * message). Messages before `timeline.baseIndex` carry no world changes. The
 * rebuild starts from the nearest snapshot.
 */
export function rebuildState(timeline, chat, upTo = (Array.isArray(chat) ? chat.length - 1 : -1)) {
    if (!timeline) {
        return null;
    }
    const messages = Array.isArray(chat) ? chat : [];
    const last = Math.min(upTo, messages.length - 1);
    const from = nearestSnapshotIndex(timeline, messages, last);
    let state = from >= Math.max(0, timeline.baseIndex)
        ? clone(readMessageSnapshot(messages[from], from))
        : clone(timeline.base);
    for (let index = Math.max(0, timeline.baseIndex, from + 1); index <= last; index += 1) {
        const delta = readMessageDelta(messages[index]);
        if (delta && delta.ops.length > 0) {
            state = applyOps(state, delta.ops);
        }
    }
    return state;
}

/**
 * The world before and after message `index` on the active timeline, or null
 * when there is no timeline or the index is outside the chat.
 */
export function statesAround(timeline, chat, index) {
    const messages = Array.isArray(chat) ? chat : [];
    if (!timeline || !Number.isInteger(index) || index < 0 || index >= messages.length) {
        return null;
    }
    const before = rebuildState(timeline, messages, index - 1);
    const delta = index >= Math.max(0, timeline.baseIndex ?? 0) ? readMessageDelta(messages[index]) : null;
    const after = delta && delta.ops.length > 0 ? applyOps(before, delta.ops) : clone(before);
    return { before, after };
}

/**
 * A change (`ops`) landed on message `anchorIndex` after newer messages were
 * written. Add it to that message's delta, and rewrite the active-swipe deltas
 * of the messages after it so replaying the chat reproduces the live world:
 * they were computed against a world without the change, and one that set the
 * same path (the clock, an array the change appended to) would overwrite or
 * garble it on replay.
 *
 * Every message keeps its own changes and its `turn` marker; only the ops are
 * recomputed. Snapshots from the anchor on are dropped. Mutates `chat`.
 *
 * @param {object} timeline
 * @param {object[]} chat
 * @param {number} anchorIndex message that received the change
 * @param {Array} ops the change, as `diffState(before, after)` produced it
 * @param {{ finalState?: object|null }} [options] the live world after the
 *   change; the last message is made to land exactly on it
 * @returns {{ preState: object, state: object }|null} the world before the
 *   last message and after it (null when the anchor cannot take the change)
 */
export function reanchorDeltas(timeline, chat, anchorIndex, ops, { finalState = null } = {}) {
    const messages = Array.isArray(chat) ? chat : [];
    const last = messages.length - 1;
    if (!timeline || !Array.isArray(ops) || !Number.isInteger(anchorIndex)
        || anchorIndex < Math.max(0, timeline.baseIndex ?? 0) || anchorIndex > last) {
        return null;
    }
    // Walk the old worlds S_k..S_last next to the new ones S'_k..S'_last.
    let old = rebuildState(timeline, messages, anchorIndex - 1);
    let fresh = old;
    let preState = fresh;
    for (let index = anchorIndex; index <= last; index += 1) {
        const message = messages[index];
        const delta = readMessageDelta(message);
        const oldAfter = delta && delta.ops.length > 0 ? applyOps(old, delta.ops) : old;
        let freshAfter = applyOps(oldAfter, ops);
        let nextOps;
        if (index === anchorIndex) {
            nextOps = [...(delta?.ops ?? []), ...clone(ops)];
        } else {
            if (index === last && isObject(finalState)) {
                freshAfter = clone(finalState);
            }
            nextOps = diffState(fresh, freshAfter);
        }
        if (delta !== null || nextOps.length > 0) {
            writeMessageDelta(message, nextOps);
        } else if (isObject(message?.extra?.[METADATA_KEY]?.snapshot)) {
            delete message.extra[METADATA_KEY].snapshot;
        }
        preState = fresh;
        old = oldAfter;
        fresh = freshAfter;
    }
    return { preState, state: fresh };
}

/**
 * Index of the latest narrator (non-user) message on the active timeline that
 * carries a delta of its own, or -1. This is the reply the "This turn"
 * summary describes.
 */
export function latestTurnIndex(timeline, chat) {
    const messages = Array.isArray(chat) ? chat : [];
    if (!timeline) {
        return -1;
    }
    for (let index = messages.length - 1; index >= Math.max(0, timeline.baseIndex ?? 0); index -= 1) {
        const message = messages[index];
        if (message && message.is_user !== true && message.is_system !== true
            && readMessageDelta(message) !== null) {
            return index;
        }
    }
    return -1;
}
