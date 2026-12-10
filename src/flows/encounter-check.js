/**
 * Encounter checks: the engine, not the Director, decides how Talk, Avoid
 * and Engage turn out.
 *
 *   odds    from the player's condition, the situation (who noticed whom,
 *           how many, how hot the location is) and the other side's
 *           disposition toward the player;
 *   roll    one d100, stored on the action line: a swipe re-narrates the same
 *           outcome, and deleting the action line is the only retry;
 *   outcome success, success at a cost, or failure;
 *   cost    one, picked by the engine: stamina or injury, exposure, standing,
 *           or time;
 *   events  reducer events and a flags patch that land as the action line's
 *           delta, plus a directive the Director must narrate.
 *
 * Pure: the caller supplies the random source and applies the result.
 */

import { buildClockTick } from '../core/world-clock.js';
import { encounterKey } from './encounter.js';
import { selectRelationshipBetween } from '../state/selectors.js';

export const CHECK_APPROACHES = Object.freeze(['talk', 'avoid', 'engage']);
export const CHECK_OUTCOMES = Object.freeze(['success', 'cost', 'failure']);
export const COST_KINDS = Object.freeze(['stamina', 'injury', 'exposure', 'standing', 'time']);

/** Share of the success chance that is clean; the cost band is fixed. */
const CLEAN_SHARE = 0.65;
const COST_BAND = 0.3;
const STAMINA_COST = 15;
/** Standing a hostile with no relationship record starts from. */
const HOSTILE_BASELINE = -30;
const HEAT_ORDER = Object.freeze(['peaceful', 'patrolled', 'contested', 'hostile']);

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function round2(value) {
    return Math.round(value * 100) / 100;
}

function playerId(state) {
    return state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
}

function playerRole(state) {
    const id = playerId(state);
    return (id && state?.characters?.[id]) || state?.player || {};
}

function ratio(resource) {
    const current = Number(resource?.current);
    const max = Number(resource?.max);
    return Number.isFinite(current) && Number.isFinite(max) && max > 0 ? clamp(current / max, 0, 1) : 0.5;
}

function nameOf(state, id) {
    return state?.characters?.[id]?.displayName ?? id;
}

function hostileIds(state, encounter) {
    const self = playerId(state);
    return (Array.isArray(encounter?.characterIds) ? encounter.characterIds : [])
        .filter((id) => id !== self && isObject(state?.characters?.[id]));
}

/** The other side's average standing with the player, -100..100. */
function disposition(state, ids) {
    if (ids.length === 0) {
        return 0;
    }
    const self = playerId(state);
    const values = ids.map((id) => {
        const record = self
            ? selectRelationshipBetween(state, self, id)
            : (Array.isArray(state?.player?.relationships) ? state.player.relationships : [])
                .find((entry) => entry?.withCharacterId === id) ?? null;
        // Hostiles with no history start wary of the player.
        const affinity = Number(record?.affinity ?? HOSTILE_BASELINE);
        const tension = Number(record?.tension ?? 0);
        return (Number.isFinite(affinity) ? affinity : 0) - (Number.isFinite(tension) ? tension : 0) / 2;
    });
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function oddsLabel(chance) {
    if (chance >= 0.6) return 'likely';
    if (chance >= 0.4) return 'risky';
    return 'desperate';
}

function noticedFirst(state, encounter) {
    const noticed = state?.flags?.encounter?.noticed;
    return isObject(noticed) && noticed.key === encounterKey(encounter);
}

/**
 * The chance (0.1..0.9) that an approach works at all, its label, and the
 * factors behind it (for the Journal and tests).
 */
export function encounterOdds({ state, encounter, approach } = {}) {
    if (!CHECK_APPROACHES.includes(approach)) {
        throw new TypeError(`Unknown approach "${String(approach)}"`);
    }
    const ids = hostileIds(state, encounter);
    const role = playerRole(state);
    const factors = [];
    const add = (name, value) => {
        if (value !== 0) factors.push({ name, value: round2(value) });
        return value;
    };
    let chance = { talk: 0.5, avoid: 0.55, engage: 0.55 }[approach];

    const body = ratio(role.stamina);
    const will = ratio(role.willpower);
    chance += add('condition', approach === 'talk' ? (will - 0.5) * 0.3 : (body - 0.5) * 0.3);

    if (noticedFirst(state, encounter)) {
        chance += add('noticed first', { talk: -0.05, avoid: -0.2, engage: -0.1 }[approach]);
    }
    const extra = Math.max(0, ids.length - 1);
    if (extra > 0) {
        chance += add('outnumbered', -({ talk: 0.05, avoid: 0.05, engage: 0.08 }[approach]) * extra);
    }
    if (ids.length === 0 && approach === 'talk') {
        chance += add('no one to reason with', -0.15);
    }
    const status = state?.locations?.[state?.scene?.locationId]?.status ?? null;
    if (approach === 'avoid') {
        chance += add('ground', { peaceful: 0.05, patrolled: -0.05, contested: -0.05, hostile: -0.15 }[status] ?? 0);
    } else if (approach === 'talk' && status === 'hostile') {
        chance += add('ground', -0.1);
    }
    if (approach === 'talk') {
        chance += add('disposition', clamp(disposition(state, ids) / 100, -1, 1) * 0.35);
    }
    chance = round2(clamp(chance, 0.1, 0.9));
    return { approach, chance, label: oddsLabel(chance), factors };
}

/** Outcome bands for a chance: clean success, success at a cost, failure. */
export function outcomeBands(chance) {
    const success = chance * CLEAN_SHARE;
    const cost = Math.min(COST_BAND, 1 - success);
    return { success: round2(success), cost: round2(cost), failure: round2(Math.max(0, 1 - success - cost)) };
}

/** Map a d100 roll (1..100) onto the bands. */
export function outcomeFor(chance, roll) {
    const bands = outcomeBands(chance);
    const point = (roll - 0.5) / 100;
    if (point < bands.success) return 'success';
    if (point < bands.success + bands.cost) return 'cost';
    return 'failure';
}

function pickWeighted(weights, random) {
    const entries = Object.entries(weights).filter(([, weight]) => weight > 0);
    const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
    let point = random() * total;
    for (const [kind, weight] of entries) {
        point -= weight;
        if (point < 0) return kind;
    }
    return entries[entries.length - 1][0];
}

/** The cost the engine picks for this approach and situation. */
export function pickCost({ state, encounter, approach, random = Math.random } = {}) {
    const ids = hostileIds(state, encounter);
    const weights = {
        talk: { standing: 0.5, exposure: 0.25, time: 0.25 },
        avoid: { time: 0.4, exposure: 0.4, stamina: 0.2 },
        engage: { stamina: 0.6, exposure: 0.2, time: 0.2 },
    }[approach];
    if (ids.length === 0) {
        delete weights.standing;
    }
    let kind = pickWeighted(weights, random);
    if (kind === 'stamina' && ratio(playerRole(state).stamina) < 0.3) {
        kind = 'injury';
    }
    return kind;
}

const INJURIES = Object.freeze({
    talk: 'Shaken by a close call',
    avoid: 'Twisted ankle',
    engage: 'Cut along the forearm',
});

function costEffect(kind, { state, encounter, approach, settings }) {
    const role = playerRole(state);
    const ids = hostileIds(state, encounter);
    const self = playerId(state);
    const locationId = state?.scene?.locationId ?? null;
    switch (kind) {
        case 'stamina': {
            const current = Number(role?.stamina?.current ?? 0);
            return {
                events: [{ type: 'SET_PLAYER_STAT', path: 'stamina.current', value: Math.max(0, current - STAMINA_COST) }],
                text: 'it wears you down (stamina)',
            };
        }
        case 'injury': {
            const injuries = Array.isArray(role?.injuries) ? role.injuries : [];
            const injury = INJURIES[approach];
            return {
                events: injuries.includes(injury) ? [] : [{ type: 'SET_PLAYER_FIELDS', injuries: [...injuries, injury] }],
                text: `you get hurt: ${injury.toLowerCase()}`,
            };
        }
        case 'exposure': {
            const location = state?.locations?.[locationId];
            const at = HEAT_ORDER.indexOf(location?.status);
            const events = [];
            if (location && at >= 0 && at < HEAT_ORDER.length - 1) {
                events.push({ type: 'SET_LOCATION_STATUS', locationId, status: HEAT_ORDER[at + 1] });
            }
            events.push({
                type: 'ADD_EVENT',
                summary: `You were seen${location ? ` at ${location.name}` : ''}; word will spread.`,
                ...(locationId ? { locationId } : {}),
                tags: ['encounter', 'exposure'],
            });
            return { events, text: 'you are seen, and the place grows hotter' };
        }
        case 'standing': {
            const events = ids.map((id) => (self
                ? { type: 'RELATIONSHIP_DELTA', a: self, b: id, affinityDelta: -10, tensionDelta: 10 }
                : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: id, affinityDelta: -10, tensionDelta: 10 }));
            return { events, text: `${ids.map((id) => nameOf(state, id)).join(' and ')} think less of you` };
        }
        case 'time':
            return {
                events: [buildClockTick({ state, settings, turns: 1 })],
                text: 'it takes longer than it should (time passes)',
            };
        default:
            return { events: [], text: '' };
    }
}

function standingShift(state, ids, affinityDelta, tensionDelta) {
    const self = playerId(state);
    return ids.map((id) => (self
        ? { type: 'RELATIONSHIP_DELTA', a: self, b: id, affinityDelta, tensionDelta }
        : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: id, affinityDelta, tensionDelta }));
}

const GOALS = Object.freeze({
    talk: (who) => `talk ${who} down`,
    avoid: (who) => `slip past ${who} unseen`,
    engage: (who) => `strike ${who} first`,
});

const OUTCOME_TEXT = Object.freeze({
    talk: {
        success: 'They listen. The confrontation is defused for now.',
        cost: 'They back down, but not for free.',
        failure: 'Words fail. They are angrier than before; the confrontation stands.',
    },
    avoid: {
        success: 'You get away clean.',
        cost: 'You get away, but not cleanly.',
        failure: 'You are spotted before you can get away. They know you are here.',
    },
    engage: {
        success: 'You seize the initiative; the fight opens on your terms.',
        cost: 'You open the fight, but it costs you going in.',
        failure: 'They see it coming and get the jump on you; the fight opens on their terms.',
    },
});

/**
 * Resolve one check. Returns the roll record (stored on the action line),
 * the events and flags patch to apply, and the Director's directive.
 */
export function resolveEncounterCheck({
    state,
    encounter,
    approach,
    settings = {},
    random = Math.random,
} = {}) {
    const odds = encounterOdds({ state, encounter, approach });
    const roll = clamp(Math.floor(random() * 100) + 1, 1, 100);
    const outcome = outcomeFor(odds.chance, roll);
    const ids = hostileIds(state, encounter);
    const key = encounterKey(encounter);
    const names = ids.map((id) => nameOf(state, id));
    const who = names.length > 0 ? names.join(' and ') : (encounter?.threatNames ?? []).join(' and ') || 'the opposition';

    const events = [];
    let cost = null;
    if (outcome !== 'success') {
        const kind = pickCost({ state, encounter, approach, random });
        const effect = costEffect(kind, { state, encounter, approach, settings });
        cost = { kind, text: effect.text };
        events.push(...effect.events);
    }

    const encounterFlags = {};
    if (approach === 'talk') {
        events.push(...(outcome === 'failure' ? standingShift(state, ids, 0, 10) : standingShift(state, ids, 5, -10)));
        if (outcome !== 'failure') encounterFlags.avoidedKey = key;
    } else if (approach === 'avoid') {
        if (outcome !== 'failure') {
            encounterFlags.avoidedKey = key;
        } else if (ids.length > 0) {
            encounterFlags.noticed = { key, actorId: ids[0], actorName: names[0] };
        }
    }

    const outcomeName = { success: 'success', cost: 'success at a cost', failure: 'failure' }[outcome];
    const record = {
        approach,
        key,
        chance: odds.chance,
        label: odds.label,
        roll,
        outcome,
        cost,
    };
    const directive = [
        `Engine check — ${approach[0].toUpperCase()}${approach.slice(1)}: ${outcomeName}.`,
        `The player tries to ${GOALS[approach](who)}. ${OUTCOME_TEXT[approach][outcome]}`,
        cost ? `The cost: ${cost.text}.` : '',
        'Narrate exactly this outcome. Do not soften, reverse, or re-roll it, and never mention dice or checks.',
    ].filter(Boolean).join(' ');

    events.push({
        type: 'ADD_EVENT',
        summary: `${approach[0].toUpperCase()}${approach.slice(1)} (${odds.label}): ${outcomeName}${cost ? ` — ${cost.text}` : ''}.`,
        ...(state?.scene?.locationId ? { locationId: state.scene.locationId } : {}),
        tags: ['encounter', 'check'],
    });

    return { record, odds, events, encounterFlags, directive, openingSurprised: approach === 'engage' && outcome === 'failure' };
}

/** Earlier check on this encounter with this approach, if any. */
export function previousCheck(state, encounter, approach) {
    const key = encounterKey(encounter);
    const record = state?.flags?.encounter?.checks?.[key]?.[approach];
    return isObject(record) ? record : null;
}

/** Flags patch that records a check, so the same approach is not re-rolled. */
export function recordCheckFlags(state, check) {
    const flags = isObject(state?.flags?.encounter) ? state.flags.encounter : {};
    const checks = isObject(flags.checks) ? flags.checks : {};
    const forKey = isObject(checks[check.record.key]) ? checks[check.record.key] : {};
    return {
        ...flags,
        ...check.encounterFlags,
        checks: {
            ...checks,
            [check.record.key]: { ...forKey, [check.record.approach]: check.record },
        },
    };
}
