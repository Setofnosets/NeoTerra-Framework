/**
 * The per-turn method draft check (phase 5, step 8).
 *
 * Once per turn the shell calls `runMethodDraftCheck` without awaiting it:
 * the first character in the story with a converting power, no method and no
 * earlier check is marked checked (so a kept, set-aside or failed draft is
 * never repeated), then the Method Drafter writes one method that is queued as
 * a `method` pending op for Keep / Set aside. One draft at a time; nothing
 * here may block or fail a reply.
 */

import { applyEventBatch } from './initiative.js';
import { hasPendingMethod, markMethodChecked, methodDraftCandidates } from './methods.js';
import { addPendingOps, normalizeMethodOp } from '../agents/tracker-ops.js';
import { allMethods } from '../data/methods.js';

const inFlight = new Set();

/**
 * @param {object} options
 * @param {object} options.store         the WorldState store
 * @param {{ draft: Function }} options.drafter  `createMethodDrafter(...)`
 * @param {() => Promise<object[]>} [options.loadShipped]  shipped methods loader
 * @param {() => boolean} [options.isCurrent]  false once the chat changed
 * @param {() => void|Promise<void>} [options.onQueued]  refresh the UI
 * @param {string} [options.chatKey]
 * @returns {Promise<{ characterId: string|null, queued: boolean, reason?: string }>}
 */
export async function runMethodDraftCheck({
    store,
    drafter,
    loadShipped = null,
    isCurrent = () => true,
    onQueued = null,
    chatKey = 'chat',
    log = null,
} = {}) {
    if (inFlight.has(chatKey)) {
        return { characterId: null, queued: false, reason: 'busy' };
    }
    inFlight.add(chatKey);
    try {
        const shipped = typeof loadShipped === 'function' ? await loadShipped() : undefined;
        const before = store.get();
        if (!before || hasPendingMethod(before)) {
            return { characterId: null, queued: false, reason: 'pending' };
        }
        const [characterId] = methodDraftCandidates(before, shipped);
        if (!characterId) {
            return { characterId: null, queued: false, reason: 'none' };
        }
        // Mark first: whatever happens next, this character is never drafted again.
        const marked = applyEventBatch(store, [], { patch: (next) => markMethodChecked(next, characterId), log });
        if (!marked.ok) {
            return { characterId, queued: false, reason: 'mark-failed' };
        }
        const state = store.get();
        const outcome = await drafter.draft({
            state,
            characterId,
            takenIds: allMethods(state, shipped).map((method) => method.id),
        });
        if (!outcome?.ok) {
            return { characterId, queued: false, reason: outcome?.reason ?? 'failed' };
        }
        if (!isCurrent()) {
            return { characterId, queued: false, reason: 'stale' };
        }
        const now = store.get();
        if (hasPendingMethod(now)) {
            return { characterId, queued: false, reason: 'pending' };
        }
        const op = normalizeMethodOp({ kind: 'method', method: outcome.method }, now);
        if (!op.ok) {
            return { characterId, queued: false, reason: op.reason };
        }
        const applied = applyEventBatch(store, [], {
            patch: (next) => addPendingOps(next, [op.op]),
            log,
        });
        if (!applied.ok) {
            return { characterId, queued: false, reason: 'queue-failed' };
        }
        if (typeof onQueued === 'function') {
            await onQueued();
        }
        return { characterId, queued: true };
    } catch (error) {
        return { characterId: null, queued: false, reason: error?.message ?? 'error' };
    } finally {
        inFlight.delete(chatKey);
    }
}
