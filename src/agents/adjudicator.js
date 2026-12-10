/**
 * Adjudicator: rates how likely one attempt is to work.
 *
 * No stats exist. The prompt lists only what the character can actually do
 * (powers, techniques, gear, discovered weaknesses, edges) and the agent
 * answers with odds, a reason and the stakes. Output is normalized through
 * the phase 4 contract, so a model can never invent a power, item, weakness
 * or edge. Read-only: nothing here writes state.
 *
 * Never throws: a disabled agent, a failure or unusable output resolves to
 * the engine's own "risky" judgement; only an abort resolves `ok: false`.
 */

import { AgentAbortedError } from './client.js';
import { isAgentEnabled } from './availability.js';
import { createLogger } from '../core/logger.js';
import { conditionLevel, describeResource } from '../context/descriptors.js';
import {
    FIGHT_KINDS,
    ODDS_LABELS,
    SCENE_KINDS,
    STRAINS,
    discoveredWeaknesses,
    effectivePowers,
    fallbackAdjudication,
    normalizeAdjudication,
    playerCharacterId,
    playerRole,
    readInventory,
} from '../core/attempt-contract.js';

const logger = createLogger('adjudicator');

export const ADJUDICATOR_SCHEMA = Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['odds', 'reason', 'kind'],
    properties: {
        odds: { type: 'string', enum: [...ODDS_LABELS] },
        reason: { type: 'string', maxLength: 160 },
        kind: { type: 'string', maxLength: 16 },
        strain: { type: 'string', enum: [...STRAINS] },
        powersUsed: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 60 } },
        itemUsed: { type: ['string', 'null'], maxLength: 60 },
        weaknessId: { type: ['string', 'null'], maxLength: 60 },
        edgesUsed: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 40 } },
        stakes: {
            type: 'object',
            additionalProperties: false,
            properties: {
                success: { type: 'string', maxLength: 160 },
                failure: { type: 'string', maxLength: 160 },
            },
        },
        edgeGained: { type: ['string', 'null'], maxLength: 80 },
    },
});

export const DEFAULT_TIMEOUT_MS = 20000;
const MAX_POWERS = 12;
const MAX_SKILLS = 8;
const MAX_ITEMS = 10;
const MAX_OPPONENTS = 4;
const MAX_PRESENT = 6;
const MAX_TEXT = 200;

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
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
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
        // Logging must never block the attempt.
    }
}

/** The active fight, when there is one. */
function activeCombat(state) {
    const combat = state?.scene?.combat;
    return isObject(combat) && combat.status === 'active' ? combat : null;
}

/** Characters on the other side of the player: fight participants, else the encounter's hostiles. */
function opponentIds(state, encounter) {
    const selfId = playerCharacterId(state);
    const combat = activeCombat(state);
    let ids;
    if (combat) {
        const sides = isObject(combat.sides) ? combat.sides : {};
        const mySide = selfId ? sides[selfId] : null;
        ids = asArray(combat.participants).filter((id) => id !== selfId
            && (mySide === null || mySide === undefined || sides[id] !== mySide));
    } else {
        const resolved = encounter ?? state?.scene?.encounter ?? null;
        ids = asArray(resolved?.characterIds).filter((id) => id !== selfId);
    }
    return [...new Set(ids.filter((id) => typeof id === 'string' && isObject(state?.characters?.[id])))]
        .slice(0, MAX_OPPONENTS);
}

function powerLine(power) {
    return {
        name: power.name,
        type: power.type ?? 'utility',
        cost: power.cost ?? 'none',
        description: clip(power.description, MAX_TEXT),
    };
}

function conditionWords(role) {
    return {
        body: describeResource(role?.stamina, 'stamina') || 'fresh',
        mind: describeResource(role?.willpower, 'willpower') || 'steady',
    };
}

function withWord(level, word) {
    return word && word !== level ? `${level} (${word})` : level;
}

/**
 * The `allowed` object for `normalizeAdjudication`: what an attempt may
 * reference. Weaknesses are only the discovered ones, keyed by opponent id.
 */
export function adjudicationAllowed({ state = null, encounter = null } = {}) {
    const combat = activeCombat(state);
    const weaknesses = {};
    for (const id of opponentIds(state, encounter)) {
        weaknesses[id] = discoveredWeaknesses(state, id);
    }
    return {
        inFight: Boolean(combat),
        powers: effectivePowers(playerRole(state)),
        items: readInventory(state),
        weaknesses,
        edges: asArray(combat?.edges?.player),
    };
}

/**
 * The user prompt: the attempt, the player's real abilities, the opponents'
 * powers and discovered weaknesses only, and (in a fight) both sides' edges.
 */
export function buildAdjudicatorPrompt({ state = null, attempt = null, encounter = null } = {}) {
    const role = playerRole(state);
    const combat = activeCombat(state);
    const allowed = adjudicationAllowed({ state, encounter });
    const kinds = attempt?.approach ? [attempt.approach] : (combat ? FIGHT_KINDS : SCENE_KINDS);

    const locationId = state?.scene?.locationId ?? null;
    const location = locationId ? state?.locations?.[locationId] ?? null : null;
    const selfId = playerCharacterId(state);
    const present = asArray(state?.scene?.present)
        .filter((id) => typeof id === 'string' && id !== selfId)
        .map((id) => state?.characters?.[id]?.displayName ?? id)
        .slice(0, MAX_PRESENT);

    const condition = conditionWords(role);
    const you = {
        powers: allowed.powers.slice(0, MAX_POWERS).map(powerLine),
        skills: asArray(role?.skills).filter((s) => typeof s === 'string').slice(0, MAX_SKILLS).map((s) => clip(s, 60)),
        carrying: allowed.items
            .filter((item) => item.status === 'ok')
            .slice(0, MAX_ITEMS)
            .map((item) => ({ name: item.name, enables: item.enables || item.description || null })),
        injuries: asArray(role?.injuries).filter((s) => typeof s === 'string').slice(0, 6).map((s) => clip(s, 80)),
        body: withWord(conditionLevel(role?.stamina), condition.body),
        mind: withWord(conditionLevel(role?.willpower), condition.mind),
    };

    const opponents = Object.keys(allowed.weaknesses).map((id) => {
        const character = state.characters[id];
        return {
            name: character.displayName ?? id,
            characterId: id,
            powers: effectivePowers(character).slice(0, MAX_POWERS).map(powerLine),
            knownWeaknesses: allowed.weaknesses[id].map((weakness) => ({
                id: weakness.id,
                name: weakness.name,
                description: weakness.description,
            })),
        };
    });

    const sections = [
        'Judge how likely this ONE attempt is to work. Use only what is listed below. Return JSON only.',
        `The kind must be one of: ${kinds.join(', ')}.`,
        'Reference powers by exact name, the item by exact name, weaknesses and edges by id. Leave out anything not listed.',
        'strain: "body" for physical effort, "mind" for focus, will or persuasion. stakes: what success and failure each mean here, one short clause each.',
        combat
            ? 'In a fight: setup builds an advantage (give edgeGained: the advantage in a few words, e.g. "her arm is pinned"), finisher ends the fight, escape gets away. List edgesUsed when the attempt exploits a held edge.'
            : 'engage means the attempt starts a fight.',
        '',
        '## Attempt',
        JSON.stringify({ text: clip(attempt?.text, 400), approach: attempt?.approach ?? null }),
        '',
        '## The character',
        JSON.stringify(you),
        '',
        '## Situation',
        JSON.stringify({
            location: clip(location?.name ?? locationId ?? 'unknown', 80),
            locationStatus: location?.status ?? null,
            present,
            inFight: Boolean(combat),
        }),
        '',
        '## Opponents',
        JSON.stringify(opponents),
    ];

    if (combat) {
        sections.push(
            '',
            '## Fight',
            JSON.stringify({
                yourEdges: asArray(combat.edges?.player).map((edge) => ({ id: edge.id, text: clip(edge.text, 80) })),
                theirEdges: asArray(combat.edges?.opponents).map((edge) => ({ id: edge.id, text: clip(edge.text, 80) })),
                failStreak: Number.isFinite(combat.failStreak) ? combat.failStreak : 0,
                stakes: clip(typeof combat.stakes === 'string' ? combat.stakes : JSON.stringify(combat.stakes ?? ''), 160) || null,
            }),
        );
    }

    sections.push('', '## Response shape', JSON.stringify(ADJUDICATOR_SCHEMA));
    return sections.join('\n');
}

/**
 * Create the adjudicator. `adjudicate` never throws: anything but an abort
 * resolves to `{ ok: true, adjudication, fallback: true, reason }`.
 */
export function createAdjudicator({ runner = null, getSettings = null, log = null } = {}) {
    function settingsFor(request) {
        if (isObject(request.settings)) {
            return request.settings;
        }
        return (typeof getSettings === 'function' ? getSettings() : null) ?? {};
    }

    async function adjudicate(request = {}) {
        const { state = null, encounter = null, signal } = request;
        const attempt = request.attempt ?? null;
        const inFight = Boolean(activeCombat(state));
        const fallback = (reason) => ({
            ok: true,
            adjudication: fallbackAdjudication(attempt, { inFight }),
            fallback: true,
            reason,
        });
        try {
            const settings = settingsFor(request);
            const agentSettings = settings?.agents?.adjudicator ?? {};
            if (agentSettings.enabled === false || !isAgentEnabled(settings, 'adjudicator')) {
                return fallback('disabled');
            }
            if (typeof runner?.runAgent !== 'function') {
                return fallback('no-runner');
            }
            const prompt = buildAdjudicatorPrompt({ state, attempt, encounter });
            const response = await runner.runAgent({
                agentId: 'adjudicator',
                prompt,
                schema: ADJUDICATOR_SCHEMA,
                overrides: {
                    timeoutMs: Number.isFinite(agentSettings.timeoutMs) && agentSettings.timeoutMs > 0
                        ? agentSettings.timeoutMs
                        : DEFAULT_TIMEOUT_MS,
                },
                signal,
            });
            const raw = responseValue(response);
            const allowed = adjudicationAllowed({ state, encounter });
            const adjudication = isObject(raw) && ODDS_LABELS.includes(raw.odds)
                ? normalizeAdjudication(raw, allowed)
                : null;
            if (!adjudication) {
                logWarning(log, 'Adjudicator returned unusable output; using the fallback');
                return fallback('invalid-output');
            }
            // A chip fixes the kind: the model cannot talk the player out of it.
            if (attempt?.approach && adjudication.kind !== attempt.approach && !inFight) {
                adjudication.kind = attempt.approach;
            }
            return { ok: true, adjudication };
        } catch (error) {
            if (isAbortError(error) && !error.timedOut) {
                return { ok: false, reason: 'aborted' };
            }
            logWarning(log, 'Adjudicator failed; using the fallback', error);
            return fallback(isAbortError(error) ? 'timeout' : 'error');
        }
    }

    return { adjudicate, prompt: buildAdjudicatorPrompt };
}
