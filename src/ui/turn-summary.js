/**
 * The HUD's "This turn" summary.
 *
 * Routine deltas (relationships, time, cast moves, room changes, world events)
 * no longer toast; they collect here as short lines describing what the latest
 * reply changed. The model is pure: the shell keeps one summary per chat,
 * replaces it when a new turn starts, and the HUD renders it after Story.
 *
 * Keys: every push names the turn it belongs to. A different key replaces the
 * summary, the same key (or none) appends. A `carry` summary (an encounter
 * check or a trip that a reply will narrate) is merged into the next turn
 * instead of being replaced by it.
 */

import { diffWorldState, splitToasts } from './toasts.js';

const MAX_ITEMS = 12;
const MAX_LINE = 140;

/** Kinds whose message already reads as a full line. */
const SELF_EXPLAINING = new Set([
    'event', 'move', 'cast-arrival', 'cast-departure', 'lead-resolved', 'item-lost',
    'newspaper', 'faction',
]);

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function emptyTurnSummary(chatId = null) {
    return { key: null, chatId, carry: false, items: [] };
}

/** One short line for a routine toast. */
export function turnSummaryLine(toast) {
    const message = String(toast?.message ?? '').trim();
    const title = String(toast?.title ?? '').trim();
    let line = SELF_EXPLAINING.has(toast?.type) || !title
        ? message
        : (message ? `${title}: ${message}` : title);
    line = line.replace(/\s+/g, ' ');
    return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

function normalized(text) {
    return String(text ?? '').toLowerCase().replace(/[.\s]+$/u, '').trim();
}

/**
 * Fold routine toasts into the summary. Pure: returns a new summary.
 *
 * @param {object|null} summary current summary
 * @param {object[]} toasts routine toasts (see `splitToasts`)
 * @param {{ key?: string|null, chatId?: string|null, carry?: boolean }} options
 */
export function updateTurnSummary(summary, toasts = [], { key = null, chatId = null, carry = false } = {}) {
    const current = summary ?? emptyTurnSummary(chatId);
    const otherChat = chatId !== null && current.chatId !== null && current.chatId !== chatId;
    let base;
    if (otherChat) {
        base = emptyTurnSummary(chatId);
    } else if (key === null || key === current.key) {
        base = current;
    } else if (current.carry && !carry) {
        // A turn narrating a check or a trip keeps what that action changed.
        base = { ...current, carry: false };
    } else {
        base = emptyTurnSummary(chatId ?? current.chatId);
    }
    const items = [...asArray(base.items)];
    const ids = new Set(items.map((item) => item.id));
    const lines = new Set(items.map((item) => normalized(item.text)));
    for (const toast of asArray(toasts)) {
        const text = turnSummaryLine(toast);
        if (!text || ids.has(toast.id) || lines.has(normalized(text))) {
            continue;
        }
        ids.add(toast.id);
        lines.add(normalized(text));
        items.push({ id: toast.id ?? text, kind: toast.type ?? 'event', text });
    }
    return {
        key: key ?? base.key ?? null,
        chatId: chatId ?? base.chatId ?? null,
        carry: key === null ? base.carry === true : (key === base.key ? base.carry === true || carry : carry),
        items: items.slice(-MAX_ITEMS),
    };
}

/**
 * Rebuild the summary of a reply from the world before and after it (after a
 * swipe, delete or chat load cleared it). Only routine changes are kept:
 * attention toasts were shown when the turn first ran and are not raised
 * again. Returns an empty summary when nothing routine changed.
 *
 * @param {object|null} before world before the reply
 * @param {object|null} after world after the reply
 * @param {{ key?: string|null, chatId?: string|null }} options `key` is the
 *   one a live turn uses (`turn:<message index>`)
 */
export function summarizeTurnChange(before, after, { key = null, chatId = null } = {}) {
    const { routine } = splitToasts(diffWorldState(before, after), { seen: null });
    if (routine.length === 0) {
        return emptyTurnSummary(chatId);
    }
    return updateTurnSummary(emptyTurnSummary(chatId), routine, { key, chatId });
}

export function turnSummaryLabel(summary) {
    const count = asArray(summary?.items).length;
    return `This turn: ${count} change${count === 1 ? '' : 's'}`;
}

/** Collapsed line that expands to the list; empty when nothing changed. */
export function renderTurnSummaryMarkup(summary, { open = false } = {}) {
    const items = asArray(summary?.items);
    if (items.length === 0) {
        return '';
    }
    return `
    <section class="neoterra-hud-section neoterra-hud-turn" data-neoterra-hud-turn aria-label="This turn">
        <button type="button" class="neoterra-hud-link neoterra-hud-turn-toggle" data-neoterra-hud-turn-toggle
            aria-expanded="${open ? 'true' : 'false'}" aria-controls="neoterra-hud-turn-list">
            <i class="fa-solid ${open ? 'fa-chevron-down' : 'fa-chevron-right'}" aria-hidden="true"></i>
            <span class="neoterra-hud-turn-label">${escapeHtml(turnSummaryLabel(summary))}</span>
        </button>
        <ul class="neoterra-hud-turn-list" id="neoterra-hud-turn-list"${open ? '' : ' hidden'}>
            ${items.map((item) => `<li data-kind="${escapeHtml(item.kind)}">${escapeHtml(item.text)}</li>`).join('')}
        </ul>
    </section>`;
}
