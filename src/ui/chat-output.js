/**
 * In-chat scene message writer.
 *
 * Neo Terra's world state lives in `chatMetadata` and reaches the model through
 * `neoTerraGenerateInterceptor`, which renders it into the prompt copy only.
 * The chat is reserved for scene narration: an opening frame, a travel arrival,
 * an encounter, a combat resolution. Those frames are ordinary assistant
 * messages (`is_user` and `is_system` both false) so they stay in SillyTavern's
 * generation history and the model can refer to them.
 *
 * This module owns the message shape, the dedupe rule, and the one write path.
 * It never touches the DOM and never copies `WorldState` into a message.
 */

import { createLogger } from '../core/logger.js';

const logger = createLogger('chat-output');

/** Author shown for every Neo Terra scene frame. */
export const SCENE_MESSAGE_NAME = 'Neo Terra';

/** Scene frame kinds. */
export const SCENE_KINDS = Object.freeze({
    OPENING: 'opening',
    TRAVEL: 'travel',
    ENCOUNTER: 'encounter',
    NOTICE: 'notice',
    COMBAT: 'combat',
    RESOLUTION: 'resolution',
    CUT: 'cut',
    SCENE: 'scene',
});

/** Avatar shown next to a scene frame (bundled with the extension). */
export const SCENE_AVATAR_URL = new URL('../../assets/neoterra-avatar.svg', import.meta.url).href;

const CONTEXT_BLOCK_PATTERN = /\[NEOTERRA_[A-Z_]+\][\s\S]*?(?=\n\[NEOTERRA_[A-Z_]+\]|$)/g;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Scene text must never carry prompt blocks. The interceptor owns context
 * injection, so any block that slips into a frame is stripped defensively.
 */
export function stripContextBlocks(text) {
    return String(text ?? '')
        .replace(CONTEXT_BLOCK_PATTERN, '')
        .replace(/\[NEOTERRA_[A-Z_]+\]/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Join the non-empty parts of a dedupe key (`null`/blank parts are dropped). */
export function buildSceneKey(...parts) {
    const values = parts
        .flat()
        .map((part) => (part === null || part === undefined ? '' : String(part).trim()))
        .filter((part) => part.length > 0);
    return values.join(':');
}

/**
 * Build a SillyTavern message object for a scene frame.
 *
 * @param {{
 *   kind: string,
 *   text: string,
 *   key?: string|null,
 *   extra?: object,
 *   meta?: object|null,
 *   now?: number|Date,
 * }} options
 */
export function buildSceneChatMessage({
    kind,
    text,
    key = null,
    extra = {},
    meta = null,
    avatarUrl = null,
    now = Date.now,
} = {}) {
    const sceneKind = typeof kind === 'string' && kind.length > 0 ? kind : 'scene';
    const date = typeof now === 'function' ? now() : now;
    const timestamp = date instanceof Date ? date : new Date(date);
    const scene = {
        kind: sceneKind,
        key: typeof key === 'string' && key.length > 0 ? key : null,
        ...(isObject(extra) ? extra : {}),
        ...(isObject(meta) ? { meta } : {}),
    };
    return {
        name: SCENE_MESSAGE_NAME,
        is_user: false,
        // ST filters system messages out of the generation history; a scene
        // frame must be visible to the model, so this stays false.
        is_system: false,
        send_date: (Number.isNaN(timestamp.getTime()) ? new Date() : timestamp).toISOString(),
        mes: stripContextBlocks(text),
        force_avatar: typeof avatarUrl === 'string' && avatarUrl.length > 0 ? avatarUrl : SCENE_AVATAR_URL,
        extra: { neoterra: { scene } },
    };
}

/** The `extra.neoterra.scene` record of a chat message, or null. */
export function readSceneExtra(message) {
    const scene = message?.extra?.neoterra?.scene;
    return isObject(scene) ? scene : null;
}

/** The dedupe key of a chat message, or null. */
export function sceneKeyOf(message) {
    const scene = readSceneExtra(message);
    return typeof scene?.key === 'string' && scene.key.length > 0 ? scene.key : null;
}

/** True for a message this extension posted as a scene frame. */
export function isSceneMessage(message) {
    return readSceneExtra(message) !== null;
}

/**
 * Does this chat already contain story turns? The character-card greeting (the
 * single first message) does not count; a user message or a second assistant
 * message does. Auto-kickoff only fires on a fresh chat.
 *
 * Assumption: index 0 is the card greeting. A chat whose greeting was deleted
 * can therefore look fresh; the kickoff is a single editable prompt, so the
 * cost of that false positive is one send, not a state change.
 */
export function hasStoryHistory(messages) {
    if (!Array.isArray(messages)) {
        return false;
    }
    return messages.some((message, index) => {
        if (!message || isSceneMessage(message)) {
            return false;
        }
        if (message.is_user === true) {
            return true;
        }
        // The first assistant message is the card greeting.
        return index > 0;
    });
}

/** Dedupe key for a season opening frame. */
export function buildOpeningSceneKey({ chatId, seasonId, turn } = {}) {
    return buildSceneKey('opening', chatId, seasonId, turn ?? 0);
}

/** Dedupe key for a travel arrival frame: one per chat, route, and turn. */
export function buildTravelSceneKey({ chatId, from, to, turn } = {}) {
    return buildSceneKey('travel', chatId, from, to, turn ?? 0);
}

function firstNonEmpty(...values) {
    for (const value of values) {
        const text = typeof value === 'string' ? value.trim() : '';
        if (text.length > 0) {
            return text;
        }
    }
    return '';
}

/**
 * Travel arrival frame text: the location change header, then the deterministic
 * location intro as its own paragraph. `intro.text` is already prose-only, and
 * any context block is stripped defensively; the frame never copies WorldState.
 */
export function buildTravelFrameText({ fromName, toName, from, to, intro } = {}) {
    // The intro's locationName is the destination, so it must never be used as
    // the origin: prefer the explicit origin name, then the origin id.
    const origin = firstNonEmpty(fromName, from, 'somewhere');
    const destination = firstNonEmpty(toName, intro?.locationName, to, 'a new location');
    const header = `Location changed: ${origin} → ${destination}`;
    const body = stripContextBlocks(intro?.text);
    return body.length > 0 ? `${header}\n\n${body}` : header;
}

/**
 * Scene-cut frame text. Optional: the cut flow never posts prose by itself, but
 * a caller may render a visible "meanwhile" frame. Context blocks are stripped
 * defensively.
 */
export function buildCutFrameText({
    locationName = null,
    slots = 2,
    summary = null,
    reason = null,
} = {}) {
    const place = firstNonEmpty(locationName, 'the same place');
    const count = Number.isInteger(slots) && slots > 0 ? slots : 2;
    const header = `Meanwhile — ${count} slot${count === 1 ? '' : 's'} later at ${place}`;
    const body = stripContextBlocks(firstNonEmpty(summary, reason));
    return body.length > 0 ? `${header}\n\n${body}` : header;
}

const NEUTRAL_GOALS = 'No goals are recorded yet — set your own course.';
const NEUTRAL_SITUATION = 'The city is quiet. Nothing has happened yet.';

/**
 * The "your move" kickoff block appended to the season opening frame.
 *
 * Deterministic and short: what season started, who the player is, their goals,
 * the current situation, and the explicit invitation to act. This is the start
 * signal the chat was missing.
 *
 * The invitation only mentions suggestions when choices (the CYOA setting
 * `cyoa.enabled`) are on: with them off nothing is shown below the chat.
 */
export function buildKickoffLines({
    state,
    season,
    opening = null,
    choices = false,
} = {}) {
    const player = state?.player ?? {};
    const canon = player.identity === 'canon' && player.characterId
        ? state?.characters?.[player.characterId] ?? null
        : null;
    const playerName = firstNonEmpty(
        opening?.playerName,
        player.displayName,
        canon?.displayName,
        'The Player',
    );
    const role = firstNonEmpty(
        opening?.playerRole,
        state?.playerRole,
        season?.playerRole,
        'neutral',
    );
    const locationId = state?.scene?.locationId ?? season?.startLocationId ?? null;
    const locationName = firstNonEmpty(
        locationId ? state?.locations?.[locationId]?.name : '',
        opening?.locationName,
        locationId,
        'an unrecorded part of the city',
    );
    const goals = firstNonEmpty(
        Array.isArray(canon?.goals) ? canon.goals.filter(Boolean).join('; ') : '',
        Array.isArray(player.goals) ? player.goals.filter(Boolean).join('; ') : '',
        player.agenda,
        NEUTRAL_GOALS,
    );
    const threat = (Array.isArray(state?.threats) ? state.threats : [])
        .find((entry) => entry && typeof entry.name === 'string' && entry.status === 'active') ?? null;
    const situation = firstNonEmpty(
        state?.scene?.framing,
        threat?.agenda ? `${threat.name}: ${threat.agenda}` : '',
        threat?.name ? `${threat.name} is active.` : '',
        season?.premise,
        NEUTRAL_SITUATION,
    );
    const title = firstNonEmpty(opening?.title, season?.title, state?.seasonId, 'Neo Terra');

    return [
        `Season started — ${title}`,
        `You are ${playerName}, ${role}, at ${locationName}.`,
        `Goals: ${goals}`,
        `Current situation: ${situation}`,
        'Current action: none yet — the opening is yours.',
        choices === true
            ? 'Your move: describe your first action, or pick a suggestion below.'
            : 'Your move: describe your first action.',
    ];
}

/** Opening frame text: the deterministic opening scene, then the kickoff block. */
export function buildOpeningFrameText({ state, season, opening, choices = false } = {}) {
    const openingText = typeof opening?.text === 'string' ? opening.text.trim() : '';
    const kickoff = buildKickoffLines({ state, season, opening, choices }).join('\n');
    return openingText.length > 0 ? `${openingText}\n\n${kickoff}` : kickoff;
}

/**
 * Opening directive for the Director (never shown in the chat): the season,
 * who the player is, where, their goals, and the instruction to open the
 * story. The "your move" kickoff lines belong to the UI, not the prompt.
 */
export function buildOpeningDirective({
    state,
    season,
    opening = null,
    choices = false,
} = {}) {
    const lines = buildKickoffLines({ state, season, opening, choices });
    const facts = [
        typeof opening?.text === 'string' ? opening.text.trim() : '',
        lines[1] ?? '',
        lines[2] ?? '',
    ].filter((line) => line.length > 0);
    facts.push('Open the season with an evocative first scene at this place and time. Introduce who is present '
        + 'and what is at stake, then stop on a moment the player can act on. Do not act or speak for the player.');
    return facts.join('\n');
}

/** Index of the last message in the chat array, or -1. */
function lastIndex(messages) {
    return Array.isArray(messages) ? messages.length - 1 : -1;
}

/**
 * Mark the rendered message element so the stylesheet can distinguish a scene
 * frame from the narrator's prose. Best-effort: a missing DOM is fine, and a
 * renderer that paints on a later frame gets one retry.
 */
function markSceneMessage(index, { retry = true } = {}) {
    if (typeof document === 'undefined' || !Number.isInteger(index)) {
        return false;
    }
    try {
        const element = document.querySelector(`.mes[mesid="${index}"]`);
        if (!element) {
            if (retry && typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => markSceneMessage(index, { retry: false }));
            }
            return false;
        }
        element.classList.add('neoterra-scene-message');
        return true;
    } catch (error) {
        logger.debug('Could not mark the scene message element', error);
        return false;
    }
}

/* ------------------------------------------------------------------ */
/* Action messages: the chat holds narration only                      */
/* ------------------------------------------------------------------ */

/**
 * Default player-side action line per frame kind. The line is a short user
 * message (`*[Travel → The Old Subway]*`); the frame's facts ride along as
 * hidden directives that only the prompt sees, and the Director narrates them.
 */
const ACTION_LABELS = Object.freeze({
    opening: 'The story begins',
    travel: 'Travel',
    encounter: 'Encounter',
    notice: 'Encounter',
    combat: 'Combat',
    resolution: 'The fight ends',
    cut: 'Time passes',
    scene: 'Scene',
});

/** How long to wait for more frames of the same action before narrating. */
export const ACTION_SETTLE_MS = 350;

export function formatActionLabel(label) {
    const text = String(label ?? '').replace(/^\*?\[?/, '').replace(/\]?\*?$/, '').trim();
    return `*[${text.length > 0 ? text : 'Action'}]*`;
}

/** The `extra.neoterra.action` record of a chat message, or null. */
export function readActionExtra(message) {
    const action = message?.extra?.neoterra?.action;
    return isObject(action) ? action : null;
}

/** True for a player-side action line written by this extension. */
export function isActionMessage(message) {
    return message?.is_user === true && readActionExtra(message) !== null;
}

/** Index of the last message when it is an open (not yet narrated) action. */
export function findOpenAction(messages) {
    const index = lastIndex(messages);
    if (index < 0) {
        return -1;
    }
    const action = readActionExtra(messages[index]);
    return messages[index]?.is_user === true && action?.open === true ? index : -1;
}

/**
 * Directives the Director must honour for the next reply: every action line
 * after the last narrator message, in order. Swipes of that reply see the same
 * directives, because they live on the action message, not in state.
 */
export function collectPendingDirectives(messages) {
    if (!Array.isArray(messages)) {
        return [];
    }
    const directives = [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (!message) {
            continue;
        }
        if (message.is_user !== true) {
            if (isContextLike(message)) {
                continue;
            }
            break;
        }
        const action = readActionExtra(message);
        if (Array.isArray(action?.directives)) {
            directives.unshift(...action.directives
                .map((entry) => (typeof entry === 'string' ? entry : entry?.text))
                .filter((text) => typeof text === 'string' && text.trim().length > 0));
        }
    }
    return directives;
}

function isContextLike(message) {
    return message?.extra?.neoterra?.context === true || message?.is_system === true;
}

function buildActionMessage(ctx, { label, kind, now = Date.now } = {}) {
    const date = typeof now === 'function' ? now() : now;
    const timestamp = new Date(date);
    return {
        name: typeof ctx?.name1 === 'string' && ctx.name1.length > 0 ? ctx.name1 : 'You',
        is_user: true,
        is_system: false,
        send_date: (Number.isNaN(timestamp.getTime()) ? new Date() : timestamp).toISOString(),
        mes: formatActionLabel(label),
        extra: {
            neoterra: {
                action: { kind: kind ?? 'scene', open: true, directives: [], keys: [] },
            },
        },
    };
}

async function persist(ctx) {
    try {
        const saving = typeof ctx?.saveChat === 'function' ? ctx.saveChat() : null;
        if (saving && typeof saving.then === 'function') {
            await saving;
        }
        return true;
    } catch (error) {
        logger.warn('Could not save the chat after an action', error);
        return false;
    }
}

/**
 * Append a new open action line (or reuse the open one). Call this before an
 * action changes the world, so its delta anchors on the action message.
 *
 * @returns {Promise<{ posted: boolean, index: number|null, reason?: string }>}
 */
export async function beginSceneAction(ctx, { label = null, kind = 'scene', now = Date.now } = {}) {
    const messages = Array.isArray(ctx?.chat) ? ctx.chat : null;
    if (!messages) {
        return { posted: false, index: null, reason: 'no-chat' };
    }
    const open = findOpenAction(messages);
    if (open >= 0) {
        return { posted: false, index: open, reused: true };
    }
    const message = buildActionMessage(ctx, {
        label: label ?? ACTION_LABELS[kind] ?? 'Action',
        kind,
        now,
    });
    try {
        messages.push(message);
    } catch (error) {
        logger.warn('Could not append the action message', error);
        return { posted: false, index: null, reason: 'append-failed' };
    }
    const index = lastIndex(messages);
    if (typeof ctx?.addOneMessage === 'function') {
        try {
            ctx.addOneMessage(message);
        } catch (error) {
            logger.warn('Could not render the action message', error);
            return { posted: true, index, reason: 'render-failed' };
        }
    } else {
        return { posted: true, index, reason: 'not-rendered' };
    }
    const saved = await persist(ctx);
    return saved ? { posted: true, index } : { posted: true, index, reason: 'save-failed' };
}

/**
 * Remove the open action line when nothing happened (a rejected travel).
 * Only an action with no directives is removed.
 */
export async function abandonSceneAction(ctx) {
    const messages = Array.isArray(ctx?.chat) ? ctx.chat : null;
    const index = findOpenAction(messages);
    if (index < 0) {
        return false;
    }
    const action = readActionExtra(messages[index]);
    if (Array.isArray(action?.directives) && action.directives.length > 0) {
        return false;
    }
    try {
        if (typeof ctx?.deleteLastMessage === 'function') {
            await ctx.deleteLastMessage();
        } else {
            messages.pop();
            await persist(ctx);
        }
        return true;
    } catch (error) {
        logger.warn('Could not remove the abandoned action message', error);
        return false;
    }
}

const pendingNarration = new WeakMap();

/**
 * Close the open action and ask the Director to narrate it. Debounced so the
 * frames of one action (arrival, notice, ambush) become one reply.
 */
export function scheduleNarration(ctx, { delayMs = ACTION_SETTLE_MS, schedule = setTimeout, cancel = clearTimeout } = {}) {
    const messages = Array.isArray(ctx?.chat) ? ctx.chat : null;
    if (!messages || typeof ctx?.generate !== 'function') {
        return false;
    }
    const previous = pendingNarration.get(messages);
    if (previous) {
        try {
            cancel(previous);
        } catch {
            // ignore
        }
    }
    const handle = schedule(() => {
        pendingNarration.delete(messages);
        void narrateOpenAction(ctx);
    }, delayMs);
    pendingNarration.set(messages, handle);
    return true;
}

/** Close the open action now and trigger one Director reply. */
export async function narrateOpenAction(ctx) {
    const messages = Array.isArray(ctx?.chat) ? ctx.chat : null;
    const index = findOpenAction(messages);
    if (index < 0) {
        return false;
    }
    const action = readActionExtra(messages[index]);
    action.open = false;
    await persist(ctx);
    if (typeof ctx?.generate !== 'function') {
        return false;
    }
    try {
        await ctx.generate('normal');
        return true;
    } catch (error) {
        logger.warn('Could not start the Director reply for an action', error);
        return false;
    }
}

/**
 * Record one scene frame. The frame's text never enters the chat: it becomes a
 * hidden directive on the open action line (posting `*[Travel]*`-style lines
 * when no action is open), and the Director is asked to narrate once the
 * action settles. A repeated key is a no-op.
 *
 * Never throws: a missing chat yields `{ posted: false, reason }`.
 *
 * @returns {Promise<{ posted: boolean, index: number|null, reason?: string, deduped?: boolean }>}
 */
export async function postSceneMessage(ctx, message, {
    dedupeKey = null,
    actionLabel = null,
    narrate = true,
} = {}) {
    if (!isObject(message) || typeof message.mes !== 'string') {
        return { posted: false, index: null, reason: 'invalid-message' };
    }
    const messages = Array.isArray(ctx?.chat) ? ctx.chat : null;
    if (!messages) {
        return { posted: false, index: null, reason: 'no-chat' };
    }
    const scene = readSceneExtra(message);
    const kind = scene?.kind ?? 'scene';
    const key = typeof dedupeKey === 'string' && dedupeKey.length > 0
        ? dedupeKey
        : sceneKeyOf(message);
    // A key already recorded on a recent action (back to the last narrator
    // reply and the action it answered) is a duplicate.
    if (key) {
        let seenNarrator = false;
        for (let index = messages.length - 1; index >= 0; index -= 1) {
            const entry = messages[index];
            const action = readActionExtra(entry);
            if (Array.isArray(action?.keys) && action.keys.includes(key)) {
                return { posted: false, index, reason: 'duplicate', deduped: true };
            }
            if (sceneKeyOf(entry) === key) {
                return { posted: false, index, reason: 'duplicate', deduped: true };
            }
            if (entry?.is_user !== true && !isContextLike(entry)) {
                if (seenNarrator) {
                    break;
                }
                seenNarrator = true;
            }
        }
    }

    let index = findOpenAction(messages);
    let result = { posted: true, index };
    if (index < 0) {
        const label = actionLabel
            ?? (typeof scene?.meta?.locationName === 'string' && kind === 'travel'
                ? `Travel → ${scene.meta.locationName}`
                : null);
        result = await beginSceneAction(ctx, { label: label ?? ACTION_LABELS[kind], kind });
        if (!result.posted && !result.reused) {
            return result;
        }
        index = result.index;
    }
    const target = messages[index];
    const action = readActionExtra(target);
    const text = stripContextBlocks(message.mes);
    if (text.length > 0) {
        action.directives.push({ kind, text });
    }
    // Records other modules attach to a frame (the travel record) move to the
    // action line, so a reload still knows where the player came from.
    const carried = message?.extra?.neoterra;
    if (isObject(carried)) {
        for (const [field, value] of Object.entries(carried)) {
            if (field !== 'scene' && field !== 'action' && value !== undefined) {
                target.extra.neoterra[field] = value;
            }
        }
    }
    if (key) {
        action.keys.push(key);
    }
    await persist(ctx);
    if (narrate) {
        scheduleNarration(ctx);
    }
    return { ...result, posted: true, index };
}