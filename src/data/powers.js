/**
 * Typed powers: the shape gameplay (phase 4) builds on, and the list the
 * prompt shows for the player.
 *
 *   { name, description, type, cost }
 *
 * The build derives them from each card's ability summary. A hand-written
 * override in `data/characters/powers.json` replaces the derived list for a
 * character: that file is where the canon for the playable cast lives.
 *
 * The same file can carry hand-written skills (`{ powers, skills }` per
 * character); skills that repeat a power name are dropped.
 *
 * Browser-safe: no IO.
 */

import { normalizeWeakness } from '../core/attempt-contract.js';
import { MAX_SKILL_CHARS, MAX_SKILL_ITEMS } from './card-facets.js';

export const POWER_TYPES = Object.freeze([
    'attack',
    'defense',
    'movement',
    'control',
    'transformation',
    'sense',
    'utility',
]);

export const POWER_COSTS = Object.freeze(['none', 'stamina', 'willpower', 'corruption']);

export const MAX_POWERS = 6;
export const MAX_WEAKNESSES = 3;
const MAX_NAME = 48;
const MAX_DESCRIPTION = 200;

/** Ordered: the first matching rule wins. */
const TYPE_RULES = Object.freeze([
    ['transformation', /\b(?:transform|form\b|shape-?shift|turns? into|becomes? (?:a|an|her|his)|metamorph)/i],
    ['control', /\b(?:control|obey|brainwash|knight|possess|puppet|mind|hypno|charm|command|enslave|overwrite|dominat|bend reality)/i],
    ['movement', /\b(?:fly|flight|teleport|speed|dash|leap|phase|portal|travel)/i],
    ['defense', /\b(?:shield|armou?r|barrier|regenerat|heal|invulnerab|resist|durab|immun|absorb)/i],
    ['sense', /\b(?:sense|see|vision|detect|perceiv|track|scan|clairvoy|precog|read minds|telepath)/i],
    ['attack', /\b(?:blast|fire|shoot|strike|punch|slash|katana|blade|sword|gun|attack|bind|destroy|explo|burn|lightning|weapon)/i],
]);

const COST_BY_TYPE = Object.freeze({
    attack: 'stamina',
    defense: 'stamina',
    movement: 'stamina',
    control: 'willpower',
    transformation: 'willpower',
    sense: 'none',
    utility: 'none',
});

function text(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function cap(value, max) {
    const clean = text(value);
    if (clean.length <= max) {
        return clean;
    }
    const cut = clean.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, '')}…`;
}

export function classifyPower(description) {
    const value = text(description);
    for (const [type, pattern] of TYPE_RULES) {
        if (pattern.test(value)) {
            return type;
        }
    }
    return 'utility';
}

/** Derive powers from a profile's `abilitySummary` ([{ lead, detail }]). */
export function derivePowers(profile) {
    const summary = Array.isArray(profile?.abilitySummary) ? profile.abilitySummary : [];
    const powers = [];
    for (const item of summary) {
        const name = cap(item?.lead, MAX_NAME);
        if (name.length < 3) {
            continue;
        }
        const detail = text(item?.detail);
        const description = cap(detail ? `${name} ${detail}` : name, MAX_DESCRIPTION);
        const type = classifyPower(description);
        powers.push({ name, description, type, cost: COST_BY_TYPE[type] });
        if (powers.length >= MAX_POWERS) {
            break;
        }
    }
    return powers;
}

/**
 * Validate one hand-written power. Returns a normalized power or a list of
 * problems (the build reports them; it never guesses).
 */
export function normalizePower(raw) {
    const problems = [];
    const name = text(raw?.name);
    const description = text(raw?.description);
    const type = text(raw?.type);
    const cost = text(raw?.cost) || 'none';
    if (name.length === 0) problems.push('name is required');
    if (description.length === 0) problems.push('description is required');
    if (!POWER_TYPES.includes(type)) problems.push(`type must be one of ${POWER_TYPES.join(', ')}`);
    if (!POWER_COSTS.includes(cost)) problems.push(`cost must be one of ${POWER_COSTS.join(', ')}`);
    if (problems.length > 0) {
        return { ok: false, problems };
    }
    return { ok: true, power: { name: cap(name, MAX_NAME), description: cap(description, MAX_DESCRIPTION), type, cost } };
}

/**
 * The powers a profile ships with: the override when one exists (and is
 * valid), else the derived list. Returns `{ powers, source, errors }`.
 */
export function resolvePowers(profile, override = undefined) {
    if (Array.isArray(override)) {
        const powers = [];
        const errors = [];
        override.forEach((raw, index) => {
            const result = normalizePower(raw);
            if (result.ok) {
                powers.push(result.power);
            } else {
                errors.push(`power ${index + 1}: ${result.problems.join('; ')}`);
            }
        });
        return { powers: powers.slice(0, MAX_POWERS), source: 'override', errors };
    }
    return { powers: derivePowers(profile), source: 'derived', errors: [] };
}

/**
 * Normalize one `powers.json` entry. Two shapes are accepted: a bare array of
 * powers (the original form), or `{ powers?, skills? }`. A missing `powers`
 * keeps the derived list; a missing `skills` keeps the derived skills, while
 * `skills: []` means the character has none. `weaknesses` (hidden canon, see the
 * attempt contract) is validated by `resolveWeaknesses`. Returns `{ powers, skills, weaknesses, errors }`
 * with `undefined` for whatever the entry does not override.
 */
export function normalizeOverrideEntry(raw) {
    if (raw === undefined || raw === null) {
        return { powers: undefined, skills: undefined, weaknesses: undefined, errors: [] };
    }
    if (Array.isArray(raw)) {
        return { powers: raw, skills: undefined, weaknesses: undefined, errors: [] };
    }
    if (typeof raw !== 'object') {
        return { powers: undefined, skills: undefined, weaknesses: undefined, errors: ['entry must be an array of powers or { powers, skills, weaknesses }'] };
    }
    const errors = [];
    let powers;
    let skills;
    let weaknesses;
    if (raw.powers !== undefined) {
        if (Array.isArray(raw.powers)) {
            powers = raw.powers;
        } else {
            errors.push('powers must be an array');
        }
    }
    if (raw.skills !== undefined) {
        if (Array.isArray(raw.skills)) {
            skills = [];
            raw.skills.forEach((item, index) => {
                const skill = cap(item, MAX_SKILL_CHARS);
                if (typeof item !== 'string' || skill.length === 0) {
                    errors.push(`skill ${index + 1}: must be a non-empty string`);
                } else if (!skills.some((kept) => kept.toLowerCase() === skill.toLowerCase())) {
                    skills.push(skill);
                }
            });
            if (skills.length > MAX_SKILL_ITEMS) {
                errors.push(`at most ${MAX_SKILL_ITEMS} skills (got ${skills.length})`);
                skills = skills.slice(0, MAX_SKILL_ITEMS);
            }
        } else {
            errors.push('skills must be an array');
        }
    }
    if (raw.weaknesses !== undefined) {
        if (Array.isArray(raw.weaknesses)) {
            weaknesses = raw.weaknesses;
        } else {
            errors.push('weaknesses must be an array');
        }
    }
    for (const key of Object.keys(raw)) {
        if (key !== 'powers' && key !== 'skills' && key !== 'weaknesses') {
            errors.push(`unknown field "${key}"`);
        }
    }
    return { powers, skills, weaknesses, errors };
}

/**
 * Validate a hand-written weakness list with the contract's `normalizeWeakness`.
 * Invalid entries, duplicate ids and anything past MAX_WEAKNESSES are dropped
 * and reported. Returns `{ weaknesses, errors }`.
 */
export function resolveWeaknesses(override) {
    const weaknesses = [];
    const errors = [];
    if (!Array.isArray(override)) {
        return { weaknesses, errors };
    }
    override.forEach((raw, index) => {
        const weakness = normalizeWeakness(raw);
        if (!weakness) {
            errors.push(`weakness ${index + 1}: needs a kebab-case id and a name`);
        } else if (!weakness.description || !weakness.hint) {
            errors.push(`weakness ${index + 1} (${weakness.id}): description and hint are required`);
        } else if (weaknesses.some((kept) => kept.id === weakness.id)) {
            errors.push(`weakness ${index + 1}: duplicate id "${weakness.id}"`);
        } else if (weaknesses.length >= MAX_WEAKNESSES) {
            errors.push(`weakness ${index + 1} (${weakness.id}): at most ${MAX_WEAKNESSES} weaknesses`);
        } else {
            weaknesses.push(weakness);
        }
    });
    return { weaknesses, errors };
}

function skillStem(word) {
    return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

/** Lowercased, punctuation-free, lightly de-pluralized words, for comparing names. */
export function nameKey(value) {
    return text(value)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(' ')
        .filter(Boolean)
        .map(skillStem)
        .join(' ');
}

function containsWords(haystack, needle) {
    return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * Drop every skill whose name equals, is contained in, or contains a power
 * name of the same profile (whole words, ignoring case, punctuation and a
 * trailing plural "s"). The Skills list is for what powers do not already say.
 */
export function dropPowerDuplicateSkills(skills, powers) {
    const powerKeys = (Array.isArray(powers) ? powers : [])
        .map((power) => nameKey(power?.name))
        .filter(Boolean);
    return (Array.isArray(skills) ? skills : []).filter((skill) => {
        const key = nameKey(skill);
        if (!key) {
            return false;
        }
        return !powerKeys.some((powerKey) => containsWords(powerKey, key) || containsWords(key, powerKey));
    });
}

/**
 * The skills a profile ships with: the hand-written list when the override
 * has one, else the derived list; either way minus the ones its powers
 * already name.
 */
export function resolveSkills(derivedSkills, powers, overrideSkills = undefined) {
    const source = Array.isArray(overrideSkills) ? overrideSkills : derivedSkills;
    return dropPowerDuplicateSkills(source, powers);
}

/** One prompt line per power: `Name (type, cost) — description`. */
export function powerLines(powers, { max = MAX_POWERS } = {}) {
    return (Array.isArray(powers) ? powers : []).slice(0, max).map((power) => {
        const tag = power.cost && power.cost !== 'none' ? `${power.type}, ${power.cost}` : power.type;
        const rest = text(power.description);
        const tail = rest && rest.toLowerCase() !== text(power.name).toLowerCase()
            ? ` — ${rest.toLowerCase().startsWith(text(power.name).toLowerCase())
                ? rest.slice(text(power.name).length).trim()
                : rest}`
            : '';
        return `${power.name} (${tag})${tail}`;
    });
}
