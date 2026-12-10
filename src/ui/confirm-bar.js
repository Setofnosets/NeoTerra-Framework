/**
 * Confirmation bar: one row per big change the State Tracker read from the
 * last replies (a fate, a side switch, a cross-district move). The player
 * keeps it or sets it aside; ignored rows lapse after a few turns.
 *
 * Sits directly above the encounter bar and choices, inside `#send_form`.
 */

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

export function ensureConfirmHost() {
    let host = document.getElementById('neoterra-confirm-host');
    if (host) {
        return host;
    }
    host = document.createElement('div');
    host.id = 'neoterra-confirm-host';
    host.className = 'neoterra-confirm-host';
    const form = document.getElementById('send_form');
    if (form) {
        const anchor = document.getElementById('neoterra-encounter-host')
            ?? document.getElementById('neoterra-choices-host');
        if (anchor?.parentNode === form) {
            form.insertBefore(host, anchor);
        } else {
            form.prepend(host);
        }
    } else {
        document.body.append(host);
    }
    return host;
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
    host.innerHTML = `<div class="neoterra-confirm-bar" data-neoterra-confirm-bar>${model.rows.map((row) => `
        <div class="neoterra-confirm-row" data-neoterra-confirm-row="${escapeHtml(row.id)}">
            <span class="neoterra-confirm-summary" title="${escapeHtml(row.evidence)}">${escapeHtml(row.summary)}?</span>
            <span class="neoterra-confirm-left">${row.turnsLeft > 0 ? `${row.turnsLeft} turn${row.turnsLeft === 1 ? '' : 's'} to decide` : 'last turn'}</span>
            <button type="button" class="menu_button" data-neoterra-confirm="${escapeHtml(row.id)}" data-accept="1">Keep</button>
            <button type="button" class="menu_button" data-neoterra-confirm="${escapeHtml(row.id)}" data-accept="0">Set aside</button>
        </div>`).join('')}</div>`;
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
        document.getElementById('neoterra-confirm-host')?.remove();
    }
}
