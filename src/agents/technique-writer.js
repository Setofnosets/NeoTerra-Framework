/**
 * Technique Writer: turns a finished training goal into one learned
 * technique for an established character.
 *
 * The technique either extends one existing power (`extendsPower` = its exact
 * name) or is a new modest power. Never a number or a flat bonus. Read-only:
 * the caller decides whether to keep it (Keep / Set aside).
 *
 * Never throws: failures resolve to `{ ok: false, reason }`.
 */

import { AgentAbortedError } from './client.js';
import { isAgentEnabled } from './availability.js';
import { createLogger } from '../core/logger.js';
import { effectivePowers } from '../core/attempt-contract.js';
import { contentToneLine } from '../core/phase5-contract.js';
import { resolveAgentConfig } from './prompts.js';
import { POWER_COSTS, POWER_TYPES } from '../data/powers.js';

const logger = createLogger('technique-writer');

export const TECHNIQUE_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['name', 'description', 'type', 'cost'],
    properties: {
        name: { type: 'string', minLength: 2, maxLength: 48 },
        // Room above the cap: the salvage step would cut mid-word at the
        // schema limit; `clip` shortens at a sentence or word instead.
        description: { type: 'string', minLength: 10, maxLength: 400 },
        type: { type: 'string', enum: [...POWER_TYPES] },
        cost: { type: 'string', enum: [...POWER_COSTS] },
        extendsPower: { type: ['string', 'null'], maxLength: 60 },
    },
});

export const MAX_NAME = 48;
export const MAX_DESCRIPTION = 200;
export const DEFAULT_TIMEOUT_MS = 30000;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    if (typeof value !== 'string') {
        return '';
    }
    const text = value.replace(/\s+/g, ' ').trim();
    if (text.length <= max) {
        return text;
    }
    const head = text.slice(0, max);
    // End on a whole sentence when one fits well, else on a whole word.
    const sentence = head.search(/[.!?](?=[^.!?]*$)/);
    if (sentence >= max * 0.6) {
        return head.slice(0, sentence + 1);
    }
    const space = head.slice(0, max - 1).lastIndexOf(' ');
    return `${head.slice(0, space > 0 ? space : max - 1).trimEnd()}…`;
}

function key(value) {
    return String(value ?? '').trim().toLowerCase();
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
        // Logging must never block training.
    }
}

/** The character the technique is for: a canon record, else the player's persona. */
function recordFor(state, characterId) {
    if (characterId && isObject(state?.characters?.[characterId])) {
        return state.characters[characterId];
    }
    return isObject(state?.player) ? state.player : {};
}

/**
 * Validate one raw technique. `powers` are the character's effective powers;
 * an `extendsPower` that matches none of them is dropped (the technique then
 * stands as its own power). Returns null when there is no usable name or
 * description.
 */
export function normalizeTechnique(raw, { powers = [] } = {}) {
    if (!isObject(raw)) {
        return null;
    }
    const name = clip(raw.name, MAX_NAME);
    const description = clip(raw.description, MAX_DESCRIPTION);
    if (!name || !description) {
        return null;
    }
    const byName = new Map(asArray(powers).map((power) => [key(power?.name ?? power), power?.name ?? power]));
    return {
        name,
        description,
        type: POWER_TYPES.includes(raw.type) ? raw.type : 'utility',
        cost: POWER_COSTS.includes(raw.cost) ? raw.cost : 'none',
        extendsPower: byName.get(key(raw.extendsPower)) ?? null,
    };
}

export function buildTechniquePrompt({ state = null, characterId = null, goal = '', sessions = null, mentor = null } = {}) {
    const record = recordFor(state, characterId);
    const powers = effectivePowers(record).map((power) => ({
        name: power.name,
        type: power.type ?? 'utility',
        cost: power.cost ?? 'none',
        description: clip(power.description, MAX_DESCRIPTION),
    }));
    const mentorRecord = typeof mentor === 'string' && isObject(state?.characters?.[mentor])
        ? state.characters[mentor]
        : null;
    const sections = [
        'Write ONE technique this character learned by training toward the goal. Return JSON only.',
        'Either extend one existing power (set extendsPower to its exact name) or write one new modest power (extendsPower null).',
        'Describe a capability in words. No numbers, no bonuses. Respect the character\'s limits and costs.',
        '',
        '## Character',
        JSON.stringify({
            name: record.displayName ?? record.charId ?? 'the player',
            traits: asArray(record.traits).filter((t) => typeof t === 'string').slice(0, 8).map((t) => clip(t, 60)),
            skills: asArray(record.skills).filter((s) => typeof s === 'string').slice(0, 8).map((s) => clip(s, 60)),
            agenda: clip(record.agenda, 160) || null,
            appearance: clip(record.appearance, 200) || null,
        }),
        '',
        '## Existing powers',
        JSON.stringify(powers),
        '',
        '## Training',
        JSON.stringify({
            goal: clip(goal, 300),
            sessions: Number.isFinite(sessions) ? sessions : null,
            mentor: mentorRecord ? { name: mentorRecord.displayName ?? mentor, powers: effectivePowers(mentorRecord).slice(0, 6).map((p) => p.name) } : (typeof mentor === 'string' && mentor ? mentor : null),
        }),
        '',
        '## Response shape',
        JSON.stringify(TECHNIQUE_SCHEMA),
    ];
    return sections.join('\n');
}

export function createTechniqueWriter({ runner = null, getSettings = null, log = null } = {}) {
    function settingsFor(request) {
        if (isObject(request.settings)) {
            return request.settings;
        }
        return (typeof getSettings === 'function' ? getSettings() : null) ?? {};
    }

    async function write(request = {}) {
        const { state = null, characterId = null, goal = '', sessions = null, mentor = null, signal } = request;
        try {
            const settings = settingsFor(request);
            const agentSettings = settings?.agents?.techniqueWriter ?? {};
            if (agentSettings.enabled === false || !isAgentEnabled(settings, 'techniqueWriter')) {
                return { ok: false, reason: 'disabled' };
            }
            if (typeof runner?.runAgent !== 'function') {
                return { ok: false, reason: 'no-runner' };
            }
            const prompt = buildTechniquePrompt({ state, characterId, goal, sessions, mentor });
            const response = await runner.runAgent({
                agentId: 'techniqueWriter',
                prompt,
                schema: TECHNIQUE_SCHEMA,
                overrides: {
                    // The system prompt (the player's own or the default) plus the content tone.
                    prompt: `${resolveAgentConfig(settings, 'techniqueWriter').systemPrompt}\n${contentToneLine(settings)}`,
                    timeoutMs: Number.isFinite(agentSettings.timeoutMs) && agentSettings.timeoutMs > 0
                        ? agentSettings.timeoutMs
                        : DEFAULT_TIMEOUT_MS,
                },
                signal,
            });
            const technique = normalizeTechnique(responseValue(response), {
                powers: effectivePowers(recordFor(state, characterId)),
            });
            if (!technique) {
                logWarning(log, 'Technique writer returned unusable output');
                return { ok: false, reason: 'invalid-output' };
            }
            return { ok: true, technique };
        } catch (error) {
            if (isAbortError(error) && !error.timedOut) {
                return { ok: false, reason: 'aborted' };
            }
            logWarning(log, 'Technique writer failed', error);
            return { ok: false, reason: isAbortError(error) ? 'timeout' : 'error' };
        }
    }

    return { write, prompt: buildTechniquePrompt };
}
