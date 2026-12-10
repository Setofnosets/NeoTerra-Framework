/**
 * Fiction-level words for world numbers, used in the narrator's prompt only.
 *
 * The narrator should write "Clarity's grip on downtown is near total", not
 * "influence 85". Agents keep the raw numbers; they build their own prompts.
 * Each function takes the raw value and returns a word or a short phrase.
 */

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

/** Corruption stage, a non-negative integer. */
export function describeCorruption(stage) {
    return band(stage, [
        [4, 'consuming'],
        [3, 'deep'],
        [2, 'spreading'],
        [1, 'touched'],
        [0, 'untouched'],
    ]);
}

/** Relationship affinity, −100–100. */
export function describeAffinity(value) {
    return band(value, [
        [60, 'devoted'],
        [25, 'loyal'],
        [-10, 'uncertain'],
        [-50, 'resentful'],
        [-100, 'hostile'],
    ]);
}
