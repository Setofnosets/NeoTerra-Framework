/**
 * Scene Offer: writes the one scene a relationship crossing offers (phase 5,
 * R2). A bond turning hostile or volatile can offer a betrayal or a
 * confrontation; growing closer can offer a personal or romantic scene (the
 * content tone applies). The result is a lead (title, setup, destination,
 * risk, reward) the engine queues as a `scene-offer` pending op for Keep /
 * Set aside.
 *
 * Read-only: the caller decides what happens to the lead. Never throws:
 * failures resolve to `{ ok: false, reason }` and nothing is offered (there
 * is no fallback lead).
 */

import { AgentAbortedError } from './client.js';
import { isAgentEnabled } from './availability.js';
import { resolveAgentConfig } from './prompts.js';
import { createLogger } from '../core/logger.js';
import {
    LEAD_REWARD_KINDS,
    LEAD_RISKS,
    contentToneLine,
    crossingKey,
    normalizeCrossing,
    normalizeLeadReward,
} from '../core/phase5-contract.js';

const logger = createLogger('scene-offer');

export const SCENE_OFFER_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['title', 'setup', 'destinationId', 'risk', 'reward'],
    properties: {
        title: { type: 'string', minLength: 3, maxLength: 120 },
        setup: { type: 'string', minLength: 10, maxLength: 400 },
        destinationId: { type: 'string', maxLength: 120 },
        risk: { type: 'string', enum: [...LEAD_RISKS] },
        reward: {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'text'],
            properties: {
                kind: { type: 'string', enum: [...LEAD_REWARD_KINDS] },
                text: { type: 'string', maxLength: 200 },
                characterId: { type: 'string', maxLength: 120 },
                itemName: { type: 'string', maxLength: 80 },
            },
        },
    },
});

export const MAX_TITLE = 90;
export const MAX_SETUP = 280;
export const MAX_KNOWN_LOCATIONS = 80;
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
    const sentence = head.search(/[.!?](?=[^.!?]*$)/);
    if (sentence >= max * 0.6) {
        return head.slice(0, sentence + 1);
    }
    const space = head.slice(0, max - 1).lastIndexOf(' ');
    return `${head.slice(0, space > 0 ? space : max - 1).trimEnd()}…`;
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

/** A character's display name; 'player' is the custom persona. */
export function sceneCharacterName(state, characterId) {
    if (characterId === 'player' && state?.player?.identity !== 'canon') {
        return state?.player?.displayName ?? 'the player';
    }
    if (state?.player?.identity === 'canon' && characterId === state.player.characterId) {
        return state?.characters?.[characterId]?.displayName ?? state.player.displayName ?? characterId;
    }
    return state?.characters?.[characterId]?.displayName ?? characterId;
}

/** Short profile of one of the two characters (words only). */
function profileOf(state, characterId) {
    const record = characterId === 'player' && state?.player?.identity !== 'canon'
        ? state?.player
        : state?.characters?.[characterId];
    if (!isObject(record)) {
        return { name: sceneCharacterName(state, characterId) };
    }
    const strings = (list, max, each = 60) => asArray(list).filter((entry) => typeof entry === 'string').slice(0, max).map((entry) => clip(entry, each));
    return {
        name: sceneCharacterName(state, characterId),
        traits: strings(record.traits, 6),
        agenda: clip(record.agenda, 160) || null,
        appearance: clip(record.appearance, 160) || null,
        notes: clip(record.personaNotes, 200) || null,
    };
}

/** Known locations as `{ id, name }`, the current district first, capped. */
export function knownLocationList(state, max = MAX_KNOWN_LOCATIONS) {
    const locations = isObject(state?.locations) ? state.locations : {};
    const hereId = state?.scene?.locationId ?? null;
    const district = locations[hereId]?.district ?? null;
    return Object.entries(locations)
        .filter(([, location]) => isObject(location))
        .sort(([idA, a], [idB, b]) => {
            const rank = (id, location) => (id === hereId ? 0 : district && location.district === district ? 1 : 2);
            return rank(idA, a) - rank(idB, b) || idA.localeCompare(idB);
        })
        .slice(0, max)
        .map(([id, location]) => ({ id, name: clip(location.name ?? id, 60) }));
}

/** What the crossing means for the scene, in words. */
export function crossingBrief(crossing) {
    if (crossing.scale === 'tension' && crossing.to === 'volatile') {
        return 'Their friction has boiled over. Offer a confrontation or a betrayal scene.';
    }
    if (crossing.scale === 'affinity' && crossing.to === 'hostile') {
        return 'Their trust has broken into open hostility. Offer a betrayal or a confrontation scene.';
    }
    if (crossing.scale === 'affection') {
        return 'Their warmth has deepened. Offer a personal scene between them (a confession, a quiet moment, a charged one); the content tone rules apply.';
    }
    return 'Their bond has grown stronger. Offer a scene that tests or rewards that trust (a confidence, a favor, a vow).';
}

/**
 * Validate one raw scene offer into a lead-shaped record (no id or source:
 * the caller's `appendLead` adds those). `locationIds` are the known ids; a
 * destination that is not one falls back to the current location. Returns
 * null when there is no usable title and setup.
 */
export function normalizeSceneOffer(raw, { locationIds = [], currentLocationId = null, characterIds = null } = {}) {
    if (!isObject(raw)) {
        return null;
    }
    const title = clip(raw.title, MAX_TITLE);
    const setup = clip(raw.setup, MAX_SETUP);
    if (!title || !setup) {
        return null;
    }
    const known = new Set(asArray(locationIds));
    const wanted = typeof raw.destinationId === 'string' ? raw.destinationId.trim() : '';
    const destinationId = known.has(wanted) ? wanted : (currentLocationId ?? null);
    let reward = normalizeLeadReward(raw.reward);
    // A promised character must exist; a promised item needs a name.
    if (reward.characterId && characterIds && !new Set(asArray(characterIds)).has(reward.characterId)) {
        const { characterId: _unknown, ...rest } = reward;
        reward = rest;
    }
    if (reward.kind === 'item' && !reward.itemName) {
        reward = { kind: 'none', text: '' };
    }
    return {
        title,
        detail: clip(setup.split(/(?<=[.!?])\s/)[0], 240),
        setup,
        destinationId,
        risk: LEAD_RISKS.includes(raw.risk) ? raw.risk : 'real',
        reward,
    };
}

export function buildSceneOfferPrompt({ state = null, crossing = null } = {}) {
    const normalized = normalizeCrossing(crossing);
    const events = asArray(state?.recentEvents).slice(-6)
        .map((event) => clip(typeof event === 'string' ? event : event?.summary, 160))
        .filter(Boolean);
    const here = state?.locations?.[state?.scene?.locationId] ?? null;
    const sections = [
        'A relationship just changed stage. Write ONE scene it offers the player, as a lead. Return JSON only.',
        normalized ? crossingBrief(normalized) : '',
        'The scene happens at a known location: set destinationId to one id from the known locations (the current one is fine).',
        'risk is how dangerous the scene is (low, real, grave). reward is what following it can give: intel, item, ally, lead or none; say it in words, with no numbers.',
        'Write in words only: no numbers, odds or stats.',
        '',
        '## Crossing',
        JSON.stringify(normalized ? {
            first: sceneCharacterName(state, normalized.a),
            second: sceneCharacterName(state, normalized.b),
            scale: normalized.scale,
            from: normalized.from,
            to: normalized.to,
            direction: normalized.direction,
        } : null),
        '',
        '## The two characters',
        JSON.stringify(normalized ? [profileOf(state, normalized.a), profileOf(state, normalized.b)] : []),
        '',
        '## Where they are',
        JSON.stringify({
            currentLocationId: state?.scene?.locationId ?? null,
            currentLocation: here ? clip(here.name, 80) : null,
            knownLocations: knownLocationList(state),
        }),
        '',
        '## Recent events',
        JSON.stringify(events),
        '',
        '## Response shape',
        JSON.stringify(SCENE_OFFER_SCHEMA),
    ];
    return sections.join('\n');
}

/** The agent's system prompt (the player's own or the default) plus the content tone. */
export function sceneOfferSystemPrompt(settings) {
    const base = resolveAgentConfig(settings ?? {}, 'sceneOffer').systemPrompt;
    return `${base}\n${contentToneLine(settings)}`;
}

/** The pending op for a result: `{ kind: 'scene-offer', crossing, lead }` (pre-normalization). */
export function buildSceneOfferOp({ crossing, offer, name = null }) {
    return {
        kind: 'scene-offer',
        crossing: normalizeCrossing(crossing),
        lead: offer,
        ...(name ? { name } : {}),
    };
}

export function createSceneOffer({ runner = null, getSettings = null, log = null } = {}) {
    function settingsFor(request) {
        if (isObject(request.settings)) {
            return request.settings;
        }
        return (typeof getSettings === 'function' ? getSettings() : null) ?? {};
    }

    async function write(request = {}) {
        const { state = null, crossing = null, signal } = request;
        try {
            const settings = settingsFor(request);
            const agentSettings = settings?.agents?.sceneOffer ?? {};
            if (agentSettings.enabled === false || !isAgentEnabled(settings, 'sceneOffer')) {
                return { ok: false, reason: 'disabled' };
            }
            const normalized = normalizeCrossing(crossing);
            if (!normalized) {
                return { ok: false, reason: 'no-crossing' };
            }
            if (typeof runner?.runAgent !== 'function') {
                return { ok: false, reason: 'no-runner' };
            }
            const response = await runner.runAgent({
                agentId: 'sceneOffer',
                prompt: buildSceneOfferPrompt({ state, crossing: normalized }),
                schema: SCENE_OFFER_SCHEMA,
                overrides: {
                    prompt: sceneOfferSystemPrompt(settings),
                    timeoutMs: Number.isFinite(agentSettings.timeoutMs) && agentSettings.timeoutMs > 0
                        ? agentSettings.timeoutMs
                        : DEFAULT_TIMEOUT_MS,
                },
                signal,
            });
            const offer = normalizeSceneOffer(responseValue(response), {
                locationIds: Object.keys(isObject(state?.locations) ? state.locations : {}),
                currentLocationId: state?.scene?.locationId ?? null,
                characterIds: Object.keys(isObject(state?.characters) ? state.characters : {}),
            });
            if (!offer) {
                logWarning(log, 'Scene offer returned unusable output');
                return { ok: false, reason: 'invalid-output' };
            }
            return { ok: true, offer, crossing: normalized, key: crossingKey(normalized) };
        } catch (error) {
            if (isAbortError(error) && !error.timedOut) {
                return { ok: false, reason: 'aborted' };
            }
            logWarning(log, 'Scene offer failed', error);
            return { ok: false, reason: isAbortError(error) ? 'timeout' : 'error' };
        }
    }

    return { write, prompt: buildSceneOfferPrompt };
}
