/**
 * SillyTavern generation interceptor.
 *
 * The manifest names `neoTerraGenerateInterceptor`. SillyTavern calls it with a
 * prompt copy of the chat; we render the Neo Terra blocks and splice exactly
 * one narrator/system message into that copy. The message is tagged so a second
 * run (or another entry point) removes the old one first instead of stacking a
 * duplicate. This module never calls `setExtensionPrompt`.
 */

import { DEFAULT_CONTEXT_DEPTH } from '../core/constants.js';
import { narratorToneNote } from '../core/phase5-contract.js';
import { createLogger } from '../core/logger.js';
import { getSettings } from '../core/settings.js';
import { loadRegistry } from '../data/registry.js';
import { renderContext } from './renderer.js';
import { waitForWorldIdle } from '../core/turn-barrier.js';
import { collectPendingDirectives } from '../ui/chat-output.js';

export const INTERCEPTOR_GLOBAL_NAME = 'neoTerraGenerateInterceptor';
export const CONTEXT_MESSAGE_NAME = 'Neo Terra';
export const CONTEXT_MARKER = 'neoterra.context';
export { DEFAULT_CONTEXT_DEPTH };

const logger = createLogger('context/interceptor');

function defaultGetContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() ?? null;
    } catch (error) {
        logger.warn('Could not read SillyTavern context', error);
        return null;
    }
}

function defaultGetWorldState(ctx) {
    const metadata = ctx?.chatMetadata?.neoterra;
    return metadata?.worldState ?? metadata?.world_state ?? null;
}

function defaultGetSeason(ctx) {
    const metadata = ctx?.chatMetadata?.neoterra;
    return metadata?.seasonDefinition ?? metadata?.season ?? null;
}

/**
 * The chat slice only contains roster forms. A villain season's knights are
 * alternate forms, so the domain block needs the full registry to name them.
 * The full registry is normally already cached by the codex/tab mount.
 */
async function defaultGetRegistry(ctx) {
    const metadata = ctx?.chatMetadata?.neoterra;
    const slice = metadata?.registry ?? null;
    const season = metadata?.seasonDefinition ?? metadata?.season ?? null;
    const knightFormKind = season?.domain?.knightFormKind ?? null;
    if (knightFormKind && Array.isArray(slice?.entries)) {
        const hasKnight = slice.entries.some((entry) => entry?.formKind === knightFormKind);
        if (!hasKnight) {
            try {
                return await loadRegistry();
            } catch {
                return slice;
            }
        }
    }
    return slice;
}

/**
 * Generation types that SillyTavern runs in the background on behalf of other
 * extensions or slash commands (`generateQuietPrompt`, `/gen`, summaries,
 * image prompt builders, ...). They are not story turns, so Neo Terra context
 * must not leak into them. Neo Terra's own agents call the API directly and
 * never pass through this interceptor.
 */
export const BACKGROUND_GENERATION_TYPES = Object.freeze(['quiet']);

/** True when the interceptor was invoked for a quiet/background generation. */
export function isBackgroundGeneration(type) {
    return typeof type === 'string'
        && BACKGROUND_GENERATION_TYPES.includes(type.trim().toLowerCase());
}

/** True for messages this extension injected into a prompt copy. */
export function isContextMessage(message) {
    return Boolean(
        message
        && message.extra
        && (message.extra.neoterra?.context === true
            || message.extra[CONTEXT_MARKER] === true),
    );
}

/** Remove every Neo Terra context message from a prompt copy. Returns the count. */
export function stripContextPrompt(chat) {
    if (!Array.isArray(chat)) {
        return 0;
    }
    let removed = 0;
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        if (isContextMessage(chat[index])) {
            chat.splice(index, 1);
            removed += 1;
        }
    }
    return removed;
}

/**
 * Insert the rendered context message at the configured depth.
 * Any previous injection is removed first, so the operation is idempotent.
 *
 * @param {Array<object>} chat prompt copy (mutated)
 * @param {string} text rendered blocks
 * @param {{ depth?: number, name?: string, generation?: string|number }} [options]
 * @returns {object|null} the inserted message, or null for empty text
 */
export function injectContextPrompt(chat, text, options = {}) {
    if (!Array.isArray(chat)) {
        throw new TypeError('injectContextPrompt requires a chat array');
    }
    stripContextPrompt(chat);

    if (typeof text !== 'string' || text.trim().length === 0) {
        return null;
    }

    const depthValue = Number(options.depth);
    const depth = Number.isFinite(depthValue)
        ? Math.min(100, Math.max(0, Math.floor(depthValue)))
        : DEFAULT_CONTEXT_DEPTH;
    const index = Math.max(0, chat.length - depth);

    const message = {
        name: options.name ?? CONTEXT_MESSAGE_NAME,
        mes: text,
        is_user: false,
        extra: {
            type: 'narrator',
            neoterra: {
                context: true,
                generation: options.generation ?? null,
                version: 1,
            },
        },
    };
    chat.splice(index, 0, message);
    return message;
}

/**
 * Build the interceptor function. Dependencies are injectable for tests.
 */
export function createGenerationInterceptor(options = {}) {
    const {
        getContext = defaultGetContext,
        getSettings: readSettings = (ctx) => getSettings(ctx),
        getWorldState = defaultGetWorldState,
        getSeason = defaultGetSeason,
        getRegistry = defaultGetRegistry,
        render = renderContext,
        waitForIdle = waitForWorldIdle,
        idleTimeoutMs = 20000,
        log = logger,
    } = options;

    return async function intercept(chat, _contextSize, _abort, type) {
        if (!Array.isArray(chat)) {
            return;
        }
        if (isBackgroundGeneration(type)) {
            // Background prompt from another extension: leave it untouched,
            // apart from removing any stale block a previous pass left behind.
            stripContextPrompt(chat);
            return;
        }
        let settings;
        // The previous turn's trackers (or a travel) may still be writing the
        // world: never narrate from a half-updated state.
        try {
            const settled = await waitForIdle(idleTimeoutMs);
            if (settled === false) {
                log.warn('World update still running; narrating from the current state');
            }
        } catch (error) {
            log.debug?.('Waiting for the world update failed', error);
        }
        try {
            const ctx = getContext();
            settings = readSettings(ctx);
            const state = getWorldState(ctx);
            if (!state) {
                stripContextPrompt(chat);
                return;
            }
            const registry = await getRegistry(ctx);
            const season = getSeason(ctx);
            const result = render(state, {
                settings,
                season,
                registry,
                // The narrator reads world numbers as words.
                descriptive: true,
            });
            const depth = settings?.context?.depth ?? DEFAULT_CONTEXT_DEPTH;
            // Legacy chats still hold templated "Neo Terra" frames; the model
            // copies their headers, so they never reach the prompt.
            stripLegacySceneFrames(chat);
            const contextText = typeof result?.text === 'string' && result.text.trim().length > 0
                ? `${result.text}\n\n${buildNarrationRules({ pov: season?.narrationPov, tone: settings })}`
                : '';
            injectContextPrompt(chat, contextText, {
                depth,
                generation: type,
            });
            injectDirectives(chat, collectPendingDirectives(directiveSource(ctx?.chat, chat, type)), { generation: type });
        } catch (error) {
            // Never abort a generation because context rendering failed.
            log.warn('Context injection failed; generation continues', error);
            stripContextPrompt(chat);
        }
    };
}

/**
 * The messages whose trailing action lines are still pending. On a swipe or
 * regenerate the live chat still ends with the reply being replaced; its
 * action's directives belong to the new swipe too.
 */
export function directiveSource(live, chat, type) {
    const source = Array.isArray(live) ? live : chat;
    if (!Array.isArray(source)) {
        return [];
    }
    if ((type === 'swipe' || type === 'regenerate') && source.length > 0) {
        let end = source.length;
        while (end > 0 && source[end - 1]?.is_user !== true
            && (source[end - 1]?.extra?.neoterra?.context === true || source[end - 1]?.is_system === true)) {
            end -= 1;
        }
        if (end > 0 && source[end - 1]?.is_user !== true) {
            return source.slice(0, end - 1);
        }
    }
    return source;
}

/** Standing output rules: the chat is narration only. */
const POV_RULES = Object.freeze({
    second: 'Narrate the player character in the second person ("you") in every reply; never switch them to the third person.',
    third: 'Narrate the player character in the third person by name in every reply; never switch them to "you".',
});

/**
 * The narrator's standing rules. A season may set `narrationPov: 'third'`;
 * the default keeps the player in the second person.
 */
export function buildNarrationRules({ pov = 'second', tone = null } = {}) {
    return [
        '[NEOTERRA_RULES]',
        'Write in-world narration and dialogue only. Never print headers, labels, status lines, lists,',
        'bracketed action lines, stat values, or summaries such as "Location changed:" or "Present:".',
        'The framework shows game information in its own interface; you turn the facts above into prose.',
        POV_RULES[pov] ?? POV_RULES.second,
        // The content tone setting (phase 5): one short line, only when settings are supplied.
        ...(tone === null || tone === undefined ? [] : [narratorToneNote(tone)]),
    ].join('\n');
}

export const NARRATION_RULES = buildNarrationRules();

/** Remove templated scene frames (pre-1.4 chats) from the prompt copy. */
export function stripLegacySceneFrames(chat) {
    if (!Array.isArray(chat)) {
        return 0;
    }
    let removed = 0;
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        const scene = chat[index]?.extra?.neoterra?.scene;
        if (scene && typeof scene === 'object' && chat[index]?.is_user !== true) {
            chat.splice(index, 1);
            removed += 1;
        }
    }
    return removed;
}

/**
 * Insert the pending action directives right before the reply (depth 0). The
 * block is marked like the context block, so a later pass strips it.
 */
export function injectDirectives(chat, directives, { generation = null } = {}) {
    if (!Array.isArray(chat) || !Array.isArray(directives) || directives.length === 0) {
        return null;
    }
    const text = [
        '[NEOTERRA_DIRECTIVE]',
        'The player just took the action in the last bracketed line. These facts are already true in the world.',
        'Narrate them now, in your own voice, from the player character\'s point of view, and end on a situation',
        'the player can respond to. Do not repeat the bracketed line or these notes verbatim.',
        ...directives.map((entry) => `- ${String(entry).trim().replace(/\n+/g, ' ')}`),
    ].join('\n');
    const message = {
        name: CONTEXT_MESSAGE_NAME,
        mes: text,
        is_user: false,
        extra: {
            type: 'narrator',
            neoterra: { context: true, directive: true, generation, version: 1 },
        },
    };
    chat.push(message);
    return message;
}

/** Singleton referenced by `manifest.json`. */
export const neoTerraGenerateInterceptor = createGenerationInterceptor();
