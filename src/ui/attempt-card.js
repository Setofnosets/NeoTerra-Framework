/**
 * Attempt card: the `attempt` section of the interaction strip.
 *
 * What the player tries is judged, not looked up. The card collects an attempt
 * (a Talk / Avoid / Engage chip, a line of free text, or a chat message sent
 * during a fight), asks the Adjudicator to weigh it against what the character
 * can actually do, then shows the verdict before anything is rolled:
 *
 *   label (likely / risky / desperate / impossible), the one-line reason, the
 *   factors behind the label as small tags, and the stakes on success and on
 *   failure; then Commit, Push (when it applies) or Rethink.
 *
 * The player never sees a percentage, a roll or a resource number. Toggling
 * Push re-runs the engine's local preview; it never asks the agent again.
 *
 * The model helpers and the controller are pure and Node-tested (the agent,
 * the preview and the commit are injected). The DOM layer only paints the view
 * model and forwards clicks.
 */

import { createLogger } from '../core/logger.js';
import {
    fallbackAdjudication,
    normalizeAttempt,
} from '../core/attempt-contract.js';
import { previewCheck } from '../flows/action-check.js';
import { encounterKey } from '../flows/encounter.js';
import { isEndingScreenActive } from '../flows/ending.js';
import { describeFight } from '../context/descriptors.js';
import { buildEncounterBarModel } from './encounter-bar.js';
import { escapeHtml } from './player-panel.js';

const logger = createLogger('attempt-card');

export const ATTEMPT_INPUT_MAX = 400;
export const ATTEMPT_PLACEHOLDER = 'Try something…';

/** Odds labels as the player reads them. */
export const ODDS_TEXT = Object.freeze({
    likely: 'Likely',
    risky: 'Risky',
    desperate: 'Desperate',
    impossible: 'Impossible',
});

/** What a push costs, in words (never an amount). */
export const PUSH_WORDS = Object.freeze({
    stamina: 'costs stamina',
    willpower: 'costs willpower',
    corruption: 'feeds your corruption',
    ascension: 'feeds your ascension',
});

/** The encounter chips, in display order. */
export const ENCOUNTER_CHIPS = Object.freeze([
    Object.freeze({ id: 'talk', label: 'Talk' }),
    Object.freeze({ id: 'avoid', label: 'Avoid' }),
    Object.freeze({ id: 'engage', label: 'Engage' }),
]);

/** The fight actions that stay available next to the attempts. */
export const FIGHT_ACTIONS = Object.freeze([
    Object.freeze({ id: 'surrender', label: 'Surrender' }),
    Object.freeze({ id: 'end', label: 'End' }),
]);

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/* ------------------------------------------------------------------ */
/* Where the player is                                                  */
/* ------------------------------------------------------------------ */

/** 'fight', 'encounter' (a live encounter chips apply to) or 'scene'. */
export function attemptContext(state) {
    if (isObject(state?.scene?.combat)) {
        return 'fight';
    }
    const model = buildEncounterBarModel({ state });
    return model.visible && model.mode === 'encounter' ? 'encounter' : 'scene';
}

/** The encounter a scene check applies to (null in a fight or without one). */
export function attemptEncounter(state) {
    if (isObject(state?.scene?.combat)) {
        return null;
    }
    const model = buildEncounterBarModel({ state });
    return model.visible && model.mode === 'encounter' ? model.encounter : null;
}

/**
 * Present characters on the other side from the player: who an attack
 * outside a recorded encounter is aimed at. Neutral characters only count
 * when the player is neutral too (then anyone else present does).
 */
export function engageTargets(state) {
    const self = state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
    const mySide = (self && state?.characters?.[self]?.side) || state?.player?.side || 'neutral';
    return asArray(state?.scene?.present).filter((id) => {
        const character = state?.characters?.[id];
        if (id === self || !isObject(character)) return false;
        const side = character.side ?? 'neutral';
        if (mySide === 'neutral') return true;
        return side !== 'neutral' && side !== mySide;
    });
}

/**
 * The encounter an attempt resolves against. A visible encounter wins. An
 * attempt the Adjudicator judged an attack ("engage") with no live encounter
 * still opens a fight: against the scene's recorded encounter (even one the
 * player slipped past or talked down before), else against the present
 * characters on the other side.
 */
export function attemptEncounterFor(state, adjudication) {
    const visible = attemptEncounter(state);
    if (visible || adjudication?.kind !== 'engage' || isObject(state?.scene?.combat)) {
        return visible;
    }
    const recorded = state?.scene?.encounter;
    if (isObject(recorded) && asArray(recorded.characterIds).length > 0) {
        return recorded;
    }
    const ids = engageTargets(state);
    return ids.length > 0
        ? { locationId: state?.scene?.locationId ?? null, characterIds: ids, threatNames: [], source: 'scene' }
        : null;
}

/**
 * A key for the situation an attempt was weighed in. A preview whose key no
 * longer matches the world (the fight moved on, the player travelled) is stale.
 */
export function attemptContextKey(state) {
    const combat = state?.scene?.combat;
    if (isObject(combat)) {
        const round = Number.isInteger(combat.round) ? combat.round : 0;
        return `fight:${combat.id ?? ''}:${round}`;
    }
    const key = encounterKey(state?.scene?.encounter ?? null);
    return `scene:${state?.scene?.locationId ?? ''}:${key ?? ''}`;
}

/**
 * Should a message the player is sending from the chat input become an
 * attempt? Only during an active fight (a fight cannot be settled by narration
 * alone). Slash commands and empty sends always go through; while an attempt is
 * being committed the text is held (kept in the input) instead of dropped.
 *
 * @returns {{ action: 'pass'|'attempt'|'hold', reason: string }}
 */
export function decideMessageSend({ text = '', fightActive = false, phase = 'idle', endingActive = false } = {}) {
    const value = String(text ?? '').trim();
    if (value.length === 0) {
        return { action: 'pass', reason: 'empty' };
    }
    if (value.startsWith('/')) {
        return { action: 'pass', reason: 'command' };
    }
    if (!fightActive) {
        return { action: 'pass', reason: 'no-fight' };
    }
    if (endingActive) {
        return { action: 'pass', reason: 'ending' };
    }
    if (phase === 'committing') {
        return { action: 'hold', reason: 'committing' };
    }
    return { action: 'attempt', reason: 'fight' };
}

/**
 * Would SillyTavern send on this key press? Enter alone, not while composing,
 * and not on a touch phone unless the user chose "always" (AUTO makes Enter a
 * newline there). `sendOnEnter` is SillyTavern's setting: -1 never, 0 auto, 1 always.
 */
export function isSendKeyEvent(event, { sendOnEnter = 0, mobile = false } = {}) {
    if (!event || event.key !== 'Enter') {
        return false;
    }
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
        return false;
    }
    if (sendOnEnter === -1) {
        return false;
    }
    if (sendOnEnter === 1) {
        return true;
    }
    return !mobile;
}

/* ------------------------------------------------------------------ */
/* Attempt state (pure reducers)                                        */
/* ------------------------------------------------------------------ */

export const ATTEMPT_PHASES = Object.freeze(['idle', 'weighing', 'preview', 'committing']);

export function initialAttemptState() {
    return {
        phase: 'idle',
        open: false,
        draft: '',
        attempt: null,
        adjudication: null,
        preview: null,
        push: false,
        error: null,
        contextKey: null,
    };
}

export function setDraft(state, text) {
    return { ...state, draft: String(text ?? '').slice(0, ATTEMPT_INPUT_MAX) };
}

export function setRiskyOpen(state, open) {
    return { ...state, open: open === true, error: null };
}

export function beginWeighing(state, attempt, contextKey = null) {
    return {
        ...state,
        phase: 'weighing',
        open: true,
        attempt,
        adjudication: null,
        preview: null,
        push: false,
        error: null,
        contextKey,
    };
}

export function receivePreview(state, { adjudication, preview }) {
    return { ...state, phase: 'preview', adjudication, preview, push: preview?.pushed === true, error: null };
}

/** Toggle or set Push; `preview` is the engine's local re-run with that push. */
export function applyPush(state, { push, preview }) {
    return { ...state, phase: 'preview', preview, push: preview?.pushed === true && push === true };
}

export function beginCommit(state) {
    return { ...state, phase: 'committing', error: null };
}

export function failCommit(state, error) {
    return { ...state, phase: 'preview', error: String(error || 'The attempt could not be resolved.') };
}

export function finishCommit(state) {
    return { ...initialAttemptState(), contextKey: null };
}

/**
 * Back to the input; free text, messages and chips written in the player's
 * words keep them for editing (only a plain Talk / Avoid / Engage chip has
 * nothing to edit).
 */
export function rethinkAttempt(state, { error = null } = {}) {
    const keepText = Boolean(state.attempt) && !(state.attempt.source === 'chip' && state.attempt.approach);
    return {
        ...initialAttemptState(),
        open: keepText,
        draft: keepText ? state.attempt.text : '',
        error,
    };
}

export function cancelWeighing(state) {
    return rethinkAttempt(state);
}

/* ------------------------------------------------------------------ */
/* View model                                                           */
/* ------------------------------------------------------------------ */

function factorTone(factor) {
    return Number(factor?.steps) < 0 ? 'bad' : 'good';
}

/** The push button's view: hidden, disabled with a reason, or live. */
export function buildPushView(preview) {
    const hidden = { shown: false, enabled: false, active: false, label: '', reason: '' };
    if (!preview || preview.blocked || !preview.push) {
        return hidden;
    }
    // Nothing to push for: the odds are already as good as they get.
    if (preview.label === 'likely' && preview.pushed !== true) {
        return hidden;
    }
    // Villain seasons feed Ascension instead of corruption (phase 5, M8).
    const words = PUSH_WORDS[preview.pushMeter ?? preview.push.resource] ?? 'costs something';
    const active = preview.pushed === true;
    const enabled = active || preview.canPush === true;
    return {
        shown: true,
        enabled,
        active,
        label: active ? `Pushing — ${words}` : `Push — ${words}`,
        reason: enabled ? '' : String(preview.pushBlocked ?? ''),
    };
}

/**
 * What the preview card shows. Words only: the label, the reason, the factor
 * names and the stakes. No chance, no roll, no resource amount.
 */
export function buildPreviewView({ attempt = null, adjudication = null, preview = null } = {}) {
    if (!isObject(preview) || !isObject(adjudication)) {
        return null;
    }
    const impossible = preview.label === 'impossible' || Boolean(preview.blocked);
    const stakes = isObject(adjudication.stakes) ? adjudication.stakes : {};
    return {
        text: clip(attempt?.text ?? '', ATTEMPT_INPUT_MAX),
        label: preview.label,
        labelText: ODDS_TEXT[preview.label] ?? clip(String(preview.label ?? ''), 24),
        reason: impossible && preview.blocked && !adjudication.reason
            ? String(preview.blocked)
            : clip(adjudication.reason, 200),
        blockedNote: impossible && preview.blocked ? String(preview.blocked) : '',
        factors: asArray(preview.factors).map((factor) => ({
            name: String(factor?.name ?? ''),
            tone: factorTone(factor),
            title: factorTone(factor) === 'bad' ? 'Works against you' : 'Works for you',
        })).filter((factor) => factor.name),
        stakes: {
            success: clip(stakes.success, 200),
            failure: clip(stakes.failure, 200),
        },
        impossible,
        fallback: adjudication.fallback === true,
        commit: { shown: !impossible, enabled: !impossible, label: 'Commit' },
        push: impossible ? { shown: false, enabled: false, active: false, label: '', reason: '' } : buildPushView(preview),
        rethink: { shown: true, label: 'Rethink' },
    };
}

/** The chips for the current context. */
export function buildAttemptChips(state, context) {
    if (context === 'fight') {
        return FIGHT_ACTIONS.map((action) => ({
            id: action.id,
            kind: 'action',
            label: action.label,
            enabled: true,
            reason: '',
        }));
    }
    if (context !== 'encounter') {
        return [];
    }
    const model = buildEncounterBarModel({ state });
    if (!model.visible || model.mode !== 'encounter') {
        return [];
    }
    const actions = asArray(model.actions);
    return ENCOUNTER_CHIPS.map((chip) => {
        const action = actions.find((entry) => entry?.id === chip.id) ?? null;
        const tried = typeof action?.reason === 'string' && action.reason.startsWith('Already tried');
        return {
            id: chip.id,
            kind: 'attempt',
            approach: chip.id,
            label: tried ? `${chip.label} · tried` : chip.label,
            enabled: action ? action.enabled !== false : false,
            reason: action?.reason ?? '',
        };
    });
}

/**
 * The card's view model. `state` is the world, `attempt` the attempt state.
 *
 * @returns {{
 *   visible: boolean, context: 'fight'|'encounter'|'scene', phase: string,
 *   title: string, fightLine: string, chips: object[],
 *   input: { shown: boolean, value: string, placeholder: string },
 *   risky: { shown: boolean, open: boolean },
 *   weighing: { text: string } | null, preview: object | null, error: string,
 * }}
 */
export function buildAttemptModel({ state = null, attempt = initialAttemptState() } = {}) {
    const hidden = {
        visible: false,
        context: 'scene',
        phase: attempt.phase,
        title: '',
        fightLine: '',
        chips: [],
        input: { shown: false, value: '', placeholder: ATTEMPT_PLACEHOLDER },
        risky: { shown: false, open: false },
        weighing: null,
        preview: null,
        error: '',
    };
    if (!isObject(state) || isEndingScreenActive(state)) {
        return hidden;
    }
    const context = attemptContext(state);
    const barModel = context === 'scene' ? null : buildEncounterBarModel({ state });
    const idle = attempt.phase === 'idle';
    const fight = context === 'fight' ? describeFight(state, { perspective: 'you' }) : null;
    const preview = attempt.phase === 'preview' || attempt.phase === 'committing'
        ? buildPreviewView({ attempt: attempt.attempt, adjudication: attempt.adjudication, preview: attempt.preview })
        : null;
    const showRisky = context === 'scene' && idle;
    return {
        visible: true,
        context,
        phase: attempt.phase,
        title: context === 'scene'
            ? ''
            : String(barModel?.title ?? (context === 'fight' ? 'Fight' : 'Encounter')),
        fightLine: fight?.active ? fight.lines.join(' ') : '',
        chips: idle ? buildAttemptChips(state, context) : [],
        input: {
            shown: idle && (context !== 'scene' || attempt.open),
            value: attempt.draft,
            placeholder: ATTEMPT_PLACEHOLDER,
        },
        risky: { shown: showRisky, open: attempt.open },
        weighing: attempt.phase === 'weighing' ? { text: clip(attempt.attempt?.text ?? '', 120) } : null,
        preview,
        error: attempt.error ?? '',
    };
}

/** True when the model has something to show in the strip. */
export function attemptHasContent(model) {
    return Boolean(model?.visible);
}

/** The label of the action line an attempt anchors on. */
export function attemptActionLabel(attempt) {
    if (attempt?.source === 'chip' && attempt.approach) {
        return attempt.approach === 'talk' ? 'Talk' : (attempt.approach === 'avoid' ? 'Avoid' : 'Engage');
    }
    return `Attempt: ${clip(attempt?.text ?? '', 90)}`;
}

/* ------------------------------------------------------------------ */
/* Controller                                                           */
/* ------------------------------------------------------------------ */

/**
 * The attempt flow's state machine. Everything outside it is injected:
 *
 *   getState()                               the world state
 *   adjudicate({ attempt, state, encounter, signal })
 *       -> { ok, adjudication, fallback?, reason? }   (ok false = aborted)
 *   commit({ attempt, adjudication, push, preview })
 *       -> { ok, error?, record? }                     (resolves the roll)
 *   preview({ state, encounter, adjudication, push })  (default: previewCheck)
 *   onChange()                               repaint
 */
export function createAttemptController({
    getState = () => null,
    adjudicate = null,
    commit = null,
    preview = previewCheck,
    onChange = null,
} = {}) {
    let state = initialAttemptState();
    let token = 0;
    let abort = null;

    const emit = () => {
        try {
            onChange?.();
        } catch (error) {
            logger.debug('Attempt card repaint failed', error);
        }
    };
    const world = () => {
        try {
            return getState();
        } catch (error) {
            logger.debug('Could not read the world for an attempt', error);
            return null;
        }
    };
    const set = (next) => {
        state = next;
        emit();
    };
    const previewFor = (adjudication, push) => {
        const current = world();
        return preview({ state: current, encounter: attemptEncounterFor(current, adjudication), adjudication, push });
    };

    /** Weigh one attempt; resolves once the preview (or a cancel) is in. */
    async function submit(raw) {
        const attempt = normalizeAttempt(raw);
        if (!attempt) {
            return { ok: false, reason: 'empty' };
        }
        if (state.phase === 'committing') {
            return { ok: false, reason: 'busy' };
        }
        abort?.abort();
        const mine = ++token;
        const controller = new AbortController();
        abort = controller;
        const current = world();
        const inFight = isObject(current?.scene?.combat);
        set(beginWeighing(state, attempt, attemptContextKey(current)));
        let result;
        try {
            result = typeof adjudicate === 'function'
                ? await adjudicate({
                    attempt,
                    state: current,
                    encounter: attemptEncounter(current),
                    signal: controller.signal,
                })
                : null;
        } catch (error) {
            logger.warn('The Adjudicator call failed; using the fallback', error);
            result = null;
        }
        if (mine !== token) {
            return { ok: false, reason: 'superseded' };
        }
        if (result && result.ok === false) {
            set(cancelWeighing(state));
            return { ok: false, reason: result.reason ?? 'aborted' };
        }
        const adjudication = result?.adjudication ?? fallbackAdjudication(attempt, { inFight });
        const shown = previewFor(adjudication, false);
        set(receivePreview(state, { adjudication, preview: shown }));
        return { ok: true, attempt, adjudication, preview: shown };
    }

    /** Set Push on or off; re-runs the local preview, never the agent. */
    function setPush(push) {
        if (state.phase !== 'preview' || !state.adjudication) {
            return { ok: false, reason: 'no-preview' };
        }
        const shown = previewFor(state.adjudication, push === true);
        set(applyPush(state, { push: push === true, preview: shown }));
        return { ok: true, preview: shown };
    }

    function togglePush() {
        return setPush(!state.push);
    }

    async function commitAttempt() {
        if (state.phase !== 'preview' || !state.adjudication || !state.preview) {
            return { ok: false, reason: 'no-preview' };
        }
        if (state.preview.blocked || state.preview.label === 'impossible') {
            return { ok: false, reason: 'impossible' };
        }
        if (attemptContextKey(world()) !== state.contextKey) {
            set(rethinkAttempt(state, { error: 'The situation changed. Rethink it.' }));
            return { ok: false, reason: 'stale' };
        }
        const payload = {
            attempt: state.attempt,
            adjudication: state.adjudication,
            push: state.push,
            preview: state.preview,
        };
        set(beginCommit(state));
        let result;
        try {
            result = typeof commit === 'function' ? await commit(payload) : { ok: false, error: 'Nothing can resolve this.' };
        } catch (error) {
            logger.warn('Committing the attempt failed', error);
            result = { ok: false, error: error?.message ?? String(error) };
        }
        if (!result?.ok) {
            set(failCommit(state, result?.error));
            return { ok: false, reason: 'failed', error: result?.error ?? null };
        }
        set(finishCommit(state));
        return { ...result, ok: true };
    }

    function rethink() {
        if (state.phase === 'committing') {
            return false;
        }
        abort?.abort();
        token += 1;
        set(rethinkAttempt(state));
        return true;
    }

    /** Cancel an Adjudicator call in flight. */
    function cancel() {
        if (state.phase !== 'weighing') {
            return false;
        }
        abort?.abort();
        token += 1;
        set(cancelWeighing(state));
        return true;
    }

    /** Drop everything (chat switch, dispose). */
    function reset() {
        abort?.abort();
        token += 1;
        state = initialAttemptState();
        emit();
    }

    /** Reset a preview the world has moved past. Returns true when it did. */
    function sync() {
        if ((state.phase === 'preview' || state.phase === 'weighing') && attemptContextKey(world()) !== state.contextKey) {
            abort?.abort();
            token += 1;
            set(rethinkAttempt(state, { error: 'The situation changed. Rethink it.' }));
            return true;
        }
        return false;
    }

    return {
        submit,
        setPush,
        togglePush,
        commit: commitAttempt,
        rethink,
        cancel,
        reset,
        sync,
        setDraft: (text) => {
            state = setDraft(state, text);
        },
        openRisky: () => set(setRiskyOpen(state, true)),
        closeRisky: () => set(setRiskyOpen({ ...state, draft: '' }, false)),
        phase: () => state.phase,
        getState: () => state,
        getModel: () => buildAttemptModel({ state: world(), attempt: state }),
    };
}

/* ------------------------------------------------------------------ */
/* Markup                                                               */
/* ------------------------------------------------------------------ */

function chipMarkup(chip) {
    const attr = chip.kind === 'action'
        ? `data-neoterra-attempt-action="${escapeHtml(chip.id)}"`
        : `data-neoterra-attempt-chip="${escapeHtml(chip.id)}"`;
    const reason = chip.reason ? ` title="${escapeHtml(chip.reason)}" aria-label="${escapeHtml(`${chip.label}. ${chip.reason}`)}"` : '';
    return `<button type="button" class="menu_button neoterra-attempt-chip" ${attr}${chip.enabled ? '' : ' disabled'}${reason}>${escapeHtml(chip.label)}</button>`;
}

function previewMarkup(view, { committing = false } = {}) {
    const factors = view.factors.length > 0
        ? `<ul class="neoterra-attempt-factors" aria-label="What shifts the odds">${view.factors.map((factor) => `<li class="neoterra-attempt-factor" data-tone="${factor.tone}" title="${escapeHtml(factor.title)}">${escapeHtml(factor.name)}</li>`).join('')}</ul>`
        : '';
    const stakes = [
        view.stakes.success ? `<div class="neoterra-attempt-stake" data-stake="success"><dt>If it works</dt><dd>${escapeHtml(view.stakes.success)}</dd></div>` : '',
        view.stakes.failure ? `<div class="neoterra-attempt-stake" data-stake="failure"><dt>If it fails</dt><dd>${escapeHtml(view.stakes.failure)}</dd></div>` : '',
    ].join('');
    const disabled = committing ? ' disabled' : '';
    const commit = view.commit.shown
        ? `<button type="button" class="menu_button neoterra-attempt-commit" data-neoterra-attempt-commit${disabled}>${escapeHtml(view.commit.label)}</button>`
        : '';
    const push = view.push.shown
        ? `<button type="button" class="menu_button neoterra-attempt-push" data-neoterra-attempt-push aria-pressed="${view.push.active ? 'true' : 'false'}"${view.push.enabled && !committing ? '' : ' disabled'}${view.push.reason ? ` title="${escapeHtml(view.push.reason)}"` : ''}>${escapeHtml(view.push.label)}</button>`
        : '';
    const rethink = `<button type="button" class="menu_button neoterra-attempt-rethink" data-neoterra-attempt-rethink${disabled}>${escapeHtml(view.rethink.label)}</button>`;
    const hint = view.push.shown && view.push.reason
        ? `<p class="neoterra-attempt-hint">${escapeHtml(view.push.reason)}</p>`
        : '';
    return `
        <div class="neoterra-attempt-preview" data-neoterra-attempt-preview data-label="${escapeHtml(view.label)}">
            ${view.text ? `<p class="neoterra-attempt-asked">${escapeHtml(view.text)}</p>` : ''}
            <p class="neoterra-attempt-verdict">
                <span class="neoterra-attempt-label" data-label="${escapeHtml(view.label)}">${escapeHtml(view.labelText)}</span>
                <span class="neoterra-attempt-reason">${escapeHtml(view.reason)}</span>
            </p>
            ${factors}
            ${stakes ? `<dl class="neoterra-attempt-stakes">${stakes}</dl>` : ''}
            <div class="neoterra-attempt-buttons" role="group" aria-label="Decide">${commit}${push}${rethink}</div>
            ${hint}
        </div>`;
}

/**
 * The card's markup, without the draft value (the DOM layer sets that, so a
 * repaint never fights the player's typing).
 */
export function renderAttemptMarkup(model) {
    if (!model?.visible) {
        return '';
    }
    const head = model.title
        ? `<div class="neoterra-attempt-head"><span class="neoterra-attempt-title">${escapeHtml(model.title)}</span></div>`
        : '';
    const fightLine = model.fightLine && model.phase === 'idle'
        ? `<p class="neoterra-attempt-fightline">${escapeHtml(model.fightLine)}</p>`
        : '';
    const chips = model.chips.length > 0
        ? `<div class="neoterra-attempt-chips" role="group" aria-label="Quick attempts">${model.chips.map(chipMarkup).join('')}</div>`
        : '';
    const input = model.input.shown
        ? `<div class="neoterra-attempt-form">
            <input type="text" class="text_pole neoterra-attempt-input" data-neoterra-attempt-input
                maxlength="${ATTEMPT_INPUT_MAX}" placeholder="${escapeHtml(model.input.placeholder)}"
                aria-label="Try something" autocomplete="off" enterkeyhint="go">
            <button type="button" class="menu_button neoterra-attempt-go" data-neoterra-attempt-submit>Weigh it</button>
        </div>`
        : '';
    const risky = model.risky.shown
        ? `<button type="button" class="menu_button neoterra-attempt-risky" data-neoterra-attempt-risky
            aria-expanded="${model.risky.open ? 'true' : 'false'}">${model.risky.open ? 'Never mind' : 'Try something risky'}</button>`
        : '';
    const weighing = model.weighing
        ? `<div class="neoterra-attempt-weighing" role="status" aria-live="polite">
            <span class="neoterra-attempt-spinner" aria-hidden="true"></span>
            <span class="neoterra-attempt-weighing-text">Weighing it up…</span>
            <button type="button" class="menu_button neoterra-attempt-cancel" data-neoterra-attempt-cancel>Cancel</button>
        </div>`
        : '';
    const preview = model.preview ? previewMarkup(model.preview, { committing: model.phase === 'committing' }) : '';
    const error = model.error
        ? `<p class="neoterra-attempt-error" role="alert">${escapeHtml(model.error)}</p>`
        : '';
    return `
    <div class="neoterra-attempt" data-neoterra-attempt data-context="${escapeHtml(model.context)}" data-phase="${escapeHtml(model.phase)}">
        ${head}${fightLine}${chips}${input}${risky}${weighing}${preview}${error}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* DOM                                                                  */
/* ------------------------------------------------------------------ */

let mounted = null;

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/**
 * Mount the card into a host element. Clicks go to the controller; the chips
 * and the fight actions that are not attempts go to `onAction(id)`.
 */
export function mountAttemptCard({ root, controller, onAction = null } = {}) {
    if (!hasDom()) {
        return null;
    }
    if (!root) {
        throw new TypeError('mountAttemptCard requires a root element');
    }
    if (!controller || typeof controller.getModel !== 'function') {
        throw new TypeError('mountAttemptCard requires an attempt controller');
    }
    disposeAttemptCard();
    const abort = new AbortController();
    const state = { root, abort, lastMarkup: null };
    mounted = state;

    const paint = () => {
        if (mounted !== state || !root.isConnected) {
            return;
        }
        const model = controller.getModel();
        const markup = renderAttemptMarkup(model);
        root.hidden = !model.visible;
        const input = root.querySelector('[data-neoterra-attempt-input]');
        const hadFocus = input !== null && document.activeElement === input;
        if (markup !== state.lastMarkup) {
            state.lastMarkup = markup;
            root.innerHTML = markup;
        }
        const next = root.querySelector('[data-neoterra-attempt-input]');
        if (next) {
            const draft = controller.getState().draft;
            if (next.value !== draft) {
                next.value = draft;
            }
            if (hadFocus && document.activeElement !== next) {
                next.focus({ preventScroll: true });
            }
        }
    };

    const submitInput = () => {
        const input = root.querySelector('[data-neoterra-attempt-input]');
        const text = String(input?.value ?? '').trim();
        if (!text) {
            input?.focus?.();
            return;
        }
        controller.setDraft('');
        void controller.submit({ text, source: 'free' });
    };

    root.addEventListener('click', (event) => {
        const target = event.target;
        const find = (selector) => target?.closest?.(selector) ?? null;
        const chip = find('[data-neoterra-attempt-chip]');
        if (chip && !chip.disabled) {
            const approach = chip.dataset.neoterraAttemptChip;
            void controller.submit({ text: approach, source: 'chip', approach });
            return;
        }
        const action = find('[data-neoterra-attempt-action]');
        if (action && !action.disabled) {
            void onAction?.(action.dataset.neoterraAttemptAction);
            return;
        }
        if (find('[data-neoterra-attempt-submit]')) {
            submitInput();
            return;
        }
        if (find('[data-neoterra-attempt-risky]')) {
            if (controller.getState().open) {
                controller.closeRisky();
            } else {
                controller.openRisky();
                root.querySelector('[data-neoterra-attempt-input]')?.focus?.();
            }
            return;
        }
        if (find('[data-neoterra-attempt-cancel]')) {
            controller.cancel();
            return;
        }
        if (find('[data-neoterra-attempt-rethink]')) {
            controller.rethink();
            return;
        }
        const push = find('[data-neoterra-attempt-push]');
        if (push) {
            if (!push.disabled) {
                controller.togglePush();
            }
            return;
        }
        const commit = find('[data-neoterra-attempt-commit]');
        if (commit && !commit.disabled) {
            void controller.commit();
        }
    }, { signal: abort.signal });

    root.addEventListener('input', (event) => {
        if (event.target?.matches?.('[data-neoterra-attempt-input]')) {
            controller.setDraft(event.target.value);
        }
    }, { signal: abort.signal });

    root.addEventListener('keydown', (event) => {
        if (!event.target?.matches?.('[data-neoterra-attempt-input]')) {
            return;
        }
        // Keep SillyTavern's own key handling out of this box.
        event.stopPropagation();
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submitInput();
        } else if (event.key === 'Escape' && controller.getModel().context === 'scene') {
            controller.closeRisky();
        }
    }, { signal: abort.signal });

    paint();
    return { root, refresh: paint, dispose: () => { if (mounted === state) disposeAttemptCard(); } };
}

/** Remove the mounted card and its listeners. Safe to call twice. */
export function disposeAttemptCard() {
    if (!mounted) {
        return;
    }
    mounted.abort?.abort();
    if (mounted.root?.isConnected) {
        mounted.root.innerHTML = '';
    }
    mounted = null;
}
