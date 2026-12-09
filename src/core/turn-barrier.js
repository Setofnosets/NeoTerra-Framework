/**
 * A tiny barrier between background world work (the turn pipeline, travel) and
 * the next Director generation. Work registers its promise; the generation
 * interceptor waits until it settles (bounded by a timeout) so the narrator
 * never reads a world that is still being updated.
 */

const pending = new Set();

/** Register background work. Returns the same promise. */
export function trackWorldWork(promise) {
    if (!promise || typeof promise.then !== 'function') {
        return promise;
    }
    const entry = Promise.resolve(promise).catch(() => {});
    pending.add(entry);
    entry.finally(() => pending.delete(entry));
    return promise;
}

export function isWorldBusy() {
    return pending.size > 0;
}

/**
 * Resolve when all registered work has settled, or after `timeoutMs`.
 * Returns `true` when the world settled, `false` on timeout.
 */
export async function waitForWorldIdle(timeoutMs = 20000) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (pending.size > 0) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            return false;
        }
        let timer = null;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve('timeout'), remaining);
        });
        const outcome = await Promise.race([Promise.all([...pending]), timeout]);
        clearTimeout(timer);
        if (outcome === 'timeout') {
            return false;
        }
    }
    return true;
}
