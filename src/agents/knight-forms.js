/**
 * Knight forms the Form Architect writes.
 *
 * When a character is knighted and no authored knight card exists, the engine
 * asks the Form Architect for one, then moves the character into it. This
 * module is the pure core of that flow plus one async runner with its seams
 * (store, agent, commit) injected, so it never touches the page and a failed
 * model call can only leave a note: play continues either way.
 *
 * It also writes the card for any corruption-method conversion (phase 5): a
 * follow-up that names a `methodId` uses that method's text, how, owner and
 * reference cards of other victims, and pins the owner's side.
 */

import { applyWorldEvents } from '../state/reducer.js';
import { AgentAbortedError } from './client.js';
import { generateFormProfile } from './form-architect.js';
import { findKnightForm } from '../data/knights.js';
import { allMethods, methodById } from '../data/methods.js';
import { methodOwnerSide, ownerName, referenceCards } from '../flows/corruption.js';

function titleCase(value) {
    const text = String(value ?? '').trim();
    return text.length > 0 ? `${text[0].toUpperCase()}${text.slice(1)}` : '';
}

/** Id of the generated form for a character and kind (stable across retries). */
export function knightFormId(characterId, formKind) {
    return `${characterId}.${formKind}.generated`;
}

/** "Name (Knighted)": the label the new form carries. */
export function knightFormLabel(character, formKind) {
    return `${character?.displayName ?? character?.charId ?? 'Knight'} (${titleCase(formKind)})`;
}

/**
 * The Form Architect request for one knight form, or null when the character
 * is unknown. Pure: this is the part the engine owes after a knighting.
 */
export function buildKnightFormRequest({
    state = null,
    characterId = null,
    formKind = null,
    season = null,
    method = null,
    references = [],
} = {}) {
    const character = state?.characters?.[characterId] ?? null;
    if (!character || typeof formKind !== 'string' || formKind.length === 0) {
        return null;
    }
    const domain = season?.domain ?? null;
    const name = character.displayName ?? character.charId;
    return {
        character,
        targetFormId: knightFormId(character.charId, formKind),
        formLabel: knightFormLabel(character, formKind),
        trigger: {
            kind: formKind,
            note: method
                ? `${name} has been changed by ${method.name}, the work of ${ownerName(state, method.ownerId)}. `
                    + `${method.becomes?.text ?? ''} Write the form they take: the same person, remade by it.`.trim()
                : `${name} has been ${formKind} into the villain's domain. `
                    + 'Write the form they take: the same person, remade to serve it.',
            ...(domain?.name ? { domain: domain.name } : {}),
            ...(domain?.description ? { domainDescription: String(domain.description).slice(0, 400) } : {}),
        },
        ...(method
            ? {
                method: {
                    name: method.name,
                    owner: ownerName(state, method.ownerId),
                    how: method.how,
                    becomes: method.becomes?.text ?? '',
                },
                references,
            }
            : {}),
    };
}

/** Pin the pieces the engine owns: the kind, the label, and the side. */
function pinKnightValue(value, { formKind, formLabel, side = 'villain' }) {
    return { ...value, formKind, displayName: formLabel, side };
}

/** Events that move a character into a generated knight form. */
export function knightFormEvents({ characterId, formId, dynamicForm, formLabel }) {
    return [
        { type: 'TRANSFORM', characterId, formId, dynamicForm },
        {
            type: 'ADD_EVENT',
            summary: `${formLabel} takes shape: ${dynamicForm?.transformationSummary ?? 'a new form'}`.replace(/\.?$/, '.'),
            tags: ['knight', 'transform'],
        },
    ];
}

/** One Journal line for a knighting that could not get its form. */
export function knightFormFailureEvent({ state, characterId, formKind, reason }) {
    const name = state?.characters?.[characterId]?.displayName ?? characterId;
    return {
        type: 'ADD_EVENT',
        summary: `Could not write ${name}'s ${formKind} form${reason ? ` (${reason})` : ''}; they keep their current form.`,
        tags: ['knight', 'fate'],
    };
}

/**
 * Generate a knight form and switch the character to it.
 *
 * `followUp` is the `{ characterId, formKind }` request `applyOps` returned.
 * Seams: `store` (get/replace), `commit(state)` to write the result (the page
 * wraps it so the world timeline attributes it to the right message; defaults
 * to `store.replace`; it returns false to say the result no longer belongs),
 * `shouldApply()` to drop a result that arrived after the
 * chat moved on, and `context` (the reducer's form context).
 *
 * Resolves to `{ ok, reason? }`; never throws for model or reducer failures.
 * An aborted run resolves `{ ok: false, reason: 'aborted' }` and writes nothing.
 */
export async function generateKnightForm({
    store,
    formArchitect,
    followUp,
    season = null,
    context = {},
    signal,
    commit = null,
    shouldApply = null,
    log = null,
} = {}) {
    const write = typeof commit === 'function' ? commit : (next) => store.replace(next);
    const characterId = followUp?.characterId ?? null;
    const formKind = followUp?.formKind ?? null;
    const warn = (message, error) => {
        try {
            log?.(message, error);
        } catch {
            // Logging never blocks play.
        }
    };
    const note = (reason) => {
        try {
            const current = store.get();
            if (!current?.characters?.[characterId]) {
                return;
            }
            write(applyWorldEvents(current, [knightFormFailureEvent({
                state: current, characterId, formKind, reason,
            })], context));
        } catch (error) {
            warn('Could not note the missing knight form', error);
        }
    };

    let method = null;
    if (followUp?.methodId) {
        const methods = Array.isArray(context?.methods) ? context.methods : allMethods(store.get());
        method = methodById(methods, followUp.methodId);
        if (!method) {
            note('the conversion method is gone');
            return { ok: false, reason: 'unknown-method' };
        }
    }
    const request = buildKnightFormRequest({
        state: store.get(),
        characterId,
        formKind,
        season,
        method,
        references: method
            ? referenceCards(store.get(), characterId, method, { registry: context?.registry, profiles: context?.profiles })
            : [],
    });
    if (!request) {
        return { ok: false, reason: 'unknown-character' };
    }
    const side = (method ? methodOwnerSide(store.get(), method) : null) ?? 'villain';
    let generated;
    try {
        generated = await generateFormProfile({
            formArchitect,
            state: store.get(),
            season,
            signal,
            ...request,
            adjust: (value) => pinKnightValue(value, { formKind, formLabel: request.formLabel, side }),
        });
    } catch (error) {
        if (error instanceof AgentAbortedError || error?.name === 'AgentAbortedError' || error?.code === 'AGENT_ABORTED') {
            return { ok: false, reason: 'aborted' };
        }
        warn('Knight form generation failed', error);
        note('the agent failed');
        return { ok: false, reason: 'failed' };
    }
    if (typeof shouldApply === 'function' && !shouldApply()) {
        return { ok: false, reason: 'stale' };
    }
    if (!generated.ok) {
        warn('Knight form generation returned no form', generated.error ?? generated.reason);
        note(generated.reason === 'disabled' ? 'the Form Architect is off' : 'no usable profile came back');
        return { ok: false, reason: generated.reason ?? 'failed' };
    }

    const current = store.get();
    const character = current?.characters?.[characterId] ?? null;
    if (!character) {
        return { ok: false, reason: 'unknown-character' };
    }
    // Someone (the player, a retry) may have given them a knight form meanwhile.
    if (findKnightForm({ state: current, characterId, registry: context.registry, formKind })?.source === 'active') {
        return { ok: true, reason: 'already-knight' };
    }
    try {
        const written = write(applyWorldEvents(current, knightFormEvents({
            characterId,
            formId: request.targetFormId,
            dynamicForm: generated.dynamicForm,
            formLabel: request.formLabel,
        }), context));
        if (written === false) {
            return { ok: false, reason: 'stale' };
        }
    } catch (error) {
        warn('Knight form could not be applied', error);
        note(error?.message ?? 'the change was refused');
        return { ok: false, reason: 'rejected' };
    }
    return { ok: true, formId: request.targetFormId };
}
