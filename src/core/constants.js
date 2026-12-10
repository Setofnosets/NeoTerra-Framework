/**
 * Shared, dependency-free constants for the Neo Terra Framework.
 *
 * Everything here is safe to import from Node tests: no DOM, no SillyTavern
 * globals, no side effects.
 */

export const EXTENSION_ID = 'neoterra';
export const EXTENSION_NAME = 'Neo Terra Framework';
export const EXTENSION_VERSION = '1.3.0';

/** Depth of the injected context message, measured from the end of the prompt. */
export const DEFAULT_CONTEXT_DEPTH = 4;

/** Key used inside SillyTavern's `extensionSettings` object. */
export const SETTINGS_KEY = EXTENSION_ID;

/** Current settings schema version. Bump when a migration is added. */
export const SCHEMA_VERSION = 1;

export const CONTENT_GATE_LEVELS = Object.freeze(['full', 'reduced', 'mature-only', 'strict']);
export const TIME_SLOTS = Object.freeze(['dawn', 'morning', 'afternoon', 'evening', 'night']);
export const CAST_MODES = Object.freeze(['director', 'group', 'solo']);
export const BEAT_DEADLINE_PRESSURE = Object.freeze(['off', 'generous', 'standard', 'harsh']);

export const CYOA_THEMES = Object.freeze([
    'auto',
    'heroic',
    'villainous',
    'romantic',
    'noir',
    'comedic',
    'tactical',
    'lewd',
]);

export const AGENT_IDS = Object.freeze([
    'architect',
    'storyline',
    'stateTracker',
    'castDirector',
    'lore',
    'auditor',
    'epilogue',
    'choices',
    'badEnd',
    'newspaper',
    'formArchitect',
    'characterCreator',
    'goalInference',
    'sceneDescriber',
    'adjudicator',
    'techniqueWriter',
    'sceneOffer',
    'methodDrafter',
]);

export const UI_IDS = Object.freeze({
    TOP_BUTTON: 'neoterra-top-button',
    ROOT: 'neoterra-root',
    SETTINGS_PANEL: 'neoterra-settings',
    SHELL: 'neoterra-shell',
});

export const SHELL_TABS = Object.freeze([
    { id: 'season', label: 'Story' },
    { id: 'map', label: 'Map' },
    { id: 'characters', label: 'Cast' },
    { id: 'player', label: 'Player' },
    { id: 'journal', label: 'Journal' },
    { id: 'newspaper', label: 'News' },
    { id: 'domain', label: 'Domain' },
]);

/**
 * Older tab ids that now live elsewhere: Relations is a view inside Cast,
 * Settings opens its own window. Kept so slash commands and remembered tabs
 * still land somewhere sensible.
 */
export const SHELL_TAB_ALIASES = Object.freeze({
    relations: 'characters',
    cast: 'characters',
    news: 'newspaper',
    story: 'season',
});

export const LOG_PREFIX = '[Neo Terra]';
