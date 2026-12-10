/**
 * Binds the pure timeline (`timeline.js`) to the live chat.
 *
 * - Every store change is diffed against the state before the last message and
 *   written as that message's delta (per swipe).
 * - Swipe, delete, edit, and chat load rebuild the world from the season base
 *   plus the deltas on the active timeline, then install it in the store
 *   without recording a new delta.
 *
 * - Background work (agent passes that analysed one reply) runs under an
 *   anchor: its changes are added to that reply's delta even when newer
 *   messages exist, and are dropped when that reply was swiped, deleted, or
 *   edited in the meantime.
 *
 * The controller never decides what happens in the story; it only records and
 * replays. It needs a `getContext` that returns SillyTavern's live context.
 */

import {
    activeSwipeOf,
    diffState,
    latestTurnIndex,
    needsSnapshot,
    readMessageDelta,
    readTimeline,
    reanchorDeltas,
    rebuildState,
    statesAround,
    wasTurnProcessed,
    writeMessageDelta,
    writeMessageSnapshot,
    writeTimeline,
} from './timeline.js';
import { saveWorldStateToMetadata } from './store.js';

function sameJson(a, b) {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function clone(value) {
    return value === undefined || value === null
        ? value
        : (typeof structuredClone === 'function'
            ? structuredClone(value)
            : JSON.parse(JSON.stringify(value)));
}

export function createTimelineController({
    getContext,
    getChatId = null,
    log = null,
    onRollback = null,
} = {}) {
    let chatId = null;
    let store = null;
    let unsubscribe = null;
    let syncedIndex = -1;
    let syncedKey = null;
    let preState = null;
    let muted = false;
    let anchor = null;

    const warn = (message, error) => {
        try {
            log?.warn?.(message, error);
        } catch {
            // ignore
        }
    };

    function ctx() {
        try {
            return typeof getContext === 'function' ? getContext() : null;
        } catch {
            return null;
        }
    }

    function liveChatId(context = ctx()) {
        if (typeof getChatId === 'function') {
            return getChatId(context);
        }
        try {
            return context?.getCurrentChatId?.() ?? context?.chatId ?? null;
        } catch {
            return null;
        }
    }

    function chat() {
        const messages = ctx()?.chat;
        return Array.isArray(messages) ? messages : [];
    }

    function metadata() {
        return ctx()?.chatMetadata ?? null;
    }

    function keyOf(index) {
        const message = chat()[index];
        if (!message) {
            return `${index}:none`;
        }
        const swipe = activeSwipeOf(message);
        const date = message.swipe_info?.[swipe]?.send_date ?? message.send_date ?? '';
        return `${index}:${swipe}:${date}`;
    }

    function currentState() {
        if (store) {
            return store.get();
        }
        return metadata()?.neoterra?.worldState ?? null;
    }

    function saveSoon() {
        try {
            ctx()?.saveMetadataDebounced?.();
        } catch (error) {
            warn('Could not schedule a timeline save', error);
        }
    }

    function install(state, reason) {
        if (!state) {
            return;
        }
        if (sameJson(currentState(), state)) {
            return;
        }
        muted = true;
        try {
            if (store) {
                store.replace(state, { kind: 'rollback' });
                store.flush?.();
            } else if (metadata()) {
                saveWorldStateToMetadata(metadata(), state);
                saveSoon();
            }
        } catch (error) {
            warn('Could not install the rebuilt world state', error);
        } finally {
            muted = false;
        }
        try {
            onRollback?.({ reason, state });
        } catch (error) {
            warn('Rollback observer failed', error);
        }
    }

    /** Give a legacy chat (a world but no timeline) a base at its last message. */
    function ensureTimeline() {
        const existing = readTimeline(metadata());
        if (existing) {
            return existing;
        }
        const state = currentState();
        if (!state || !metadata()) {
            return null;
        }
        const messages = chat();
        const baseIndex = Math.max(0, messages.length - 1);
        if (messages[baseIndex]) {
            writeMessageDelta(messages[baseIndex], null);
        }
        const timeline = writeTimeline(metadata(), { base: state, baseIndex });
        saveSoon();
        return timeline;
    }

    /**
     * Rebuild from the base and the active timeline. With `install: false` the
     * pre-state is refreshed but the store keeps its state.
     */
    function resync({ reason = 'resync', installState = true } = {}) {
        const timeline = ensureTimeline();
        if (!timeline) {
            syncedIndex = chat().length - 1;
            syncedKey = keyOf(syncedIndex);
            preState = null;
            return null;
        }
        const messages = chat();
        const last = messages.length - 1;
        if (last < timeline.baseIndex) {
            // Messages before the season base were deleted: the base is now the
            // last known world, anchored at the new last message.
            const baseIndex = Math.max(0, last);
            if (messages[baseIndex]) {
                writeMessageDelta(messages[baseIndex], null);
            }
            writeTimeline(metadata(), { base: timeline.base, baseIndex });
            saveSoon();
            preState = clone(timeline.base);
            syncedIndex = last;
            syncedKey = keyOf(last);
            if (installState) {
                install(clone(timeline.base), reason);
            }
            return timeline.base;
        }
        const pre = rebuildState(timeline, messages, last - 1);
        // A long chat without snapshots gets one here, so the next load is short.
        maybeSnapshot(timeline, messages, last - 1, pre);
        const delta = readMessageDelta(messages[last]);
        const post = delta && delta.ops.length > 0
            ? rebuildState({ base: pre, baseIndex: last }, messages, last)
            : clone(pre);
        preState = pre;
        syncedIndex = last;
        syncedKey = keyOf(last);
        if (installState) {
            install(post, reason);
        }
        return post;
    }

    /**
     * Store the world after message `index` when it is a settled message (not
     * the last) far enough from the previous snapshot.
     */
    function maybeSnapshot(timeline, messages, index, state) {
        if (!state || index >= messages.length - 1 || !needsSnapshot(timeline, messages, index)) {
            return;
        }
        try {
            writeMessageSnapshot(messages[index], state, index);
            saveSoon();
        } catch (error) {
            warn('Could not store a world snapshot', error);
        }
    }

    function onStoreChange(prev, next, { kind } = {}) {
        if (muted || kind === 'rollback') {
            return;
        }
        if (liveChatId() !== chatId) {
            return;
        }
        if (kind === 'initial' || kind === 'seed') {
            resetBase(next);
            return;
        }
        let timeline = readTimeline(metadata());
        if (!timeline) {
            if (!prev) {
                resetBase(next);
                return;
            }
            timeline = writeTimeline(metadata(), {
                base: prev,
                baseIndex: Math.max(0, chat().length - 1),
            });
        }
        const messages = chat();
        const last = messages.length - 1;
        if (anchor && recordAnchored(prev, next, messages, last, timeline)) {
            return;
        }
        if (last < 0 || last < timeline.baseIndex) {
            // No message to anchor to yet: the change is part of the base.
            writeTimeline(metadata(), { base: next, baseIndex: Math.max(0, timeline.baseIndex) });
            preState = clone(next);
            saveSoon();
            return;
        }
        if (last !== syncedIndex || keyOf(last) !== syncedKey) {
            const onlyAppended = last > syncedIndex
                && syncedIndex >= 0
                && keyOf(syncedIndex) === syncedKey
                && preState !== null;
            preState = onlyAppended ? clone(prev) : rebuildState(timeline, messages, last - 1);
            syncedIndex = last;
            syncedKey = keyOf(last);
            maybeSnapshot(timeline, messages, last - 1, preState);
        }
        try {
            writeMessageDelta(messages[last], diffState(preState, next));
        } catch (error) {
            warn('Could not record the world delta on the last message', error);
        }
    }

    /**
     * A change made under an anchor. Returns true when it was handled (added to
     * an older message, or dropped as stale); false lets the normal path
     * record it on the last message (the anchor is the last message).
     */
    function recordAnchored(prev, next, messages, last, timeline) {
        if (keyOf(anchor.index) !== anchor.key) {
            // The analysed reply is gone or replaced: rebuild without this work.
            warn('Dropping background world changes for a message that changed');
            queueMicrotask(() => {
                if (liveChatId() === chatId) {
                    resync({ reason: 'stale-background' });
                }
            });
            return true;
        }
        if (anchor.index === last || anchor.index < timeline.baseIndex) {
            return false;
        }
        const target = messages[anchor.index];
        const ops = diffState(prev, next);
        if (ops.length === 0) {
            return true;
        }
        try {
            // Add the change to the target and rewrite the newer messages'
            // deltas against a world that has it, so a replay reproduces the
            // live world (and snapshots after the target are dropped).
            const result = reanchorDeltas(timeline, messages, anchor.index, ops, { finalState: next });
            if (result) {
                preState = result.preState;
            } else {
                const existing = readMessageDelta(target);
                writeMessageDelta(target, [...(existing?.ops ?? []), ...ops]);
            }
            saveSoon();
        } catch (error) {
            warn('Could not record an anchored world delta', error);
        }
        return true;
    }

    /** Start a new world: the base is `state`, anchored after the current messages. */
    function resetBase(state, baseIndex = chat().length) {
        if (!state || !metadata()) {
            return;
        }
        writeTimeline(metadata(), { base: state, baseIndex });
        const messages = chat();
        for (let index = Math.max(0, baseIndex); index < messages.length; index += 1) {
            writeMessageDelta(messages[index], null);
        }
        preState = clone(state);
        syncedIndex = messages.length - 1;
        syncedKey = keyOf(syncedIndex);
        saveSoon();
    }

    function bindStore(nextStore) {
        if (store === nextStore) {
            return;
        }
        unsubscribe?.();
        unsubscribe = null;
        store = nextStore ?? null;
        if (store?.subscribe) {
            unsubscribe = store.subscribe(onStoreChange);
        }
    }

    return {
        /** Attach to the open chat (and its shared store, when known). */
        attach(nextStore = null) {
            chatId = liveChatId();
            bindStore(nextStore);
            preState = null;
            syncedIndex = -1;
            syncedKey = null;
            if (!currentState()) {
                return null;
            }
            return resync({ reason: 'attach' });
        },

        /** A shared store was created for a chat; bind it when it is ours. */
        offerStore(storeChatId, nextStore) {
            if (storeChatId && storeChatId === liveChatId()) {
                chatId = storeChatId;
                bindStore(nextStore);
                if (preState === null && currentState()) {
                    resync({ reason: 'bind', installState: false });
                }
            }
        },

        detach() {
            anchor = null;
            bindStore(null);
            chatId = null;
            preState = null;
            syncedIndex = -1;
            syncedKey = null;
        },

        /** Swipe, delete, or edit: rebuild and install the active timeline. */
        rollback(reason = 'rollback') {
            if (liveChatId() !== chatId || !currentState()) {
                return null;
            }
            return resync({ reason });
        },

        /** Clear the last message's delta and revert to the state before it. */
        revertLast(reason = 'revert') {
            const messages = chat();
            const last = messages.length - 1;
            const timeline = readTimeline(metadata());
            if (!timeline || last < timeline.baseIndex || !messages[last]) {
                return null;
            }
            writeMessageDelta(messages[last], null);
            saveSoon();
            return resync({ reason });
        },

        resetBase,

        /**
         * Attribute store changes to message `index` until released. Used by
         * background agent passes; one anchor at a time.
         */
        anchorTo(index) {
            const handle = { index, key: keyOf(index) };
            anchor = handle;
            return {
                stale: () => keyOf(handle.index) !== handle.key,
                release: () => {
                    if (anchor === handle) {
                        anchor = null;
                    }
                },
            };
        },

        wasTurnProcessed(index) {
            return wasTurnProcessed(chat()[index]);
        },

        /** Mark the message's active swipe as processed by the turn pipeline. */
        markTurnProcessed(index) {
            const message = chat()[index];
            if (!message) {
                return;
            }
            const delta = readMessageDelta(message);
            writeMessageDelta(message, delta?.ops ?? [], { turn: true });
            saveSoon();
        },

        /** The world before and after message `index` on the active timeline. */
        statesAround(index) {
            return statesAround(readTimeline(metadata()), chat(), index);
        },

        /**
         * The latest narrator reply that changed the world (or recorded an
         * empty turn), with the world before and after it; null when none.
         */
        latestTurn() {
            const timeline = readTimeline(metadata());
            const messages = chat();
            const index = latestTurnIndex(timeline, messages);
            if (index < 0) {
                return null;
            }
            const states = statesAround(timeline, messages, index);
            return states ? { index, ...states } : null;
        },

        /** For tests and diagnostics. */
        inspect() {
            return { chatId, syncedIndex, syncedKey, hasPreState: preState !== null };
        },
    };
}
