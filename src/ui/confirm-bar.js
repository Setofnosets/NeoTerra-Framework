/**
 * Confirmation bar: one row per big change the State Tracker read from the
 * last replies (a fate, a side switch, a cross-district move). The player
 * keeps it or sets it aside; ignored rows lapse after a few turns.
 *
 * The first section of the interaction strip (see interaction-strip.js),
 * above the encounter actions and the choices.
 */

import { ensureStripSection } from './interaction-strip.js';

function hasDom() {
    return typeof document !== 'undefined';
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
}

/** View model: rows from `flags.pendingOps`. Pure. */
export function buildConfirmBarModel(state) {
    const pending = Array.isArray(state?.flags?.pendingOps) ? state.flags.pendingOps : [];
    const turn = Number(state?.meta?.turn ?? 0);
    const rows = pending
        .filter((entry) => typeof entry?.id === 'string' && typeof entry?.summary === 'string')
        .map((entry) => ({
            id: entry.id,
            summary: entry.summary,
            evidence: entry.op?.evidence ?? '',
            turnsLeft: Math.max(0, Number(entry.expiresTurn ?? turn) - turn),
        }));
    return { visible: rows.length > 0, rows };
}

/** "Waiting for you" plus the count when more than one change is held. Pure. */
export function confirmHeading(model) {
    const count = Array.isArray(model?.rows) ? model.rows.length : 0;
    return count > 1 ? `Waiting for you (${count})` : 'Waiting for you';
}

/** The confirmation section of the interaction strip (first, above all else). */
export function ensureConfirmHost() {
    return ensureStripSection('confirm');
}

/** Markup for the waiting changes; '' when there are none. Pure. */
export function renderConfirmBarMarkup(model) {
    if (!model?.visible || !Array.isArray(model.rows) || model.rows.length === 0) {
        return '';
    }
    return `<div class="neoterra-confirm-bar" data-neoterra-confirm-bar role="group" aria-label="Changes waiting for you">
        <span class="neoterra-confirm-head">${escapeHtml(confirmHeading(model))}</span>${model.rows.map((row) => `
        <div class="neoterra-confirm-row" data-neoterra-confirm-row="${escapeHtml(row.id)}">
            <span class="neoterra-confirm-summary" title="${escapeHtml(row.evidence)}">${escapeHtml(row.summary)}?</span>
            <span class="neoterra-confirm-left">${row.turnsLeft > 0 ? `${row.turnsLeft} turn${row.turnsLeft === 1 ? '' : 's'} to decide` : 'last turn'}</span>
            <button type="button" class="menu_button" data-neoterra-confirm="${escapeHtml(row.id)}" data-accept="1">Keep</button>
            <button type="button" class="menu_button" data-neoterra-confirm="${escapeHtml(row.id)}" data-accept="0">Set aside</button>
        </div>`).join('')}</div>`;
}

let mounted = null;

/**
 * Paint the bar. `onResolve(id, accept)` returns a promise; the row's buttons
 * stay disabled until it settles.
 */
export function paintConfirmBar(model, { onResolve } = {}) {
    if (!hasDom()) {
        return;
    }
    const host = ensureConfirmHost();
    if (!model?.visible) {
        host.hidden = true;
        host.innerHTML = '';
        return;
    }
    host.hidden = false;
    host.innerHTML = renderConfirmBarMarkup(model);
    mounted?.abort();
    const abort = new AbortController();
    mounted = abort;
    host.addEventListener('click', async (event) => {
        const button = event.target?.closest?.('[data-neoterra-confirm]');
        if (!button || typeof onResolve !== 'function') {
            return;
        }
        const row = button.closest('[data-neoterra-confirm-row]');
        for (const each of row?.querySelectorAll('button') ?? []) {
            each.disabled = true;
        }
        try {
            await onResolve(button.dataset.neoterraConfirm, button.dataset.accept === '1');
        } finally {
            for (const each of row?.querySelectorAll('button') ?? []) {
                each.disabled = false;
            }
        }
    }, { signal: abort.signal });
}

export function disposeConfirmBar() {
    mounted?.abort();
    mounted = null;
    if (hasDom()) {
        // The host is a strip section: empty it, the strip collapses it.
        const host = document.getElementById('neoterra-confirm-host');
        if (host) {
            host.hidden = true;
            host.innerHTML = '';
        }
    }
}
