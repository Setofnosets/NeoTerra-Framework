/**
 * Season menu UI.
 *
 * The panel renders the six playable entries plus the disabled S5 notice, an
 * identity step (custom persona or canon character), and a replace-world
 * confirmation. All state text comes from `src/flows/season-start.js`; this
 * module owns only markup and DOM events.
 */

import { createLogger } from '../core/logger.js';
import { resolveActiveChatId } from '../core/live-context.js';
import { loadRegistry } from '../data/registry.js';
import { directorCardStatus, downloadDirectorCard } from './director-card.js';
import { buildPlayerCardInstruction } from '../data/player-card.js';
import { avatarMarkup, initAvatars, initialsFor } from './avatar.js';
import {
    buildIdentityFacets,
    buildIdentityTiles,
    describeIdentityCount,
    filterIdentityTiles,
    normalizeIdentityFilter,
} from './identity-grid.js';
import { applyUiPreset, UI_PRESETS } from '../core/defaults.js';
import { getSettings, saveSettings } from '../core/settings.js';
import {
    SeasonStartError,
    applyCharacterFocus,
    buildGuestWarning,
    buildIdentityChoices,
    buildSeasonMenuEntries,
    enterSeason,
    filterSeasonEntriesByCharacter,
    getSeasonMenuEntries,
    mergePendingIdentity,
    resolveCharacterQuery,
} from '../flows/season-start.js';

const logger = createLogger('season-menu');

const VIEW = Object.freeze({
    LIST: 'list',
    IDENTITY: 'identity',
    CONFIRM: 'confirm',
});

let mounted = null;

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/** Minimal HTML escaping for every interpolated string. */
export function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function roleBadgeClass(playerRole) {
    if (playerRole === 'villain') {
        return 'neoterra-badge neoterra-badge-danger';
    }
    if (playerRole === 'hero') {
        return 'neoterra-badge neoterra-badge-accent';
    }
    return 'neoterra-badge';
}

function renderSeasonCard(entry) {
    const threatText = entry.mainThreatNames.length > 0
        ? entry.mainThreatNames.join(', ')
        : entry.sandbox ? 'No fixed threat' : 'None declared';
    const notice = entry.disabledReason ?? entry.notice ?? '';

    return `
    <article class="neoterra-season-card${entry.disabled ? ' is-disabled' : ''}"
        data-neoterra-season-card data-season-id="${escapeHtml(entry.id)}"
        aria-disabled="${entry.disabled ? 'true' : 'false'}">
        <header class="neoterra-season-card-header">
            <h4 class="neoterra-season-title">${escapeHtml(entry.title)}</h4>
            <span class="${roleBadgeClass(entry.playerRole)}">${escapeHtml(entry.playerRoleLabel)}</span>
        </header>
        <p class="neoterra-season-era">${escapeHtml(entry.era)}</p>
        <p class="neoterra-season-premise">${escapeHtml(entry.premise)}</p>
        <dl class="neoterra-season-facts">
            <div><dt>Main threat</dt><dd>${escapeHtml(threatText)}</dd></div>
            <div><dt>Cast</dt><dd>${escapeHtml(entry.castLabel)}</dd></div>
            <div><dt>Start</dt><dd>${escapeHtml(entry.startLocationName ?? entry.startLocationId ?? 'Unknown')}</dd></div>
        </dl>
        ${notice ? `<p class="neoterra-season-notice">${escapeHtml(notice)}</p>` : ''}
        <p class="neoterra-season-content-note">${escapeHtml(entry.contentNotice)}</p>
        <button type="button" class="menu_button neoterra-season-enter"
            data-neoterra-season-select="${escapeHtml(entry.id)}"
            ${entry.disabled ? 'disabled' : ''}>
            ${escapeHtml(entry.disabled ? 'Coming later' : entry.playAsLabel ?? 'Enter season')}
        </button>
    </article>`;
}

/**
 * Pure reader for the selected identity radio. `value` carries the identity
 * kind and `data-character-id` carries the registry id for canon options; the
 * `neoterraCharacterId` dataset key never existed, so reading it always
 * produced `INVALID_IDENTITY`.
 */
export function readIdentityRadio(radio) {
    if (!radio || typeof radio !== 'object') {
        return { identity: undefined, characterId: null };
    }
    const raw = radio.dataset?.characterId ?? radio.getAttribute?.('data-character-id') ?? '';
    const characterId = String(raw).trim();
    return {
        identity: radio.value || undefined,
        characterId: characterId.length > 0 ? characterId : null,
    };
}

function tileMarkup(tile, option, { selected, visible }) {
    const portrait = tile.custom
        ? `<span class="neoterra-avatar neoterra-avatar-lg" data-neoterra-avatar data-avatar-source="initials">
            <span class="neoterra-avatar-fallback" aria-hidden="true">${escapeHtml(initialsFor('You'))}</span>
        </span>`
        : avatarMarkup(tile.characterId, { size: 'lg', name: tile.name });
    const flag = tile.guest
        ? '<span class="neoterra-identity-flag is-guest">Guest</span>'
        : tile.nonCanon
            ? '<span class="neoterra-identity-flag">Non-canon</span>'
            : tile.isDefault && !tile.custom
                ? '<span class="neoterra-identity-flag is-default">Default</span>'
                : '';
    return `
    <label class="neoterra-identity-option neoterra-identity-tile${tile.guest ? ' is-guest' : ''}${selected ? ' is-selected' : ''}"
        data-neoterra-identity-option="${escapeHtml(tile.key)}" data-identity-key="${escapeHtml(tile.key)}"
        data-guest="${tile.guest ? 'true' : 'false'}" data-side="${escapeHtml(tile.side)}"
        title="${escapeHtml(`${tile.name} — ${tile.detail}`)}"${visible ? '' : ' hidden'}>
        <input type="radio" class="neoterra-visually-hidden" name="neoterra-identity" value="${escapeHtml(option.identity)}"
            data-neoterra-identity data-character-id="${escapeHtml(option.characterId ?? '')}"
            ${option.guest ? `data-guest-character-id="${escapeHtml(option.characterId ?? '')}" data-home-season="${escapeHtml(option.homeSeasonId ?? '')}"` : ''}
            ${selected ? 'checked' : ''}>
        <span class="neoterra-identity-portrait" aria-hidden="true">${portrait}</span>
        <span class="neoterra-identity-label">${escapeHtml(tile.name)}</span>
        <span class="neoterra-identity-detail">${escapeHtml(tile.custom ? 'Write your own' : tile.side)}</span>
        ${flag}
    </label>`;
}

function chipMarkup(attr, id, label, count, pressed) {
    return `<button type="button" class="neoterra-identity-chip" ${attr}="${escapeHtml(id)}"
        aria-pressed="${pressed ? 'true' : 'false'}">${escapeHtml(label)}${count === null ? '' : ` <span class="neoterra-identity-chip-count">${count}</span>`}</button>`;
}

function renderIdentityToolbar(tiles, filter, result) {
    const facets = buildIdentityFacets(tiles);
    const groupChips = facets.groups.length > 0
        ? [chipMarkup('data-neoterra-grid-group', 'all', 'All', result.total, filter.group === 'all'),
            ...facets.groups.map((group) => chipMarkup('data-neoterra-grid-group', group.id, group.label, group.count, filter.group === group.id))].join('')
        : '';
    const sideChips = facets.sides.length > 0
        ? [chipMarkup('data-neoterra-grid-side', 'all', 'Any side', null, filter.side === 'all'),
            ...facets.sides.map((side) => chipMarkup('data-neoterra-grid-side', side.id, side.label, side.count, filter.side === side.id))].join('')
        : '';
    return `
    <div class="neoterra-identity-toolbar" data-neoterra-grid-toolbar>
        <label class="neoterra-field neoterra-identity-search">
            <span class="neoterra-visually-hidden">Search characters</span>
            <input type="search" data-neoterra-grid-search value="${escapeHtml(filter.query)}"
                placeholder="Search by name, alias or form" autocomplete="off" spellcheck="false">
        </label>
        ${groupChips || sideChips ? `
        <div class="neoterra-identity-chips">
            ${groupChips ? `<div class="neoterra-identity-chip-group" role="group" aria-label="Show">${groupChips}</div>` : ''}
            ${sideChips ? `<div class="neoterra-identity-chip-group" role="group" aria-label="Side">${sideChips}</div>` : ''}
        </div>` : ''}
        <p class="neoterra-hint neoterra-identity-count" data-neoterra-grid-count aria-live="polite">${escapeHtml(describeIdentityCount(result))}</p>
    </div>`;
}

function renderGuestWarning(guestWarning, acknowledged) {
    if (!guestWarning) {
        return '';
    }
    return `
        <section class="neoterra-guest-warning" data-neoterra-guest-warning role="alert">
            <h5>Non-canon guest: ${escapeHtml(guestWarning.displayName)}</h5>
            <p>${escapeHtml(guestWarning.eraMismatch ?? 'This character belongs to another season.')}</p>
            <p>${escapeHtml(guestWarning.canonBeatPolicy)}</p>
            <label class="neoterra-field neoterra-guest-ack">
                <input type="checkbox" data-neoterra-guest-ack ${acknowledged ? 'checked' : ''}>
                <span>${escapeHtml(guestWarning.acknowledgment)}</span>
            </label>
        </section>`;
}

/** Sticky footer: who you are playing, the guest warning, and Begin. */
export function renderIdentityFooter({ selected, guestWarning = null, acknowledged = false }) {
    const name = selected?.identity === 'canon'
        ? (selected.displayName ?? selected.characterId)
        : 'a custom persona';
    const blocked = selected?.guest === true && !acknowledged;
    return `
        ${renderGuestWarning(guestWarning, acknowledged)}
        <div class="neoterra-identity-footer-row">
            <p class="neoterra-identity-selected" data-neoterra-identity-selected>
                <span>Playing as</span> <strong>${escapeHtml(name)}</strong>
                ${blocked ? '<span class="neoterra-hint">Tick the guest notice to begin.</span>' : ''}
            </p>
            <div class="neoterra-season-actions">
                <button type="button" class="menu_button neoterra-cancel" data-neoterra-identity-cancel>Cancel</button>
                <button type="submit" class="menu_button neoterra-primary" data-neoterra-identity-confirm
                    ${blocked ? 'disabled' : ''}>Begin season</button>
            </div>
        </div>`;
}

/** A canon selection gets the matching card instruction (text only). */
export function renderPlayerCardHint(entry, selected) {
    // There is no world yet, so this is text only: the download/copy actions
    // live in the Codex.
    if (selected?.identity !== 'canon' || selected?.guest === true) {
        return '';
    }
    const instruction = buildPlayerCardInstruction({
        displayName: selected.displayName,
        seasonTitle: entry.title,
        locationName: null,
    });
    return `
        <div class="neoterra-identity-card-hint" data-neoterra-identity-card-hint>
            <p data-neoterra-player-card-instruction>${escapeHtml(instruction)}</p>
            <button type="button" class="menu_button" data-neoterra-copy-player-card-instruction>Copy</button>
        </div>`;
}

export function renderIdentityStep({
    entry,
    choices,
    error,
    guestWarning = null,
    acknowledged = false,
    selectedCharacterId = null,
    registry = null,
    filter = null,
}) {
    const options = choices.options ?? [];
    const selected = selectedCharacterId
        ? options.find((option) => (option.characterId ?? null) === (selectedCharacterId === 'custom' ? null : selectedCharacterId)) ?? null
        : options.find((option) => option.isDefault) ?? null;
    const tiles = buildIdentityTiles(options, registry);
    const normalizedFilter = normalizeIdentityFilter(filter ?? {});
    const result = filterIdentityTiles(tiles, normalizedFilter);
    const tileHtml = options.map((option, index) => tileMarkup(tiles[index], option, {
        selected: option === selected,
        visible: result.visibleKeys.has(tiles[index].key),
    })).join('');
    const customSelected = selected?.identity === 'custom';

    return `
    <section class="neoterra-season-identity" data-neoterra-identity-step
        data-season-id="${escapeHtml(entry.id)}">
        <button type="button" class="menu_button neoterra-back" data-neoterra-identity-back>Back</button>
        <h4>Choose your identity — ${escapeHtml(entry.title)}</h4>
        <p class="neoterra-season-era">${escapeHtml(entry.era)} · ${escapeHtml(entry.playerRoleLabel)}</p>
        ${error ? `<p class="neoterra-error" role="alert">${escapeHtml(error)}</p>` : ''}
        <form data-neoterra-identity-form>
            ${renderIdentityToolbar(tiles, normalizedFilter, result)}
            <fieldset class="neoterra-identity-options neoterra-identity-grid" data-neoterra-identity-grid>
                <legend class="neoterra-visually-hidden">Player identity</legend>
                ${tileHtml}
            </fieldset>
            <p class="neoterra-empty" data-neoterra-grid-empty${result.shown === 0 && result.total > 0 ? '' : ' hidden'}>No character matches. Clear the search or a filter chip.</p>
            <div class="neoterra-identity-persona" data-neoterra-persona-fields${customSelected ? '' : ' hidden'}>
                <label class="neoterra-field">
                    <span>Display name (custom persona)</span>
                    <input type="text" data-neoterra-persona-name placeholder="The Player">
                </label>
                <label class="neoterra-field">
                    <span>Persona notes (optional)</span>
                    <textarea rows="2" data-neoterra-persona-notes placeholder="Who are you in Neo Terra?"></textarea>
                </label>
            </div>
            <div class="neoterra-identity-hint-host" data-neoterra-identity-hint-host>${renderPlayerCardHint(entry, selected)}</div>
            <div class="neoterra-identity-footer" data-neoterra-identity-footer>
                ${renderIdentityFooter({ selected, guestWarning, acknowledged })}
            </div>
        </form>
    </section>`;
}

function renderConfirmStep({ entry, identity, error }) {
    const label = identity.identity === 'canon'
        ? `play as ${identity.displayName}`
        : 'use a custom persona';
    return `
    <section class="neoterra-season-confirm" data-neoterra-confirm-step
        data-season-id="${escapeHtml(entry.id)}">
        <h4>Replace this chat's world?</h4>
        <p>This chat already has a Neo Terra world. Continuing will ${escapeHtml(label)} in
            <strong>${escapeHtml(entry.title)}</strong> and replace the existing world state.</p>
        ${error ? `<p class="neoterra-error" role="alert">${escapeHtml(error)}</p>` : ''}
        <div class="neoterra-season-actions">
            <button type="button" class="menu_button neoterra-cancel" data-neoterra-confirm-cancel>Keep current world</button>
            <button type="button" class="menu_button neoterra-danger" data-neoterra-confirm-replace>Replace and begin</button>
        </div>
    </section>`;
}

function hostLabelFor(ctx) {
    if (!ctx || typeof ctx !== 'object') {
        return null;
    }
    const name2 = typeof ctx.name2 === 'string' ? ctx.name2.trim() : '';
    if (name2.length > 0) {
        return name2;
    }
    const characters = Array.isArray(ctx.characters) ? ctx.characters : [];
    const characterId = ctx.characterId;
    if (characterId !== undefined && characterId !== null) {
        const character = characters.find((candidate) => candidate && (
            candidate.id === characterId
            || candidate.avatar === characterId
            || String(candidate.id) === String(characterId)
        ));
        if (typeof character?.name === 'string' && character.name.length > 0) {
            return character.name;
        }
    }
    const groups = Array.isArray(ctx.groups) ? ctx.groups : [];
    const group = groups.find((candidate) => String(candidate?.id) === String(ctx.groupId));
    return typeof group?.name === 'string' && group.name.length > 0 ? group.name : null;
}

export function renderSetupStrip(setup) {
    if (!setup) {
        return '';
    }
    const directorInstalled = (setup.directorInstalled ?? setup.installed) === true;
    const modeLabels = {
        director: 'Director / narrator',
        group: 'Group chat',
        solo: 'Solo hot-swap',
    };
    const modeLabel = modeLabels[setup.mode] ?? setup.mode ?? 'Director / narrator';
    const hostLabel = setup.hostName
        || (setup.chatId ? 'Current chat' : null)
        || 'No chat open — open a character or group chat first';
    const narratorLabel = setup.mode === 'solo'
        ? `Canon card${setup.hostName ? ` — ${setup.hostName}` : ''}`
        : directorInstalled
            ? 'Director card — installed'
            : 'Director card — not installed';
    const needsDirectorCard = setup.mode !== 'solo' && !directorInstalled;
    const download = needsDirectorCard
        ? `<button type="button" class="menu_button" data-neoterra-download-director>Download Director card</button>`
        : '';
    const instructions = needsDirectorCard
        ? `<p class="neoterra-setup-hint">Import it in SillyTavern: <strong>Characters → Import character → select the downloaded file</strong>. Then select the card, start a new chat, and enter a season. Solo mode uses the canon card instead.</p>`
        : '';
    const notice = setup.notice
        ? `<p class="neoterra-setup-notice" role="status">${escapeHtml(setup.notice)}</p>`
        : '';

    return `
    <section class="neoterra-setup" data-neoterra-setup>
        <div class="neoterra-setup-row">
            <div class="neoterra-setup-fact">
                <span>Host chat</span>
                <strong>${escapeHtml(hostLabel)}</strong>
            </div>
            <div class="neoterra-setup-fact">
                <span>Narrator</span>
                <strong>${escapeHtml(narratorLabel)}</strong>
            </div>
            <div class="neoterra-setup-fact">
                <span>Mode</span>
                <strong>${escapeHtml(modeLabel)}</strong>
            </div>
            ${download}
        </div>
        ${instructions}
        ${notice}
    </section>`;
}

export function renderSeasonMenuMarkup(entries, options = {}) {
    const {
        view = VIEW.LIST,
        selectedEntry = null,
        identityChoices = null,
        identity = null,
        error = null,
        characterFilter = '',
        loading = false,
        setup = null,
        guestWarning = null,
        guestAcknowledged = false,
        selectedCharacterId = null,
        registry = null,
        identityFilter = null,
    } = options;

    if (view === VIEW.IDENTITY && selectedEntry && identityChoices) {
        return renderIdentityStep({
            entry: selectedEntry,
            choices: identityChoices,
            error,
            guestWarning,
            acknowledged: guestAcknowledged,
            selectedCharacterId,
            registry,
            filter: identityFilter,
        });
    }
    if (view === VIEW.CONFIRM && selectedEntry && identity) {
        return renderConfirmStep({ entry: selectedEntry, identity, error });
    }

    const cards = entries.map(renderSeasonCard).join('');
    return `
    <div class="neoterra-season-menu" data-neoterra-season-menu>
        ${renderSetupStrip(setup)}
        <div class="neoterra-season-toolbar">
            <label class="neoterra-field neoterra-character-first">
                <span>Find a season by character</span>
                <input type="search" data-neoterra-character-filter
                    value="${escapeHtml(characterFilter)}"
                    placeholder="Find a season by character (name or alias)"
                    title="Type a character name or alias to see the seasons where they are on the roster. Sandbox always stays available."
                    autocomplete="off">
            </label>
            <button type="button" class="menu_button" data-neoterra-season-refresh>Refresh</button>
        </div>
        <div class="neoterra-season-presets" role="group" aria-label="Play style presets"
            aria-describedby="neoterra-preset-help">
            <span class="neoterra-season-presets-label">Play style</span>
            ${UI_PRESETS.map((preset) => `
            <button type="button" class="neoterra-preset-button" data-neoterra-preset="${escapeHtml(preset.id)}"
                title="${escapeHtml(preset.description)}">${escapeHtml(preset.label)}</button>`).join('')}
            <p class="neoterra-hint neoterra-season-presets-help" id="neoterra-preset-help">${UI_PRESETS.map((preset) => `<span><strong>${escapeHtml(preset.label)}</strong>: ${escapeHtml(preset.description)}</span>`).join(' ')}</p>
        </div>
        ${error ? `<p class="neoterra-error" role="alert">${escapeHtml(error)}</p>` : ''}
        ${loading ? '<p class="neoterra-loading">Loading seasons…</p>' : ''}
        ${cards.length > 0 ? `<div class="neoterra-season-grid">${cards}</div>`
            : '<p class="neoterra-empty">No season matches that character.</p>'}
    </div>`;
}

function getContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() ?? null;
    } catch (error) {
        logger.warn('Could not read SillyTavern context', error);
        return null;
    }
}

/**
 * Mount the season menu into a container (the Season tab panel).
 *
 * @param {{
 *   root: HTMLElement,
 *   ctx?: object,
 *   onStart?: Function,
 *   onEntered?: Function,
 * }} options
 */
export async function mountSeasonMenu(options = {}) {
    if (!hasDom()) {
        return null;
    }
    const root = options.root;
    if (!root) {
        throw new TypeError('mountSeasonMenu requires a root element');
    }
    disposeSeasonMenu();

    const ctx = options.ctx ?? getContext();
    const resolveContext = typeof options.getContext === 'function'
        ? options.getContext
        : getContext;
    const controller = new AbortController();
    const state = {
        entries: [],
        registry: null,
        seasons: null,
        view: VIEW.LIST,
        selectedEntry: null,
        identityChoices: null,
        identity: null,
        characterFilter: '',
        error: null,
        busy: false,
        guestWarning: null,
        guestAcknowledged: false,
        selectedCharacterId: null,
        identityFilter: { query: '', group: 'all', side: 'all' },
        setupNotice: typeof options.notice === 'string' && options.notice.length > 0
            ? options.notice
            : null,
        directorDownloading: false,
        ctx,
        getContext: resolveContext,
        controller,
        root,
        onStart: typeof options.onStart === 'function' ? options.onStart : null,
        onEntered: typeof options.onEntered === 'function' ? options.onEntered : null,
        onKeepCurrentWorld: typeof options.onKeepCurrentWorld === 'function'
            ? options.onKeepCurrentWorld
            : null,
    };
    mounted = state;

    const paint = () => {
        if (mounted !== state || !root.isConnected) {
            return;
        }
        const liveCtx = state.getContext?.() ?? state.ctx ?? getContext();
        const entries = state.characterFilter
            ? filterSeasonEntriesByCharacter(state.entries, state.characterFilter, {
                registry: state.registry,
                seasons: state.seasons,
            })
            : state.entries;
        // A repaint replaces the inputs; keep the caret in a search box the
        // player is typing into.
        const active = typeof document === 'undefined' ? null : document.activeElement;
        const refocus = active && root.contains(active) && active.matches?.('[data-neoterra-character-filter]')
            ? { selector: '[data-neoterra-character-filter]', caret: active.selectionStart }
            : null;
        root.innerHTML = renderSeasonMenuMarkup(entries, {
            registry: state.registry,
            identityFilter: state.identityFilter,
            view: state.view,
            selectedEntry: state.selectedEntry,
            identityChoices: state.identityChoices,
            identity: state.identity,
            error: state.error,
            characterFilter: state.characterFilter,
            loading: state.busy,
            guestWarning: state.guestWarning,
            guestAcknowledged: state.guestAcknowledged,
            selectedCharacterId: state.selectedCharacterId,
            setup: state.view === VIEW.LIST
                ? (() => {
                    const status = directorCardStatus(liveCtx);
                    return {
                        mode: liveCtx?.extensionSettings?.neoterra?.castMode ?? 'director',
                        hostName: hostLabelFor(liveCtx),
                        chatId: resolveActiveChatId(liveCtx),
                        directorInstalled: status.installed,
                        directorName: status.name,
                        directorAvatar: status.avatar,
                        notice: state.setupNotice,
                    };
                })()
                : null,
        });
        if (refocus) {
            const input = root.querySelector(refocus.selector);
            if (input) {
                input.focus();
                const caret = refocus.caret ?? input.value.length;
                input.setSelectionRange?.(caret, caret);
            }
        }
    };

    /** Visible tiles for the current identity options. */
    const identityTiles = () => buildIdentityTiles(state.identityChoices?.options ?? [], state.registry);

    /** Apply search + chips to the rendered grid without repainting it. */
    const applyIdentityFilter = () => {
        const tiles = identityTiles();
        const filter = normalizeIdentityFilter(state.identityFilter);
        const result = filterIdentityTiles(tiles, filter);
        for (const tile of root.querySelectorAll('[data-identity-key]')) {
            tile.hidden = !result.visibleKeys.has(tile.dataset.identityKey);
        }
        for (const chip of root.querySelectorAll('[data-neoterra-grid-group]')) {
            chip.setAttribute('aria-pressed', chip.dataset.neoterraGridGroup === filter.group ? 'true' : 'false');
        }
        for (const chip of root.querySelectorAll('[data-neoterra-grid-side]')) {
            chip.setAttribute('aria-pressed', chip.dataset.neoterraGridSide === filter.side ? 'true' : 'false');
        }
        const count = root.querySelector('[data-neoterra-grid-count]');
        if (count) {
            count.textContent = describeIdentityCount(result);
        }
        const empty = root.querySelector('[data-neoterra-grid-empty]');
        if (empty) {
            empty.hidden = !(result.shown === 0 && result.total > 0);
        }
    };

    /**
     * Refresh the parts of the identity step that depend on the selection (the
     * footer, the card hint, the persona fields, the tile highlight) in place,
     * so the grid keeps its scroll position and focus.
     */
    const syncIdentitySelection = ({ refocusAck = false } = {}) => {
        const options = state.identityChoices?.options ?? [];
        const key = state.selectedCharacterId;
        const selected = key
            ? options.find((option) => (option.characterId ?? null) === (key === 'custom' ? null : key)) ?? null
            : options.find((option) => option.isDefault) ?? null;
        for (const tile of root.querySelectorAll('[data-identity-key]')) {
            const input = tile.querySelector('input[type="radio"]');
            tile.classList.toggle('is-selected', input?.checked === true);
        }
        const footer = root.querySelector('[data-neoterra-identity-footer]');
        if (footer) {
            footer.innerHTML = renderIdentityFooter({
                selected,
                guestWarning: state.guestWarning,
                acknowledged: state.guestAcknowledged,
            });
        }
        const hint = root.querySelector('[data-neoterra-identity-hint-host]');
        if (hint && state.selectedEntry) {
            hint.innerHTML = renderPlayerCardHint(state.selectedEntry, selected);
        }
        const persona = root.querySelector('[data-neoterra-persona-fields]');
        if (persona) {
            persona.hidden = selected?.identity !== 'custom';
        }
        if (refocusAck) {
            root.querySelector('[data-neoterra-guest-ack]')?.focus();
        }
    };

    /** Select a tile by key (used by Enter in the search box). */
    const selectTile = (key) => {
        const radio = [...root.querySelectorAll('[data-identity-key]')]
            .find((tile) => tile.dataset.identityKey === key)
            ?.querySelector('input[type="radio"]');
        if (!radio) {
            return;
        }
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
        radio.focus();
    };

    const load = async () => {
        state.busy = true;
        state.error = null;
        paint();
        try {
            const [entries, registry, seasons] = await Promise.all([
                getSeasonMenuEntries({ fetchImpl: options.fetchImpl }),
                loadRegistry({ fetchImpl: options.fetchImpl }),
                options.seasons
                    ? Promise.resolve(options.seasons)
                    : import('../data/seasons.js').then((module) => module.loadSeasonDefinitions({ fetchImpl: options.fetchImpl })),
            ]);
            state.entries = entries;
            state.registry = registry;
            state.seasons = seasons;
            await initAvatars({ registry, ctx: state.getContext?.() ?? state.ctx ?? null });
        } catch (error) {
            state.error = error?.message ?? String(error);
            state.entries = [];
            logger.warn('Could not load the season menu', error);
        } finally {
            state.busy = false;
            paint();
        }
    };

    const selectedRadio = () => root.querySelector(
        'input[name="neoterra-identity"]:checked',
    );

    const handleDirectorDownload = async () => {
        if (state.directorDownloading) {
            return;
        }
        state.directorDownloading = true;
        state.error = null;
        state.setupNotice = 'Preparing the Director card…';
        paint();
        try {
            await downloadDirectorCard();
            state.setupNotice = 'Director card downloaded. Import it via Characters → Import character.';
        } catch (error) {
            state.error = error?.message ?? String(error);
            state.setupNotice = null;
            logger.warn('Could not download the Director card', error);
        } finally {
            state.directorDownloading = false;
            paint();
        }
    };

    const beginSeason = async (confirmReplace) => {
        const entry = state.selectedEntry;
        const radio = selectedRadio();
        const { identity: radioIdentity, characterId } = readIdentityRadio(radio);
        const nameInput = root.querySelector('[data-neoterra-persona-name]');
        const notesInput = root.querySelector('[data-neoterra-persona-notes]');
        // The confirmation view has no identity inputs: carry the captured
        // selection forward instead of rebuilding it from missing fields.
        const identity = mergePendingIdentity(
            state.view === VIEW.CONFIRM ? state.identity : null,
            {
                identity: radioIdentity,
                characterId: characterId || undefined,
                displayName: nameInput?.value?.trim() || undefined,
                personaNotes: notesInput?.value?.trim() || undefined,
                warningAccepted: state.guestAcknowledged === true ? true : undefined,
            },
        );

        state.busy = true;
        state.error = null;
        state.identity = identity;
        paint();
        try {
            const liveCtx = state.getContext?.() ?? state.ctx ?? getContext();
            const start = state.onStart ?? enterSeason;
            const allowGuests = liveCtx?.extensionSettings?.neoterra?.identity?.allowGuests === true;
            const result = await start({
                id: entry.id,
                identity,
                mode: liveCtx?.extensionSettings?.neoterra?.castMode ?? 'director',
                ctx: liveCtx,
                chatId: resolveActiveChatId(liveCtx),
                confirmReplace,
                allowGuests,
                guestCanonBeats: liveCtx?.extensionSettings?.neoterra?.identity?.guestCanonBeats ?? 'adapt',
            });
            state.busy = false;
            state.view = VIEW.LIST;
            state.selectedEntry = null;
            state.identityChoices = null;
            state.identity = null;
            state.guestWarning = null;
            state.guestAcknowledged = false;
            state.selectedCharacterId = null;
            paint();
            state.onEntered?.(result);
        } catch (error) {
            state.busy = false;
            if (error instanceof SeasonStartError && error.code === 'EXISTING_WORLD') {
                state.identity = identity;
                state.view = VIEW.CONFIRM;
            } else {
                state.error = error?.message ?? String(error);
            }
            paint();
        }
    };

    root.addEventListener('click', (event) => {
        const target = event.target;
        const copyPlayerCard = target.closest?.('[data-neoterra-copy-player-card-instruction]');
        if (copyPlayerCard) {
            const hint = copyPlayerCard.closest?.('[data-neoterra-identity-card-hint]');
            const instruction = hint
                ?.querySelector?.('[data-neoterra-player-card-instruction]')
                ?.textContent?.trim() ?? '';
            const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;
            if (instruction.length > 0 && typeof clipboard?.writeText === 'function') {
                try {
                    Promise.resolve(clipboard.writeText(instruction)).catch(() => {});
                } catch {
                    // Clipboard unavailable: the text stays selectable in place.
                }
            }
            return;
        }
        if (target.closest?.('[data-neoterra-season-refresh]')) {
            load();
            return;
        }
        const presetId = target.closest?.('[data-neoterra-preset]')?.dataset.neoterraPreset;
        if (presetId) {
            const liveCtx = state.getContext?.() ?? state.ctx ?? getContext();
            try {
                const next = applyUiPreset(getSettings(liveCtx), presetId);
                saveSettings(liveCtx, next);
                const preset = UI_PRESETS.find((entry) => entry.id === presetId);
                state.setupNotice = preset
                    ? `Preset applied: ${preset.label}. ${preset.description}`
                    : 'Preset applied.';
            } catch (error) {
                state.error = error?.message ?? String(error);
                logger.warn('Could not apply the UI preset', error);
            }
            paint();
            return;
        }
        if (target.closest?.('[data-neoterra-download-director]')) {
            void handleDirectorDownload();
            return;
        }
        const seasonId = target.closest?.('[data-neoterra-season-select]')?.dataset.neoterraSeasonSelect;
        if (seasonId) {
            const entry = state.entries.find((candidate) => candidate.id === seasonId);
            if (!entry || entry.disabled) {
                return;
            }
            state.selectedEntry = entry;
            state.identityChoices = applyCharacterFocus(
                buildIdentityChoices(
                    state.seasons?.[seasonId] ?? {
                        id: seasonId,
                        roster: [],
                        allowAnyCharacter: entry.sandbox,
                    },
                    {
                        registry: state.registry,
                        allowGuests: (state.getContext?.() ?? state.ctx)?.extensionSettings?.neoterra?.identity?.allowGuests === true,
                    },
                ),
                resolveCharacterQuery(state.registry, state.characterFilter).focusId ?? '',
            );
            state.identityFilter = { query: '', group: 'all', side: 'all' };
            state.selectedCharacterId = null;
            state.guestWarning = null;
            state.guestAcknowledged = false;
            state.view = VIEW.IDENTITY;
            state.error = null;
            paint();
            return;
        }
        const groupChip = target.closest?.('[data-neoterra-grid-group]');
        if (groupChip) {
            state.identityFilter = {
                ...state.identityFilter,
                group: groupChip.dataset.neoterraGridGroup,
            };
            applyIdentityFilter();
            return;
        }
        const sideChip = target.closest?.('[data-neoterra-grid-side]');
        if (sideChip) {
            state.identityFilter = {
                ...state.identityFilter,
                side: sideChip.dataset.neoterraGridSide,
            };
            applyIdentityFilter();
            return;
        }
        if (target.closest?.('[data-neoterra-identity-back]')
            || target.closest?.('[data-neoterra-identity-cancel]')) {
            state.view = VIEW.LIST;
            state.selectedEntry = null;
            state.identityChoices = null;
            state.identity = null;
            state.error = null;
            paint();
            return;
        }
        if (target.closest?.('[data-neoterra-confirm-cancel]')) {
            // With a live world, leaving the replace prompt must return to
            // Session Home. The fallback keeps the old in-menu behaviour for
            // callers that mount the menu without a host callback.
            if (state.onKeepCurrentWorld) {
                state.onKeepCurrentWorld();
                return;
            }
            state.view = VIEW.IDENTITY;
            state.error = null;
            paint();
            return;
        }
        if (target.closest?.('[data-neoterra-confirm-replace]')) {
            beginSeason(true);
        }
    }, { signal: controller.signal });

    root.addEventListener('submit', (event) => {
        if (event.target.matches?.('[data-neoterra-identity-form]')) {
            event.preventDefault();
            beginSeason(false);
        }
    }, { signal: controller.signal });

    root.addEventListener('input', (event) => {
        const gridSearch = event.target.closest?.('[data-neoterra-grid-search]');
        if (gridSearch) {
            state.identityFilter = { ...state.identityFilter, query: gridSearch.value };
            applyIdentityFilter();
            return;
        }
        const filter = event.target.closest?.('[data-neoterra-character-filter]');
        if (!filter) {
            return;
        }
        state.characterFilter = filter.value.trim();
        paint();
    }, { signal: controller.signal });

    root.addEventListener('keydown', (event) => {
        // Enter in the search box picks the first match instead of submitting
        // the form (which would begin the season).
        if (event.key !== 'Enter' || !event.target.matches?.('[data-neoterra-grid-search]')) {
            return;
        }
        event.preventDefault();
        const { visibleKeys } = filterIdentityTiles(identityTiles(), state.identityFilter);
        const first = identityTiles().find((tile) => !tile.custom && visibleKeys.has(tile.key));
        if (first) {
            selectTile(first.key);
        }
    }, { signal: controller.signal });

    root.addEventListener('change', (event) => {
        if (event.target.matches?.('[data-neoterra-guest-ack]')) {
            state.guestAcknowledged = event.target.checked === true;
            syncIdentitySelection({ refocusAck: true });
            return;
        }
        const radio = event.target.closest?.('[data-neoterra-identity]');
        if (!radio) {
            return;
        }
        const option = (state.identityChoices?.options ?? [])
            .find((candidate) => candidate.characterId === (radio.dataset?.characterId || null));
        const guest = option?.guest === true;
        state.guestWarning = guest
            ? buildGuestWarning(
                (state.registry?.entries ?? []).find((entry) => entry.id === option.characterId) ?? null,
                state.seasons?.[state.selectedEntry?.id] ?? state.selectedEntry,
            )
            : null;
        state.selectedCharacterId = radio.dataset?.characterId || 'custom';
        if (!guest) {
            state.guestAcknowledged = false;
        }
        syncIdentitySelection();
    }, { signal: controller.signal });

    await load();
    state.handle = { refresh: load, state, root };
    return { refresh: load, state };
}

/** Reload the mounted menu. Returns null when no menu is mounted. */
export function refreshSeasonMenu() {
    return mounted?.handle?.refresh?.() ?? null;
}

export function getSeasonMenuState() {
    if (!mounted) {
        return null;
    }
    return {
        view: mounted.view,
        selectedSeasonId: mounted.selectedEntry?.id ?? null,
        characterFilter: mounted.characterFilter,
        error: mounted.error,
    };
}

export function disposeSeasonMenu() {
    if (!mounted) {
        return;
    }
    mounted.controller?.abort();
    if (mounted.root?.isConnected) {
        mounted.root.innerHTML = '';
    }
    mounted = null;
}

export { VIEW as SEASON_MENU_VIEWS };
