/**
 * Method Drafter: writes the corruption method of a character who has a
 * converting power but no method (phase 5, step 8). The result is one method
 * (name, how, requirements, what victims become, the cure, three stage
 * words) the engine queues as a `method` pending op for Keep / Set aside.
 *
 * Read-only: the caller decides what happens to the draft. Never throws:
 * failures resolve to `{ ok: false, reason }` and nothing is drafted.
 */

import { AgentAbortedError } from './client.js';
import { isAgentEnabled } from './availability.js';
import { resolveAgentConfig } from './prompts.js';
import { createLogger } from '../core/logger.js';
import {
    CONVERSION_FORM_KINDS,
    contentToneLine,
    normalizeMethod,
    slugify,
} from '../core/phase5-contract.js';
import { discoveredWeaknesses } from '../core/attempt-contract.js';

const logger = createLogger('method-drafter');

export const METHOD_DRAFT_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['name', 'how', 'becomes', 'stageWords'],
    properties: {
        name: { type: 'string', minLength: 3, maxLength: 60 },
        how: { type: 'string', minLength: 10, maxLength: 400 },
        requirements: { type: 'string', maxLength: 240 },
        becomes: {
            type: 'object',
            additionalProperties: false,
            required: ['formKind', 'text'],
            properties: {
                formKind: { type: 'string', enum: [...CONVERSION_FORM_KINDS] },
                text: { type: 'string', maxLength: 280 },
            },
        },
        cure: {
            anyOf: [
                { type: 'null' },
                {
                    type: 'object',
                    additionalProperties: false,
                    required: ['how'],
                    properties: {
                        byIds: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 120 } },
                        how: { type: 'string', maxLength: 240 },
                    },
                },
            ],
        },
        stageWords: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'string', maxLength: 24 } },
    },
});

export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_KNOWN_CHARACTERS = 40;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    const textValue = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return textValue.length <= max ? textValue : `${textValue.slice(0, max - 1).trimEnd()}…`;
}

function isAbortError(error) {
    return error instanceof AgentAbortedError
        || error?.name === 'AgentAbortedError'
        || error?.code === 'AGENT_ABORTED';
}

function responseValue(response) {
    return isObject(response) && Object.hasOwn(response, 'value') ? response.value : response;
}

function logWarning(log, message, error) {
    try {
        if (typeof log === 'function') {
            log(message, error);
        } else if (log && typeof log.warn === 'function') {
            log.warn(message, error);
        } else {
            logger.warn(message, error === undefined ? undefined : (error?.message ?? String(error)));
        }
    } catch {
        // Logging must never block the turn.
    }
}

/** Known characters as `{ id, name }`, excluding the owner (cures come from others). */
export function knownCharacterList(state, excludeId = null, max = MAX_KNOWN_CHARACTERS) {
    return Object.entries(isObject(state?.characters) ? state.characters : {})
        .filter(([id, character]) => id !== excludeId && isObject(character))
        .slice(0, max)
        .map(([id, character]) => ({ id, name: clip(character.displayName ?? id, 60) }));
}

/** A short profile of the owner (words only; weaknesses only once discovered). */
export function methodOwnerProfile(state, characterId) {
    const character = state?.characters?.[characterId];
    if (!isObject(character)) return { name: characterId };
    const strings = (list, max, each = 80) => asArray(list)
        .filter((entry) => typeof entry === 'string')
        .slice(0, max)
        .map((entry) => clip(entry, each));
    const powers = asArray(character.powers).filter(isObject).slice(0, 6)
        .map((power) => `${clip(power.name, 48)}: ${clip(power.description, 160)}`);
    const faction = Object.entries(isObject(state?.factions) ? state.factions : {})
        .find(([id]) => id === character.factionId || id === character.allegiance)?.[1];
    return {
        name: clip(character.displayName ?? characterId, 60),
        side: character.side ?? null,
        faction: faction?.name ? clip(faction.name, 60) : (character.allegiance ?? null),
        description: clip(character.notes, 400) || null,
        appearance: clip(character.appearance, 160) || null,
        agenda: clip(character.agenda, 160) || null,
        traits: strings(character.traits, 6, 40),
        powers: powers.length > 0 ? powers : strings(character.abilities, 6, 160),
        weaknesses: discoveredWeaknesses(state, characterId).slice(0, 3).map((weakness) => clip(weakness.name, 60)),
    };
}

export function buildMethodDraftPrompt({ state = null, characterId = null } = {}) {
    const season = state?.seasonId ?? state?.season?.id ?? null;
    return [
        'This character can convert people, but the game has no method for them. Write ONE corruption method they own. Return JSON only.',
        'name: a short name for the method. how: how they do it, in words, including what it takes. requirements: what must be true first, in words (may be empty).',
        `becomes.formKind is one of ${CONVERSION_FORM_KINDS.join(', ')}; becomes.text says what victims become, in words.`,
        'cure: who can undo it (byIds from the known characters only, may be empty) and how, or null when nothing can.',
        'stageWords: exactly three short words for the stages a victim goes through, mildest first.',
        'Write in words only: no numbers, odds or stats.',
        '',
        '## Season',
        JSON.stringify(season),
        '',
        '## The character',
        JSON.stringify(methodOwnerProfile(state, characterId)),
        '',
        '## Known characters (cure ids)',
        JSON.stringify(knownCharacterList(state, characterId)),
        '',
        '## Response shape',
        JSON.stringify(METHOD_DRAFT_SCHEMA),
    ].join('\n');
}

/** The agent's system prompt (the player's own or the default) plus the content tone. */
export function methodDrafterSystemPrompt(settings) {
    const base = resolveAgentConfig(settings ?? {}, 'methodDrafter').systemPrompt;
    return `${base}\n${contentToneLine(settings)}`;
}

/**
 * Validate one raw draft into a method owned by `ownerId` (origin 'chat').
 * Cure givers must be known characters; stage words fall back to the plain
 * ones. Returns null when there is no usable name, how or form kind.
 */
export function normalizeMethodDraft(raw, { ownerId, characterIds = null, takenIds = [] } = {}) {
    if (!isObject(raw) || !ownerId) return null;
    const known = characterIds ? new Set(asArray(characterIds)) : null;
    const cure = isObject(raw.cure) ? {
        ...raw.cure,
        byIds: asArray(raw.cure.byIds).filter((id) => typeof id === 'string' && id !== ownerId && (!known || known.has(id))),
    } : null;
    const name = clip(raw.name, 60);
    const taken = new Set(asArray(takenIds));
    let id = slugify(name) || null;
    if (id) {
        const base = id;
        for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    }
    return normalizeMethod({
        ...raw,
        id: id ?? undefined,
        ownerId,
        cure,
        helperIds: [],
        factionId: null,
        origin: 'chat',
    });
}

/** The pending op for a draft: `{ kind: 'method', method }` (pre-normalization). */
export function buildMethodOp({ method }) {
    return { kind: 'method', method };
}

export function createMethodDrafter({ runner = null, getSettings = null, log = null } = {}) {
    function settingsFor(request) {
        if (isObject(request.settings)) return request.settings;
        return (typeof getSettings === 'function' ? getSettings() : null) ?? {};
    }

    async function draft(request = {}) {
        const { state = null, characterId = null, signal } = request;
        try {
            const settings = settingsFor(request);
            const agentSettings = settings?.agents?.methodDrafter ?? {};
            if (agentSettings.enabled === false || !isAgentEnabled(settings, 'methodDrafter')) {
                return { ok: false, reason: 'disabled' };
            }
            if (!characterId || !isObject(state?.characters?.[characterId])) {
                return { ok: false, reason: 'no-character' };
            }
            if (typeof runner?.runAgent !== 'function') {
                return { ok: false, reason: 'no-runner' };
            }
            const response = await runner.runAgent({
                agentId: 'methodDrafter',
                prompt: buildMethodDraftPrompt({ state, characterId }),
                schema: METHOD_DRAFT_SCHEMA,
                overrides: {
                    prompt: methodDrafterSystemPrompt(settings),
                    timeoutMs: Number.isFinite(agentSettings.timeoutMs) && agentSettings.timeoutMs > 0
                        ? agentSettings.timeoutMs
                        : DEFAULT_TIMEOUT_MS,
                },
                signal,
            });
            const method = normalizeMethodDraft(responseValue(response), {
                ownerId: characterId,
                characterIds: Object.keys(state.characters),
                takenIds: asArray(request.takenIds),
            });
            if (!method) {
                logWarning(log, 'Method drafter returned unusable output');
                return { ok: false, reason: 'invalid-output' };
            }
            return { ok: true, method, characterId };
        } catch (error) {
            if (isAbortError(error) && !error.timedOut) {
                return { ok: false, reason: 'aborted' };
            }
            logWarning(log, 'Method drafter failed', error);
            return { ok: false, reason: isAbortError(error) ? 'timeout' : 'error' };
        }
    }

    return { draft, prompt: buildMethodDraftPrompt };
}
