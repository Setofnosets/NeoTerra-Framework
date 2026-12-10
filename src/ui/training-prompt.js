/**
 * Training goal prompt: opens when the player chooses Train with no active
 * goal. A text box for the goal in their own words, an optional mentor among
 * the characters present, Start / Just train / Cancel. No `window.prompt`.
 *
 * Pure model and markup (tested in Node) plus a thin DOM layer.
 */

import { isTrainingFacility, MAX_GOAL, mentorCandidates, sessionsNeeded, SESSIONS_ASSISTED, SESSIONS_SOLO } from '../flows/training.js';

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

/** Prompt view model: who can mentor, and whether this place counts as a facility. */
export function buildTrainingPromptModel(state) {
    const facility = isTrainingFacility(state);
    return {
        facility,
        mentors: mentorCandidates(state),
        maxGoal: MAX_GOAL,
        sessionsAlone: SESSIONS_SOLO,
        sessionsAssisted: SESSIONS_ASSISTED,
        hint: facility
            ? `A good place to train: ${SESSIONS_ASSISTED} sessions.`
            : `${SESSIONS_SOLO} sessions, or ${SESSIONS_ASSISTED} with a mentor or at a training place.`,
    };
}

/** What Start should do with the typed values: `{ ok, goal, mentorId }` or a reason. */
export function readTrainingPromptValues({ goal = '', mentorId = '' } = {}, model = null) {
    const text = String(goal ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_GOAL);
    if (!text) {
        return { ok: false, reason: 'no-goal' };
    }
    const mentor = mentorId && (model?.mentors ?? []).some((entry) => entry.id === mentorId) ? mentorId : null;
    return {
        ok: true,
        goal: text,
        mentorId: mentor,
        needed: sessionsNeeded({ mentorId: mentor, facility: model?.facility === true }),
    };
}

export function renderTrainingPromptMarkup(model, { goal = '', mentorId = '', error = '' } = {}) {
    const mentorField = model.mentors.length > 0
        ? `<label class="neoterra-field">
                <span>Train with (optional)</span>
                <select data-neoterra-training-mentor>
                    <option value="">Nobody</option>
                    ${model.mentors.map((mentor) => `<option value="${escapeHtml(mentor.id)}"${mentor.id === mentorId ? ' selected' : ''}>${escapeHtml(mentor.name)}</option>`).join('')}
                </select>
            </label>`
        : '';
    return `
    <div class="neoterra-training-prompt" data-neoterra-training-prompt role="dialog"
        aria-modal="true" aria-label="Choose what to train">
        <div class="neoterra-training-backdrop" data-neoterra-training-cancel></div>
        <form class="neoterra-training-panel" data-neoterra-training-form>
            <h4>What are you training for?</h4>
            <label class="neoterra-field">
                <span>Your goal, in your own words</span>
                <textarea rows="3" maxlength="${model.maxGoal}" data-neoterra-training-goal
                    placeholder="Extend my cloak to cover someone next to me">${escapeHtml(goal)}</textarea>
            </label>
            ${mentorField}
            <p class="neoterra-hint">${escapeHtml(model.hint)}</p>
            ${error ? `<p class="neoterra-error" role="alert">${escapeHtml(error)}</p>` : ''}
            <div class="neoterra-settings-actions">
                <button type="submit" class="menu_button neoterra-primary">Start</button>
                <button type="button" class="menu_button" data-neoterra-training-plain>Just train</button>
                <button type="button" class="menu_button" data-neoterra-training-cancel>Cancel</button>
            </div>
        </form>
    </div>`;
}

/**
 * Open the prompt. `onStart({ goal, mentorId })`, `onPlain()` (a plain Train
 * session with no goal) and `onCancel()` are called once, after it closes.
 */
export function openTrainingPrompt({ state, onStart = null, onPlain = null, onCancel = null } = {}) {
    if (!hasDom()) {
        return null;
    }
    document.getElementById('neoterra-training-prompt')?.remove();
    const model = buildTrainingPromptModel(state);
    const wrapper = document.createElement('div');
    wrapper.id = 'neoterra-training-prompt';
    document.body.append(wrapper);

    let goal = '';
    let mentorId = '';
    let error = '';
    let closed = false;

    const paint = () => {
        wrapper.innerHTML = renderTrainingPromptMarkup(model, { goal, mentorId, error });
        wrapper.querySelector('[data-neoterra-training-goal]')?.focus?.();
    };
    const remember = () => {
        goal = wrapper.querySelector('[data-neoterra-training-goal]')?.value ?? goal;
        mentorId = wrapper.querySelector('[data-neoterra-training-mentor]')?.value ?? mentorId;
    };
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
            console.warn('[Neo Terra] Training prompt callback failed', failure);
        }
    };
    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(onCancel);
        }
    }

    wrapper.addEventListener('submit', (event) => {
        event.preventDefault();
        remember();
        const values = readTrainingPromptValues({ goal, mentorId }, model);
        if (!values.ok) {
            error = 'Say what you want to get better at.';
            paint();
            return;
        }
        close(onStart, { goal: values.goal, mentorId: values.mentorId });
    });
    wrapper.addEventListener('click', (event) => {
        if (event.target.closest?.('[data-neoterra-training-plain]')) {
            close(onPlain);
        } else if (event.target.closest?.('[data-neoterra-training-cancel]')) {
            close(onCancel);
        }
    });
    document.addEventListener('keydown', onKeydown, true);
    paint();
    return { close: () => close(onCancel) };
}
