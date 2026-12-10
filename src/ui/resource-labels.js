/**
 * Display labels for the player's two meters and related sheet fields.
 *
 * One source for the Codex, the HUD, the Player tab, and toasts, so they never
 * disagree. Villain-POV seasons use villain-side words (Dominion / Conviction).
 * Internal ids stay `stamina` / `willpower`; the narrator prompt is unaffected.
 */

export const HERO_LABELS = Object.freeze({
    stamina: 'Stamina',
    willpower: 'Willpower',
    status: 'Status',
    allegiance: 'Allegiance',
    corruption: 'Corruption',
    ascension: 'Ascension',
    relationships: 'Relationships',
    skills: 'Skills',
});

export const VILLAIN_LABELS = Object.freeze({
    stamina: 'Dominion',
    willpower: 'Conviction',
    status: 'Standing',
    allegiance: 'Loyalty',
    corruption: 'Corruption',
    ascension: 'Ascension',
    relationships: 'Leverage',
    skills: 'Talents',
});

/** Labels for a world state (or a bare role string: 'villain' or anything else). */
export function resourceLabels(stateOrRole) {
    const role = typeof stateOrRole === 'string' ? stateOrRole : stateOrRole?.playerRole;
    return role === 'villain' ? VILLAIN_LABELS : HERO_LABELS;
}
