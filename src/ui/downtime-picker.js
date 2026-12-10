/**
 * Downtime picker: a small modal that asks which lead to work (Investigate)
 * or who to spend time with (Socialize). It reuses the training prompt's
 * panel styles, so it already fits a 375 px screen. Pure model and markup
 * (tested in Node) plus a thin DOM layer.
 */

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/** Words for each kind of pick. */
export function buildDowntimePickerModel({ kind, options = [], actionLabel = '' } = {}) {
    const lead = kind === 'lead';
    return {
        kind: lead ? 'lead' : 'character',
        title: lead ? 'Which lead will you work?' : 'Who will you spend time with?',
        hint: lead
            ? 'Two long sessions settle a lead; each one costs a slice of the day.'
            : 'A quiet hour with someone who is here with you.',
        actionLabel,
        options: options.map((option) => ({
            id: String(option.id),
            title: String(option.title ?? option.name ?? option.id),
            detail: [option.place, option.progress].filter(Boolean).join(' · '),
        })),
    };
}

export function renderDowntimePickerMarkup(model) {
    const rows = model.options.map((option) => `
            <button type="button" class="menu_button neoterra-downtime-choice" data-neoterra-downtime-choice="${escapeHtml(option.id)}">
                <strong>${escapeHtml(option.title)}</strong>
                ${option.detail ? `<small>${escapeHtml(option.detail)}</small>` : ''}
            </button>`).join('');
    return `
    <div class="neoterra-training-prompt neoterra-downtime-picker" data-neoterra-downtime-picker role="dialog"
        aria-modal="true" aria-label="${escapeHtml(model.title)}">
        <div class="neoterra-training-backdrop" data-neoterra-downtime-cancel></div>
        <div class="neoterra-training-panel">
            <h4>${escapeHtml(model.title)}</h4>
            <div class="neoterra-downtime-choices" style="display:flex;flex-direction:column;gap:6px;max-height:50vh;overflow-y:auto;">${rows}</div>
            <p class="neoterra-hint">${escapeHtml(model.hint)}</p>
            <div class="neoterra-settings-actions">
                <button type="button" class="menu_button" data-neoterra-downtime-cancel>Cancel</button>
            </div>
        </div>
    </div>`;
}

/** Open the picker. `onPick(id)` or `onCancel()` is called once, after it closes. */
export function openDowntimePicker({ kind, options, actionLabel = '', onPick = null, onCancel = null } = {}) {
    if (!hasDom()) {
        return null;
    }
    document.getElementById('neoterra-downtime-picker')?.remove();
    const model = buildDowntimePickerModel({ kind, options, actionLabel });
    const wrapper = document.createElement('div');
    wrapper.id = 'neoterra-downtime-picker';
    document.body.append(wrapper);
    wrapper.innerHTML = renderDowntimePickerMarkup(model);
    let closed = false;
    const close = (callback, payload) => {
        if (closed) {
            return;
        }
        closed = true;
        wrapper.remove();
        document.removeEventListener('keydown', onKeydown, true);
        try {
            callback?.(payload);
        } catch (failure) {
            console.warn('[Neo Terra] Downtime picker callback failed', failure);
        }
    };
    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(onCancel);
        }
    }
    wrapper.addEventListener('click', (event) => {
        const choice = event.target.closest?.('[data-neoterra-downtime-choice]');
        if (choice) {
            close(onPick, choice.dataset.neoterraDowntimeChoice);
        } else if (event.target.closest?.('[data-neoterra-downtime-cancel]')) {
            close(onCancel);
        }
    });
    document.addEventListener('keydown', onKeydown, true);
    wrapper.querySelector('[data-neoterra-downtime-choice]')?.focus?.();
    return { close: () => close(onCancel) };
}
