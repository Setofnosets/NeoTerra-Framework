/**
 * The action check: one engine for encounters and fights.
 *
 * No stats. The Adjudicator (or the fallback) judges an attempt against what
 * the character can actually do and gives a base odds label; a few fixed
 * situational rules shift it one step each; one d100 roll decides the rest.
 *
 *   preview  label + the reasons behind it, before the player commits
 *            (`previewCheck`); the player sees the label and factor names,
 *            never the chance;
 *   resolve  roll, outcome, cost and consequences (`resolveCheck`): the record
 *            that rides on the action line (`extra.neoterra.check`), the
 *            reducer events and flags patch, the fight transition, and a
 *            words-only directive the narrator must play exactly.
 *
 * A swipe re-narrates the same outcome (the record is stored) and deleting the
 * action line is the only retry.
 *
 * Pure: the caller supplies the random source and applies the result. The
 * combat flow (`src/combat/combat-state.js`) applies the fight part.
 */

import { buildClockTick } from '../core/world-clock.js';
import {
    DEFEAT_FAIL_STREAK,
    DEFEAT_SERIOUS_INJURIES,
    DRAIN,
    FIGHT_KINDS,
    PUSH_COST,
    PUSH_CORRUPTION,
    STRAIN_RESOURCE,
    discoveredWeaknessIds,
    effectivePowers,
    fallbackAdjudication,
    playerCharacterId,
    playerRole,
    readInventory,
    shiftOdds,
} from '../core/attempt-contract.js';
import { encounterKey } from './encounter.js';
import { methodsInPlay } from '../data/methods.js';
import {
    corruptionPushBlock,
    defeatCorruptionPlan,
    isVillainSeason,
    pushCorruptionEvents,
} from './player-corruption.js';

export const CHECK_OUTCOMES = Object.freeze(['success', 'cost', 'failure']);
export const COST_KINDS = Object.freeze(['injury', 'exposure', 'standing', 'time', 'gear']);

/** Chance of a success (clean or at a cost) per label. Never shown to the player. */
export const CHANCE_BY_LABEL = Object.freeze({ impossible: 0, desperate: 0.25, risky: 0.5, likely: 0.75 });

/** Safety cap: a fight that long ends as a stalemate. */
export const FIGHT_ROUND_CAP = 12;
/** Entries kept in `scene.combat.log` and edges kept per side. */
export const FIGHT_LOG_CAP = 20;
const EDGE_CAP = 5;

/** Share of the success chance that is clean; the cost band is fixed. */
const CLEAN_SHARE = 0.65;
const COST_BAND = 0.3;
const HEAT_ORDER = Object.freeze(['peaceful', 'patrolled', 'contested', 'hostile']);
const SERIOUS_SUFFIX = ' (serious)';

/** The attempt used when a caller supplies neither an adjudication nor an attempt. */
const NO_ATTEMPT = Object.freeze({ text: '', source: 'free', approach: null });

const BLOCKED_IMPOSSIBLE = 'That cannot work as it stands. Rethink it.';
const BLOCKED_NO_FIGHT = 'There is no fight to do that in.';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function round2(value) {
    return Math.round(value * 100) / 100;
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function cap(text) {
    return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}

function sentence(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return '';
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function nameOf(state, id) {
    if (id === 'player') {
        return state?.player?.displayName ?? 'the player';
    }
    return state?.characters?.[id]?.displayName ?? id;
}

function actorIdOf(state) {
    return playerCharacterId(state) ?? 'player';
}

/* ------------------------------------------------------------------ */
/* Bands and rolls                                                      */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* Fight snapshot                                                       */
/* ------------------------------------------------------------------ */

function normalizeEdges(list) {
    return asArray(list)
        .filter((edge) => isObject(edge) && typeof edge.id === 'string' && typeof edge.text === 'string')
        .map((edge) => ({ id: edge.id, text: edge.text }));
}

function normalizeInjuries(list) {
    return asArray(list)
        .filter((injury) => isObject(injury) && typeof injury.text === 'string' && injury.text.trim())
        .map((injury) => ({ text: injury.text, serious: injury.serious === true }));
}

/** The active fight, normalized (every new field defaulted), or `{ active: false }`. */
export function readFight(state) {
    const combat = state?.scene?.combat;
    if (!isObject(combat)) {
        return { active: false };
    }
    const actorId = actorIdOf(state);
    const participants = asArray(combat.participants).filter((id) => typeof id === 'string');
    const sides = isObject(combat.sides) ? combat.sides : {};
    const mine = sides[actorId];
    const opponentIds = participants.filter((id) => id !== actorId && (mine === undefined || sides[id] !== mine));
    return {
        active: true,
        id: combat.id ?? null,
        actorId,
        participants,
        opponentIds,
        locationId: combat.locationId ?? state?.scene?.locationId ?? null,
        round: Number.isInteger(combat.round) && combat.round >= 0 ? combat.round : 0,
        maxRounds: Number.isInteger(combat.maxRounds) && combat.maxRounds > 0 ? combat.maxRounds : FIGHT_ROUND_CAP,
        edges: {
            player: normalizeEdges(combat.edges?.player),
            opponents: normalizeEdges(combat.edges?.opponents),
        },
        failStreak: Number.isInteger(combat.failStreak) && combat.failStreak > 0 ? combat.failStreak : 0,
        injuries: normalizeInjuries(combat.injuries),
        log: asArray(combat.log).filter(isObject),
    };
}

/** The encounter a fight belongs to, rebuilt from its participants. */
function encounterFromFight(fight) {
    if (!fight.active || fight.opponentIds.length === 0) {
        return null;
    }
    return { locationId: fight.locationId, characterIds: fight.opponentIds, threatNames: [], source: 'scene' };
}

function hostileIds(state, encounter, fight) {
    if (fight.active) {
        return fight.opponentIds.filter((id) => isObject(state?.characters?.[id]));
    }
    const self = playerCharacterId(state);
    return asArray(encounter?.characterIds)
        .filter((id) => id !== self && isObject(state?.characters?.[id]));
}

function noticedFirst(state, encounter) {
    const noticed = state?.flags?.encounter?.noticed;
    const key = encounterKey(encounter);
    return isObject(noticed) && key !== null && noticed.key === key;
}

/** The kind the engine plays this adjudication as, or null when it cannot apply. */
function effectiveKind(adjudication, fight) {
    const kind = adjudication.kind;
    if (fight.active) {
        return FIGHT_KINDS.includes(kind) ? kind : 'setup';
    }
    return FIGHT_KINDS.includes(kind) ? null : kind;
}

/* ------------------------------------------------------------------ */
/* Resources and push                                                   */
/* ------------------------------------------------------------------ */

function resourceValue(role, resource) {
    if (resource === 'corruption') {
        const value = Number(role?.corruption?.progress);
        return Number.isFinite(value) ? value : 0;
    }
    const value = Number(role?.[resource]?.current);
    return Number.isFinite(value) ? value : 0;
}

function resourceMax(role, resource) {
    const value = Number(role?.[resource]?.max);
    return Number.isFinite(value) && value > 0 ? value : 100;
}

/** What a push would spend: the first used power's resource, else the strain's. */
function pushResource(role, adjudication) {
    const powers = effectivePowers(role);
    for (const name of adjudication.powersUsed) {
        const power = powers.find((entry) => String(entry?.name ?? '').toLowerCase() === String(name).toLowerCase());
        if (power && ['stamina', 'willpower', 'corruption'].includes(power.cost)) {
            return power.cost;
        }
        if (power) {
            break;
        }
    }
    return STRAIN_RESOURCE[adjudication.strain] ?? 'stamina';
}

function pushBlockReason(state, role, resource) {
    if (resource === 'corruption') {
        // Corruption rolls into stages (phase 5): a push that would reach the
        // last stage is refused. Villain seasons feed Ascension and never block.
        return corruptionPushBlock(state);
    }
    return resourceValue(role, resource) < PUSH_COST
        ? `Not enough ${resource} left to push.`
        : null;
}

function isSeriousInjury(injury) {
    return typeof injury === 'string' && injury.endsWith(SERIOUS_SUFFIX);
}

function seriouslyHurt(role, fight) {
    return asArray(role?.injuries).some(isSeriousInjury)
        || (fight.active && fight.injuries.some((injury) => injury.serious));
}

/* ------------------------------------------------------------------ */
/* Preview                                                              */
/* ------------------------------------------------------------------ */

function usableEdgesUsed(adjudication, fight) {
    if (!fight.active) {
        return [];
    }
    const held = new Set(fight.edges.player.map((edge) => edge.id));
    return adjudication.edgesUsed.filter((id) => held.has(id));
}

function weaknessUsed(state, adjudication) {
    return Boolean(adjudication.weaknessId
        && adjudication.weaknessOf
        && discoveredWeaknessIds(state, adjudication.weaknessOf).includes(adjudication.weaknessId));
}

/**
 * The odds before the player commits.
 *
 * @returns {{
 *   label: 'impossible'|'desperate'|'risky'|'likely',
 *   chance: number,          // for tests and the Journal; never shown to the player
 *   baseLabel: string,       // the Adjudicator's label before the fixed shifts
 *   factors: Array<{ name: string, steps: number }>,
 *   canPush: boolean,
 *   push: { resource: string, amount: number } | null,  // what a push costs
 *   pushed: boolean,         // true when `push` was asked for and allowed
 *   pushBlocked: string | null,
 *   blocked: string | null,  // set when the attempt cannot be rolled (impossible)
 * }}
 */
export function previewCheck({ state, encounter = null, adjudication = null, push = false } = {}) {
    const fight = readFight(state);
    const adj = adjudication ?? fallbackAdjudication(NO_ATTEMPT, { inFight: fight.active });
    const role = playerRole(state);
    const scene = fight.active ? (encounterFromFight(fight) ?? encounter) : encounter;
    const kind = effectiveKind(adj, fight);
    const baseLabel = adj.odds;

    if (kind === null || baseLabel === 'impossible') {
        const reason = kind === null ? BLOCKED_NO_FIGHT : BLOCKED_IMPOSSIBLE;
        return {
            label: 'impossible',
            chance: 0,
            baseLabel,
            factors: [],
            canPush: false,
            push: null,
            pushed: false,
            pushBlocked: reason,
            blocked: reason,
        };
    }

    const ids = hostileIds(state, scene, fight);
    const factors = [];
    const add = (name, steps) => factors.push({ name, steps });

    if ((kind === 'avoid' || kind === 'escape') && noticedFirst(state, scene)) {
        add('noticed first', -1);
    }
    if (ids.length - 1 >= 2) {
        add('outnumbered', -1);
    }
    const status = state?.locations?.[state?.scene?.locationId]?.status ?? null;
    if (kind === 'avoid' && status === 'hostile') {
        add('hostile ground', -1);
    }
    if (seriouslyHurt(role, fight)) {
        add('seriously hurt', -1);
    }
    const strain = STRAIN_RESOURCE[adj.strain] ?? 'stamina';
    if (resourceValue(role, strain) < PUSH_COST) {
        add('spent', -1);
    }
    if (usableEdgesUsed(adj, fight).length > 0) {
        add('an edge', 1);
    }
    if (weaknessUsed(state, adj)) {
        add('a known weakness', 1);
    }

    const sum = (list) => list.reduce((total, factor) => total + factor.steps, 0);
    const unpushed = shiftOdds(baseLabel, sum(factors));
    const resource = pushResource(role, adj);
    const pushBlocked = unpushed === 'likely'
        ? 'The odds cannot get better than this.'
        : pushBlockReason(state, role, resource);
    const canPush = pushBlocked === null;
    const pushed = push === true && canPush;
    if (pushed) {
        add('pushing', 1);
    }
    const label = shiftOdds(baseLabel, sum(factors));

    return {
        label,
        chance: CHANCE_BY_LABEL[label],
        baseLabel,
        factors,
        canPush,
        push: { resource, amount: resource === 'corruption' ? PUSH_CORRUPTION : PUSH_COST },
        // What the push feeds: corruption, or Ascension in villain seasons.
        pushMeter: resource === 'corruption' && isVillainSeason(state) ? 'ascension' : resource,
        pushed,
        pushBlocked,
        blocked: null,
    };
}

/* ------------------------------------------------------------------ */
/* Consequences                                                         */
/* ------------------------------------------------------------------ */

const CONSEQUENCE_WEIGHTS = Object.freeze({
    talk: { standing: 0.45, exposure: 0.25, time: 0.3 },
    avoid: { time: 0.35, exposure: 0.4, injury: 0.25 },
    engage: { injury: 0.5, exposure: 0.2, time: 0.15, standing: 0.15 },
    other: { injury: 0.3, exposure: 0.25, time: 0.25, standing: 0.2 },
    fight: { injury: 0.6, exposure: 0.15, standing: 0.1 },
});
const GEAR_WEIGHT = 0.35;

function lightInjuryText(kind, strain) {
    if (strain === 'mind') return 'Shaken by a close call';
    if (kind === 'avoid') return 'Twisted ankle';
    return 'Cut along the forearm';
}

const SERIOUS_INJURIES = Object.freeze({
    body: ['Cracked ribs', 'A wrenched shoulder', 'A gashed side', 'A broken hand'],
    mind: ['Badly rattled', 'Shaken to the core', 'A frayed nerve', 'Haunted by the fight'],
});

/** A serious injury's text; each one in a fight reads differently. */
function seriousInjuryText(strain, taken) {
    const list = SERIOUS_INJURIES[strain] ?? SERIOUS_INJURIES.body;
    return list[taken % list.length];
}

function standingShift(state, ids, affinityDelta, tensionDelta) {
    const self = playerCharacterId(state);
    return ids.map((id) => (self
        ? { type: 'RELATIONSHIP_DELTA', a: self, b: id, affinityDelta, tensionDelta }
        : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: id, affinityDelta, tensionDelta }));
}

/** Pick the one extra consequence of a cost or failure. */
function pickConsequence({ state, kind, adjudication, fight, ids, random }) {
    const table = fight.active ? CONSEQUENCE_WEIGHTS.fight : (CONSEQUENCE_WEIGHTS[kind] ?? CONSEQUENCE_WEIGHTS.other);
    const weights = { ...table };
    if (ids.length === 0) {
        delete weights.standing;
    }
    const item = adjudication.itemUsed
        ? readInventory(state).find((entry) => entry.name === adjudication.itemUsed && entry.status === 'ok')
        : null;
    if (item) {
        weights.gear = GEAR_WEIGHT;
    }
    return pickWeighted(weights, random);
}

/** The state change and the words for one consequence kind. */
function consequenceEffect(consequence, { state, kind, adjudication, fight, ids, settings }) {
    const role = playerRole(state);
    const locationId = state?.scene?.locationId ?? null;
    switch (consequence) {
        case 'injury': {
            const text = lightInjuryText(kind, adjudication.strain);
            const held = asArray(role?.injuries);
            return {
                kind: 'injury',
                text: `you get hurt: ${text.toLowerCase()}`,
                events: fight.active || held.includes(text) ? [] : [{ type: 'SET_PLAYER_FIELDS', injuries: [...held, text] }],
                injury: fight.active ? { text, serious: false } : null,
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
            return { kind: 'exposure', text: 'you are seen, and the place grows hotter', events };
        }
        case 'standing':
            return {
                kind: 'standing',
                text: `${ids.map((id) => nameOf(state, id)).join(' and ')} ${ids.length === 1 ? 'thinks' : 'think'} less of you`,
                events: standingShift(state, ids, -10, 10),
            };
        case 'time':
            return {
                kind: 'time',
                text: 'it takes longer than it should (time passes)',
                events: [buildClockTick({ state, settings, turns: 1 })],
            };
        case 'gear':
            return {
                kind: 'gear',
                text: `your ${adjudication.itemUsed} is damaged and will not work until it is repaired`,
                events: [],
                damagedItem: adjudication.itemUsed,
            };
        default:
            return { kind: consequence, text: '', events: [] };
    }
}

/* ------------------------------------------------------------------ */
/* Words                                                                */
/* ------------------------------------------------------------------ */

const OUTCOME_NAME = Object.freeze({ success: 'success', cost: 'success at a cost', failure: 'failure' });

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
        cost: 'You open the fight and hold the initiative, but it costs you going in.',
        failure: 'They see it coming and get the jump on you; the fight opens on their terms.',
    },
    other: {
        success: 'It works.',
        cost: 'It works, but not for free.',
        failure: 'It does not work, and it goes badly.',
    },
    setup: {
        success: 'It gives them an advantage in the fight.',
        cost: 'It gives them an advantage, but it costs them.',
        failure: 'It fails, and the opposition presses its advantage.',
    },
    finisher: {
        success: 'They bring the fight to an end.',
        cost: 'They bring the fight to an end, but it costs them.',
        failure: 'The finishing move fails, and the opposition presses its advantage.',
    },
    escape: {
        success: 'They break away and get clear of the fight.',
        cost: 'They break away, but it costs them.',
        failure: 'They cannot break away, and the opposition presses its advantage.',
    },
});

const ENDING_TEXT = Object.freeze({
    victory: 'The fight is over and the player has won: the opposition is beaten, yields or flees, as the stakes say. Narrate the end of the fight.',
    escaped: 'The fight is over: the player gets away. The opposition does not stop them.',
    'knocked-out': 'The player is knocked out and has lost the fight. Narrate them going down; do not let them keep fighting. What happens to them next follows from who beat them.',
    overwhelmed: 'The player is overwhelmed and forced to flee, or taken, as the opposition would have it. The fight is over and the player has lost; do not let them keep fighting.',
    stalemate: 'Neither side can finish it. The fight breaks off and the opposition withdraws or is driven off.',
});

function resultOf(endReason) {
    if (endReason === 'victory') return 'victory';
    if (endReason === 'escaped') return 'escape';
    if (endReason === 'stalemate') return 'stalemate';
    return endReason ? 'defeat' : null;
}

/* ------------------------------------------------------------------ */
/* Resolve                                                              */
/* ------------------------------------------------------------------ */

function blockedResult(preview) {
    return {
        blocked: preview.blocked,
        preview,
        record: null,
        events: [],
        flagsPatch: {},
        combatPatch: null,
        directive: '',
        fight: { active: false, started: false, ended: false, endReason: null, result: null, opening: null, start: null },
    };
}

function encounterFlagsPatch(state, { key, kind, record, avoidedKey = null, noticed = null }) {
    if (!key) {
        return null;
    }
    const flags = isObject(state?.flags?.encounter) ? state.flags.encounter : {};
    const checks = isObject(flags.checks) ? flags.checks : {};
    const forKey = isObject(checks[key]) ? checks[key] : {};
    const next = { ...flags };
    if (avoidedKey) next.avoidedKey = avoidedKey;
    if (noticed) next.noticed = noticed;
    next.checks = ['talk', 'avoid', 'engage'].includes(kind)
        ? { ...checks, [key]: { ...forKey, [kind]: record } }
        : checks;
    return next;
}

function nextEdgeId(side, round, taken) {
    let n = 1;
    const prefix = `${side === 'player' ? 'p' : 'o'}${round}`;
    while (taken.has(`${prefix}-${n}`)) n += 1;
    return `${prefix}-${n}`;
}

/**
 * Resolve one check: roll, outcome, cost, fight transition and the directive.
 *
 * When the preview is `blocked` nothing rolls: the result has `blocked` set,
 * `record: null`, no events and an empty directive; the caller shows the
 * reason and lets the player rethink.
 *
 * @returns {{
 *   blocked: string | null,
 *   preview: object,
 *   record: object,           // goes on the action line as `extra.neoterra.check`
 *   events: object[],         // reducer events (apply before the combat patch)
 *   flagsPatch: object,       // top-level `flags` keys to replace (encounter, inventory)
 *   combatPatch: object | null,   // new `scene.combat` fields (in a fight)
 *   directive: string,        // words only
 *   fight: {
 *     active: boolean, started: boolean, ended: boolean,
 *     endReason: 'victory'|'escaped'|'knocked-out'|'overwhelmed'|'stalemate'|null,
 *     result: 'victory'|'escape'|'defeat'|'stalemate'|null,
 *     opening: { side: 'player'|'opponents', text: string } | null,
 *     start: object | null,   // what to hand `combat.start` when an engage opens the fight
 *   },
 * }}
 */
export function resolveCheck({
    state,
    encounter = null,
    attempt = null,
    adjudication = null,
    push = false,
    settings = {},
    random = Math.random,
    methods = null,
    season = null,
} = {}) {
    const fight = readFight(state);
    const adj = adjudication ?? fallbackAdjudication(attempt ?? NO_ATTEMPT, { inFight: fight.active });
    const preview = previewCheck({ state, encounter, adjudication: adj, push });
    if (preview.blocked) {
        return blockedResult(preview);
    }

    const kind = effectiveKind(adj, fight);
    const role = playerRole(state);
    const scene = fight.active ? (encounterFromFight(fight) ?? encounter) : encounter;
    const ids = hostileIds(state, scene, fight);
    const names = ids.map((id) => nameOf(state, id));
    const who = names.length > 0
        ? names.join(' and ')
        : (asArray(scene?.threatNames).join(' and ') || 'the opposition');
    const key = fight.active ? null : encounterKey(scene);
    const attemptText = clip(attempt?.text ?? '', 400);
    const approach = attempt?.approach ?? null;

    const roll = clamp(Math.floor(random() * 100) + 1, 1, 100);
    const outcome = outcomeFor(preview.chance, roll);
    const strainResource = STRAIN_RESOURCE[adj.strain] ?? 'stamina';

    // --- resources: push cost, then the drain ------------------------------
    const resources = {
        stamina: resourceValue(role, 'stamina'),
        willpower: resourceValue(role, 'willpower'),
    };
    const touched = new Set();
    const spend = (resource, amount) => {
        resources[resource] = clamp(resources[resource] - amount, 0, resourceMax(role, resource));
        touched.add(resource);
    };
    let pushRecord = null;
    if (preview.pushed) {
        pushRecord = { ...preview.push };
        if (preview.push.resource === 'corruption') {
            // Corruption (or Ascension in villain seasons) through the reducer,
            // so progress rolls into stages.
            touched.add('corruption');
        } else {
            spend(preview.push.resource, PUSH_COST);
        }
    }
    if (outcome !== 'success') {
        spend(strainResource, DRAIN[outcome]);
    }
    const events = [];
    for (const resource of ['stamina', 'willpower']) {
        if (touched.has(resource)) {
            events.push({ type: 'SET_PLAYER_STAT', path: `${resource}.current`, value: resources[resource] });
        }
    }
    if (touched.has('corruption')) {
        events.push(...pushCorruptionEvents(state, { amount: PUSH_CORRUPTION, season }));
    }

    // --- the one extra consequence (cost, or a failure outside a fight) ----
    let cost = null;
    let gearItem = null;
    const fightInjuries = fight.active ? fight.injuries.map((injury) => ({ ...injury })) : [];
    const wantsConsequence = outcome === 'cost' || (outcome === 'failure' && !fight.active);
    if (wantsConsequence) {
        const picked = pickConsequence({ state, kind, adjudication: adj, fight, ids, random });
        const effect = consequenceEffect(picked, { state, kind, adjudication: adj, fight, ids, settings });
        cost = { kind: effect.kind, text: effect.text };
        events.push(...effect.events);
        if (effect.injury) fightInjuries.push(effect.injury);
        gearItem = effect.damagedItem ?? null;
    }

    const flagsPatch = {};
    if (gearItem) {
        flagsPatch.inventory = readInventory(state).map((item) => (
            item.name === gearItem ? { ...item, status: 'damaged' } : item));
    }

    // --- scene (no fight yet) ----------------------------------------------
    let avoidedKey = null;
    let noticed = null;
    const fightWords = [];
    const edgesRecord = { used: [], gained: [] };
    let opening = null;
    let startFight = null;
    let combatPatch = null;
    let endReason = null;

    if (!fight.active) {
        if (kind === 'talk') {
            events.push(...(outcome === 'failure' ? standingShift(state, ids, 0, 10) : standingShift(state, ids, 5, -10)));
            if (outcome !== 'failure' && key) avoidedKey = key;
        } else if (kind === 'avoid') {
            if (outcome !== 'failure') {
                if (key) avoidedKey = key;
            } else if (ids.length > 0 && key) {
                noticed = { key, actorId: ids[0], actorName: names[0] };
            }
        } else if (kind === 'engage' && ids.length > 0) {
            const side = outcome === 'failure' ? 'opponents' : 'player';
            opening = {
                side,
                text: side === 'player' ? 'the initiative' : (clip(adj.stakes.failure, 80) || 'the initiative'),
            };
            const actorId = actorIdOf(state);
            startFight = {
                participants: [actorId, ...ids],
                sides: { [actorId]: 'a', ...Object.fromEntries(ids.map((id) => [id, 'b'])) },
                locationId: encounter?.locationId ?? state?.scene?.locationId ?? null,
                kind: 'skirmish',
                openingEdge: opening,
            };
            edgesRecord.gained.push({ side, id: null, text: opening.text });
            fightWords.push(side === 'player'
                ? `The player holds the initiative: ${sentence(opening.text)}`
                : `They now have the upper hand: ${sentence(opening.text)}`);
            // Spent before the first exchange: the fight opens and is lost.
            if (resources.stamina <= 0) {
                endReason = 'knocked-out';
            } else if (resources.willpower <= 0) {
                endReason = 'overwhelmed';
            }
        }
    } else {
        // --- fight transition ----------------------------------------------
        const round = fight.round + 1;
        const edges = { player: fight.edges.player.slice(), opponents: fight.edges.opponents.slice() };
        const taken = new Set([...edges.player, ...edges.opponents].map((edge) => edge.id));
        const used = usableEdgesUsed(adj, fight);
        for (const id of used) {
            const edge = edges.player.find((entry) => entry.id === id);
            edgesRecord.used.push({ id, text: edge?.text ?? '' });
        }
        edges.player = edges.player.filter((edge) => !used.includes(edge.id));
        let failStreak = fight.failStreak;
        const hadOpponentEdge = edges.opponents.length > 0;

        let won = false;
        let escaped = false;
        if (outcome === 'failure') {
            failStreak += 1;
            if (hadOpponentEdge) {
                const spent = edges.opponents.shift();
                const text = seriousInjuryText(adj.strain, fightInjuries.filter((injury) => injury.serious).length);
                fightInjuries.push({ text, serious: true });
                fightWords.push(`The player is seriously hurt: ${text.toLowerCase()}. The opposition's advantage (${spent.text}) is spent doing it.`);
                cost = { kind: 'injury', text: `you are seriously hurt: ${text.toLowerCase()}` };
            } else {
                const text = clip(adj.stakes.failure, 80) || 'the upper hand';
                const id = nextEdgeId('opponents', round, taken);
                edges.opponents.push({ id, text });
                edgesRecord.gained.push({ side: 'opponents', id, text });
                fightWords.push(`They now have the upper hand: ${sentence(text)}`);
            }
        } else {
            failStreak = 0;
            if (kind === 'setup') {
                // Mirror the failure side: the stated success is the edge when the
                // Adjudicator named none.
                const text = adj.edgeGained || clip(adj.stakes.success, 80) || 'a moment of advantage';
                const id = nextEdgeId('player', round, taken);
                edges.player.push({ id, text });
                edgesRecord.gained.push({ side: 'player', id, text });
                fightWords.push(`The player now has an advantage: ${sentence(text)}`);
            } else if (kind === 'finisher') {
                won = true;
            } else if (kind === 'escape') {
                escaped = true;
            }
        }
        edges.player = edges.player.slice(-EDGE_CAP);
        edges.opponents = edges.opponents.slice(-EDGE_CAP);

        const serious = fightInjuries.filter((injury) => injury.serious).length;
        if (won) {
            endReason = 'victory';
        } else if (escaped) {
            endReason = 'escaped';
        } else if (resources.stamina <= 0 || serious >= DEFEAT_SERIOUS_INJURIES) {
            endReason = 'knocked-out';
        } else if (failStreak >= DEFEAT_FAIL_STREAK || resources.willpower <= 0) {
            endReason = 'overwhelmed';
        } else if (round >= fight.maxRounds) {
            endReason = 'stalemate';
        }

        const log = [...fight.log, {
            round,
            attempt: clip(attemptText || kind, 120),
            odds: preview.label,
            roll,
            outcome,
            kind,
        }].slice(-FIGHT_LOG_CAP);
        combatPatch = { round, edges, failStreak, injuries: fightInjuries, log };
    }

    // --- losing to a converter's side leaves its mark (phase 5, M7) -------------
    let defeatMark = null;
    if (resultOf(endReason) === 'defeat') {
        const plan = defeatCorruptionPlan({
            state,
            opponentIds: ids,
            methods: Array.isArray(methods) ? methods : methodsInPlay(state),
        });
        if (plan) {
            events.push(...plan.events);
            defeatMark = plan.words;
        }
    }

    // --- the record --------------------------------------------------------
    const record = {
        text: attemptText || (approach ?? kind),
        kind,
        approach: ['talk', 'avoid', 'engage'].includes(kind) ? kind : approach,
        key,
        label: preview.label,
        baseLabel: preview.baseLabel,
        chance: preview.chance,
        roll,
        outcome,
        cost,
        push: pushRecord,
        edges: edgesRecord,
        fight: fight.active
            ? { round: combatPatch.round, endReason }
            : (startFight && endReason ? { round: 0, endReason } : null),
        powers: adj.powersUsed.slice(),
        item: adj.itemUsed,
        weakness: preview.factors.some((factor) => factor.name === 'a known weakness') ? adj.weaknessId : null,
    };

    const encounterFlags = encounterFlagsPatch(state, { key, kind, record, avoidedKey, noticed });
    if (encounterFlags) {
        flagsPatch.encounter = encounterFlags;
    }

    // --- the directive: words, never numbers --------------------------------
    const stakesText = clip(outcome === 'failure' ? adj.stakes.failure : adj.stakes.success, 160);
    const generic = (OUTCOME_TEXT[kind] ?? OUTCOME_TEXT.other)[outcome];
    const goalLine = approach && GOALS[approach] && (!attemptText || attemptText === approach)
        ? `The player tries to ${GOALS[approach](who)}.`
        : `The player's attempt: ${sentence(attemptText || kind)}`;
    const lines = [
        goalLine,
        `Outcome: ${OUTCOME_NAME[outcome]}.`,
        stakesText
            ? `What it meant: ${sentence(stakesText)}${outcome === 'cost' ? ' It does not come cleanly.' : ''}`
            : generic,
        cost ? `The cost: ${cost.text}.` : '',
        outcome !== 'success'
            ? (adj.strain === 'mind' ? 'The strain rattles them.' : 'The effort wears them down.')
            : '',
        pushRecord ? 'They pushed past their usual limits to do it.' : '',
        ...fightWords,
        endReason ? ENDING_TEXT[endReason] : '',
        defeatMark ?? '',
        'Narrate exactly this outcome. Do not soften, reverse, or re-roll it, and never mention dice, odds or numbers.',
    ].filter(Boolean);
    const directive = lines.join(' ');

    const label = cap(kind);
    events.push({
        type: 'ADD_EVENT',
        summary: clip(`${label} (${preview.label}): ${OUTCOME_NAME[outcome]}${cost ? ` — ${cost.text}` : ''}${endReason ? ` — ${endReason.replace('-', ' ')}` : ''}.`, 240),
        ...(state?.scene?.locationId ? { locationId: state.scene.locationId } : {}),
        tags: ['encounter', 'check'],
    });

    return {
        blocked: null,
        preview,
        record,
        events,
        flagsPatch,
        combatPatch,
        directive,
        fight: {
            active: fight.active,
            started: startFight !== null,
            ended: endReason !== null,
            endReason,
            result: resultOf(endReason),
            opening,
            start: startFight,
        },
    };
}

/* ------------------------------------------------------------------ */
/* Records on the encounter flags                                       */
/* ------------------------------------------------------------------ */

/** Earlier check on this encounter with this approach (talk, avoid, engage), if any. */
export function previousCheck(state, encounter, approach) {
    const key = encounterKey(encounter);
    const record = key ? state?.flags?.encounter?.checks?.[key]?.[approach] : null;
    return isObject(record) ? record : null;
}
