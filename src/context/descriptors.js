/**
 * Fiction-level words for world numbers, used in the narrator's prompt only.
 *
 * The narrator should write "Clarity's grip on downtown is near total", not
 * "influence 85". Agents keep the raw numbers; they build their own prompts.
 * Each function takes the raw value and returns a word or a short phrase.
 */

import { DEFEAT_FAIL_STREAK, playerRole } from '../core/attempt-contract.js';
import { corruptionStageWord, relationshipStages, STAGE_BANDS } from '../core/phase5-contract.js';

function num(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function band(value, steps, fallback = '') {
    const number = num(value);
    if (number === null) {
        return fallback;
    }
    for (const [min, word] of steps) {
        if (number >= min) {
            return word;
        }
    }
    return steps[steps.length - 1][1];
}

/** Faction influence, 0–100. */
export function describeInfluence(value) {
    return band(value, [
        [85, 'dominant'],
        [65, 'strong'],
        [45, 'established'],
        [25, 'weakened'],
        [0, 'marginal'],
    ]);
}

/** Threat progress toward its next stage, 0–100 %. */
export function describeProgress(value) {
    return band(value, [
        [90, 'about to break'],
        [65, 'gathering fast'],
        [35, 'growing'],
        [10, 'stirring'],
        [0, 'quiet'],
    ]);
}

/** Where a staged threat stands: stage index (0-based) of `count`. */
export function describeStagePhase(index, count) {
    const i = num(index);
    const n = num(count);
    if (i === null || n === null || n <= 0) {
        return '';
    }
    if (i >= n - 1) {
        return 'final phase';
    }
    const ratio = (i + 1) / n;
    if (ratio <= 0.34) {
        return 'early phase';
    }
    if (ratio <= 0.67) {
        return 'middle phase';
    }
    return 'late phase';
}

/** A current/max resource as a condition word. */
export function describeResource(resource, kind = 'stamina') {
    const current = num(resource?.current);
    const max = num(resource?.max);
    if (current === null || max === null || max <= 0) {
        return '';
    }
    const ratio = current / max;
    const words = kind === 'willpower'
        ? ['steady', 'shaken', 'frayed', 'breaking']
        : ['fresh', 'winded', 'worn down', 'spent'];
    if (ratio >= 0.75) return words[0];
    if (ratio >= 0.5) return words[1];
    if (ratio >= 0.25) return words[2];
    return words[3];
}

/**
 * Corruption stage (0..3). Stage 0 is untouched; stages 1-3 use the source
 * method's three words, else the generic ones (touched, spreading, deep).
 */
export function describeCorruption(stage, method = null) {
    const number = num(stage);
    if (number === null) {
        return '';
    }
    return corruptionStageWord(Math.trunc(number), method);
}

/** Relationship affinity (trust and loyalty), −100–100. Bands come from the phase 5 contract. */
export function describeAffinity(value) {
    return band(value, STAGE_BANDS.affinity);
}

/** Relationship tension (friction), −100–100: calm / strained / volatile. */
export function describeTension(value) {
    return band(value, STAGE_BANDS.tension);
}

/** Relationship affection (warmth and attraction), 0–100: indifferent / fond / close / smitten. */
export function describeAffection(value) {
    return band(value, STAGE_BANDS.affection);
}

/**
 * The three stage words of one relationship record, with the stages last seen
 * (`flags.relationshipStages[pairKey]`) as hysteresis. Words only.
 *
 *   { affinity: 'loyal', tension: 'calm', affection: 'fond' }
 */
export function describeRelationshipStages(record, previous = null) {
    return relationshipStages(record ?? {}, previous ?? {});
}

/** "trust loyal, friction calm, warmth fond": one labeled line for the narrator's context or the UI. */
export function relationshipStageLine(record, previous = null) {
    const stages = describeRelationshipStages(record, previous);
    return `trust ${stages.affinity}, friction ${stages.tension}, warmth ${stages.affection}`;
}

/**
 * A resource as a plain condition: `fresh` (half or more left), `strained`
 * (down to a fifth) or `spent`. The cutoffs the Adjudicator and the action
 * check share, so the player, the narrator and the odds agree on "spent".
 */
export function conditionLevel(resource) {
    const current = num(resource?.current);
    const max = num(resource?.max);
    if (current === null || max === null || max <= 0) {
        return 'fresh';
    }
    const ratio = current / max;
    if (ratio >= 0.5) return 'fresh';
    if (ratio >= 0.2) return 'strained';
    return 'spent';
}

const SERIOUS_SUFFIX = ' (serious)';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function plain(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim().replace(/[.!?…]+$/, '');
}

function lowerFirst(text) {
    return text ? `${text[0].toLowerCase()}${text.slice(1)}` : text;
}

/** How each line is voiced: to the player (HUD) or about "the player" (narrator). */
const FIGHT_VOICE = Object.freeze({
    you: {
        upper: 'You have the upper hand',
        theirUpper: 'They have the upper hand',
        even: 'Neither side has the upper hand yet',
        hurt: (list) => `You are hurt${list}`,
        badly: (list) => `You are badly hurt${list}`,
        body: (word) => `You are ${word}`,
        will: (word) => `Your will is ${word}`,
        finish: 'One more slip could finish you',
        pressed: 'You are losing ground',
    },
    player: {
        upper: 'The player has the upper hand',
        theirUpper: 'The opposition has the upper hand',
        even: 'Neither side has the upper hand yet',
        hurt: (list) => `The player is hurt${list}`,
        badly: (list) => `The player is badly hurt${list}`,
        body: (word) => `The player is ${word}`,
        will: (word) => `The player's will is ${word}`,
        finish: 'One more slip could finish the player',
        pressed: 'The player is losing ground',
    },
});

function edgeTexts(list) {
    return (Array.isArray(list) ? list : [])
        .map((edge) => plain(edge?.text))
        .filter(Boolean);
}

/**
 * The active fight in words, never numbers: who holds the upper hand (the
 * edges, both sides), how hurt and worn the player is, and whether one more
 * failure could end it. Shared by the HUD (`perspective: 'you'`) and the
 * narrator's context (`perspective: 'player'`).
 *
 * @returns {{
 *   active: boolean,
 *   edges: { player: string[], opponents: string[] },
 *   injuries: Array<{ text: string, serious: boolean }>,
 *   hurt: 'none'|'hurt'|'badly',
 *   danger: 'none'|'pressed'|'critical',
 *   lines: string[],
 *   text: string,
 * }}
 */
export function describeFight(state, { perspective = 'you' } = {}) {
    const combat = state?.scene?.combat;
    if (!isObject(combat)) {
        return {
            active: false,
            edges: { player: [], opponents: [] },
            injuries: [],
            hurt: 'none',
            danger: 'none',
            lines: [],
            text: '',
        };
    }
    const voice = FIGHT_VOICE[perspective] ?? FIGHT_VOICE.you;
    const role = playerRole(state);
    const edges = {
        player: edgeTexts(combat.edges?.player),
        opponents: edgeTexts(combat.edges?.opponents),
    };
    const failStreak = Number.isInteger(combat.failStreak) && combat.failStreak > 0 ? combat.failStreak : 0;
    const taken = (Array.isArray(combat.injuries) ? combat.injuries : [])
        .filter((injury) => isObject(injury) && typeof injury.text === 'string' && injury.text.trim())
        .map((injury) => ({ text: plain(injury.text), serious: injury.serious === true }));
    const carried = (Array.isArray(role?.injuries) ? role.injuries : [])
        .filter((entry) => typeof entry === 'string' && entry.endsWith(SERIOUS_SUFFIX))
        .map((entry) => ({ text: plain(entry.slice(0, -SERIOUS_SUFFIX.length)), serious: true }));
    const serious = taken.filter((injury) => injury.serious).length + carried.length;
    const hurt = serious > 0 ? 'badly' : (taken.length > 0 ? 'hurt' : 'none');

    // One more failure ends it: a third failure in a row, or a serious injury
    // while the opposition already holds the upper hand.
    const critical = failStreak >= DEFEAT_FAIL_STREAK - 1
        || (serious > 0 && edges.opponents.length > 0);
    const danger = critical
        ? 'critical'
        : (failStreak > 0 || edges.opponents.length > 0 ? 'pressed' : 'none');

    const lines = [];
    if (edges.player.length > 0) {
        lines.push(`${voice.upper}: ${edges.player.map(lowerFirst).join('; ')}.`);
    }
    if (edges.opponents.length > 0) {
        lines.push(`${voice.theirUpper}: ${edges.opponents.map(lowerFirst).join('; ')}.`);
    }
    if (edges.player.length === 0 && edges.opponents.length === 0) {
        lines.push(`${voice.even}.`);
    }
    if (hurt !== 'none') {
        const names = [...new Set([...carried, ...taken].map((injury) => lowerFirst(injury.text)).filter(Boolean))];
        const list = names.length > 0 ? `: ${names.join('; ')}` : '';
        lines.push(`${hurt === 'badly' ? voice.badly(list) : voice.hurt(list)}.`);
    }
    const bodyWord = describeResource(role?.stamina, 'stamina');
    if (bodyWord && bodyWord !== 'fresh') {
        lines.push(`${voice.body(bodyWord)}.`);
    }
    const willWord = describeResource(role?.willpower, 'willpower');
    if (willWord && willWord !== 'steady') {
        lines.push(`${voice.will(willWord)}.`);
    }
    if (danger === 'critical') {
        lines.push(`${voice.finish}.`);
    } else if (danger === 'pressed') {
        lines.push(`${voice.pressed}.`);
    }
    return { active: true, edges, injuries: taken, hurt, danger, lines, text: lines.join(' ') };
}
