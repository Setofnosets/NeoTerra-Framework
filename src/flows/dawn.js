/**
 * The dawn flow: the store-bound side of the villain strategy layer.
 *
 * `run({ before })` is called once per turn, right after the clock and the
 * world tick. It
 *   1. marks last turn's Dawn Report as heard (the narrator saw its line),
 *   2. resolves each dawn the clock crossed (at most MAX_DAWNS_RESOLVED; the
 *      rest are one summary line, no rolls): one batch judgment per dawn, then
 *      the engine rolls, seeded by chat id + day + convert id,
 *   3. queues the conversion offer for a captive held where the player is,
 *   4. adds the Resistance's stage leads.
 * Everything lands in the same world-state writes as the reply that crossed
 * dawn, so deleting that reply undoes it, and a swipe reproduces it (the
 * judgments are remembered per chat, day, convert and order).
 *
 * Never throws. A failed judgment falls back to "risky" per order.
 */

import { MAX_DAWNS_RESOLVED, strategyActive } from '../core/phase5-contract.js';
import { methodsInPlay } from '../data/methods.js';
import { applyEventBatch } from './initiative.js';
import {
    activeOrders,
    clockMark,
    dawnBaseline,
    dawnDays,
    markReportsTold,
    noteSkippedDawns,
    queueHeldOffers,
    resolveDawn,
    resistanceStageLeads,
    seedFor,
} from './orders.js';

const JUDGMENT_CACHE_MAX = 120;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function logWarning(log, message, error) {
    try {
        if (typeof log === 'function') {
            log(message, error);
        } else if (log && typeof log.warn === 'function') {
            log.warn(message, error);
        }
    } catch {
        // Logging must never break a turn.
    }
}

/**
 * @param {{
 *   store: object,
 *   getSettings?: (() => object|null)|null,
 *   getSeason?: (() => object|null)|null,
 *   adjudicateOrders?: ((request: object) => Promise<object>)|null,
 *   getContext?: (() => object)|null,   // the reducer's form context (registry, formGroups, formRules)
 *   log?: Function|object|null,
 * }} options
 */
export function createDawnFlow({
    store,
    getSettings = null,
    getSeason = null,
    adjudicateOrders = null,
    getContext = null,
    log = null,
} = {}) {
    if (!store || typeof store.get !== 'function') {
        throw new TypeError('createDawnFlow requires a WorldState store');
    }
    // Remembered judgments, so a swipe of the reply that crossed dawn rolls the same odds.
    const judged = new Map();

    function remember(key, judgment) {
        judged.set(key, judgment);
        if (judged.size > JUDGMENT_CACHE_MAX) {
            judged.delete(judged.keys().next().value);
        }
    }

    function commit(events, flagsPatch) {
        const patch = isObject(flagsPatch) && Object.keys(flagsPatch).length > 0
            ? (next) => ({ ...next, flags: { ...(next.flags ?? {}), ...flagsPatch } })
            : null;
        if ((!Array.isArray(events) || events.length === 0) && !patch) return { ok: true, applied: 0 };
        return applyEventBatch(store, events ?? [], { log, patch });
    }

    async function judge(orders, day, state, signal, settings) {
        const chatId = state.chatId ?? 'chat';
        const out = {};
        const missing = [];
        for (const order of orders) {
            const key = `${seedFor(chatId, day, order.convertId)}:${order.order.kind}:${order.order.targetId ?? ''}`;
            if (judged.has(key)) {
                out[order.convertId] = judged.get(key);
            } else {
                missing.push({ ...order, key });
            }
        }
        if (missing.length === 0) return { ok: true, judgments: out };
        if (typeof adjudicateOrders !== 'function') {
            return { ok: true, judgments: out };
        }
        let result;
        try {
            result = await adjudicateOrders({
                state,
                settings,
                signal,
                orders: missing.map(({ convertId, order }) => ({ convertId, kind: order.kind, targetId: order.targetId })),
            });
        } catch (error) {
            logWarning(log, 'The dawn orders could not be judged; using the fallback', error);
            result = null;
        }
        if (result && result.ok === false) return { ok: false, reason: result.reason ?? 'aborted' };
        for (const order of missing) {
            const judgment = result?.judgments?.[order.convertId];
            if (isObject(judgment)) {
                out[order.convertId] = judgment;
                // A fallback is not remembered: a later try may reach the agent.
                if (judgment.fallback !== true) remember(order.key, judgment);
            }
        }
        return { ok: true, judgments: out };
    }

    async function run({ before = null, signal = null } = {}) {
        const report = { ran: false, dawns: 0, resolved: 0, skipped: 0, reports: [], offers: [], leads: 0 };
        try {
            const settings = (typeof getSettings === 'function' ? getSettings() : null) ?? {};
            let season = null;
            try {
                season = typeof getSeason === 'function' ? getSeason() : null;
            } catch (error) {
                logWarning(log, 'Could not resolve the season for the dawn flow', error);
            }
            const current = store.get();
            if (!isObject(current)) return { ...report, reason: 'no-state' };
            const methods = methodsInPlay(current);
            const active = strategyActive(current, methods);

            if (active) {
                // The reply after a report has now seen its narrator line.
                const told = markReportsTold(current);
                if (told) commit([], { dawnReports: told });

                const state = store.get();
                const days = dawnDays(dawnBaseline(state, before), state);
                report.dawns = days.length;
                const resolveNow = days.slice(0, MAX_DAWNS_RESOLVED);
                report.skipped = days.length - resolveNow.length;

                for (const day of resolveNow) {
                    const now = store.get();
                    const orders = activeOrders(now, { day });
                    if (orders.length === 0) continue;
                    const judgment = await judge(orders, day, now, signal, settings);
                    if (!judgment.ok) {
                        report.reason = judgment.reason;
                        break;
                    }
                    const fresh = store.get();
                    const plan = resolveDawn(fresh, {
                        day,
                        judgments: judgment.judgments,
                        methods,
                        season,
                        context: typeof getContext === 'function' ? (getContext() ?? {}) : {},
                    });
                    if (!plan.report) continue;
                    const applied = commit(plan.events, plan.flagsPatch);
                    if (applied.ok !== true) {
                        logWarning(log, 'The dawn results were rejected; state unchanged', applied.error);
                        report.reason = 'apply-failed';
                        break;
                    }
                    report.ran = true;
                    report.resolved += 1;
                    report.reports.push(plan.report);
                }

                if (report.skipped > 0 && report.reports.length > 0) {
                    const noted = noteSkippedDawns(store.get(), report.skipped);
                    if (noted) commit([], { dawnReports: noted });
                }

                // A captive held where the player now is: the conversion offer.
                const held = queueHeldOffers(store.get(), { methods });
                if (held.queued.length > 0) {
                    commit([], held.flagsPatch);
                    report.offers = held.queued;
                    report.ran = true;
                } else if (Object.keys(held.flagsPatch).length > 0) {
                    commit([], held.flagsPatch);
                }
            }

            // Keep the clock mark while the layer is on (or was): travel or
            // downtime between replies that crosses dawn still counts later.
            if (active || isObject(store.get()?.flags?.dawnMark)) {
                commit([], { dawnMark: clockMark(store.get()) });
            }

            // The Resistance's new stages (villain seasons), with or without orders.
            const stages = resistanceStageLeads(store.get(), season);
            if (stages.events.length > 0 || Object.keys(stages.flagsPatch).length > 0) {
                commit(stages.events, stages.flagsPatch);
                report.leads = stages.events.length;
                if (stages.events.length > 0) report.ran = true;
            }
            return report;
        } catch (error) {
            logWarning(log, 'The dawn flow failed; the turn stands', error);
            return { ...report, ran: false, reason: 'failed', error: error?.message ?? String(error) };
        }
    }

    return { run };
}
