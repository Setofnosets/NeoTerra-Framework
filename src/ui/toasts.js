/**
 * State-delta toasts.
 *
 * `diffWorldState(before, after)` is pure and produces at most one batched toast
 * per meaningful delta, so a turn cannot spam the chat. The mount creates a
 * small stack near the bottom-left, auto-dismisses entries, and never blocks
 * the input.
 *
 * Toast policy (phase 3): only attention and discovery toast — held changes,
 * new leads and items, failures, encounter outcomes. `classifyToast` is the one
 * place that decides; routine deltas go to the HUD's "This turn" summary.
 */

import { describeOp } from '../agents/tracker-ops.js';
import { resourceLabels } from './resource-labels.js';

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function playerView(state) {
    const player = state?.player ?? null;
    const character = player?.identity === 'canon' && player.characterId
        ? state?.characters?.[player.characterId] ?? null
        : null;
    return { player, character, role: character ?? player ?? null };
}

function playerCharacterId(state) {
    const player = state?.player ?? null;
    return player?.identity === 'canon' && player.characterId ? player.characterId : null;
}

function characterName(state, id) {
    return state?.characters?.[id]?.displayName ?? state?.characters?.[id]?.name ?? id;
}

function meterToast({ id, label, before, after, max, tone = 'info' }) {
    const from = Number(before?.current ?? before ?? 0);
    const to = Number(after?.current ?? after ?? 0);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) {
        return null;
    }
    const limit = Number(max ?? after?.max ?? before?.max ?? 0);
    return {
        id: `resource:${id}`,
        type: 'resource',
        title: label,
        message: `${from}${limit ? `/${limit}` : ''} → ${to}${limit ? `/${limit}` : ''}`,
        tone: to < from ? 'warning' : 'info',
    };
}

function newEvents(before, after) {
    const previous = new Set(asArray(before?.recentEvents).map((event) => `${event?.turn ?? ''}:${event?.summary ?? ''}`));
    return asArray(after?.recentEvents)
        .filter((event) => !previous.has(`${event?.turn ?? ''}:${event?.summary ?? ''}`))
        .filter((event) => typeof event?.summary === 'string' && event.summary.trim().length > 0);
}

function isRumor(event) {
    const tags = asArray(event?.tags);
    return tags.includes('offscreen') || tags.includes('tick') || tags.includes('rumor');
}

/** The toast shape of one new Journal event: kind, title. */
function eventKind(event) {
    const tags = asArray(event?.tags);
    if (tags.includes('encounter') && tags.includes('check')) {
        return { type: 'encounter', title: 'Encounter' };
    }
    if (tags.includes('tracker') && tags.includes('lapsed')) {
        return { type: 'held-lapsed', title: 'Change let go' };
    }
    if (tags.includes('dawn')) {
        return { type: 'dawn', title: 'At dawn' };
    }
    if (isRumor(event)) {
        return { type: 'rumor', title: 'New rumor' };
    }
    return { type: 'event', title: 'World event' };
}

function clockLabel(meta) {
    const slot = typeof meta?.timeOfDay === 'string' && meta.timeOfDay.length > 0
        ? meta.timeOfDay[0].toUpperCase() + meta.timeOfDay.slice(1)
        : '';
    return slot;
}

/**
 * Batched deltas for one turn: meters, corruption, rumors, cast changes, form
 * changes, relationship changes, and a new newspaper edition.
 */
export function diffWorldState(before, after) {
    const toasts = [];
    if (!isObject(before) || !isObject(after)) {
        return toasts;
    }
    const prev = playerView(before);
    const next = playerView(after);
    const prevRole = prev.role ?? {};
    const nextRole = next.role ?? {};

    const labels = resourceLabels(after);
    for (const [id, label] of [['stamina', labels.stamina], ['willpower', labels.willpower]]) {
        const toast = meterToast({
            id,
            label,
            before: prevRole[id],
            after: nextRole[id],
            max: nextRole[id]?.max ?? prevRole[id]?.max,
        });
        if (toast) {
            toasts.push(toast);
        }
    }

    const prevCorruption = prevRole.corruption ?? {};
    const nextCorruption = nextRole.corruption ?? {};
    if (prevCorruption.stage !== nextCorruption.stage
        || prevCorruption.progress !== nextCorruption.progress) {
        toasts.push({
            id: 'corruption',
            type: 'corruption',
            title: 'Corruption',
            message: `stage ${nextCorruption.stage ?? 0} · ${nextCorruption.progress ?? 0}%`,
            tone: Number(nextCorruption.stage ?? 0) > Number(prevCorruption.stage ?? 0) ? 'danger' : 'info',
        });
    }

    const beforeDate = before?.meta?.inGameDate ?? null;
    const afterDate = after?.meta?.inGameDate ?? null;
    const beforeSlot = clockLabel(before?.meta);
    const afterSlot = clockLabel(after?.meta);
    if ((beforeDate !== afterDate || beforeSlot !== afterSlot) && (afterDate || afterSlot)) {
        const dayChanged = beforeDate !== afterDate;
        const from = dayChanged ? [beforeDate, beforeSlot].filter(Boolean).join(' ') : beforeSlot;
        const to = dayChanged ? [afterDate, afterSlot].filter(Boolean).join(' ') : afterSlot;
        toasts.push({
            id: `clock:${afterDate ?? ''}:${afterSlot}`,
            type: 'clock',
            title: 'Time',
            message: from ? `${from} → ${to}` : to,
            tone: 'info',
        });
    }

    for (const event of newEvents(before, after)) {
        const kind = eventKind(event);
        toasts.push({
            id: `event:${event.turn ?? ''}:${event.summary}`,
            type: kind.type,
            title: kind.title,
            message: String(event.summary).trim(),
            tone: kind.type === 'held-lapsed' ? 'warning' : 'info',
        });
    }

    const beforePresent = new Set(asArray(before?.scene?.present));
    const afterPresent = new Set(asArray(after?.scene?.present));
    // The player's own character is never "a cast change" (also across a POV switch).
    const afterPlayerId = playerCharacterId(after);
    const beforePlayerId = playerCharacterId(before);
    for (const id of afterPresent) {
        if (id !== afterPlayerId && !beforePresent.has(id)) {
            toasts.push({
                id: `arrival:${id}`,
                type: 'cast-arrival',
                title: 'Arrival',
                message: `${characterName(after, id)} joins the scene`,
                tone: 'info',
            });
        }
    }
    for (const id of beforePresent) {
        if (id !== beforePlayerId && !afterPresent.has(id)) {
            toasts.push({
                id: `departure:${id}`,
                type: 'cast-departure',
                title: 'Departure',
                message: `${characterName(before, id)} leaves the scene`,
                tone: 'info',
            });
        }
    }

    for (const [id, character] of Object.entries(after?.characters ?? {})) {
        const previous = before?.characters?.[id];
        if (!previous) {
            continue;
        }
        if (previous.formId && character?.formId && previous.formId !== character.formId) {
            toasts.push({
                id: `form:${id}`,
                type: 'form',
                title: 'Form change',
                message: `${previous.displayName ?? character.displayName ?? id} → ${character.formId}`,
                tone: 'warning',
            });
        }
    }

    for (const relationship of asArray(after?.relationships)) {
        const previous = asArray(before?.relationships).find((entry) => entry?.a === relationship?.a && entry?.b === relationship?.b);
        if (!previous) {
            continue;
        }
        const changed = previous.type !== relationship.type
            || Number(previous.affinity) !== Number(relationship.affinity)
            || Number(previous.tension) !== Number(relationship.tension);
        if (!changed) {
            continue;
        }
        toasts.push({
            id: `relationship:${relationship.a}:${relationship.b}`,
            type: 'relationship',
            title: 'Relationship',
            message: `${characterName(after, relationship.a)} & ${characterName(after, relationship.b)} · ${relationship.type ?? 'neutral'}`,
            tone: 'info',
        });
    }

    const previousEditions = new Set(asArray(before?.flags?.newsroom?.editions).map((edition) => edition?.date));
    for (const edition of asArray(after?.flags?.newsroom?.editions)) {
        if (edition?.date && !previousEditions.has(edition.date)) {
            toasts.push({
                id: `newspaper:${edition.date}`,
                type: 'newspaper',
                title: 'New edition',
                message: `The city desk published ${edition.date}`,
                tone: 'info',
            });
        }
    }

    return toasts;
}

/**
 * Leads, items and held changes the tracker read from the reply. A new lead or
 * a gained item is a discovery; a resolved lead, a lost item and a move are
 * routine. Every held change is one "Confirm?" toast, keyed by its pending id.
 */
export function buildOpsToasts(report, before, turn, { describe = describeOp } = {}) {
    if (!report || report.ok !== true) {
        return [];
    }
    const toasts = [];
    for (const op of asArray(report.applied)) {
        let type = null;
        let title = 'Scene';
        if (op?.kind === 'lead') {
            type = op.action === 'resolve' ? 'lead-resolved' : 'lead';
            title = 'Journal';
        } else if (op?.kind === 'item' && op.action !== 'repair') {
            type = op.action === 'gain' ? 'item' : 'item-lost';
            title = 'Carrying';
        } else if (op?.kind === 'move' && op.place) {
            type = 'move';
        } else if (op?.kind === 'faction') {
            type = 'faction';
            title = 'Factions';
        }
        if (!type) {
            continue;
        }
        const message = describe(op, before);
        toasts.push({ id: `op:${turn ?? ''}:${message}`, type, title, message, tone: 'info' });
    }
    for (const entry of asArray(report.pending)) {
        toasts.push({
            id: `op-pending:${entry.id}`,
            type: 'confirm',
            title: 'Confirm?',
            message: `${entry.summary} — keep or set aside above the input.`,
            tone: 'warning',
        });
    }
    return toasts;
}

/** Continuity findings become one toast (a validation problem). */
export function buildContinuityToasts(report, turn) {
    const findingCount = Array.isArray(report?.findings) ? report.findings.length : 0;
    if (report?.ran !== true || findingCount === 0) {
        return [];
    }
    const summary = report?.summary ?? null;
    return [{
        id: `continuity:${turn ?? ''}:${findingCount}:${summary?.warnings ?? 0}:${summary?.errors ?? 0}`,
        type: 'continuity',
        title: 'Continuity',
        message: `${findingCount} finding${findingCount === 1 ? '' : 's'}` +
            (summary?.warnings ? ` · ${summary.warnings} warning${summary.warnings === 1 ? '' : 's'}` : '') +
            (summary?.errors ? ` · ${summary.errors} error${summary.errors === 1 ? '' : 's'}` : ''),
        tone: summary?.errors ? 'warning' : 'info',
        href: '#neoterra-agent-log',
    }];
}

/** Kinds that always toast: attention and discovery. */
export const ATTENTION_TYPES = Object.freeze([
    'confirm', 'held-lapsed', 'lead', 'item', 'encounter',
    'error', 'travel', 'choice', 'continuity', 'notice', 'downtime', 'player-card', 'dawn',
]);

/** Kinds that go to the "This turn" summary (and stay in the Journal). */
export const ROUTINE_TYPES = Object.freeze([
    'resource', 'corruption', 'clock', 'event', 'rumor', 'cast-arrival', 'cast-departure',
    'form', 'relationship', 'newspaper', 'move', 'faction', 'lead-resolved', 'item-lost',
    'travel-arrival',
]);

const ATTENTION = new Set(ATTENTION_TYPES);
const ROUTINE = new Set(ROUTINE_TYPES);

/** Attention kinds shown at most once per chat, however often they recur. */
const ONCE_TYPES = new Set(['confirm', 'held-lapsed', 'lead', 'item', 'encounter', 'dawn']);

/**
 * `attention` or `routine` for one toast. A toast that asks for a click (an
 * action button) or carries danger always gets attention; unknown kinds keep
 * toasting so nothing new is hidden by accident.
 */
export function classifyToast(toast) {
    if (!isObject(toast)) {
        return null;
    }
    if (toast.action || toast.tone === 'danger' || ATTENTION.has(toast.type)) {
        return 'attention';
    }
    return ROUTINE.has(toast.type) ? 'routine' : 'attention';
}

/**
 * Split a batch by policy. `seen` (a Set of ids, per chat) keeps held changes,
 * leads, items and outcomes to one toast each, across repaints and re-pushes.
 */
export function splitToasts(toasts = [], { seen = null } = {}) {
    const attention = [];
    const routine = [];
    const ids = new Set();
    for (const toast of asArray(toasts)) {
        const bucket = classifyToast(toast);
        if (!bucket || (toast.id && ids.has(toast.id))) {
            continue;
        }
        if (toast.id) {
            ids.add(toast.id);
        }
        if (bucket === 'routine') {
            routine.push(toast);
            continue;
        }
        if (seen && ONCE_TYPES.has(toast.type) && toast.id) {
            if (seen.has(toast.id)) {
                continue;
            }
            seen.add(toast.id);
        }
        attention.push(toast);
    }
    return { attention, routine };
}

/** Error toasts are separate: the turn still completed, but a stage failed. */
export function buildErrorToasts(errors = [], { detailsHref = null } = {}) {
    return asArray(errors).map((error, index) => ({
        id: `error:${error?.stage ?? index}:${error?.error ?? ''}`,
        type: 'error',
        title: 'Agent error',
        message: `${error?.stage ?? 'agent'}: ${error?.error ?? 'failed'}`,
        tone: 'danger',
        href: detailsHref,
    }));
}

/**
 * A travel arrival toast for the point of attention.
 *
 * `summary` comes from `buildArrivalSummary`; the id is the summary key so the
 * map's double refresh and the toast stack id-dedupe cannot show it twice. The
 * action is offered only when the map stayed open: in close-on-travel the toast
 * is informational because the chat is already in front.
 */
export function buildArrivalToast(summary, { mapStayedOpen = false } = {}) {
    if (!summary?.key) {
        return null;
    }
    const slot = summary.timeSlot ?? 'Unknown time';
    const district = summary.district ?? 'No district';
    const hostiles = summary.hasEncounter
        ? `Hostiles: ${asArray(summary.hostiles).join(', ')}`
        : 'No hostiles';
    return {
        id: summary.key,
        type: 'travel-arrival',
        title: `Arrived at ${summary.destination}`,
        message: `${slot} · ${district} · ${hostiles}`,
        tone: 'info',
        // Arrivals stay a little longer than the default delta toasts.
        ttlMs: 9000,
        action: mapStayedOpen ? { id: 'return-to-chat', label: 'Return to chat' } : null,
    };
}

/** One identity toast after Play-as: offer the matching character card. */
export function buildPlayerCardToast({ characterId = null, displayName, instruction, filename }) {
    const key = characterId ?? filename ?? displayName;
    return {
        // Deduped per character (the plan's `player-card:<characterId>` key) so
        // a rename does not produce a second toast and equal display names
        // cannot collide.
        id: `player-card:${key}`,
        type: 'player-card',
        title: `Create a card named ${displayName}`,
        message: instruction,
        tone: 'info',
        ttlMs: 12000,
        action: { id: 'download-player-card', label: 'Download card' },
    };
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function renderToastMarkup(toast) {
    if (!toast) {
        return '';
    }
    const link = toast.href
        ? ` <a class="neoterra-toast-details" href="${escapeHtml(toast.href)}">details</a>`
        : '';
    const action = toast.action?.label
        ? `<button type="button" class="neoterra-toast-action"
            data-neoterra-toast-action="${escapeHtml(toast.action.id ?? 'action')}">${escapeHtml(toast.action.label)}</button>`
        : '';
    return `
    <div class="neoterra-toast" data-neoterra-toast="${escapeHtml(toast.id)}"
        data-tone="${escapeHtml(toast.tone ?? 'info')}" role="group">
        <span class="neoterra-toast-title" role="status">${escapeHtml(toast.title)}</span>
        <span class="neoterra-toast-message" role="status">${escapeHtml(toast.message)}${link}</span>
        ${action}
    </div>`;
}

/** How long a toast stays: per-push override, else the stack default. */
export function toastLifetime(toast, defaultTtlMs = 6500) {
    return Number.isFinite(toast?.ttlMs) && toast.ttlMs > 0 ? toast.ttlMs : defaultTtlMs;
}

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/** Mount a toast stack; `push` batches by id and caps the visible entries. */
export function mountToasts({ host = null, max = 5, ttlMs = 6500 } = {}) {
    if (!hasDom()) {
        return null;
    }
    const container = document.createElement('div');
    container.className = 'neoterra-toasts';
    container.id = 'neoterra-toasts';
    (host ?? document.body).append(container);
    let dispose = false;

    const push = (toasts = []) => {
        if (dispose) {
            return 0;
        }
        let shown = 0;
        const existing = new Set(
            [...(container.querySelectorAll?.('[data-neoterra-toast]') ?? [])]
                .map((element) => element.dataset.neoterraToast),
        );
        for (const toast of asArray(toasts)) {
            if (!toast || existing.has(toast.id)) {
                continue;
            }
            existing.add(toast.id);
            container.insertAdjacentHTML('beforeend', renderToastMarkup(toast));
            const element = container.lastElementChild;
            setTimeout(() => element?.remove?.(), toastLifetime(toast, ttlMs));
            shown += 1;
            if (container.children.length > max) {
                container.firstElementChild?.remove?.();
            }
        }
        return shown;
    };

    return {
        container,
        push,
        dispose: () => {
            dispose = true;
            container.remove?.();
        },
    };
}
