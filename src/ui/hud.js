/**
 * Persistent session HUD.
 *
 * A collapsible right rail that is visible only while the open chat owns a
 * world. It is gameplay-only: season/act/time, location, the player's meters,
 * the current threat and beat, the present cast, and the gameplay actions.
 * Settings, export/import, agent configuration, prompts, and diagnostics stay
 * in SillyTavern's Extensions drawer and are never rendered here.
 *
 * The view model is pure so the placement, meter, and action rules can be
 * tested in Node; the mount only owns DOM wiring and a hidden-by-default rail.
 */

import { createLogger } from '../core/logger.js';
import { effectiveStoryTurn } from '../core/world-clock.js';
import { selectOpenBeats } from '../state/selectors.js';
import { buildPlayerSheet, escapeHtml as escapePlayerHtml } from './player-panel.js';
import { buildSessionHomeView, escapeHtml } from './session-home.js';
import { avatarStripMarkup, avatarMarkup } from './avatar.js';
import { describeFight, describeResource } from '../context/descriptors.js';
import { readOpenLeads, readPendingOps } from '../agents/tracker-ops.js';
import { renderTurnSummaryMarkup } from './turn-summary.js';
import { buildClockChipModel } from './clock-chip.js';
import { downtimeActionsFor, downtimeNeeds } from '../flows/downtime.js';

const logger = createLogger('hud');

/** Links into the panel's tabs (the HUD is the glance view, the panel the deep view). */
export const HUD_ACTIONS = Object.freeze([
    { id: 'map', label: 'Map', icon: 'fa-map' },
    { id: 'characters', label: 'Cast', icon: 'fa-users' },
    { id: 'player', label: 'Player', icon: 'fa-user-shield' },
    { id: 'journal', label: 'Journal', icon: 'fa-book' },
    { id: 'newspaper', label: 'News', icon: 'fa-newspaper' },
]);

/** Below this width the rail starts collapsed: it would cover the chat text. */
export const HUD_ROOMY_WIDTH = 1280;

/** Deterministic downtime actions; each advances one clock slot. */
export const HUD_DOWNTIME_ACTIONS = Object.freeze([
    { id: 'rest', label: 'Rest', icon: 'fa-bed' },
    { id: 'train', label: 'Train', icon: 'fa-dumbbell' },
    { id: 'patrol', label: 'Patrol', icon: 'fa-shield-halved' },
    { id: 'investigate', label: 'Investigate', icon: 'fa-magnifying-glass' },
    { id: 'socialize', label: 'Socialize', icon: 'fa-mug-hot' },
    { id: 'work', label: 'Work', icon: 'fa-briefcase' },
]);

export const HUD_MIN_HEIGHT = 220;
export const HUD_MARGIN = 12;

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clamp(value, min, max) {
    if (!Number.isFinite(value)) {
        return min;
    }
    return Math.min(Math.max(value, min), max);
}

/**
 * Clamp a persisted rail offset to the current viewport. A short viewport
 * keeps the rail on screen instead of restoring stale geometry off-canvas.
 */
export function clampHudGeometry(geometry = {}, viewport = {}, options = {}) {
    const width = Number(viewport?.width) > 0 ? Number(viewport.width) : 1280;
    const height = Number(viewport?.height) > 0 ? Number(viewport.height) : 800;
    const margin = Number.isFinite(options.margin) ? options.margin : HUD_MARGIN;
    const requestedMin = Number.isFinite(options.minHeight) ? options.minHeight : HUD_MIN_HEIGHT;
    // A short viewport cannot fit the nominal minimum; shrink it instead of
    // overflowing the rail below the send form.
    const minHeight = Math.max(0, Math.min(requestedMin, height - margin * 2));
    const maxHeight = Math.max(minHeight, height - margin * 2);
    const top = clamp(Number(geometry?.top) || margin, margin, Math.max(margin, height - minHeight - margin));
    const resolvedHeight = clamp(Number(geometry?.height) || maxHeight, minHeight, Math.max(minHeight, height - top - margin));
    return { top, height: resolvedHeight, width };
}

/** Mobile turns the rail into a bottom sheet; desktop keeps the right rail. */
export function resolveHudMode(viewport = {}) {
    const width = Number(viewport?.width) > 0 ? Number(viewport.width) : 1280;
    return width <= 720 ? 'sheet' : 'rail';
}

function deadlineOf(beat, state) {
    if (!beat) {
        return null;
    }
    const turn = effectiveStoryTurn(state);
    const deadlineTurn = Number.isFinite(beat.deadlineTurns) ? beat.deadlineTurns : null;
    if (deadlineTurn !== null) {
        const remaining = deadlineTurn - turn;
        if (remaining >= 0) {
            return { label: `${remaining} turn${remaining === 1 ? '' : 's'} left`, remaining };
        }
        return { label: 'Deadline passed', remaining };
    }
    if (typeof beat.deadlineDate === 'string' && beat.deadlineDate.length > 0) {
        return { label: `By ${beat.deadlineDate}`, remaining: null };
    }
    return null;
}

/** The freeze/release control: hidden when the clock feature is off. */
function buildHudClock(state, settings) {
    const chip = buildClockChipModel(state, settings);
    return {
        visible: chip.visible && chip.enabled,
        held: chip.held,
        label: chip.held ? 'Time frozen' : 'Time flows',
        action: chip.held ? 'Release' : 'Freeze',
        title: chip.title,
    };
}

function renderClockControl(clock) {
    if (!clock?.visible) {
        return '';
    }
    return `
            <button type="button" class="neoterra-hud-clock" data-neoterra-hud-action="clock"
                data-clock-held="${clock.held ? 'true' : 'false'}" aria-pressed="${clock.held ? 'true' : 'false'}"
                title="${escapeHtml(clock.title)}" aria-label="${escapeHtml(clock.title)}">
                <i class="fa-solid ${clock.held ? 'fa-lock' : 'fa-hourglass-half'}" aria-hidden="true"></i>
                <span class="neoterra-hud-clock-state">${escapeHtml(clock.label)}</span>
                <span class="neoterra-hud-clock-verb">${escapeHtml(clock.action)}</span>
            </button>`;
}

/**
 * Pure HUD view model. Null when the chat has no world, which is also the
 * rule that hides the rail.
 */
export function buildHudView({
    state = null,
    season = null,
    registry = null,
    locations = null,
    settings = null,
    turnSummary = null,
} = {}) {
    const home = buildSessionHomeView({ state, season, registry, locations });
    if (!home) {
        return null;
    }
    const sheet = buildPlayerSheet({ state, season, registry });
    const openBeat = selectOpenBeats(state, season)[0] ?? null;
    const playerCharacterId = state?.player?.characterId ?? null;
    const present = home.present.filter((entry) => entry.id !== playerCharacterId);

    return {
        visible: true,
        collapsed: settings?.ui?.hudCollapsed === true,
        title: home.title,
        era: home.era,
        act: home.act,
        when: [home.date, home.timeLabel].filter(Boolean).join(' · '),
        location: home.location,
        clock: buildHudClock(state, settings),
        player: {
            name: home.player.name,
            initials: home.player.initials,
            formLabel: home.player.formLabel,
            formId: sheet?.form?.id ?? null,
            characterId: playerCharacterId,
            portrait: home.player.portrait,
        },
        resources: asArray(sheet?.resources).map((resource) => ({
            id: resource.id,
            label: resource.label,
            current: resource.current,
            max: resource.max,
            percent: resource.percent,
            word: describeResource(resource, resource.id === 'willpower' ? 'willpower' : 'stamina'),
        })),
        injuries: asArray(sheet?.injuries).filter(Boolean),
        subScene: typeof state?.flags?.subScene?.place === 'string'
            && state.flags.subScene.locationId === state?.scene?.locationId
            ? state.flags.subScene.place
            : null,
        pending: readPendingOps(state).map((entry) => entry.summary ?? entry.op?.summary ?? 'A change').filter(Boolean),
        leadCount: readOpenLeads(state).length,
        itemCount: asArray(state?.flags?.inventory).length,
        corruption: sheet?.corruption
            ? {
                label: sheet.corruption.label,
                stage: sheet.corruption.stage,
                progress: sheet.corruption.progress,
                active: sheet.corruption.active,
                word: sheet.corruption.word ?? null,
                sourceName: sheet.corruption.sourceName ?? null,
            }
            : null,
        ascension: sheet?.ascension
            ? {
                label: sheet.ascension.label,
                progress: sheet.ascension.progress,
                active: sheet.ascension.active,
                full: sheet.ascension.full,
            }
            : null,
        threat: home.threat,
        beat: home.beat
            ? { ...home.beat, deadline: deadlineOf(openBeat ?? home.beat, state) }
            : null,
        present,
        presentIds: present.map((entry) => entry.id).filter(Boolean),
        inCombat: home.inCombat,
        // The fight in words (the upper hand, injuries, how close to the end).
        fight: buildHudFight(state),
        actions: HUD_ACTIONS.map((action) => ({ ...action })),
        // Patrol and Work are Prowl and Keep up appearances in villain seasons.
        downtimeActions: downtimeActionsFor(state).map(({ id, label, icon }) => {
            const needs = downtimeNeeds(state, id);
            return needs.unavailable ? { id, label, icon, hint: needs.unavailable } : { id, label, icon };
        }),
        // What the latest reply changed (routine deltas that no longer toast).
        turnSummary: Array.isArray(turnSummary?.items) && turnSummary.items.length > 0
            ? { key: turnSummary.key ?? null, items: turnSummary.items.map((item) => ({ ...item })) }
            : null,
        turnSummaryOpen: false,
    };
}

/** The fight block's view: words only, null outside a fight. */
function buildHudFight(state) {
    const fight = describeFight(state, { perspective: 'you' });
    if (!fight.active) {
        return null;
    }
    return { danger: fight.danger, hurt: fight.hurt, lines: fight.lines.slice() };
}

function renderFight(fight) {
    if (!fight || !Array.isArray(fight.lines) || fight.lines.length === 0) {
        return '';
    }
    return `
    <section class="neoterra-hud-section neoterra-hud-fight" data-neoterra-hud-fight
        data-danger="${escapeHtml(fight.danger ?? 'none')}" aria-label="The fight">
        <h4>The fight</h4>
        <ul class="neoterra-hud-fight-lines">
            ${fight.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
        </ul>
    </section>`;
}

function renderMeter(resource) {
    const word = resource.word ? ` · ${escapeHtml(resource.word)}` : '';
    return `
    <div class="neoterra-hud-meter" data-neoterra-hud-meter="${escapeHtml(resource.id)}">
        <div class="neoterra-hud-meter-head">
            <span>${escapeHtml(resource.label)}</span>
            <span>${escapeHtml(resource.current)}/${escapeHtml(resource.max)}${word}</span>
        </div>
        <div class="neoterra-hud-meter-track" role="meter" aria-valuemin="0"
            aria-valuemax="${escapeHtml(resource.max)}" aria-valuenow="${escapeHtml(resource.current)}"
            aria-label="${escapeHtml(resource.label)}">
            <span class="neoterra-hud-meter-fill" style="width:${clamp(resource.percent, 0, 100)}%"></span>
        </div>
    </div>`;
}

function renderCorruption(corruption) {
    if (!corruption) {
        return '';
    }
    const percent = clamp(corruption.progress, 0, 100);
    return `
    <div class="neoterra-hud-corruption" data-neoterra-hud-corruption="${corruption.active ? 'true' : 'false'}">
        <div class="neoterra-hud-meter-head">
            <span>${escapeHtml(corruption.label)}</span>
            <span>${escapeHtml(corruption.word ?? corruption.stage)}</span>
        </div>
        <div class="neoterra-hud-meter-track" role="meter" aria-valuemin="0" aria-valuemax="100"
            aria-valuenow="${percent}" aria-label="${escapeHtml(corruption.label)}">
            <span class="neoterra-hud-meter-fill neoterra-hud-corruption-fill" style="width:${percent}%"></span>
        </div>
    </div>`;
}

function renderAscension(ascension) {
    if (!ascension) {
        return '';
    }
    const percent = clamp(ascension.progress, 0, 100);
    return `
    <div class="neoterra-hud-corruption neoterra-hud-ascension" data-neoterra-hud-ascension="${ascension.active ? 'true' : 'false'}">
        <div class="neoterra-hud-meter-head">
            <span>${escapeHtml(ascension.label)}</span>
            <span>${ascension.full ? 'complete' : ''}</span>
        </div>
        <div class="neoterra-hud-meter-track" role="meter" aria-valuemin="0" aria-valuemax="100"
            aria-valuenow="${percent}" aria-label="${escapeHtml(ascension.label)}">
            <span class="neoterra-hud-meter-fill neoterra-hud-corruption-fill" style="width:${percent}%"></span>
        </div>
    </div>`;
}

function renderThreat(threat) {
    if (!threat) {
        return '';
    }
    const percent = clamp(threat.progress, 0, 100);
    return `
    <div class="neoterra-hud-threat" data-neoterra-hud-threat>
        <div class="neoterra-hud-threat-head">
            <span class="neoterra-hud-threat-name">${escapeHtml(threat.name)}</span>
            <span class="neoterra-hud-threat-progress">${percent}%</span>
        </div>
        ${threat.stage ? `<p class="neoterra-hud-threat-stage">${escapeHtml(threat.stage)}</p>` : ''}
        <div class="neoterra-hud-meter-track" role="meter" aria-valuemin="0" aria-valuemax="100"
            aria-valuenow="${percent}" aria-label="${escapeHtml(threat.name)}">
            <span class="neoterra-hud-meter-fill neoterra-hud-threat-fill" style="width:${percent}%"></span>
        </div>
    </div>`;
}

function renderPresent(present) {
    if (!present || present.length === 0) {
        return '<p class="neoterra-hud-empty">Nobody else is on stage.</p>';
    }
    const ids = present.map((entry) => entry.id).filter(Boolean);
    return `
    <div class="neoterra-hud-present" data-neoterra-hud-present>
        ${avatarStripMarkup(ids, { size: 'sm', className: 'neoterra-hud-strip' })}
        <ul class="neoterra-hud-present-list">
            ${present.map((entry) => `<li>${escapeHtml(entry.name)}</li>`).join('')}
        </ul>
    </div>`;
}

function renderBeat(beat) {
    if (!beat) {
        return '';
    }
    const deadline = beat.deadline?.label
        ? `<span class="neoterra-hud-deadline" data-neoterra-hud-deadline>${escapeHtml(beat.deadline.label)}</span>`
        : '';
    return `
    <div class="neoterra-hud-beat" data-neoterra-hud-beat>
        <span class="neoterra-hud-beat-title">${escapeHtml(beat.title ?? beat.id ?? 'Beat')}</span>
        ${beat.act ? `<span class="neoterra-hud-beat-act">${escapeHtml(beat.act)}</span>` : ''}
        ${deadline}
    </div>`;
}

function renderWaiting(pending) {
    if (!Array.isArray(pending) || pending.length === 0) {
        return '';
    }
    const label = pending.length === 1 ? '1 change waiting for you' : `${pending.length} changes waiting for you`;
    return `
    <button type="button" class="neoterra-hud-section neoterra-hud-waiting" data-neoterra-hud-action="waiting"
        title="${escapeHtml(pending.join(' · '))}">
        <h4>Waiting for you</h4>
        <p>${escapeHtml(label)}: ${escapeHtml(pending[0])}${pending.length > 1 ? ' …' : ''}</p>
        <p class="neoterra-hud-hint">Keep or set aside above the input.</p>
    </button>`;
}

function renderThreads(view) {
    const leads = Number(view.leadCount) || 0;
    const items = Number(view.itemCount) || 0;
    if (leads === 0 && items === 0) {
        return '';
    }
    const parts = [];
    if (leads > 0) {
        parts.push(`<button type="button" class="neoterra-hud-count" data-neoterra-hud-action="journal:leads">${leads} open lead${leads === 1 ? '' : 's'}</button>`);
    }
    if (items > 0) {
        parts.push(`<button type="button" class="neoterra-hud-count" data-neoterra-hud-action="player">${items} item${items === 1 ? '' : 's'}</button>`);
    }
    return `
    <section class="neoterra-hud-section" aria-label="Threads">
        <h4>Threads</h4>
        <p class="neoterra-hud-counts">${parts.join('<span aria-hidden="true"> · </span>')}</p>
    </section>`;
}

function renderActions(actions, kind = 'gameplay') {
    const attr = kind === 'downtime'
        ? 'data-neoterra-hud-downtime-action'
        : 'data-neoterra-hud-action';
    return actions.map((action) => `
        <button type="button" class="neoterra-hud-action${action.hint ? ' is-unavailable' : ''}" ${attr}="${escapeHtml(action.id)}"
            title="${escapeHtml(action.hint ?? action.label)}"${action.hint ? ' aria-disabled="true"' : ''}>
            <i class="fa-solid ${escapeHtml(action.icon ?? 'fa-circle')}" aria-hidden="true"></i>
            <span>${escapeHtml(action.label)}</span>
        </button>`).join('');
}

/** Pure markup for the rail; the mount owns events. */
export function renderHudMarkup(view, { mode = 'rail' } = {}) {
    if (!view?.visible) {
        return '';
    }
    const collapsed = view.collapsed === true;
    const when = view.when ? `<p class="neoterra-hud-when">${escapeHtml(view.when)}</p>` : '';
    const playerId = view.player.formId ?? view.player.characterId;
    const portrait = playerId
        ? avatarMarkup(playerId, { size: 'md', name: view.player.name, label: view.player.name })
        : `<span class="neoterra-avatar neoterra-avatar-md"><span class="neoterra-avatar-fallback" aria-hidden="true">${escapePlayerHtml(view.player.initials || '?')}</span></span>`;
    return `
    <div class="neoterra-hud-inner" data-neoterra-hud data-mode="${escapeHtml(mode)}"
        data-collapsed="${collapsed ? 'true' : 'false'}">
        <button type="button" class="neoterra-hud-toggle" data-neoterra-hud-toggle
            aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="neoterra-hud-body"
            title="${collapsed ? 'Expand the HUD' : 'Collapse the HUD'}">
            <i class="fa-solid ${collapsed ? 'fa-chevron-left' : 'fa-chevron-right'}" aria-hidden="true"></i>
            <span class="neoterra-hud-toggle-label">${collapseLabel(collapsed)}</span>
        </button>
        <div class="neoterra-hud-body" id="neoterra-hud-body">
            <header class="neoterra-hud-header">
                <div class="neoterra-hud-portrait">${portrait}</div>
                <div class="neoterra-hud-heading">
                    <p class="neoterra-hud-era">${escapeHtml([view.era, view.act].filter(Boolean).join(' · '))}</p>
                    <h3 class="neoterra-hud-title">${escapeHtml(view.title)}</h3>
                    <p class="neoterra-hud-player">${escapeHtml(view.player.name)} · ${escapeHtml(view.player.formLabel)}</p>
                    ${when}
                    ${view.inCombat ? '<span class="neoterra-badge neoterra-badge-danger">In combat</span>' : ''}
                </div>
            </header>

            ${renderWaiting(view.pending)}

            ${renderFight(view.fight)}

            <button type="button" class="neoterra-hud-section neoterra-hud-link" data-neoterra-hud-action="map"
                aria-label="Where and when: open the map">
                <h4>Where</h4>
                <p class="neoterra-hud-location" data-neoterra-hud-location>
                    ${escapeHtml(view.location?.name ?? 'Unknown location')}
                </p>
                ${view.subScene ? `<p class="neoterra-hud-subscene">${escapeHtml(view.subScene)}</p>` : ''}
            </button>
            ${renderClockControl(view.clock)}

            <button type="button" class="neoterra-hud-section neoterra-hud-link" data-neoterra-hud-action="player"
                aria-label="Condition: open the player sheet">
                <h4>Condition</h4>
                <div class="neoterra-hud-meters">${view.resources.map(renderMeter).join('')}${renderCorruption(view.corruption)}${renderAscension(view.ascension)}</div>
                ${(view.injuries ?? []).length > 0
        ? `<p class="neoterra-hud-injuries">Injured: ${escapeHtml(view.injuries.join(', '))}</p>`
        : ''}
            </button>

            <button type="button" class="neoterra-hud-section neoterra-hud-link" data-neoterra-hud-action="characters"
                aria-label="Here: open the cast">
                <h4>Here</h4>
                ${renderPresent(view.present)}
            </button>

            ${renderThreads(view)}

            ${view.threat || view.beat ? `
            <button type="button" class="neoterra-hud-section neoterra-hud-link" data-neoterra-hud-action="season"
                aria-label="Story: open the story tab">
                <h4>Story</h4>
                ${renderThreat(view.threat)}
                ${renderBeat(view.beat)}
            </button>` : ''}

            ${renderTurnSummaryMarkup(view.turnSummary, { open: view.turnSummaryOpen === true })}

            <nav class="neoterra-hud-actions" aria-label="Open a panel tab">
                ${renderActions(view.actions)}
            </nav>

            <section class="neoterra-hud-section" aria-label="Downtime">
                <h4>Downtime</h4>
                <nav class="neoterra-hud-actions neoterra-hud-downtime" aria-label="Downtime actions">
                    ${renderActions(view.downtimeActions ?? [], 'downtime')}
                </nav>
            </section>
        </div>
    </div>`;
}

function collapseLabel(collapsed) {
    return collapsed ? 'HUD' : 'Hide';
}

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

export function mountHud({
    getContext = null,
    getSettings = null,
    onAction = null,
    onToggleCollapsed = null,
    getTurnSummary = null,
    getState = null,
} = {}) {
    if (!hasDom()) {
        return null;
    }
    let root = document.getElementById('neoterra-hud');
    if (!root) {
        root = document.createElement('aside');
        root.id = 'neoterra-hud';
        document.body.append(root);
    }
    const controller = new AbortController();
    // Expanded by hand on a narrow window: stay expanded for this page.
    let expandedByHand = false;
    // The "This turn" list stays open across repaints once opened.
    let turnSummaryOpen = false;

    const liveState = (live) => {
        try {
            return typeof getState === 'function' ? getState(live) ?? null : null;
        } catch (error) {
            logger.debug('Could not read the live world state for the HUD', error);
            return null;
        }
    };

    const buildView = () => {
        let live = null;
        try {
            live = typeof getContext === 'function' ? getContext() : null;
        } catch (error) {
            logger.debug('Could not read the context for the HUD', error);
            return null;
        }
        let settings = null;
        try {
            settings = typeof getSettings === 'function' ? getSettings(live) : null;
        } catch (error) {
            logger.debug('Could not read the settings for the HUD', error);
        }
        const neoterra = live?.chatMetadata?.neoterra ?? null;
        let turnSummary = null;
        try {
            turnSummary = typeof getTurnSummary === 'function' ? getTurnSummary(live) : null;
        } catch (error) {
            logger.debug('Could not read the turn summary for the HUD', error);
        }
        return buildHudView({
            turnSummary,
            // The live store first: the saved copy is written with a debounce.
            state: liveState(live) ?? neoterra?.worldState ?? null,
            season: neoterra?.seasonDefinition ?? null,
            locations: neoterra?.locations ?? null,
            registry: neoterra?.registry ?? null,
            settings: settings ?? live?.chatMetadata?.neoterra?.ui ?? null,
        });
    };

    const paint = () => {
        if (!root || (typeof root.isConnected === 'boolean' && !root.isConnected)) {
            return null;
        }
        const view = buildView();
        if (!view?.visible) {
            root.hidden = true;
            root.dataset.visible = 'false';
            root.innerHTML = '';
            return null;
        }
        root.hidden = false;
        root.dataset.visible = 'true';
        root.className = 'neoterra-hud';
        root.dataset.mode = resolveHudMode({ width: window.innerWidth });
        if (!expandedByHand && (window.innerWidth || HUD_ROOMY_WIDTH) < HUD_ROOMY_WIDTH) {
            view.collapsed = true;
        }
        root.dataset.collapsed = view.collapsed === true ? 'true' : 'false';
        view.turnSummaryOpen = turnSummaryOpen;
        root.setAttribute('aria-label', 'Neo Terra session HUD');
        root.innerHTML = renderHudMarkup(view, { mode: root.dataset.mode });
        placeHud(root, root.dataset.mode);
        return view;
    };

    // The rail clamp is applied on mount and on viewport resize, not only in
    // CSS: a short window must never push the actions below the send form.
    function placeHud(element, mode) {
        if (!element?.style) {
            return;
        }
        if (mode === 'rail') {
            const geometry = clampHudGeometry(
                { top: 76, height: (window.innerHeight || 800) - 160 },
                { width: window.innerWidth || 1280, height: window.innerHeight || 800 },
            );
            element.style.top = `${geometry.top}px`;
            element.style.maxHeight = `${geometry.height}px`;
        } else {
            element.style.top = '';
            element.style.maxHeight = '';
        }
    }

    root.addEventListener('click', (event) => {
            const turnToggle = event.target.closest?.('[data-neoterra-hud-turn-toggle]');
            if (turnToggle) {
                turnSummaryOpen = turnToggle.getAttribute('aria-expanded') !== 'true';
                turnToggle.setAttribute('aria-expanded', turnSummaryOpen ? 'true' : 'false');
                const icon = turnToggle.querySelector('i');
                icon?.classList?.toggle('fa-chevron-down', turnSummaryOpen);
                icon?.classList?.toggle('fa-chevron-right', !turnSummaryOpen);
                const list = root.querySelector('.neoterra-hud-turn-list');
                if (list) {
                    list.hidden = !turnSummaryOpen;
                }
                return;
            }
            if (event.target.closest?.('[data-neoterra-hud-toggle]')) {
                const collapsed = root.dataset.collapsed === 'true';
                expandedByHand = collapsed;
                root.dataset.collapsed = collapsed ? 'false' : 'true';
                const inner = root.querySelector('.neoterra-hud-inner');
                if (inner) {
                    inner.dataset.collapsed = root.dataset.collapsed;
                }
                const button = root.querySelector('[data-neoterra-hud-toggle]');
                button?.setAttribute('aria-expanded', collapsed ? 'true' : 'false');
                try {
                    onToggleCollapsed?.(!collapsed);
                } catch (error) {
                    logger.debug('Could not persist the HUD collapse state', error);
                }
                return;
            }
            const downtime = event.target.closest?.('[data-neoterra-hud-downtime-action]')
                ?.dataset.neoterraHudDowntimeAction;
            if (downtime) {
                try {
                    onAction?.(`downtime:${downtime}`);
                } catch (error) {
                    logger.warn('HUD downtime action failed', error);
                }
                return;
            }
            const action = event.target.closest?.('[data-neoterra-hud-action]')?.dataset.neoterraHudAction;
            if (action) {
                try {
                    onAction?.(action);
                } catch (error) {
                    logger.warn('HUD action failed', error);
                }
            }
        }, { signal: controller.signal });
    window.addEventListener('resize', () => paint(), { signal: controller.signal });

    const view = paint();
    return {
        root: () => root,
        refresh: paint,
        getView: buildView,
        visible: Boolean(view?.visible),
        dispose: () => {
            controller.abort();
            root?.remove?.();
            root = null;
        },
    };
}

export function disposeHud() {
    document.getElementById('neoterra-hud')?.remove();
}
