/**
 * Neo Terra shell: top-right entry button, floating tabbed panel, slash command,
 * and the debug API exposed on `window.NeoTerra`.
 *
 * The shell is intentionally thin in Step 1. Each tab is a placeholder that
 * later steps fill in; the shell owns mount/unmount, focus, and tab state.
 */

import {
    EXTENSION_NAME,
    EXTENSION_VERSION,
    SHELL_TABS,
    SHELL_TAB_ALIASES,
    UI_IDS,
} from '../core/constants.js';
import { bus, EVENTS } from '../core/events.js';
import { createLogger } from '../core/logger.js';
import { applyContentGate } from '../core/content-gate.js';
import { buildNoticeFrameText, detectNotice, encounterKey } from '../flows/encounter.js';
import { getSettings, resetSettings, setSetting } from '../core/settings.js';
import { mountSeasonMenu, disposeSeasonMenu, refreshSeasonMenu, getSeasonMenuState } from './season-menu.js';
import { mountSessionHome } from './session-home.js';
import { createNewTimeline } from '../flows/new-chat.js';
import { mountClockChip, parseTimeCommand } from './clock-chip.js';
import { isClockHeld } from '../core/world-clock.js';
import {
    describeMissingSettingsHost,
    disposeSettingsPanel,
    mountSettingsPanel,
    refreshSettingsPanel,
    revealSettingsPanel,
} from './settings.js';
import { disposeMapPanel, disposeNewspaperReader, loadMapSources, mountMapPanel } from './map-panel.js';
import { mountNewspaperInline } from './newspaper.js';
import { disposeCodex, mountCodex } from './codex.js';
import { loadCodexData, loadCardExemplars, resolveCodexRegistry } from './codex-data.js';
import { mountRelationships } from './relationships.js';
import { resolveSceneAvatar } from './avatar.js';
import { mountSensorium } from './sensorium.js';
import {
    mountPlayerPanel,
    disposePlayerPanel as disposeMountedPlayerPanel,
} from './player-panel.js';
import { mountHud, disposeHud } from './hud.js';
import { createWindowManager } from './window-manager.js';
import { mountJournal, resolveJournalOpenView } from './journal.js';
import { mountCommandPalette, paletteActionsFor } from './command-palette.js';
import { mountTurnStatus } from './turn-status.js';
import {
    buildArrivalToast,
    buildContinuityToasts,
    buildErrorToasts,
    buildOpsToasts,
    diffWorldState,
    mountToasts,
    splitToasts,
} from './toasts.js';
import { emptyTurnSummary, summarizeTurnChange, updateTurnSummary } from './turn-summary.js';
import { downloadJson } from './download.js';
import { buildArrivalSummary, writeArrivalIntro } from './arrival-summary.js';
import { isDomainTabVisible, resolveActiveTab, resolveVisibleTabs } from './tab-visibility.js';
import { loadRegistry } from '../data/registry.js';
import { loadFormGroups, loadFormRules } from '../data/forms.js';
import { knightFormsFor, knightKindOf } from '../data/knights.js';
import { loadLocations } from '../data/locations.js';
import { loadProfiles } from '../data/profiles.js';
import { adoptCorruptedConversions, backfillPlayerCorruptionSource, closeLegacyFight, refreshCanonPowers } from '../state/migrations.js';
import { loadShippedMethods } from '../data/methods.js';
import { loadDistricts } from '../data/map.js';
import { createWorldBookAdapter } from '../context/worldbook.js';
import {
    getSharedWorldStateStore,
    releaseSharedWorldStateStore,
    loadWorldStateFromMetadata,
    onSharedStoreCreated,
    peekSharedWorldStateStore,
    WAL_PREFIX,
} from '../state/store.js';
import { createTimelineController } from '../state/timeline-controller.js';
import { isWorldBusy, trackWorldWork } from '../core/turn-barrier.js';
import { runSmoke } from '../debug/smoke.js';
import { describeAgentProfiles } from '../agents/availability.js';
import { selectPresenceIds } from '../state/selectors.js';
import { createTravelFlow, attachTravelToMessage } from '../flows/travel.js';
import { createSceneFlow } from '../flows/scene.js';
import { buildFollowDirective, followActionLabel, planFollow } from '../flows/leads.js';
import { createInitiative } from '../flows/initiative.js';
import { createWorldTick } from '../flows/world-tick.js';
import { createDawnFlow } from '../flows/dawn.js';
import { setOrder } from '../flows/orders.js';
import { methodsInPlay } from '../data/methods.js';
import { createPacingFlow } from '../flows/pacing.js';
import { createNewsroomFlow } from '../flows/newsroom.js';
import { createDowntimeFlow, DOWNTIME_ACTION_IDS, resolveDowntimeAlias, resolveDowntimeEvents } from '../flows/downtime.js';
import {
    abandonTraining,
    buildTechniqueOp,
    readTraining,
    retryTraining,
    setTrainingStatus,
    startTraining,
    TECHNIQUE_PENDING_TURNS,
} from '../flows/training.js';
import { applyEventBatch } from '../flows/initiative.js';
import { createTechniqueWriter } from '../agents/technique-writer.js';
import { createSceneOffer } from '../agents/scene-offer.js';
import { createMethodDrafter } from '../agents/method-drafter.js';
import { runMethodDraftCheck } from '../flows/method-drafting.js';
import { evaluateThresholds, hasPendingOffer, readSceneOffers } from '../flows/thresholds.js';
import { crossingKey, SCENE_OFFER_PENDING_TURNS } from '../core/phase5-contract.js';
import { openTrainingPrompt } from './training-prompt.js';
import { openDowntimePicker } from './downtime-picker.js';
import { loadAgendas } from '../data/agendas.js';
import { createNewspaperAgent } from '../agents/newspaper.js';
import { createStorylineTracker } from '../agents/storyline.js';
import { createCastDirector } from '../agents/cast-director.js';
import { createLoreAgent } from '../agents/lore.js';
import { createAuditor } from '../agents/auditor.js';
import { createArchitect } from '../agents/architect.js';
import { createBadEndDetector } from '../agents/bad-end.js';
import { createFormArchitect } from '../agents/form-architect.js';
import { createCharacterCreator } from '../agents/character-creator.js';
import { createGoalInference, ensurePlayerGoals } from '../agents/goal-inference.js';
import { createSceneDescriber } from '../agents/scene-describer.js';
import { createEpilogueAgent } from '../agents/epilogue.js';
import { createChoicesAgent } from '../agents/choices.js';
import { createAgentClient } from '../agents/client.js';
import { createAgentRunner } from '../agents/runner.js';
import {
    createStateTracker,
    createTurnGate,
    messageTurnIdentity,
    runTurnPipeline,
} from '../agents/state-tracker.js';
import { createEndingFlow, isEndingScreenActive } from '../flows/ending.js';
import { createBadEndFlow } from '../flows/bad-end.js';
import { mountEndingPanel, disposeEndingPanel } from './ending.js';
import { mountBadEndPanel, disposeBadEndPanel } from './bad-end.js';
import { mountAgentLog } from './agent-log.js';
import { createChoicesController, dispatchChoiceRoute, mountChoicesBar, disposeChoicesBar } from './choices.js';
import {
    avoidEncounter,
    buildCombatResolutionFrameText,
    buildCombatStartFrameText,
    buildEncounterBarModel,
    encounterFromCombat,
    endEncounterCombat,
    markAmbushOpening,
    recordNotice,
    startEncounterCombat,
    surrenderEncounterCombat,
} from './encounter-bar.js';
import {
    attemptActionLabel,
    attemptEncounter,
    attemptEncounterFor,
    createAttemptController,
    decideMessageSend,
    disposeAttemptCard,
    isSendKeyEvent,
    mountAttemptCard,
} from './attempt-card.js';
import { buildConfirmBarModel, disposeConfirmBar, paintConfirmBar } from './confirm-bar.js';
import { disposeStrip, ensureStripSection, syncStrip } from './interaction-strip.js';
import { addPendingOps, normalizeSceneOfferOp, normalizeTechniqueOp, queueCureOffer, resolvePendingOp } from '../agents/tracker-ops.js';
import { affectionCureOffers } from '../flows/corruption.js';
import { generateKnightForm } from '../agents/knight-forms.js';
import { resolveCheck } from '../flows/action-check.js';
import { createAdjudicator } from '../agents/adjudicator.js';
import {
    SCENE_KINDS,
    buildOpeningFrameText,
    buildOpeningDirective,
    buildOpeningSceneKey,
    buildSceneChatMessage,
    buildSceneKey,
    buildTravelFrameText,
    buildTravelSceneKey,
    hasStoryHistory,
    postSceneMessage,
    beginSceneAction,
    abandonSceneAction,
    isActionMessage,
} from './chat-output.js';
import {
    applySceneDecorations,
    buildSceneMeta,
    decorateSceneElement,
    extractSceneMeta,
} from './scene-decorator.js';
import { createCombatFlow } from '../combat/combat-state.js';

const logger = createLogger('shell');

const TAB_PLACEHOLDERS = Object.freeze({
    season: {
        title: 'Season',
        body: 'Choose a season to construct a world.',
    },
    map: {
        title: 'Map',
        body: 'The city map, districts, and travel controls will appear here.',
    },
    characters: {
        title: 'Cast',
        body: 'The character codex and live cast will appear here.',
    },
    journal: {
        title: 'Journal',
        body: 'The story so far.',
    },
    newspaper: {
        title: 'News',
        body: 'The in-world newspaper.',
    },
    domain: {
        title: 'Domain',
        body: 'The villain domain sensorium appears for villain-POV seasons.',
    },
    player: {
        title: 'Player',
        body: 'The player sheet, identity, and current form will appear here.',
    },
    settings: {
        title: 'Settings',
        body: 'Global Neo Terra settings live in SillyTavern’s Extensions drawer.',
    },
});

/** Tabs whose panel is a live mountable component instead of a placeholder. */
const LIVE_PANELS = new Set(['season', 'map', 'characters', 'domain', 'player', 'journal', 'newspaper']);

/**
 * Surfaces that still open as floating windows. Since phase 3 every gameplay
 * surface is a tab of the one panel; only the agent log (a debug tool) keeps
 * its own window.
 */
const WINDOW_TABS = new Set(['log']);

/** Map an older or alias tab id onto a panel tab ('settings' stays as is). */
export function canonicalTab(tabId) {
    const id = String(tabId ?? '').trim().toLowerCase();
    return SHELL_TAB_ALIASES[id] ?? id;
}

const WINDOW_SPECS = Object.freeze({
    map: { title: 'City Map', initial: { x: 96, y: 64, width: 1100, height: 680 } },
    characters: { title: 'Character Codex', initial: { x: 140, y: 56, width: 980, height: 720 } },
    relations: { title: 'Relations', initial: { x: 180, y: 72, width: 860, height: 620 } },
    journal: { title: 'Journal', initial: { x: 200, y: 60, width: 820, height: 700 } },
    log: { title: 'Agent log', initial: { x: 260, y: 120, width: 720, height: 480 } },
});

let ctx = null;
let abort = null;
let mounted = false;
let mounting = null;
let mountGeneration = 0;
let registeredCommand = null;
let activeTab = 'season';
let previousFocus = null;
let mapMounted = false;
/** Story tab mode: Session Home when a world exists, the season grid otherwise. */
let storyMode = null;
let storyGridRequested = false;
let storyNotice = null;
let sessionHomePanel = null;
let sessionHomeChatId = null;
let mountingShell = false;
let timelinePending = false;

/** Per-message gate and serialized queue for the assistant-turn pipeline. */
const turnGate = createTurnGate();
let turnQueue = Promise.resolve();

/* ------------------------------------------------------------------ */
/* World timeline (message-anchored deltas, rollback)                  */
/* ------------------------------------------------------------------ */

let worldTimeline = null;
let offSharedStoreCreated = null;
let timelineSubscriptions = [];

function startWorldTimeline(context) {
    stopWorldTimeline();
    worldTimeline = createTimelineController({
        getContext: () => refreshContext() ?? context,
        getChatId: (live) => currentChatId(live),
        log: logger,
        onRollback: ({ reason }) => handleWorldRollback(reason),
    });
    offSharedStoreCreated = onSharedStoreCreated((chatId, store) => {
        worldTimeline?.offerStore(chatId, store);
    });
    attachWorldTimeline(context);
    const eventSource = context?.eventSource;
    const types = context?.eventTypes ?? {};
    if (typeof eventSource?.on !== 'function') {
        return;
    }
    const subscribe = (event, handler) => {
        if (!event) {
            return;
        }
        try {
            eventSource.on(event, handler);
            timelineSubscriptions.push({ eventSource, event, handler });
        } catch (error) {
            logger.debug(`Could not subscribe to ${event}`, error);
        }
    };
    // Background passes analysed a reply that is now gone: stop them, then
    // rebuild (the anchor also drops any change that lands late).
    const rollbackAfterCancel = (reason) => {
        void cancelBackgroundWork(reason);
        worldTimeline?.rollback(reason);
    };
    subscribe(types.MESSAGE_SWIPED ?? 'message_swiped', () => rollbackAfterCancel('swipe'));
    subscribe(types.MESSAGE_DELETED ?? 'message_deleted', () => rollbackAfterCancel('delete'));
    subscribe(types.MESSAGE_SWIPE_DELETED ?? 'message_swipe_deleted', () => rollbackAfterCancel('swipe-delete'));
    subscribe(types.MESSAGE_EDITED ?? 'message_edited', (messageId) => {
        const live = refreshContext();
        const messages = Array.isArray(live?.chat) ? live.chat : [];
        const index = Number(messageId);
        const message = messages[index];
        // An edited narrator reply is re-read: revert its changes, then run
        // the turn again against the new text.
        if (message && message.is_user !== true && index === messages.length - 1
            && worldTimeline?.wasTurnProcessed(index)) {
            void (async () => {
                await cancelBackgroundWork('edit');
                worldTimeline?.revertLast('edit');
                resetTurnSummary();
                void enqueueAssistantTurn(message, index, live);
            })();
        }
    });
}

function attachWorldTimeline(context) {
    if (!worldTimeline) {
        return;
    }
    try {
        worldTimeline.attach(peekSharedWorldStateStore(currentChatId(context)));
    } catch (error) {
        logger.warn('Could not attach the world timeline', error);
    }
}

function stopWorldTimeline() {
    for (const { eventSource, event, handler } of timelineSubscriptions) {
        try {
            (eventSource.removeListener ?? eventSource.off)?.call(eventSource, event, handler);
        } catch {
            // ignore
        }
    }
    timelineSubscriptions = [];
    offSharedStoreCreated?.();
    offSharedStoreCreated = null;
    worldTimeline?.detach();
    worldTimeline = null;
}

/** The world was rebuilt from the timeline (swipe/delete/edit): repaint. */
function handleWorldRollback(reason) {
    const live = refreshContext();
    // The summary described a reply that was swiped, deleted or edited away:
    // rebuild it from the reply that is now the latest turn.
    turnSummary = rebuildTurnSummary(live);
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'rollback', cause: reason });
    try {
        mapRuntime?.panelRef?.refresh?.();
    } catch (error) {
        logger.debug('Map refresh after rollback failed', error);
    }
    clockChip?.refresh?.();
    refreshHud(live);
    void refreshInteractionUi(live);
}

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

function getContext() {
    if (ctx) {
        return ctx;
    }
    return refreshContext();
}

/** Re-read the live context; chat switches change `chatId`/`chatMetadata`. */
function refreshContext() {
    try {
        ctx = globalThis.SillyTavern?.getContext?.() ?? ctx;
    } catch (error) {
        logger.warn('Could not read SillyTavern context', error);
    }
    return ctx;
}

/** Last shell surface used in this chat, when it is still a known tab. */
export function readLastTab(context) {
    const stored = canonicalTab(context?.chatMetadata?.neoterra?.ui?.lastTab);
    return SHELL_TABS.some((tab) => tab.id === stored) ? stored : null;
}

/** Persist the last surface per chat. Never writes outside `neoterra.ui`. */
export function rememberLastTab(tabId) {
    try {
        const live = refreshContext();
        const metadata = live?.chatMetadata;
        if (!metadata || typeof metadata !== 'object') {
            return false;
        }
        const neoterra = metadata.neoterra && typeof metadata.neoterra === 'object'
            ? metadata.neoterra
            : (metadata.neoterra = { schemaVersion: 1 });
        const ui = neoterra.ui && typeof neoterra.ui === 'object'
            ? neoterra.ui
            : (neoterra.ui = {});
        if (ui.lastTab === tabId) {
            return false;
        }
        ui.lastTab = tabId;
        live.saveMetadataDebounced?.();
        return true;
    } catch (error) {
        logger.debug('Could not remember the last shell tab', error);
        return false;
    }
}

function shellMarkup() {
    const navTabs = SHELL_TABS.filter((tab) => !WINDOW_TABS.has(tab.id));
    const tabs = navTabs.map(tab => `
        <button type="button" role="tab" class="neoterra-tab" id="neoterra-tab-${tab.id}"
            data-neoterra-tab="${tab.id}" aria-controls="neoterra-panel-${tab.id}"
            aria-selected="${tab.id === activeTab ? 'true' : 'false'}"
            tabindex="${tab.id === activeTab ? '0' : '-1'}">${tab.label}</button>`).join('');

    const panels = navTabs.map(tab => {
        const placeholder = TAB_PLACEHOLDERS[tab.id];
        const live = LIVE_PANELS.has(tab.id);
        return `
        <section class="neoterra-panel${live ? ' is-live' : ''}" id="neoterra-panel-${tab.id}" role="tabpanel"
            data-neoterra-panel="${tab.id}" aria-labelledby="neoterra-tab-${tab.id}"
            ${tab.id === activeTab ? '' : 'hidden'}>
            ${live ? '' : `<h3 class="neoterra-panel-title">${placeholder.title}</h3>`}
            <p class="neoterra-placeholder" ${live ? 'hidden' : ''}>${placeholder.body}</p>
            ${tab.id === 'map' ? '<div class="neoterra-map-host" data-neoterra-map-host></div>' : ''}
            ${tab.id === 'season' ? '<div class="neoterra-season-host" data-neoterra-season-host></div>' : ''}
            ${tab.id === 'characters' ? `
            <div class="neoterra-cast-views" role="group" aria-label="Cast view">
                <button type="button" class="neoterra-cast-view" data-neoterra-cast-view="people" aria-pressed="true">People</button>
                <button type="button" class="neoterra-cast-view" data-neoterra-cast-view="relations" aria-pressed="false">Relations</button>
            </div>
            <div class="neoterra-codex-host" data-neoterra-codex-host></div>
            <div class="neoterra-relations-host" data-neoterra-relations-host hidden></div>` : ''}
            ${tab.id === 'journal' ? '<div class="neoterra-journal-host" data-neoterra-journal-host></div>' : ''}
            ${tab.id === 'newspaper' ? '<div class="neoterra-news-host" data-neoterra-news-host></div>' : ''}
            ${tab.id === 'domain' ? '<div class="neoterra-domain-host" data-neoterra-domain-host></div>' : ''}
            ${tab.id === 'player' ? '<div class="neoterra-player-host" data-neoterra-player-host></div>' : ''}
            ${tab.id === 'season' ? '<p class="neoterra-status" role="status" aria-live="polite" data-neoterra-settings-status hidden></p>' : ''}
        </section>`;
    }).join('');

    return `
    <div id="${UI_IDS.ROOT}" class="neoterra-root" data-active-tab="${activeTab}" hidden>
        <section id="${UI_IDS.SHELL}" class="neoterra-shell" role="dialog" aria-modal="false"
            aria-labelledby="neoterra-shell-title">
            <header class="neoterra-shell-header">
                <div>
                    <h2 id="neoterra-shell-title" class="neoterra-shell-title">${EXTENSION_NAME}</h2>
                    <span class="neoterra-version">v${EXTENSION_VERSION}</span>
                </div>
                <button type="button" class="neoterra-icon-button menu_button" data-neoterra-open-settings
                    title="Settings" aria-label="Open Neo Terra settings">
                    <i class="fa-solid fa-gear"></i>
                </button>
                <button type="button" class="neoterra-close menu_button" data-neoterra-close
                    title="Close Neo Terra" aria-label="Close Neo Terra">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </header>
            <nav class="neoterra-tabs" role="tablist" aria-label="Neo Terra sections">${tabs}</nav>
            <div class="neoterra-tabpanels">${panels}</div>
        </section>
    </div>`;
}

function topButtonMarkup() {
    return `
    <div class="neoterra-top-slot" data-neoterra-top-wrapper>
        <button id="${UI_IDS.TOP_BUTTON}" type="button" class="neoterra-top-button"
            title="Neo Terra" aria-label="Open Neo Terra" aria-haspopup="dialog">
            <i class="fa-solid fa-earth-americas" aria-hidden="true"></i>
        </button>
    </div>`;
}

function mountTopButton() {
    if (document.getElementById(UI_IDS.TOP_BUTTON)) {
        return document.getElementById(UI_IDS.TOP_BUTTON);
    }
    const holder = document.getElementById('top-settings-holder');
    if (!holder) {
        logger.warn('SillyTavern top bar not ready; Neo Terra entry button not mounted');
        return null;
    }
    holder.insertAdjacentHTML('beforeend', topButtonMarkup());
    const button = document.getElementById(UI_IDS.TOP_BUTTON);
    button?.addEventListener('click', () => openShell(), { signal: abort.signal });
    return button;
}

/* ------------------------------------------------------------------ */
/* World-clock chip                                                    */
/* ------------------------------------------------------------------ */

let clockChip = null;
let clockChipSubscription = null;

/** The store backing the open chat, preferring the live shared runtime. */
function liveWorldState() {
    const live = refreshContext();
    const chatId = currentChatId(live);
    if (!chatId) {
        return null;
    }
    if (mapRuntime?.chatId === chatId) {
        return mapRuntime.store.get();
    }
    if (interactionRuntime?.chatId === chatId) {
        return interactionRuntime.store.get();
    }
    let stored = null;
    try {
        stored = loadWorldStateFromMetadata(live?.chatMetadata);
    } catch (error) {
        logger.debug('Could not read the world state for the clock chip', error);
        return null;
    }
    if (!stored) {
        return null;
    }
    // A chip toggle may have an in-memory dispatch that has not been persisted
    // yet; read the per-chat shared store so the chip reflects it immediately.
    return sharedStoreFor(live)?.get() ?? stored;
}

function sharedStoreFor(context) {
    const chatId = currentChatId(context);
    const metadata = context?.chatMetadata;
    if (!chatId || !metadata) {
        return null;
    }
    if (mapRuntime?.chatId === chatId) {
        return mapRuntime.store;
    }
    if (interactionRuntime?.chatId === chatId) {
        return interactionRuntime.store;
    }
    try {
        return getSharedWorldStateStore({
            metadata,
            saveMetadataDebounced: () => context?.saveMetadataDebounced?.(),
            storage: readLocalStorage(),
            chatId,
        });
    } catch (error) {
        logger.warn('Could not open the chat world state for the clock chip', error);
        return null;
    }
}

/**
 * Freeze or release in-game time. The one entry point behind the top-bar chip,
 * the HUD button, the command palette and `/neoterra time`.
 *
 * @param {boolean|null} [active] true freezes, false releases, null toggles
 * @param {string} [reason] where the request came from
 * @returns {boolean|null} the new held state, or null when there is no world
 */
export function setClockHold(active = null, reason = 'chip') {
    const live = refreshContext() ?? ctx;
    const store = sharedStoreFor(live);
    const state = store?.get?.();
    if (!store || !state) {
        return null;
    }
    const next = typeof active === 'boolean' ? active : !isClockHeld(state);
    try {
        if (next !== isClockHeld(state)) {
            store.dispatch({ type: 'SET_CLOCK_HOLD', active: next, reason });
        }
        clockChip?.refresh?.();
        hudPanel?.refresh?.();
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'clock', held: next });
        return next;
    } catch (error) {
        logger.warn('Could not toggle the world clock', error);
        return null;
    }
}

export function toggleClockHold(reason = 'chip') {
    return setClockHold(null, reason);
}

function mountClockChipForShell() {
    if (!hasDom()) {
        return null;
    }
    const wrapper = document.querySelector('[data-neoterra-top-wrapper]');
    if (!wrapper) {
        return null;
    }
    clockChip?.dispose?.();
    clockChip = mountClockChip({
        host: wrapper,
        getState: () => liveWorldState(),
        getSettings: () => {
            try {
                return getSettings(refreshContext() ?? ctx);
            } catch {
                return null;
            }
        },
        onToggle: () => {
            toggleClockHold('chip');
        },
    });
    clockChipSubscription?.();
    const offMap = bus.on(EVENTS.MAP_UPDATED, () => {
        clockChip?.refresh?.();
    });
    const offSettings = bus.on(EVENTS.SETTINGS_CHANGED, () => {
        clockChip?.refresh?.();
    });
    clockChipSubscription = () => {
        offMap();
        offSettings();
    };
    return clockChip;
}

function disposeClockChip() {
    clockChipSubscription?.();
    clockChipSubscription = null;
    clockChip?.dispose?.();
    clockChip = null;
}

/** Show the Domain tab as soon as the strategy layer turns on (the first convert), or hide it again. */
function syncDomainTabVisibility() {
    if (!hasDom()) {
        return;
    }
    const tab = document.querySelector(`.neoterra-tab[data-neoterra-tab="domain"]`);
    if (tab) {
        tab.hidden = !isDomainTabVisible(liveWorldState(), currentSeasonDefinition());
    }
}

function mountShell() {
    mountingShell = true;
    document.getElementById(UI_IDS.ROOT)?.remove();
    document.body.insertAdjacentHTML('beforeend', shellMarkup());
    const root = document.getElementById(UI_IDS.ROOT);
    if (!root) {
        mountingShell = false;
        return null;
    }

    root.addEventListener('click', event => {
        if (event.target.closest?.('[data-neoterra-close]')) {
            closeShell();
            return;
        }
        // Only the tab buttons: `<body>` also carries `data-neoterra-tab`, so an
        // unscoped `closest` matched every click and re-mounted the active tab.
        const tab = event.target.closest?.('.neoterra-tab[data-neoterra-tab]')?.dataset.neoterraTab;
        if (tab) {
            setActiveTab(tab);
            return;
        }
        const castViewButton = event.target.closest?.('[data-neoterra-cast-view]');
        if (castViewButton) {
            setCastView(castViewButton.dataset.neoterraCastView);
            return;
        }
        if (event.target.closest?.('[data-neoterra-open-settings]')) {
            openSettingsPanel();
            return;
        }
        if (event.target.closest?.('[data-neoterra-start-season]')) {
            storyGridRequested = true;
            setActiveTab('season');
        }
    }, { signal: abort.signal });

    // The sheet reflects the same per-chat document the map and the turn
    // pipeline write: refresh it whenever the world announces a change.
    playerRefreshOff?.();
    const offMapRefresh = bus.on(EVENTS.MAP_UPDATED, () => {
        playerPanel?.refresh?.();
        sessionHomePanel?.refresh?.();
        journalPanel?.refresh?.();
        newsTab?.refresh?.();
        refreshHud();
        syncDomainTabVisibility();
    });
    const offSettingsRefresh = bus.on(EVENTS.SETTINGS_CHANGED, (event) => {
        refreshHud();
        if (!event?.path || event.path === '*' || event.path === 'ui.cinematicChat') {
            decorateSceneFrames(refreshContext());
        }
    });
    playerRefreshOff = () => {
        offMapRefresh();
        offSettingsRefresh();
    };

    // Apply authored-data tab visibility once at mount: before a chat exists
    // the Domain tab must already be hidden, not only after the first click.
    setActiveTab(activeTab);

    root.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            closeShell();
            return;
        }
        // Arrow keys move between tabs only from the tab bar: the map, the
        // codex and the journal live in this panel now and use arrows too.
        if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.target.closest?.('[role="tab"]')) {
            const tabs = [...root.querySelectorAll('[role="tab"]:not([hidden])')];
            const index = tabs.findIndex(element => element.dataset.neoterraTab === activeTab);
            if (index === -1) {
                return;
            }
            const delta = event.key === 'ArrowRight' ? 1 : -1;
            const next = tabs[(index + delta + tabs.length) % tabs.length];
            setActiveTab(next.dataset.neoterraTab);
            next.focus();
        }
    }, { signal: abort.signal });

    mountingShell = false;
    return root;
}

function seasonIdOf(result) {
    // `meta.sceneId` is a scene id ('opening'), not a season id; an absent
    // season id is simply dropped from the dedupe key.
    return result?.opening?.seasonId ?? result?.state?.seasonId ?? null;
}

/**
 * Post the season opening frame, hand control back to the chat, and (only when
 * explicitly enabled on a fresh chat) send one player kickoff prompt.
 *
 * This is the "the story has started" signal: before it, `enterSeason` only
 * seeded metadata and dropped the user back on the season list.
 */
async function handleSeasonEntered(result) {
    const live = refreshContext() ?? ctx;
    const seasonId = seasonIdOf(result);
    const turn = Number.isFinite(result?.state?.meta?.turn) ? result.state.meta.turn : 0;
    const chatId = currentChatId(live);
    if (!chatId || !Array.isArray(live?.chat)) {
        logger.warn('Season started without an open chat; skipping the opening frame');
        return null;
    }
    const freshChat = !hasStoryHistory(live.chat);
    // `enterSeason` seeded a fresh WorldState into chatMetadata through its own
    // store; drop the cached runtimes so the map, choices, and turn pipeline
    // read the new season instead of writing the previous document back.
    invalidateChatRuntimes(live);
    // The new season is the timeline's base: earlier messages carry no world.
    const seededState = result?.state ?? live?.chatMetadata?.neoterra?.worldState ?? null;
    if (worldTimeline && seededState) {
        worldTimeline.resetBase(seededState, live.chat.length);
        attachWorldTimeline(live);
    }
    const key = buildOpeningSceneKey({ chatId, seasonId, turn });
    const message = buildSceneChatMessage({
        kind: SCENE_KINDS.OPENING,
        text: buildOpeningDirective({
            state: result?.state ?? null,
            season: live?.chatMetadata?.neoterra?.seasonDefinition ?? null,
            opening: result?.opening ?? null,
            choices: getSettings(live)?.cyoa?.enabled === true,
        }),
        key,
        extra: { seasonId, turn },
        meta: sceneMetaFor(live, { state: result?.state ?? null }),
    });

    // The post is synchronous up to `saveChat`, so re-check the chat right
    // before writing: a chat switch must never receive another world's frame.
    if (currentChatId(refreshContext() ?? live) !== chatId) {
        logger.warn('Chat changed during season start; skipping the opening frame');
        return null;
    }
    const openingPlayer = result?.opening?.playerName ?? result?.state?.player?.displayName ?? null;
    const openingPlace = result?.opening?.locationName ?? null;
    const posted = await postSceneMessage(live, message, {
        dedupeKey: key,
        actionLabel: openingPlayer && openingPlace
            ? `${openingPlayer}'s story begins — ${openingPlace}`
            : 'The story begins',
    });
    if (posted.posted || posted.deduped) {
        closeShell();
    }
    document.getElementById('send_textarea')?.focus?.();
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'season-start', seasonId });

    const settings = getSettings(live);
    // Optional season-start Architect pass (`seasonStart`, default off). It
    // never blocks the opening frame or the CYOA request.
    if (settings?.agents?.architect?.enabled !== false
        && settings?.agents?.architect?.seasonStart === true) {
        const seedChatId = chatId;
        void Promise.resolve().then(async () => {
            const runtime = buildInteractionRuntime(refreshContext() ?? live);
            if (!runtime?.initiative?.runArchitect) {
                return;
            }
            const report = await runtime.initiative.runArchitect();
            if (report?.ran === true && chatStillCurrent(seedChatId)) {
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'architect' });
                notify([{
                    id: 'architect:season-start',
                    type: 'event',
                    title: 'Architect',
                    message: 'The opening layout has been refreshed.',
                    tone: 'info',
                }]);
            }
        }).catch((error) => logger.warn('Season-start Architect pass failed', error));
    }
    const auto = settings?.kickoff?.auto === true;
    const prompt = typeof settings?.kickoff?.prompt === 'string' ? settings.kickoff.prompt.trim() : '';
    const index = Number.isInteger(posted.index) ? posted.index : null;

    // With an immediate auto-kickoff the narrator's reply owns the choices;
    // requesting them for the frame too would flash and then replace chips.
    // An empty kickoff prompt still only posts the frame, so it keeps chips.
    // The opening is narrated by the Director; its reply runs the turn
    // pipeline and requests choices. A legacy auto-kickoff would collide with
    // that generation, so it only runs when no action line was posted.
    const narrated = Number.isInteger(index) && isActionMessage(live?.chat?.[index]);
    if (!narrated && !(auto && freshChat && prompt.length > 0)) {
        await requestChoicesFor(live, index);
    }
    if (!narrated && auto && freshChat && prompt.length > 0) {
        // A chat switch during the awaited save must not send into the new chat.
        if (currentChatId(refreshContext() ?? live) !== chatId) {
            logger.warn('Chat changed before the auto-kickoff; skipping the send');
            return posted;
        }
        // Normal ST send path: one player message, one narrator turn.
        sendChoiceText(prompt);
    }
    return posted;
}

async function requestChoicesFor(live, messageIndex, { mode = null } = {}) {
    if (!Number.isInteger(messageIndex) || messageIndex < 0) {
        return null;
    }
    // An action line is answered by the Director; choices follow that reply.
    if (isActionMessage(live?.chat?.[messageIndex])) {
        return null;
    }
    const runtime = await refreshInteractionUi(live);
    if (!runtime) {
        return null;
    }
    const messages = Array.isArray(live?.chat) ? live.chat : [];
    // Travel chips may only name directly connected ids; the map graph is the
    // one source of truth (it knows bridge overrides and virtual nodes).
    const connections = await buildChoiceConnections(runtime, runtime.store.get());
    const view = await runtime.controller.request({
        messages,
        messageIndex,
        swipeId: 0,
        mode,
        connections,
    });
    if (view?.visible) {
        choicesBar?.refresh?.();
    }
    return view;
}

async function mountSeasonPanel(context) {
    if (!hasDom()) {
        return null;
    }
    const panel = document.querySelector('[data-neoterra-panel="season"]');
    if (!panel) {
        return null;
    }
    const host = panel.querySelector('[data-neoterra-season-host]') ?? panel;
    const wantsHome = hasWorldInChat(context) && !storyGridRequested;
    if (wantsHome) {
        if (storyMode === 'home' && sessionHomePanel
            && sessionHomeChatId === currentChatId(context)) {
            sessionHomePanel.refresh();
            return sessionHomePanel;
        }
        disposeSeasonMenu();
        disposeSessionHome();
        storyMode = 'home';
        sessionHomeChatId = currentChatId(context);
        sessionHomePanel = mountSessionHome({
            root: host,
            getContext: refreshContext,
            onAction: (action) => handleSessionHomeAction(action),
        });
        return sessionHomePanel;
    }
    if (storyMode === 'grid' && getSeasonMenuState() && !storyNotice) {
        // Keep the wizard/filter state when the grid is already mounted.
        refreshSeasonMenu();
        return getSeasonMenuState();
    }
    disposeSessionHome();
    storyMode = 'grid';
    const notice = storyNotice;
    storyNotice = null;
    try {
        return await mountSeasonMenu({
            root: host,
            ctx: context,
            getContext: refreshContext,
            notice,
            onEntered: (result) => {
                storyGridRequested = false;
                handleSeasonEntered(result).catch((error) => {
                    logger.warn('Could not hand the season start back to the chat', error);
                });
            },
            onKeepCurrentWorld: () => {
                // "Keep current world" returns to Session Home, not to the
                // identity step in front of a destructive replace prompt.
                storyGridRequested = false;
                void mountSeasonPanel(refreshContext());
            },
        });
    } catch (error) {
        logger.warn('Could not mount the season menu', error);
        return null;
    }
}

export function hasWorldInChat(context) {
    return Boolean(context?.chatMetadata?.neoterra?.worldState);
}

/* ------------------------------------------------------------------ */
/* Scene-card decoration                                               */
/* ------------------------------------------------------------------ */

function cinematicChatEnabled(context) {
    try {
        return getSettings(context)?.ui?.cinematicChat !== false;
    } catch (error) {
        logger.debug('Could not read cinematic chat setting', error);
        return true;
    }
}

/** Structured scene meta from the live world: location, time, POV, present. */
function sceneMetaFor(live, { locationId = null, locationName = null, state: providedState = null } = {}) {
    const neoterra = live?.chatMetadata?.neoterra ?? {};
    const state = providedState ?? neoterra.worldState ?? null;
    const resolvedLocation = locationId ?? state?.scene?.locationId ?? null;
    const name = locationName
        ?? (resolvedLocation ? state?.locations?.[resolvedLocation]?.name ?? null : null);
    const player = state?.player ?? null;
    const character = player?.identity === 'canon' && player.characterId
        ? state?.characters?.[player.characterId] ?? null
        : null;
    const pov = character?.displayName ?? player?.displayName ?? null;
    // Presence is NPC-only: the fallback must not re-add the player when the
    // stored `scene.present` is empty at a player-only location.
    const present = Array.isArray(state?.scene?.present) && state.scene.present.length > 0
        ? selectPresenceIds(state, state.scene.present)
        : selectPresenceIds(state, Object.values(state?.characters ?? {})
            .filter((entry) => resolvedLocation && entry?.locationId === resolvedLocation)
            .map((entry) => entry.charId)
            .filter(Boolean));
    return buildSceneMeta({
        locationId: resolvedLocation,
        locationName: name,
        timeSlot: state?.meta?.timeOfDay ?? null,
        pov,
        present,
    });
}

/** Decorate one freshly posted (or re-rendered) frame without touching `mes`. */
export function decorateSceneAt(live, index) {
    if (!hasDom() || !Number.isInteger(index) || index < 0) {
        return false;
    }
    const messages = Array.isArray(live?.chat) ? live.chat : [];
    const model = extractSceneMeta(messages[index]);
    if (!model) {
        return false;
    }
    const element = document.querySelector(`.mes[mesid="${index}"]`);
    if (!element) {
        return false;
    }
    return decorateSceneElement(element, model, { cinematic: cinematicChatEnabled(live) });
}

/** Re-decorate the whole open chat (reload, chat switch, render event sweep). */
export function decorateSceneFrames(context = null) {
    if (!hasDom()) {
        return { decorated: 0, runs: [] };
    }
    const live = context ?? refreshContext();
    const root = document.getElementById('chat');
    return applySceneDecorations({
        root,
        messages: Array.isArray(live?.chat) ? live.chat : [],
        cinematic: cinematicChatEnabled(live),
        doc: document,
    });
}

/* ------------------------------------------------------------------ */
/* Persistent session HUD                                              */
/* ------------------------------------------------------------------ */

let hudPanel = null;
let hudChatId = null;

function hudEnabled(context) {
    try {
        return getSettings(context)?.ui?.hudEnabled !== false;
    } catch (error) {
        logger.debug('Could not read the HUD setting', error);
        return true;
    }
}

/**
 * Mount or refresh the gameplay HUD. It is hidden on a chat without a world and
 * rebuilt per chat so a switch cannot paint the previous timeline's meters.
 */
function refreshHud(context = null) {
    if (!hasDom()) {
        return null;
    }
    const live = context ?? refreshContext();
    if (!hasWorldInChat(live) || !hudEnabled(live ?? ctx)) {
        hudPanel?.dispose?.();
        hudPanel = null;
        hudChatId = null;
        disposeHud();
        return null;
    }
    const chatId = currentChatId(live);
    if (hudPanel && hudChatId === chatId) {
        hudPanel.refresh();
        return hudPanel;
    }
    hudPanel?.dispose?.();
    hudPanel = null;
    hudChatId = chatId;
    hudPanel = mountHud({
        getContext: refreshContext,
        getSettings: (requested) => {
            try {
                return getSettings(requested ?? refreshContext() ?? ctx);
            } catch (error) {
                logger.debug('Could not read settings for the HUD', error);
                return null;
            }
        },
        onAction: (action) => handleHudAction(action),
        getTurnSummary: (requested) => currentTurnSummary(requested),
        getState: () => liveWorldState(),
        onToggleCollapsed: (collapsed) => {
            const current = refreshContext() ?? ctx;
            try {
                setSetting(current, 'ui.hudCollapsed', collapsed === true);
            } catch (error) {
                logger.warn('Could not save the HUD collapse state', error);
            }
            hudPanel?.refresh();
        },
    });
    return hudPanel;
}

function handleHudAction(action) {
    if (!action) {
        return;
    }
    if (typeof action === 'string' && action.startsWith('downtime:')) {
        void performDowntime(action.slice('downtime:'.length));
        return;
    }
    if (action === 'clock') {
        toggleClockHold('hud');
        return;
    }
    if (action === 'settings') {
        openSettingsPanel();
        return;
    }
    if (action === 'waiting') {
        // The Keep / Set aside buttons sit above the input.
        closeShell();
        const host = document.getElementById('neoterra-confirm-host');
        host?.scrollIntoView?.({ block: 'nearest' });
        host?.querySelector?.('button')?.focus?.();
        return;
    }
    if (action === 'journal:leads') {
        // The open-lead count lands on the Journal's Leads view.
        pendingJournalView = 'leads';
        if (isShellOpen() && getActiveTab() === 'journal' && journalPanel?.setView) {
            journalPanel.setView('leads');
            pendingJournalView = null;
        } else {
            openShell('journal');
        }
        return;
    }
    const tab = canonicalTab(action);
    if (SHELL_TABS.some((entry) => entry.id === tab)) {
        // The HUD is the glance view; every item opens its panel tab.
        if (isShellOpen() && getActiveTab() === tab) {
            closeShell();
        } else {
            openShell(tab);
        }
    }
}

/* ------------------------------------------------------------------ */
/* Command palette                                                     */
/* ------------------------------------------------------------------ */

let commandPalette = null;

function openCommandPalette() {
    if (!hasDom()) {
        return null;
    }
    commandPalette?.dispose?.();
    commandPalette = mountCommandPalette({
        actions: paletteActionsFor(buildInteractionRuntime(refreshContext())?.store?.get?.() ?? null),
        onAction: (action) => handlePaletteAction(action),
        onClose: () => {
            commandPalette = null;
        },
    });
    return commandPalette;
}

function handlePaletteAction(action) {
    if (!action?.id) {
        return;
    }
    if (DOWNTIME_ACTION_IDS.includes(action.id)) {
        void performDowntime(action.id);
        return;
    }
    if (action.id === 'travel') {
        openWindowTab('map');
        return;
    }
    if (action.id === 'cast') {
        openWindowTab('characters');
        return;
    }
    if (action.id === 'player') {
        openShell('player');
        return;
    }
    if (action.id === 'journal') {
        openWindowTab('journal');
        return;
    }
    if (action.id === 'newspaper') {
        handleHudAction('newspaper');
        return;
    }
    if (action.id === 'new-timeline') {
        void startNewTimeline();
        return;
    }
    if (action.id === 'settings') {
        openSettingsPanel();
        return;
    }
    if (action.command) {
        closeShell();
        sendChoiceText(action.command);
    }
}

/* ------------------------------------------------------------------ */
/* Training: goal prompt, technique writing, retry / abandon            */
/* ------------------------------------------------------------------ */

/** Chats with a Technique Writer call in flight (a "writing" goal with none has stalled). */
const techniqueWritings = new Set();
let techniqueWriter = null;
let techniqueWriterRunner = null;

/** Created lazily and only when training finishes; shares the runtime's runner. */
function techniqueWriterFor(runtime, live) {
    if (!techniqueWriter || techniqueWriterRunner !== runtime.runner) {
        techniqueWriterRunner = runtime.runner;
        techniqueWriter = createTechniqueWriter({
            runner: runtime.runner,
            getSettings: () => getSettings(refreshContext() ?? live),
            log: (message, error) => logger.warn(message, error),
        });
    }
    return techniqueWriter;
}

/** A goal stuck on "writing" (reload, chat switch) with no call in flight becomes retryable. */
function reconcileStalledTraining(runtime) {
    const state = runtime.store.get();
    if (readTraining(state)?.status === 'writing' && !techniqueWritings.has(runtime.chatId)) {
        runtime.store.replace(setTrainingStatus(state, 'failed'));
    }
}

function trainingNotice(message, id = 'training') {
    notify([{ id: `${id}:${Date.now()}`, type: 'notice', title: 'Training', message, tone: 'info', ttlMs: 9000 }]);
}

/**
 * Write the technique for a finished goal. On success it is queued as a
 * `technique` pending op (Keep / Set aside); on failure the goal is marked
 * failed with a Journal note and a Retry on the Training card. Engine-made:
 * it never goes through the State Tracker.
 */
async function writeTechnique(runtime, live) {
    const chatId = runtime.chatId;
    const training = readTraining(runtime.store.get());
    if (!training || training.status !== 'writing' || techniqueWritings.has(chatId)) {
        return;
    }
    techniqueWritings.add(chatId);
    let outcome;
    try {
        outcome = await techniqueWriterFor(runtime, live).write({
            state: runtime.store.get(),
            characterId: training.characterId,
            goal: training.goal,
            sessions: training.sessions,
            mentor: training.mentorId,
        });
    } catch (error) {
        outcome = { ok: false, reason: 'error', error };
    }
    try {
        const state = runtime.store.get();
        const current = readTraining(state);
        if (!chatStillCurrent(chatId) || !current || current.status !== 'writing') {
            return;
        }
        const op = outcome?.ok
            ? normalizeTechniqueOp(buildTechniqueOp({ training: current, technique: outcome.technique }), state)
            : { ok: false, reason: outcome?.reason ?? 'error' };
        const turn = state?.meta?.turn ?? 0;
        const applied = applyEventBatch(runtime.store, [{
            type: 'ADD_EVENT',
            summary: op.ok
                ? `Training complete: ${op.op.technique.name} is waiting for you to keep it.`
                : `Training toward "${current.goal}" is done, but the technique could not be worked out (${op.reason}). You can retry from the Player tab.`,
            tags: ['training'],
            turn,
        }], {
            patch: (next) => (op.ok
                ? setTrainingStatus(addPendingOps(next, [op.op], { ttl: TECHNIQUE_PENDING_TURNS }), 'ready')
                : setTrainingStatus(next, 'failed')),
            log: (message, error) => logger.warn(message, error),
        });
        if (!applied.ok) {
            logger.warn('Could not record the technique', applied.error);
            runtime.store.replace(setTrainingStatus(runtime.store.get(), 'failed'));
        }
        trainingNotice(op.ok
            ? `You worked out something new: ${op.op.technique.name}. Keep it or set it aside.`
            : 'The technique could not be worked out. Retry from the Player tab.');
    } finally {
        techniqueWritings.delete(chatId);
    }
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'training' });
    await refreshInteractionUi(refreshContext() ?? live);
}

/* ------------------------------------------------------------------ */
/* Relationship thresholds: one scene offer per reply at most            */
/* ------------------------------------------------------------------ */

/** Crossings with a Scene Offer call in flight (chat + crossing key). */
const sceneOfferWritings = new Set();
let sceneOfferAgent = null;
let sceneOfferRunner = null;

function sceneOfferFor(runtime, live) {
    if (!sceneOfferAgent || sceneOfferRunner !== runtime.runner) {
        sceneOfferRunner = runtime.runner;
        sceneOfferAgent = createSceneOffer({
            runner: runtime.runner,
            getSettings: () => getSettings(refreshContext() ?? live),
            log: (message, error) => logger.warn(message, error),
        });
    }
    return sceneOfferAgent;
}

/**
 * Once per turn, after the tracker's ops are applied: record the stage words
 * of every relationship with the player and, when one crossed into a stage
 * worth a scene, write that scene (detached: the next reply never waits for
 * it). The first run on a chat only records the stages.
 */
function runRelationshipThresholds(runtime, live, chatId) {
    try {
        const before = runtime.store.get();
        const evaluated = evaluateThresholds(before);
        let next = evaluated.state;
        // A bond strong enough thaws a byAffection conversion: offer the cure.
        for (const offer of affectionCureOffers(next, evaluated.crossings)) {
            const queued = queueCureOffer(next, { ...offer, evidence: 'A close bond is breaking through.' });
            if (queued?.ok) next = queued.state;
        }
        if (next !== before) {
            runtime.store.replace(next);
        }
        if (evaluated.offer) {
            void writeSceneOffer(runtime, live, chatId, evaluated.offer);
        }
    } catch (error) {
        logger.warn('Relationship thresholds failed; the turn stands', error);
    }
}

/**
 * Write the scene one crossing offers. On success it is queued as a
 * `scene-offer` pending op (Keep adds the lead, Set aside or a lapse
 * remembers it). When the agent is off or fails, nothing is offered.
 */
async function writeSceneOffer(runtime, live, chatId, crossing) {
    const key = `${chatId}|${crossingKey(crossing)}`;
    if (sceneOfferWritings.has(key)) {
        return;
    }
    sceneOfferWritings.add(key);
    try {
        const outcome = await sceneOfferFor(runtime, live).write({ state: runtime.store.get(), crossing });
        if (!outcome?.ok || !chatStillCurrent(chatId)) {
            return;
        }
        const state = runtime.store.get();
        const memory = readSceneOffers(state);
        if (hasPendingOffer(state) || memory.offered.includes(crossingKey(crossing)) || memory.setAside.includes(crossingKey(crossing))) {
            return;
        }
        const op = normalizeSceneOfferOp({ kind: 'scene-offer', crossing, lead: outcome.offer }, state);
        if (!op.ok) {
            logger.warn('Scene offer was not usable', op.reason);
            return;
        }
        const applied = applyEventBatch(runtime.store, [], {
            patch: (next) => addPendingOps(next, [op.op], { ttl: SCENE_OFFER_PENDING_TURNS }),
            log: (message, error) => logger.warn(message, error),
        });
        if (!applied.ok) {
            logger.warn('Could not queue the scene offer', applied.error);
            return;
        }
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'scene-offer' });
        await refreshInteractionUi(refreshContext() ?? live);
    } catch (error) {
        logger.warn('Scene offer failed; nothing is offered', error);
    } finally {
        sceneOfferWritings.delete(key);
    }
}

/** The Method Drafter (phase 5): detached, never holds up a reply. */
let methodDrafterAgent = null;
let methodDrafterRunner = null;

function methodDrafterFor(runtime, live) {
    if (!methodDrafterAgent || methodDrafterRunner !== runtime.runner) {
        methodDrafterRunner = runtime.runner;
        methodDrafterAgent = createMethodDrafter({
            runner: runtime.runner,
            getSettings: () => getSettings(refreshContext() ?? live),
            log: (message, error) => logger.warn(message, error),
        });
    }
    return methodDrafterAgent;
}

/** Once per turn: draft the method of one character with a converting power and none (see flows/method-drafting.js). */
function runMethodDrafts(runtime, live, chatId) {
    void runMethodDraftCheck({
        store: runtime.store,
        drafter: methodDrafterFor(runtime, live),
        loadShipped: loadShippedMethods,
        isCurrent: () => chatStillCurrent(chatId),
        chatKey: chatId,
        log: (message, error) => logger.warn(message, error),
        onQueued: async () => {
            bus.emit(EVENTS.MAP_UPDATED, { reason: 'method-draft' });
            await refreshInteractionUi(refreshContext() ?? live);
        },
    });
}

/** Retry / Abandon from the Training card. */
async function handleTrainingAction(action) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime?.store) {
        return;
    }
    const state = runtime.store.get();
    if (action === 'retry') {
        const retried = retryTraining(state);
        if (!retried.ok) {
            return;
        }
        runtime.store.replace(retried.state);
        void writeTechnique(runtime, live);
        return;
    }
    if (action === 'abandon') {
        const abandoned = abandonTraining(state);
        if (!abandoned.ok) {
            return;
        }
        applyEventBatch(runtime.store, [{
            type: 'ADD_EVENT',
            summary: `You gave up on training toward: ${abandoned.training.goal}`,
            tags: ['training'],
            turn: state?.meta?.turn ?? 0,
        }], {
            patch: () => abandoned.state,
            log: (message, error) => logger.warn(message, error),
        });
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'training' });
        await refreshInteractionUi(refreshContext() ?? live);
    }
}

/** Train needs a goal first: ask for one, or say why a session cannot run now. */
function gateTraining(runtime, live) {
    const state = runtime.store.get();
    const training = readTraining(state);
    if (!training || training.status === 'active') {
        return training ? 'run' : 'prompt';
    }
    trainingNotice({
        writing: 'Your technique is still being worked out.',
        ready: 'A technique is waiting for you: Keep it or Set aside first.',
        failed: 'The technique could not be worked out. Retry or abandon it on the Player tab.',
    }[training.status] ?? 'Your training is in progress.');
    return 'blocked';
}

/** Apply one deterministic downtime action and refresh the visible surfaces. */
async function performDowntime(actionId, { skipTrainingPrompt = false, leadId = null, characterId = null, picked = false } = {}) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime?.downtime) {
        return null;
    }
    if (actionId === 'train' && !skipTrainingPrompt) {
        const gate = gateTraining(runtime, live);
        if (gate === 'blocked') {
            return null;
        }
        if (gate === 'prompt') {
            openTrainingPrompt({
                state: runtime.store.get(),
                onStart: ({ goal, mentorId }) => {
                    const started = startTraining(runtime.store.get(), { goal, mentorId });
                    if (!started.ok) {
                        trainingNotice('That goal could not be started.');
                        return;
                    }
                    runtime.store.replace(started.state);
                    void performDowntime('train', { skipTrainingPrompt: true });
                },
                onPlain: () => { void performDowntime('train', { skipTrainingPrompt: true }); },
            });
            return null;
        }
    }
    // Investigate asks which lead; Socialize asks who (and needs someone here).
    if (!picked) {
        const needs = runtime.downtime.needs(actionId);
        if (needs.unavailable) {
            showChoiceRouteStatus(needs.unavailable);
            return null;
        }
        if (needs.pick) {
            openDowntimePicker({
                kind: needs.pick,
                options: needs.options,
                onPick: (id) => {
                    void performDowntime(actionId, {
                        skipTrainingPrompt,
                        picked: true,
                        ...(needs.pick === 'lead' ? { leadId: id } : { characterId: id }),
                    });
                },
            });
            return null;
        }
    }
    const before = snapshotWorldState(runtime.store.get());
    const pick = { leadId, characterId };
    const preview = runtime.downtime.buildView(actionId, pick);
    // The action line goes in first, so the engine's changes anchor on it: a
    // swipe re-narrates it and deleting it undoes them.
    const began = preview?.ok
        ? await beginSceneAction(live, { kind: 'scene', label: preview.label })
        : { posted: false, index: null };
    if (preview?.ok && !began.posted && !began.reused) {
        showChoiceRouteStatus('The downtime could not be recorded in the chat.');
        return null;
    }
    const result = await runtime.downtime.perform(actionId, pick);
    if (!result?.ok && preview?.ok) {
        await abandonSceneAction(refreshContext() ?? live);
    }
    if (!result?.ok) {
        notify([{
            id: `downtime-error:${actionId}`,
            type: 'error',
            title: 'Downtime',
            message: result?.reason === 'unknown-action'
                ? 'That downtime action is not available.'
                : (result?.error ?? 'The downtime action could not be applied.'),
            tone: 'warning',
        }]);
        return result;
    }
    try {
        notify([
            {
                id: `downtime:${actionId}:${result.turn ?? ''}`,
                type: 'downtime',
                title: result.action?.label ?? 'Downtime',
                message: result.summary ?? 'The city moves on.',
                tone: 'info',
            },
            ...diffWorldState(before, runtime.store.get()),
        ], { key: `downtime:${actionId}:${result.turn ?? ''}` });
    } catch (error) {
        logger.debug('Could not build downtime toasts', error);
    }
    if (result.directive) {
        const key = buildSceneKey('downtime', runtime.chatId, actionId, result.turn ?? 0, Date.now());
        const message = buildSceneChatMessage({ kind: SCENE_KINDS.SCENE, text: result.directive, key });
        await postSceneMessage(refreshContext() ?? live, message, { dedupeKey: key, actionLabel: result.label });
    }
    if (result.trainingComplete) {
        void writeTechnique(runtime, live);
    } else if (result.training) {
        trainingNotice(`${result.training.sessions} of ${result.training.needed} training sessions done.`);
    }
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'downtime', action: actionId });
    mapRuntime?.panelRef?.refresh?.();
    await refreshInteractionUi(live);
    return result;
}

function disposeCommandPalette() {
    commandPalette?.dispose?.();
    commandPalette = null;
}

function disposeHudPanel() {
    hudPanel?.dispose?.();
    hudPanel = null;
    hudChatId = null;
    disposeHud();
}

/* ------------------------------------------------------------------ */
/* Floating gameplay windows                                           */
/* ------------------------------------------------------------------ */

let windowManager = null;

function ensureWindowManager() {
    if (!hasDom()) {
        return null;
    }
    if (windowManager) {
        return windowManager;
    }
    windowManager = createWindowManager({
        getScope: () => currentChatId(refreshContext()) ?? 'global',
    });
    // The no-world map CTA lives inside a window; delegate it here so it can
    // close the window and open the Story wizard without a tab-host handler.
    windowManager?.layer?.addEventListener('click', (event) => {
        if (!event.target.closest?.('[data-neoterra-start-season]')) {
            return;
        }
        windowManager?.close('map');
        storyGridRequested = true;
        openShell('season');
    });
    return windowManager;
}

function windowMountFor(tabId) {
    if (tabId === 'map') {
        return (host) => mountMapPanelComponent(refreshContext() ?? ctx, host, { hosted: true });
    }
    if (tabId === 'characters') {
        return (host) => mountCodexPanelComponent(refreshContext() ?? ctx, host);
    }
    if (tabId === 'relations') {
        return (host) => mountRelationsPanelComponent(refreshContext() ?? ctx, host);
    }
    if (tabId === 'journal') {
        return (host) => mountJournalPanelComponent(refreshContext() ?? ctx, host);
    }
    if (tabId === 'log') {
        return (host) => {
            const controller = mountAgentLog(host);
            return {
                refresh: () => controller?.render?.(),
                dispose: () => controller?.destroy?.(),
            };
        };
    }
    return null;
}

function windowDisposeFor(tabId) {
    if (tabId === 'map') {
        disposeMapPanel();
        mountedMapChatId = null;
        return;
    }
    if (tabId === 'characters') {
        const chatId = mountedCodexChatId;
        disposeCodex();
        mountedCodexChatId = null;
        // The codex now shares the chat's store. If it was the only runtime
        // using it, release it here: closing the window would otherwise leave
        // a stale document in the shared registry for the next chat run.
        const stillOwned = chatId
            && (mapRuntime?.chatId === chatId
                || interactionRuntime?.chatId === chatId
                || mountedPlayerChatId === chatId);
        if (chatId && !stillOwned) {
            releaseSharedWorldStateStore(chatId);
        }
        return;
    }
    if (tabId === 'relations') {
        disposeRelationsPanel();
        mountedRelationsChatId = null;
        return;
    }
    if (tabId === 'journal') {
        disposeJournalPanel();
    }
}

/** Open Map, Codex, or Relations over the chat; the shell stays closed. */
export function openWindowTab(tabId) {
    if (!hasDom()) {
        return null;
    }
    if (!WINDOW_TABS.has(tabId)) {
        // Map, Cast, Journal and News are panel tabs now.
        openShell(tabId);
        return null;
    }
    // A window over a full-screen modal is unreachable, so the shell closes
    // first: the chat remains scrollable and the send form stays usable.
    closeShell();
    const wm = ensureWindowManager();
    if (!wm) {
        return openShellLegacyTab(tabId);
    }
    const spec = WINDOW_SPECS[tabId];
    const handle = wm.open({
        id: tabId,
        title: spec.title,
        initial: spec.initial,
        mount: windowMountFor(tabId),
        onClose: () => windowDisposeFor(tabId),
    });
    wm.focus(tabId);
    bus.emit(EVENTS.WINDOW_OPENED, { id: tabId });
    return handle;
}

/** Fallback for environments without a mountable window layer. */
function openShellLegacyTab(tabId) {
    const root = document.getElementById(UI_IDS.ROOT);
    if (!root) {
        return null;
    }
    root.hidden = false;
    root.classList.add('is-open');
    activeTab = tabId;
    root.dataset.activeTab = tabId;
    for (const tab of root.querySelectorAll('[role="tab"]')) {
        tab.setAttribute('aria-selected', tab.dataset.neoterraTab === tabId ? 'true' : 'false');
    }
    for (const panel of root.querySelectorAll('[data-neoterra-panel]')) {
        panel.hidden = panel.dataset.neoterraPanel !== tabId;
    }
    return null;
}

/**
 * Closing the map surface means closing its window when hosted, or the shell
 * when an older layout mounted it as a tab.
 */
function closeMapSurface() {
    if (windowManager?.isOpen('map')) {
        windowManager.close('map');
        return true;
    }
    return closeShell();
}

/** Rebuild an open window's content after its cached runtime was dropped. */
function remountWindow(tabId) {
    if (!windowManager?.isOpen(tabId)) {
        return;
    }
    windowManager.close(tabId, { silent: true });
    // The silent close skipped onClose, so the module-level panel singleton
    // must be dropped here or the remount early-returns a detached controller.
    windowDisposeFor(tabId);
    openWindowTab(tabId);
}

function closeWindowLayer() {
    windowManager?.dispose();
    windowManager = null;
}

function disposeSessionHome() {
    sessionHomePanel?.dispose?.();
    sessionHomePanel = null;
    sessionHomeChatId = null;
}

function handleSessionHomeAction(action) {
    if (action === 'continue') {
        closeShell();
        document.getElementById('send_textarea')?.focus?.();
        return;
    }
    if (action === 'new-timeline') {
        void startNewTimeline();
        return;
    }
    if (action === 'map' || action === 'characters' || action === 'player') {
        setActiveTab(action);
        return;
    }
    if (action === 'journal') {
        openWindowTab('journal');
        return;
    }
    if (action === 'season') {
        storyGridRequested = true;
        void mountSeasonPanel(refreshContext());
    }
}

/**
 * "New timeline" creates a new chat, leaving the current timeline intact.
 * Only a failed creation falls back to the explicit replace confirmation.
 */
async function startNewTimeline() {
    if (timelinePending) {
        return { ok: false, reason: 'pending' };
    }
    timelinePending = true;
    try {
        const live = refreshContext() ?? ctx;
        const result = await createNewTimeline({ ctx: live });
        if (!result.ok) {
            storyGridRequested = true;
            storyNotice = result.message ?? 'A new chat could not be created.';
            await mountSeasonPanel(refreshContext());
            return result;
        }
        // The new chat has no world yet: show the season grid so the user can
        // start a fresh timeline there.
        storyGridRequested = true;
        storyNotice = null;
        invalidateChatRuntimes(refreshContext() ?? live);
        await mountSeasonPanel(refreshContext());
        return result;
    } finally {
        timelinePending = false;
    }
}

/**
 * Cached per-chat store. SillyTavern does not reload extension scripts when the
 * chat changes, so the cache is keyed by chat id: a switch invalidates the
 * store instead of leaking one chat's world into another.
 */
let mapRuntime = null;
let mountedMapChatId = null;

function currentChatId(context) {
    // `ctx.chatId` lags during `CHAT_CHANGED`; the world state carries the chat
    // it belongs to, so prefer it and fall back to the context id.
    return context?.chatMetadata?.neoterra?.worldState?.chatId ?? context?.chatId ?? null;
}

function readLocalStorage() {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function buildStorylineInitiative(context, store, season) {
    let runner = null;
    try {
        const client = createAgentClient({ ctx: context });
        runner = createAgentRunner({ client });
    } catch (error) {
        logger.debug('Agent runner unavailable; travel uses the deterministic tracker', error);
    }
    const settings = () => getSettings(context);
    const log = (message, error) => logger.warn(message, error);
    const storyline = createStorylineTracker({ runner, getSettings: settings, log });
    const ending = createEndingFlow({
        store,
        agent: createEpilogueAgent({ runner, getSettings: settings, log }),
        season,
        getSettings: settings,
        log,
    });
    const castDirector = createCastDirector({ runner, getSettings: settings, log });
    const lore = createLoreAgent({ runner, getSettings: settings, log });
    const auditor = createAuditor({ runner, getSettings: settings, log });
    const architect = createArchitect({ runner, getSettings: settings, log });
    const initiative = createInitiative({
        store,
        season,
        storyline,
        ending,
        lore,
        auditor,
        architect,
        getSettings: settings,
        log,
    });
    return { initiative, ending, runner, castDirector };
}

function buildMapRuntime(context, panelRef) {
    const chatId = currentChatId(context);
    const metadata = context?.chatMetadata;
    if (!chatId || !metadata) {
        return null;
    }
    if (mapRuntime && mapRuntime.chatId === chatId) {
        mapRuntime.panelRef = panelRef;
        return mapRuntime;
    }
    const sharedInteraction = interactionRuntime && interactionRuntime.chatId === chatId
        ? interactionRuntime
        : null;
    // A stale runtime for another chat must not keep its registry entry alive.
    if (interactionRuntime && interactionRuntime.chatId !== chatId) {
        releaseSharedWorldStateStore(interactionRuntime.chatId);
        interactionRuntime = null;
    }
    let store;
    try {
        // One WorldState per chat: the map, interaction, and turn pipeline all
        // read and write the same document instead of caching their own copy.
        store = sharedInteraction?.store ?? getSharedWorldStateStore({
            metadata,
            saveMetadataDebounced: () => context?.saveMetadataDebounced?.(),
            storage: readLocalStorage(),
            chatId,
        });
    } catch (error) {
        logger.warn('Could not open the chat world state', error);
        return null;
    }
    if (!store.get()) {
        // Nothing was seeded: do not leave an unowned store in the registry.
        if (!sharedInteraction) {
            releaseSharedWorldStateStore(chatId);
        }
        return { chatId, store, panelRef, travel: null };
    }
    const season = metadata.neoterra?.seasonDefinition ?? null;
    const { initiative, ending, runner, castDirector } = sharedInteraction?.initiative
        ? {
            initiative: sharedInteraction.initiative,
            ending: sharedInteraction.ending,
            runner: sharedInteraction.runner,
            castDirector: sharedInteraction.castDirector,
        }
        : buildStorylineInitiative(context, store, season);
    const scene = sharedInteraction?.scene ?? createSceneFlow({
        store,
        season,
        director: castDirector ?? null,
        getSettings: () => getSettings(context),
        log: (message, error) => logger.warn(message, error),
    });
    const travel = createTravelFlow({
        store,
        season,
        scene,
        initiative,
        getSettings: () => getSettings(context),
        // Read through the live runtime so a panel remount (same chat) still
        // supplies the current overrides. A chip-driven travel may run before
        // the map has ever been opened, so fall back to the same loaders the
        // panel uses instead of failing with "no sources".
        loadSources: async () => {
            const fromPanel = mapRuntime?.panelRef?.getSources?.()
                ?? panelRef?.getSources?.()
                ?? null;
            return fromPanel ?? loadMapSources();
        },
        now: Date.now,
        log: (message, error) => logger.warn(message, error),
    });
    const pacing = sharedInteraction?.pacing ?? createPacingFlow({
        store,
        season,
        scene,
        initiative,
        getSettings: () => getSettings(context),
        now: Date.now,
        log: (message, error) => logger.warn(message, error),
    });
    mapRuntime = {
        chatId,
        store,
        panelRef,
        scene,
        initiative,
        ending,
        runner,
        castDirector: castDirector ?? null,
        tracker: sharedInteraction?.tracker ?? null,
        travel,
        pacing,
    };
    return mapRuntime;
}

/**
 * Post the travel arrival frame into the same chat and hand control back: the
 * frame carries the `extra.neoterra.travel` record and its dedupe key, then the
 * interaction UI is refreshed and CYOA is requested for the new message index.
 *
 * A chat switch during the awaited save must never write into the new chat. A
 * choices failure (abort, missing agent) is non-fatal: the move and the frame
 * stand, and the map update has already been announced through `onPosted`.
 *
 * Exported for tests; production callers use the default dependencies.
 */
export async function postTravelOutcome(context, runtime, result, {
    onPosted = null,
    requestChoices = requestChoicesFor,
    resolveContext = refreshContext,
    getChatId = currentChatId,
    getSettings: readSettings = (live) => getSettings(live),
    noticeDetector = detectNotice,
    combatFlow = null,
    describer = null,
    now = Date.now,
} = {}) {
    const live = resolveContext() ?? context;
    const chatId = runtime?.chatId ?? null;
    if (!chatId || getChatId(live) !== chatId) {
        logger.warn('Chat changed; skipping the travel arrival frame');
        return null;
    }
    const turn = result?.state?.meta?.turn ?? 0;
    const key = buildTravelSceneKey({
        chatId,
        from: result?.from,
        to: result?.to,
        turn,
    });
    const message = buildSceneChatMessage({
        kind: SCENE_KINDS.TRAVEL,
        text: buildTravelFrameText({
            fromName: result?.fromName,
            toName: result?.toName,
            intro: result?.intro,
        }),
        key,
        extra: {
            from: result?.from ?? null,
            to: result?.to ?? null,
            turn,
            encounter: result?.state?.scene?.encounter ?? null,
        },
        meta: sceneMetaFor(live, {
            locationId: result?.to ?? null,
            locationName: result?.toName ?? null,
            state: result?.state ?? null,
        }),
    });
    // Attach before posting so the persisted frame carries the travel record.
    if (result?.messageExtra) {
        attachTravelToMessage(message, result.messageExtra);
    }
    const posted = await postSceneMessage(live, message, {
        dedupeKey: key,
        avatarUrl: resolveSceneAvatar(live),
    });
    if (!posted.posted && !posted.deduped) {
        return posted;
    }
    // The arrival frame is decorated while the message element is fresh; a
    // reload re-runs the same decorator from the render subscription.
    decorateSceneAt(live, posted.index);
    // Announce the move before the choices round-trip so the map never waits on
    // an agent call to reflect the new location.
    try {
        onPosted?.(posted);
    } catch (error) {
        logger.warn('Could not announce the travel arrival', error);
    }
    const afterSave = resolveContext() ?? live;
    if (getChatId(afterSave) !== chatId) {
        logger.warn('Chat changed after the travel frame; skipping CYOA');
        return posted;
    }

    // Perception is a second, deterministic frame. A hostile may notice the
    // player (no state change) or, in a hostile/contested place on a strong
    // roll, spring an ambush: one combat start with a restricted first round.
    let choicesIndex = posted.index;
    let choicesMode = null;
    let settingsNow = {};
    try {
        settingsNow = (typeof readSettings === 'function' ? readSettings(afterSave) : null) ?? {};
    } catch (error) {
        logger.debug('Could not read the travel settings', error);
    }
    const encounter = result?.state?.scene?.encounter ?? null;
    let notice = null;
    try {
        notice = typeof noticeDetector === 'function'
            ? noticeDetector({
                state: result?.state ?? null,
                encounter,
                noticeFirst: settingsNow?.travel?.noticeFirst !== false,
                ambush: settingsNow?.travel?.ambush !== false,
            })
            : null;
    } catch (error) {
        logger.debug('Could not run the arrival perception check', error);
    }
    if (notice?.noticedFirst) {
        const noticeKey = buildSceneKey(
            'encounter',
            chatId,
            result?.from,
            result?.to,
            turn,
            notice.ambush ? 'ambush' : 'notice',
        );
        const rawText = buildNoticeFrameText({ state: result.state, notice });
        const text = applyContentGate(
            rawText,
            settingsNow?.contentGate ?? 'full',
            settingsNow?.contentLimits ?? {},
            { isPlayer: true },
        ).trim();
        if (text.length > 0) {
            const message = buildSceneChatMessage({
                kind: SCENE_KINDS.ENCOUNTER,
                text,
                key: noticeKey,
                extra: {
                    actorId: notice.actorId ?? null,
                    ambush: notice.ambush === true,
                    locationId: result?.to ?? null,
                },
            });
            const postedNotice = await postSceneMessage(afterSave, message, {
                dedupeKey: noticeKey,
                avatarUrl: resolveSceneAvatar(afterSave),
            }).catch((error) => {
                logger.warn('Could not post the arrival notice; the travel frame stands', error);
                return null;
            });
            if (postedNotice) {
                decorateSceneAt(afterSave, postedNotice.index);
                if (postedNotice.posted || postedNotice.deduped) {
                    choicesIndex = postedNotice.index;
                }
            }
        }
        if (!notice.ambush) {
            recordNotice(runtime?.store ?? null, encounter, notice, {
                now: typeof now === 'function' ? now : Date.now,
            });
        }
        if (notice.ambush) {
            const flow = combatFlow
                ?? (() => {
                    try {
                        return buildInteractionRuntime(afterSave)?.combat ?? null;
                    } catch (error) {
                        logger.debug('Could not build the combat flow for an ambush', error);
                        return null;
                    }
                })();
            const started = startEncounterCombat({
                flow,
                state: result?.state ?? null,
                encounter,
                openingEdge: { side: 'opponents', text: 'they struck first' },
            });
            if (started.ok) {
                markAmbushOpening(runtime?.store ?? null, {
                    actorId: notice.actorId ?? null,
                    actorName: notice.actorName ?? null,
                    now: typeof now === 'function' ? now : Date.now,
                });
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'combat-start', ambush: true });
                choicesMode = 'combat';
            } else {
                logger.warn('The ambush could not start combat; the notice frame stands', started.message);
            }
        }
    }

    // Optional atmospheric description. Start it alongside the choices request
    // so a slow model never holds up the chips; the map already closed through
    // onPosted. A chat switch before or after the call posts nothing.
    const descriptionTask = describer && typeof describer.run === 'function'
        ? runTravelDescription({
            context: afterSave,
            runtime,
            result,
            describer,
            settings: settingsNow,
            notice,
            key,
            chatId,
            getChatId,
            resolveContext,
            now,
        })
        : Promise.resolve(null);
    try {
        await requestChoices(afterSave, choicesIndex, choicesMode ? { mode: choicesMode } : undefined);
    } catch (error) {
        logger.warn('Could not request choices after travel; the frame stands', error);
    }
    await descriptionTask;
    return posted;
}

async function runTravelDescription({
    context,
    runtime,
    result,
    describer,
    settings,
    notice,
    key,
    chatId,
    getChatId,
    resolveContext,
    now,
}) {
    // Never spend a model call on a chat that already changed.
    if (getChatId(resolveContext() ?? context) !== chatId) {
        return null;
    }
    try {
        const description = await describer.run({
            state: result?.state ?? null,
            season: context?.chatMetadata?.neoterra?.seasonDefinition ?? null,
            encounter: result?.state?.scene?.encounter ?? null,
            notice,
            settings,
        });
        if (!description?.ok || typeof description.description !== 'string') {
            return null;
        }
        const stillLive = resolveContext() ?? context;
        if (getChatId(stillLive) !== chatId) {
            return null;
        }
        const text = applyContentGate(
            description.description,
            settings?.contentGate ?? 'full',
            settings?.contentLimits ?? {},
            { isPlayer: true },
        ).trim();
        if (text.length === 0) {
            return null;
        }
        const descKey = buildSceneKey('scene-desc', chatId, key);
        const message = buildSceneChatMessage({
            kind: SCENE_KINDS.SCENE,
            text,
            key: descKey,
            extra: { travelKey: key, locationId: result?.to ?? null },
        });
        const postedDescription = await postSceneMessage(stillLive, message, {
            dedupeKey: descKey,
            avatarUrl: resolveSceneAvatar(stillLive),
        }).catch((error) => {
            logger.debug('Could not post the travel description', error);
            return null;
        });
        if (!postedDescription) {
            return null;
        }
        decorateSceneAt(stillLive, postedDescription.index);
        // Only a genuinely new frame is recorded; a deduped re-render must not
        // append a second cache entry for the same travel key.
        if (postedDescription.posted !== true) {
            return postedDescription;
        }
        try {
            const store = runtime?.store ?? null;
            const current = store?.get?.();
            if (current) {
                const cloned = snapshotWorldState(current);
                if (cloned) {
                    const existing = Array.isArray(cloned.flags?.travelDescriptions)
                        ? cloned.flags.travelDescriptions
                        : [];
                    cloned.flags = {
                        ...(cloned.flags ?? {}),
                        travelDescriptions: [
                            ...existing,
                            {
                                key,
                                text,
                                at: typeof now === 'function' ? now() : Date.now(),
                            },
                        ].slice(-10),
                    };
                    store.replace(cloned);
                }
            }
        } catch (error) {
            logger.debug('Could not record the travel description', error);
        }
        return postedDescription;
    } catch (error) {
        logger.debug('The travel description failed; the arrival frame stands', error);
        return null;
    }
}

/**
 * Should a successful travel reveal the chat? Only a posted (or deduped) frame
 * counts; a rejected travel, an `alreadyThere` no-op, or a partial failed post
 * keeps the map open. Exported for tests.
 */
export function shouldCloseAfterTravel(posted, settings) {
    if (!posted || (posted.posted !== true && posted.deduped !== true)) {
        return false;
    }
    return settings?.map?.closeOnTravel !== false;
}

/**
 * Should an accepted travel announce itself to the player? Exported for tests.
 *
 * `alreadyThere` is a no-op, not an arrival. The setting is the single switch
 * for every arrival cue. A chat switch during the awaited post must not land
 * the cue in the new chat: when the runtime has a chat id, the live id must
 * match it (a missing live id is treated as unknown, not as a match).
 */
export function shouldAnnounceArrival({ result, settings, liveChatId = null, chatId = null } = {}) {
    if (!result || result.ok !== true || result.alreadyThere === true) {
        return false;
    }
    if (settings?.map?.arrivalFeedback === false) {
        return false;
    }
    if (chatId) {
        return liveChatId === chatId;
    }
    return !liveChatId;
}

/**
 * Should the map toolbar's Return-to-chat button pulse? Only when the arrival
 * cues are on and the map is staying open (a closing map has nothing to
 * point at). Pure; exported for tests.
 */
export function shouldPulseReturn({ settings, posted } = {}) {
    if (settings?.map?.arrivalFeedback === false) {
        return false;
    }
    return !shouldCloseAfterTravel(posted, settings);
}

/** Is the map currently visible (hosted window or the legacy tab)? */
function isMapSurfaceOpen() {
    try {
        if (windowManager?.isOpen?.('map')) {
            return true;
        }
    } catch {
        // A missing window manager means the legacy tab layout.
    }
    return isShellOpen() && getActiveTab() === 'map';
}

/**
 * One travel execution shared by the map and by routed travel chips. Returns
 * `{ ok, result, posted }` instead of throwing; the caller decides whether to
 * show a status line (a chip) or keep the map open (the map handler).
 */
/** The describer may live on the map runtime or on the interaction runtime. */
function resolveSceneDescriber(runtime, live) {
    if (runtime?.sceneDescriber) {
        return runtime.sceneDescriber;
    }
    try {
        return buildInteractionRuntime(live)?.sceneDescriber ?? null;
    } catch (error) {
        logger.debug('Could not build the scene describer', error);
        return null;
    }
}

async function runTravelTo(context, runtime, panelRef, to, { remountOnChatSwitch = false, actionLabel = null, viaLead = false } = {}) {
    const travel = runtime?.travel ?? null;
    if (!travel || typeof to !== 'string' || to.length === 0) {
        return { ok: false, reason: travel ? 'no-destination' : 'no-travel' };
    }
    // Travel is a new action: the last reply's background passes stop first,
    // so none of their changes land on the travel line.
    await cancelBackgroundWork('travel');
    // The user may have switched chats with the map open. Never write into
    // the previous chat's timeline (or onto the new chat's message).
    const live = refreshContext();
    const liveChatId = currentChatId(live ?? context);
    if (liveChatId && liveChatId !== runtime.chatId) {
        if (remountOnChatSwitch) {
            logger.info('Chat changed; remounting the map before travel');
            disposeMapPanel();
            mountedMapChatId = null;
            await mountMapPanelForActiveChat();
        }
        return { ok: false, reason: 'chat-changed' };
    }
    const beforeTravel = snapshotWorldState(runtime.store.get());
    const travelSummaryKey = `travel:${to}:${beforeTravel?.meta?.turn ?? ''}`;
    // Post the player's action line first so the move (and everything the
    // travel agents write) is anchored to it: deleting the line undoes the trip.
    const destination = runtime.store.get()?.locations?.[to]?.name ?? to;
    const actionContext = refreshContext() ?? context;
    if (runtime.store.get()?.scene?.locationId !== to) {
        await beginSceneAction(actionContext, { kind: 'travel', label: actionLabel ?? `Travel → ${destination}` });
    }
    const result = await trackWorldWork(travel.travel({ to, ...(viaLead ? { viaLead: true } : {}) }));
    if (!result.ok || result.alreadyThere === true) {
        await abandonSceneAction(refreshContext() ?? context);
    }
    if (!result.ok) {
        logger.info('Travel rejected', { reason: result.reason, message: result.message });
        // Never refuse silently: say why (a fight still on, an uncharted place).
        try {
            notify([{
                id: `travel-refused:${result.reason}:${to}`,
                type: 'travel',
                title: 'Cannot travel',
                message: result.reason === 'in-combat'
                    ? 'You are still in a fight. End combat first (above the input).'
                    : (result.message ?? 'That trip is not possible right now.'),
                tone: 'warning',
            }]);
        } catch (error) {
            logger.debug('Could not show the travel refusal', error);
        }
        bus.emit(EVENTS.MAP_UPDATED, { travel: result });
        return { ok: false, reason: result.reason ?? 'rejected', result };
    }
        // Arrivals/departures from the Cast Director are surfaced once per
        // travel; the toast stack dedupes ids across later repaints.
        try {
            notify(diffWorldState(beforeTravel, runtime.store.get()), { key: travelSummaryKey, carry: true });
        } catch (error) {
            logger.debug('Could not build travel toasts', error);
        }
        // `onPosted` fires before the choices round-trip, so the handoff back to
        // the chat is immediate instead of waiting on an agent-backed request.
        const announce = (posted = null) => {
            panelRef?.refresh?.();
            bus.emit(EVENTS.MAP_UPDATED, { travel: result, intro: result.intro ?? null });
            let settingsNow = null;
            try {
                settingsNow = getSettings(refreshContext() ?? context);
            } catch (error) {
                logger.debug('Could not read map settings', error);
            }
            let shouldClose = false;
            try {
                shouldClose = shouldCloseAfterTravel(posted, settingsNow);
            } catch (error) {
                logger.debug('Could not read map.closeOnTravel', error);
            }
            // Arrival cues fire from the travel flow, never the turn diff. A
            // chat switch during the awaited post must not toast into the new
            // chat, and `alreadyThere`/rejected travel is not an arrival.
            const liveChatId = currentChatId(refreshContext() ?? context);
            const announceArrival = shouldAnnounceArrival({
                result,
                settings: settingsNow,
                liveChatId,
                chatId: runtime.chatId,
            });
            const summary = announceArrival
                ? buildArrivalSummary({ result, state: runtime.store.get() })
                : null;
            if (summary && settingsNow?.map?.arrivalFeedback !== false) {
                try {
                    notify([buildArrivalToast(summary, { mapStayedOpen: !shouldClose })], { key: travelSummaryKey, carry: true });
                } catch (error) {
                    logger.debug('Could not show the arrival toast', error);
                }
            }
            // Persist the arrival prose and its arrival-time facts so the
            // sidebar card survives the panel being disposed (close → reopen).
            if (announceArrival && summary?.key && result.intro?.text) {
                writeArrivalIntro(refreshContext() ?? context, summary.key, result.intro.text, {
                    timeSlot: summary.timeSlot,
                    district: summary.district,
                    turns: summary.turns,
                    hasEncounter: summary.hasEncounter,
                    hostiles: summary.hostiles,
                });
            }
            // Only a real arrival that leaves the map open pulses the Return
            // button; a closing map has nothing to point at.
            if (announceArrival && shouldPulseReturn({ settings: settingsNow, posted })) {
                try {
                    panelRef?.pulseArrival?.({ key: summary?.key ?? null });
                } catch (error) {
                    logger.debug('Could not pulse the Return button', error);
                }
            }
            // A chip-driven trip runs while the chat is visible: only close a
            // surface that is actually open, never the shell on another tab.
            if (shouldClose && isMapSurfaceOpen()) {
                closeMapSurface();
            }
        };
        if (result.alreadyThere === true) {
            announce();
            return { ok: true, result, posted: null, alreadyThere: true };
        }
        // The Director narrates the arrival from the directives; the separate
        // scene-describer frame is no longer posted.
        const posted = await postTravelOutcome(context, runtime, result, {
            onPosted: announce,
            describer: null,
        })
            .catch((error) => {
                // The move is already committed. A save/post failure must not
                // swallow the arrival cue: announce what happened.
                logger.warn('Travel arrival frame failed; keeping the move', error);
                return null;
            });
        if (!posted) {
            // No chat/aborted post: still let the map reflect the committed move.
            announce();
            return { ok: true, result, posted: null };
        }
        // A partial post (chat array only, no renderer) still needs its choices.
        if (!posted.posted && !posted.deduped) {
            announce(posted);
        }
        return { ok: true, result, posted };
}

/**
 * Follow a lead: travel to where it points (the normal trip, anchored on a
 * `Follow: <title>` action line), then post the lead's setup as the scene.
 * Already there: only the scene. The setup is a hidden directive on the action
 * line, so a swipe re-narrates it and deleting the line undoes it. Following
 * never resolves the lead; the story does.
 */
async function followLead(leadId) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime) {
        return { ok: false, reason: 'no-runtime' };
    }
    const before = runtime.store.get();
    const lead = (Array.isArray(before?.flags?.leads) ? before.flags.leads : []).find((entry) => entry?.id === leadId);
    const plan = planFollow(before, lead);
    if (plan.action === 'none') {
        showChoiceRouteStatus(plan.reason === 'in-combat'
            ? 'You are still in a fight. End combat first.'
            : 'That lead does not point anywhere you can go right now.');
        return { ok: false, reason: plan.reason };
    }
    const label = followActionLabel(plan.lead);
    const key = buildSceneKey('follow', runtime.chatId, plan.lead.id, before.meta?.turn ?? 0);
    if (plan.action === 'travel') {
        const map = ensureMapRuntimeForChoices(live, runtime);
        if (!map?.travel) {
            showChoiceRouteStatus('Travel is unavailable in this chat.');
            return { ok: false, reason: 'no-travel' };
        }
        const panelRef = map.panelRef
            && (typeof map.panelRef.refresh === 'function' || typeof map.panelRef.getSources === 'function')
            ? map.panelRef
            : null;
        const outcome = await runTravelTo(live, map, panelRef, plan.to, { actionLabel: label, viaLead: true });
        if (outcome.ok === false) {
            return { ok: false, reason: outcome.reason ?? 'rejected' };
        }
    }
    const now = refreshContext() ?? live;
    const message = buildSceneChatMessage({
        kind: SCENE_KINDS.ENCOUNTER,
        text: buildFollowDirective(runtime.store.get(), plan.lead),
        key,
    });
    const posted = await postSceneMessage(now, message, { dedupeKey: key, actionLabel: label });
    if (!posted?.posted && !posted?.deduped) {
        showChoiceRouteStatus('The scene could not be recorded in the chat.');
        return { ok: false, reason: posted?.reason ?? 'post-failed' };
    }
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'follow' });
    return { ok: true, leadId, traveled: plan.action === 'travel' };
}

function buildMapTravelHandler(context, runtime, panelRef) {
    if (!runtime?.travel) {
        return null;
    }
    return async (request) => {
        if (!request?.to) {
            return false;
        }
        const outcome = await runTravelTo(context, runtime, panelRef, request.to, {
            remountOnChatSwitch: true,
        });
        return outcome.ok === true;
    };
}

/** Re-read the live context so a chat switch is visible, then mount the map. */
async function mountMapPanelForActiveChat() {
    return mountMapPanelComponent(refreshContext());
}

async function mountMapPanelComponent(context, host = document.querySelector('[data-neoterra-map-host]'), { hosted = false } = {}) {
    if (!hasDom()) {
        return null;
    }
    if (!host) {
        return null;
    }
    if (!hasWorldInChat(context)) {
        // No world: one CTA instead of an empty map with disabled travel.
        disposeMapPanel();
        mountedMapChatId = null;
        host.innerHTML = `
        <div class="neoterra-map-empty" data-neoterra-map-empty>
            <h3>No world in this chat</h3>
            <p>Start a season to unlock the districts, travel, and the living city.</p>
            <button type="button" class="menu_button" data-neoterra-start-season>Start a season</button>
        </div>`;
        return null;
    }
    try {
        // A chat switch keeps this module loaded: drop the old panel/store so
        // nothing is written into the previous chat's metadata.
        const chatId = currentChatId(context);
        if (chatId && mountedMapChatId && mountedMapChatId !== chatId) {
            disposeMapPanel();
        }
        mountedMapChatId = chatId;
        const ref = { panel: null };
        const runtime = buildMapRuntime(context, {
            getSources: () => ref.panel?.getSources?.() ?? null,
            refresh: () => ref.panel?.refresh?.(),
        });
        const onTravel = buildMapTravelHandler(context, runtime, {
            getSources: () => ref.panel?.getSources?.() ?? null,
            refresh: () => ref.panel?.refresh?.(),
            pulseArrival: (payload) => ref.panel?.pulseArrival?.(payload),
        });
        // The overlay gates off-screen text at render time; contentGate and
        // contentLimits are top-level settings, not map settings. The panel
        // re-reads this getter on every repaint.
        const mapSettingsNow = () => {
            const whole = getSettings(refreshContext() ?? context);
            return {
                ...(whole.map ?? {}),
                contentGate: whole.contentGate,
                contentLimits: whole.contentLimits,
                // The director card and the panel's fallback pacing flow must
                // see the user's pacing settings, not only the map slice.
                pacing: whole.pacing,
                // The newspaper teaser/reader and the [NEOTERRA_NEWS] block
                // need the feature settings; the panel gets the map slice.
                newspaper: whole.newspaper,
            };
        };
        const panel = await mountMapPanel({
            root: host,
            ctx: context,
            season: context?.chatMetadata?.neoterra?.seasonDefinition ?? null,
            registry: context?.chatMetadata?.neoterra?.registry ?? null,
            settings: mapSettingsNow(),
            getSettings: mapSettingsNow,
            getContext: () => refreshContext() ?? context,
            store: runtime?.store ?? null,
            pacing: runtime?.pacing ?? null,
            scene: runtime?.scene ?? null,
            initiative: runtime?.initiative ?? null,
            hosted,
            onFogChange: (enabled) => {
                try {
                    setSetting(refreshContext() ?? context, 'map.showFogOfWar', enabled === true);
                } catch (error) {
                    logger.warn('Could not save the fog setting', error);
                }
            },
            onTravel,
            onFollow: (leadId) => followLead(leadId),
            // The toolbar X used to only send CLOSE to the panel's own state
            // machine, so nothing visible happened. The host closes the map
            // window (or the shell in the legacy tab layout).
            onClose: () => closeMapSurface(),
        });
        ref.panel = panel;
        return panel;
    } catch (error) {
        logger.warn('Could not mount the city map', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The city map could not be mounted.</p>';
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Character Codex                                                     */
/* ------------------------------------------------------------------ */

let mountedCodexChatId = null;

async function mountCodexPanelComponent(context, host = document.querySelector('[data-neoterra-codex-host]')) {
    if (!hasDom()) {
        return null;
    }
    if (!host) {
        return null;
    }
    const chatId = currentChatId(context);
    const metadata = context?.chatMetadata;
    if (!chatId || !metadata) {
        disposeCodex();
        host.removeAttribute('data-neoterra-codex-error');
        host.innerHTML = '<p class="neoterra-empty">Open a chat to see its character codex.</p>';
        return null;
    }
    if (mountedCodexChatId && mountedCodexChatId !== chatId) {
        disposeCodex();
    }
    mountedCodexChatId = chatId;
    host.removeAttribute('data-neoterra-codex-error');
    try {
        // Form rules are a global document; loading them without the chat slice
        // keeps every season's ids unresolved only where they belong.
        const { season, registry, formGroups, formRules, profiles, factions, locations, districts } = await loadCodexData({ metadata });
        let codexRunner = null;
        try {
            codexRunner = createAgentRunner({ client: createAgentClient({ ctx: context }) });
        } catch (error) {
            logger.debug('Form Architect runner unavailable; missing forms fall back', error);
        }
        const formArchitect = createFormArchitect({
            runner: codexRunner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        });
        const characterCreator = createCharacterCreator({
            runner: codexRunner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        });
        const goalInference = createGoalInference({
            runner: codexRunner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        });
        const store = getSharedWorldStateStore({
            metadata,
            // Read the live context at save time: the codex may be the first
            // runtime to open the store, and a captured `context` from that
            // mount would pin an old chat's metadata closure.
            saveMetadataDebounced: () => (refreshContext() ?? context)?.saveMetadataDebounced?.(),
            storage: readLocalStorage(),
            chatId,
            context: { registry, formGroups, formRules },
        });
        return mountCodex({
            root: host,
            store,
            // The shell's runtime lifecycle owns the shared store; the codex
            // must not cancel its pending saves when the panel is disposed.
            ownsStore: false,
            season,
            registry,
            formGroups,
            formRules,
            profiles,
            ctx: context,
            formArchitect,
            characterCreator,
            goalInference,
            pushToast: (toasts, meta) => {
                if (meta?.playerCard) {
                    for (const toast of toasts ?? []) {
                        if (toast?.id) {
                            pendingPlayerCards.set(toast.id, meta.playerCard);
                        }
                    }
                }
                notify(toasts);
            },
            creatorData: { factions, locations, districts },
            loadExemplars: () => loadCardExemplars({
                registry,
                seasonId: season?.id ?? null,
            }),
            getSettings: () => getSettings(context),
            onIdentityChange: ({ identity }) => {
                const root = metadata.neoterra ?? (metadata.neoterra = {});
                root.playerIdentity = identity;
                try {
                    context?.saveMetadataDebounced?.();
                } catch (error) {
                    logger.debug('Could not persist the player identity', error);
                }
                invalidateChatRuntimes(context, { keepCodex: true });
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'identity', identity });
            },
            onWorldChange: () => {
                invalidateChatRuntimes(context, { keepCodex: true });
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'codex' });
            },
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        host.dataset.neoterraCodexError = message;
        logger.warn('Could not mount the character codex', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The character codex could not be mounted.</p>';
        return null;
    }
}

async function mountCodexPanelForActiveChat() {
    return mountCodexPanelComponent(refreshContext());
}

/* ------------------------------------------------------------------ */
/* Relations graph                                                     */
/* ------------------------------------------------------------------ */

let relationsPanel = null;
let mountedRelationsChatId = null;

function disposeRelationsPanel() {
    relationsPanel?.dispose?.();
    relationsPanel = null;
}

async function mountRelationsPanelForActiveChat() {
    return mountRelationsPanelComponent(refreshContext());
}

async function mountRelationsPanelComponent(context, host = document.querySelector('[data-neoterra-relations-host]')) {
    if (!hasDom()) {
        return null;
    }
    if (!host) {
        return null;
    }
    const chatId = currentChatId(context);
    if (mountedRelationsChatId && mountedRelationsChatId !== chatId) {
        disposeRelationsPanel();
    }
    mountedRelationsChatId = chatId;
    if (relationsPanel && chatId) {
        // Re-activating the tab must keep the user's selection and filters.
        relationsPanel.refresh();
        return relationsPanel;
    }
    try {
        const metadata = context?.chatMetadata;
        const resolved = resolveCodexRegistry(metadata);
        const registry = chatId ? await resolved.registry : null;
        // A chat switch during the fetch must not paint into the new chat.
        if (mountedRelationsChatId !== chatId) {
            return null;
        }
        disposeRelationsPanel();
        relationsPanel = mountRelationships({
            root: host,
            getState: () => liveWorldState(),
            getRegistry: () => registry,
            getSettings: () => getSettings(refreshContext() ?? context),
        });
        return relationsPanel;
    } catch (error) {
        logger.warn('Could not mount the relationship graph', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The relationship graph could not be mounted.</p>';
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Journal                                                             */
/* ------------------------------------------------------------------ */

let journalPanel = null;
let mountedJournalChatId = null;
/** A view the next Journal mount or refresh should land on ('leads'). */
let pendingJournalView = null;

function disposeJournalPanel() {
    journalPanel?.dispose?.();
    journalPanel = null;
    mountedJournalChatId = null;
    disposeNewsTab();
}

/* Cast tab: People (the codex) or Relations (the graph). */
let castView = 'people';

function applyCastView(root = document.getElementById(UI_IDS.ROOT)) {
    if (!root) return;
    const relations = castView === 'relations';
    for (const button of root.querySelectorAll('[data-neoterra-cast-view]')) {
        button.setAttribute('aria-pressed', String(button.dataset.neoterraCastView === castView));
    }
    const codexHost = root.querySelector('[data-neoterra-codex-host]');
    const relationsHost = root.querySelector('[data-neoterra-relations-host]');
    if (codexHost) codexHost.hidden = relations;
    if (relationsHost) relationsHost.hidden = !relations;
    if (relations) void mountRelationsPanelForActiveChat();
    else void mountCodexPanelForActiveChat();
}

function setCastView(view) {
    castView = view === 'relations' ? 'relations' : 'people';
    applyCastView();
}

async function mountJournalTab({ opening = false } = {}) {
    const host = document.querySelector('[data-neoterra-journal-host]');
    return mountJournalPanelComponent(refreshContext() ?? ctx, host, { opening });
}

let newsTab = null;
let newsTabChatId = null;

function disposeNewsTab() {
    newsTab?.dispose?.();
    newsTab = null;
    newsTabChatId = null;
}

function mountNewsTab() {
    const host = document.querySelector('[data-neoterra-news-host]');
    if (!host) return null;
    const live = refreshContext() ?? ctx;
    const chatId = currentChatId(live);
    if (newsTab && newsTabChatId === chatId) {
        newsTab.refresh();
        return newsTab;
    }
    disposeNewsTab();
    newsTabChatId = chatId;
    newsTab = mountNewspaperInline({
        root: host,
        getState: () => liveWorldState(),
        getSettings: () => getSettings(refreshContext() ?? ctx),
    });
    return newsTab;
}

/** After a runtime reset: rebuild whichever of Relations, Journal, News is showing. */
function remountSecondaryTabs() {
    if (!isShellOpen()) return;
    const tab = getActiveTab();
    if (tab === 'characters' && castView === 'relations') void mountRelationsPanelForActiveChat();
    if (tab === 'journal') void mountJournalTab();
    if (tab === 'newspaper') mountNewsTab();
}

async function mountJournalPanelComponent(context, host = null, { opening = false } = {}) {
    if (!hasDom()) {
        return null;
    }
    if (!host) {
        return null;
    }
    const chatId = currentChatId(context);
    if (mountedJournalChatId && mountedJournalChatId !== chatId) {
        disposeJournalPanel();
    }
    mountedJournalChatId = chatId;
    const requestedView = pendingJournalView;
    pendingJournalView = null;
    if (journalPanel) {
        // Only the leads link lands on Leads; a plain open starts on Timeline.
        const view = resolveJournalOpenView({
            requested: requestedView,
            current: journalPanel.getView?.() ?? null,
            opening,
        });
        if (journalPanel.setView && view !== journalPanel.getView?.()) {
            journalPanel.setView(view);
        } else {
            journalPanel.refresh();
        }
        return journalPanel;
    }
    try {
        journalPanel = mountJournal({
            root: host,
            initialView: resolveJournalOpenView({ requested: requestedView, opening: true }),
            getState: () => liveWorldState(),
            getSeason: () => currentSeasonDefinition(),
            onFollow: (leadId) => followLead(leadId),
            onClose: () => {
                if (windowManager?.isOpen('journal')) {
                    windowManager.close('journal');
                } else {
                    closeShell();
                }
            },
        });
        return journalPanel;
    } catch (error) {
        logger.warn('Could not mount the journal', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The journal could not be mounted.</p>';
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Domain sensorium (villain POV)                                      */
/* ------------------------------------------------------------------ */

let domainPanel = null;
let mountedDomainChatId = null;

function currentSeasonDefinition(context = refreshContext()) {
    return context?.chatMetadata?.neoterra?.seasonDefinition ?? null;
}

function disposeDomainPanel() {
    domainPanel?.dispose?.();
    domainPanel = null;
}

async function mountDomainPanelForActiveChat() {
    return mountDomainPanelComponent(refreshContext());
}

async function mountDomainPanelComponent(context) {
    if (!hasDom()) {
        return null;
    }
    const host = document.querySelector('[data-neoterra-domain-host]');
    if (!host) {
        return null;
    }
    const chatId = currentChatId(context);
    const season = currentSeasonDefinition(context);
    if (!isDomainTabVisible(liveWorldState(), season)) {
        disposeDomainPanel();
        host.innerHTML = '<p class="neoterra-empty">This season has no domain view.</p>';
        return null;
    }
    if (mountedDomainChatId && mountedDomainChatId !== chatId) {
        disposeDomainPanel();
    }
    mountedDomainChatId = chatId;
    if (domainPanel && chatId) {
        domainPanel.refresh();
        return domainPanel;
    }
    try {
        const metadata = context?.chatMetadata;
        const registrySource = resolveCodexRegistry(metadata).registry;
        const [registry, locations, districts] = await Promise.all([
            Promise.resolve(registrySource).catch(() => null),
            loadLocations().catch(() => null),
            loadDistricts().catch(() => null),
        ]);
        if (mountedDomainChatId !== chatId) {
            return null;
        }
        const fullRegistry = await loadRegistry().catch(() => registry);
        if (mountedDomainChatId !== chatId) {
            return null;
        }
        disposeDomainPanel();
        domainPanel = mountSensorium({
            root: host,
            getState: () => liveWorldState(),
            getSeason: () => currentSeasonDefinition(),
            getRegistry: () => fullRegistry ?? registry,
            getLocations: () => locations,
            getDistricts: () => districts,
            getSettings: () => getSettings(refreshContext() ?? context),
            getMethods: () => methodsInPlay(liveWorldState() ?? {}),
            // A standing order for one convert (the Domain tab's pickers).
            onSetOrder: (convertId, raw) => {
                const runtime = buildInteractionRuntime(refreshContext() ?? context);
                if (!runtime?.store?.get()) {
                    return { ok: false, reason: 'unavailable' };
                }
                const result = setOrder(runtime.store.get(), convertId, raw);
                if (result.ok) {
                    runtime.store.replace(result.state);
                    bus.emit(EVENTS.MAP_UPDATED, { reason: 'orders' });
                }
                return result;
            },
        });
        return domainPanel;
    } catch (error) {
        logger.warn('Could not mount the domain sensorium', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The domain view could not be mounted.</p>';
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Player sheet                                                       */
/* ------------------------------------------------------------------ */

let playerPanel = null;
let mountedPlayerChatId = null;
let playerRefreshOff = null;

function disposePlayerPanelComponent() {
    disposeMountedPlayerPanel();
    playerPanel = null;
}

async function mountPlayerPanelForActiveChat() {
    return mountPlayerPanelComponent(refreshContext());
}

async function mountPlayerPanelComponent(context) {
    if (!hasDom()) {
        return null;
    }
    const host = document.querySelector('[data-neoterra-player-host]');
    if (!host) {
        return null;
    }
    const chatId = currentChatId(context);
    const metadata = context?.chatMetadata;
    if (!chatId || !metadata) {
        disposePlayerPanelComponent();
        mountedPlayerChatId = null;
        host.innerHTML = '<p class="neoterra-empty">Open a chat with a world to see the player sheet.</p>';
        return null;
    }
    const store = sharedStoreFor(context);
    if (!store || !store.get()) {
        disposePlayerPanelComponent();
        mountedPlayerChatId = null;
        // `sharedStoreFor` may have registered an empty store; release it when
        // no other runtime owns it so it cannot linger across the chat.
        const ownedByMap = mapRuntime?.chatId === chatId;
        const ownedByInteraction = interactionRuntime?.chatId === chatId;
        if (!ownedByMap && !ownedByInteraction) {
            releaseSharedWorldStateStore(chatId);
        }
        host.innerHTML = '<p class="neoterra-empty">This chat has no active world. Start a season to see the player sheet.</p>';
        return null;
    }
    if (mountedPlayerChatId && mountedPlayerChatId !== chatId) {
        disposePlayerPanelComponent();
    }
    mountedPlayerChatId = chatId;
    if (playerPanel) {
        playerPanel.refresh();
        return playerPanel;
    }
    try {
        const season = metadata.neoterra?.seasonDefinition ?? null;
        const resolved = resolveCodexRegistry(metadata);
        const registry = await resolved.registry;
        // A chat switch during the registry fetch must not paint into the new
        // chat with the previous chat's sheet.
        if (mountedPlayerChatId !== chatId) {
            return null;
        }
        disposePlayerPanelComponent();
        playerPanel = mountPlayerPanel({
            root: host,
            store,
            season,
            registry,
            ctx: context,
            onChange: () => {
                // The sheet writes through the shared store; refresh the other
                // surfaces that read the same document.
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'player-edit' });
            },
            onTrainingAction: (action) => handleTrainingAction(action),
        });
        return playerPanel;
    } catch (error) {
        logger.warn('Could not mount the player sheet', error);
        host.innerHTML = '<p class="neoterra-error" role="alert">The player sheet could not be mounted.</p>';
        return null;
    }
}

/**
 * Drop the chat-bound runtimes and the shared store they were using. The next
 * activation rebuilds them from metadata; the gate resets so the first turn in
 * the rebuilt runtime is accepted again.
 */
function disposeChatRuntimes({ keepChatId = null } = {}) {
    void cancelBackgroundWork('chat-change');
    const chatIds = [...new Set(
        [mapRuntime?.chatId, interactionRuntime?.chatId, mountedPlayerChatId, mountedCodexChatId].filter(Boolean),
    )];
    mapRuntime = null;
    mountedMapChatId = null;
    interactionRuntime = null;
    choicesBar = null;
    disposeConfirmBar();
    disposeAttemptCard();
    attemptCard = null;
    // The sheet holds the same store; a released store must never be written
    // back through a stale manual edit.
    disposePlayerPanelComponent();
    mountedPlayerChatId = null;
    // The registry is the single disposal point; the two runtimes share a store.
    for (const chatId of chatIds) {
        // A mounted codex still reads and writes its chat's shared store, so
        // releasing it here would leave the panel and the remounted map on two
        // different documents. `keepChatId` pins it for that one caller.
        if (chatId === keepChatId) {
            continue;
        }
        releaseSharedWorldStateStore(chatId);
    }
    turnGate.reset();
}

/**
 * Drop sibling runtimes that cache their own WorldState copy after the codex
 * mutates the shared document. The next activation rebuilds them from metadata.
 */
function invalidateChatRuntimes(context, { keepCodex = false } = {}) {
    // The codex and the map now share one store per chat. Keeping the codex
    // mounted means keeping that store alive so the remounted map (and the
    // choices pipeline) read the document the codex just wrote, not the
    // still-unsaved metadata copy.
    const keepStoreChatId = keepCodex ? mountedCodexChatId : null;
    disposeChatRuntimes({ keepChatId: keepStoreChatId });
    disposeMapPanel();
    disposeChoicesBar();
    disposeConfirmBar();
    disposeAttemptCard();
    attemptCard = null;
    if (!keepCodex) {
        disposeCodex();
    }
    // A hosted window keeps its frame but its cached panel was just dropped:
    // rebuild it so the open window cannot paint a stale world.
    remountWindow('map');
    if (!keepCodex) {
        remountWindow('characters');
    }
    remountWindow('relations');
    remountWindow('journal');
    if (isShellOpen() && getActiveTab() === 'player') {
        void mountPlayerPanelForActiveChat();
    }
    if (isShellOpen() && getActiveTab() === 'map') {
        void mountMapPanelForActiveChat();
    }
    if (isShellOpen() && getActiveTab() === 'characters' && !keepCodex) {
        applyCastView();
    }
    remountSecondaryTabs();
    void refreshInteractionUi(context ?? refreshContext());
}

/* ------------------------------------------------------------------ */
/* Ending and CYOA wiring                                               */
/* ------------------------------------------------------------------ */

/**
 * A chat copies its cast's powers at season start; bring them up to the
 * hand-written canon in `powers.json` once per chat load.
 */
const powersRefreshed = new Set();
async function refreshStoredPowers(store, chatId) {
    if (!store?.get || powersRefreshed.has(chatId)) {
        return;
    }
    powersRefreshed.add(chatId);
    try {
        const profiles = await loadProfiles();
        if (interactionRuntime?.store !== store) {
            return;
        }
        const result = refreshCanonPowers(store.get(), profiles);
        if (result.changed) {
            store.replace(result.state);
            logger.debug(`Refreshed powers for ${result.updated.join(', ')}`);
        }
    } catch (error) {
        logger.debug('Could not refresh stored powers', error);
    }
}

/**
 * Older chats marked converted characters `corrupted` and nothing else; give
 * each the conversion of the method that matches their card (decision O1).
 * Needs the shipped methods, so it waits for them and runs once per chat
 * (a chat with nothing to adopt, or no methods in play yet, tries again on
 * the next load).
 */
const conversionsAdopted = new Set();
async function adoptStoredConversions(store, chatId) {
    if (!store?.get || conversionsAdopted.has(chatId)) {
        return;
    }
    try {
        await loadShippedMethods();
        if (interactionRuntime?.store !== store) {
            return;
        }
        const registry = await loadRegistry();
        const result = adoptCorruptedConversions(store.get(), { registry });
        if (result.pending) {
            return;
        }
        conversionsAdopted.add(chatId);
        if (result.changed) {
            store.replace(result.state);
            logger.debug(`Recorded conversions for ${result.adopted.join(', ')}`);
        }
    } catch (error) {
        logger.debug('Could not record old conversions', error);
    }
}

/**
 * An older chat whose player is already corrupted gets the season's main
 * method as the source (phase 5, O1). Needs the shipped methods, so it runs
 * once they have loaded; with none it changes nothing.
 */
const corruptionSourceFilled = new Set();
async function backfillStoredCorruptionSource(store, chatId) {
    if (!store?.get || corruptionSourceFilled.has(chatId)) {
        return;
    }
    corruptionSourceFilled.add(chatId);
    try {
        const shipped = await loadShippedMethods();
        if (interactionRuntime?.store !== store) {
            return;
        }
        const result = backfillPlayerCorruptionSource(store.get(), shipped);
        if (result.changed) {
            store.replace(result.state);
            logger.debug('Gave the player\'s corruption its source method');
        }
    } catch (error) {
        logger.debug('Could not fill the corruption source', error);
    }
}

/** A fight left open by an older version is closed on load, with a Journal note. */
function closeOldFight(store) {
    try {
        const result = closeLegacyFight(store?.get?.());
        if (result.changed) {
            store.replace(result.state);
            logger.debug('Closed an unfinished fight from an older version');
        }
    } catch (error) {
        logger.debug('Could not close an old fight', error);
    }
}

let interactionRuntime = null;
let interactionSubscription = null;
let choicesBar = null;

/** The attempt card: the second section of the interaction strip. */
function ensureAttemptHost() {
    return ensureStripSection('attempt');
}

/** Choices: the last section of the interaction strip. */
function ensureChoicesHost() {
    return ensureStripSection('choices');
}

function ensureEndingHost() {
    let host = document.getElementById('neoterra-ending-host');
    if (host) {
        return host;
    }
    host = document.createElement('div');
    host.id = 'neoterra-ending-host';
    host.className = 'neoterra-ending-host';
    document.body.append(host);
    return host;
}

function ensureBadEndHost() {
    let host = document.getElementById('neoterra-bad-end-host');
    if (host) {
        return host;
    }
    host = document.createElement('div');
    host.id = 'neoterra-bad-end-host';
    host.className = 'neoterra-bad-end-host';
    document.body.append(host);
    return host;
}

function sendChoiceText(text) {
    const textarea = document.getElementById('send_textarea');
    if (!textarea) {
        return false;
    }
    textarea.value = String(text ?? '');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('send_but')?.click?.();
    return true;
}

/** One short status line for a routed chip that could not execute. */
function showChoiceRouteStatus(message, tone = 'warning') {
    const text = typeof message === 'string' ? message.trim() : '';
    if (text.length === 0) {
        return;
    }
    try {
        notify([{
            id: `choice-route:${text}`,
            type: 'choice',
            title: 'Choice',
            message: text,
            tone,
        }]);
    } catch (error) {
        logger.debug('Could not show the choice status', error);
    }
}

/** The map runtime, created on demand for a chip that needs travel sources. */
function ensureMapRuntimeForChoices(context, runtime) {
    if (mapRuntime && mapRuntime.chatId === runtime?.chatId) {
        return mapRuntime;
    }
    try {
        return buildMapRuntime(context);
    } catch (error) {
        logger.debug('Could not build a travel runtime for a chip', error);
        return null;
    }
}

/** The connected destinations for the choices prompt, from the live graph. */
async function buildChoiceConnections(runtime, state) {
    const map = ensureMapRuntimeForChoices(refreshContext(), runtime);
    if (!map?.travel || typeof map.travel.getGraph !== 'function') {
        return null;
    }
    const current = state?.scene?.locationId ?? null;
    if (typeof current !== 'string' || current.length === 0) {
        return null;
    }
    try {
        const graph = await map.travel.getGraph();
        const node = graph?.getNode?.(current) ?? null;
        const ids = Array.isArray(node?.connections) ? node.connections : [];
        return {
            [current]: ids.map((id) => ({
                id,
                name: graph?.getNode?.(id)?.name ?? state?.locations?.[id]?.name ?? id,
            })),
        };
    } catch (error) {
        logger.debug('Could not read the travel graph for choices', error);
        return null;
    }
}

/** One travel chip: the same execution path as the map, without a map UI. */
async function routeTravelChoice(live, runtime, target) {
    const map = ensureMapRuntimeForChoices(live, runtime);
    if (!map?.travel) {
        return { ok: false, reason: 'no-travel', message: 'Travel is unavailable in this chat.' };
    }
    // `panelRef` is already the { getSources, refresh, pulseArrival } wrapper
    // handed to buildMapRuntime by the mounted panel.
    const panelRef = map.panelRef
        && (typeof map.panelRef.refresh === 'function' || typeof map.panelRef.getSources === 'function')
        ? map.panelRef
        : null;
    const outcome = await runTravelTo(live, map, panelRef, target);
    if (outcome.ok === false) {
        return {
            ok: false,
            reason: outcome.reason ?? 'rejected',
            message: outcome.result?.message ?? 'That trip is not possible right now.',
        };
    }
    return outcome;
}

/**
 * An engage chip opens the same attempt as the card's Engage chip: weighed,
 * previewed, then rolled when the player commits, so the fight opens with a
 * rolled opening. A missing encounter is a notice.
 */
async function routeCombatChoice(live, runtime) {
    const state = runtime.store.get();
    const model = buildEncounterBarModel({
        state,
        settings: getSettings(live),
    });
    if (model.visible && model.mode === 'encounter' && model.encounter) {
        const engage = model.actions.find((action) => action.id === 'engage');
        if (engage?.enabled === false) {
            return {
                ok: false,
                reason: 'threat-only',
                message: engage.reason ?? 'No individual opponent — resolve this in prose.',
            };
        }
        void startAttempt({ text: 'engage', source: 'chip', approach: 'engage' });
        return { ok: true, previewing: true };
    }
    return {
        ok: false,
        reason: 'no-encounter',
        message: model.reason === 'avoided'
            ? 'No one here to fight — you already avoided them.'
            : 'No one here to fight.',
    };
}

/** A prose notice frame for a combat chip that had nothing to engage. */
async function postChoiceNotice(live, runtime, text, choice = null) {
    const state = runtime.store.get();
    const settingsNow = getSettings(live) ?? {};
    const gated = applyContentGate(
        text,
        settingsNow?.contentGate ?? 'full',
        settingsNow?.contentLimits ?? {},
        { isPlayer: true },
    ).trim();
    const key = buildSceneKey(
        'notice',
        runtime.chatId,
        'no-combat',
        state?.meta?.turn ?? 0,
        choice?.label ?? '',
    );
    const message = buildSceneChatMessage({
        kind: SCENE_KINDS.NOTICE,
        text: gated,
        key,
    });
    const posted = await postSceneMessage(live, message, {
        dedupeKey: key,
        avatarUrl: resolveSceneAvatar(live),
    });
    decorateSceneAt(live, posted?.index);
    return posted;
}

// One routed action per chat at a time; a pending route in another chat must
// not swallow a legitimate click in the current one.
const choiceRoutesInFlight = new Set();

/**
 * Route one chip: prose goes through SillyTavern's normal send; travel and
 * combat call the same engine paths as the map and the encounter bar. The
 * choices controller has already consumed its exactly-once guard, and the
 * in-flight flag keeps a second click from starting a second action.
 */
async function handleChoiceSend(text, choice) {
    const kind = typeof choice?.kind === 'string' ? choice.kind : 'prose';
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    // In a fight a chip is an attempt idea in the player's words: weigh it
    // like any other attempt instead of sending it as narration.
    if (runtime && fightIsActive(runtime) && kind !== 'travel') {
        void startAttempt({ text, source: 'chip' });
        return;
    }
    if (kind !== 'travel' && kind !== 'combat') {
        sendChoiceText(text);
        return;
    }
    if (!runtime) {
        sendChoiceText(text);
        return;
    }
    const routeChatId = runtime.chatId ?? '';
    if (choiceRoutesInFlight.has(routeChatId)) {
        return;
    }
    choiceRoutesInFlight.add(routeChatId);
    try {
        const routed = await dispatchChoiceRoute({
            choice,
            state: runtime.store.get(),
            handlers: {
                prose: () => (fightIsActive(runtime)
                    ? startAttempt({ text, source: 'chip' })
                    : sendChoiceText(text)),
                travel: (target) => routeTravelChoice(live, runtime, target),
                combat: () => routeCombatChoice(live, runtime),
                notice: (message, choice) => postChoiceNotice(live, runtime, message, choice),
            },
        });
        if (routed.route === 'travel' && routed.result?.ok === false) {
            showChoiceRouteStatus(routed.result.message ?? 'That trip is not possible right now.');
        } else if (routed.route === 'combat' && routed.result?.ok === false) {
            showChoiceRouteStatus(routed.result.message ?? 'The conflict could not start.');
        } else if (routed.route === 'notice') {
            // The notice frame is the visible response; the input stays ready
            // for the player's own words.
            document.getElementById('send_textarea')?.focus?.();
        }
    } catch (error) {
        logger.warn('Could not route the choice', error);
        showChoiceRouteStatus('The chosen action could not be executed.');
    } finally {
        choiceRoutesInFlight.delete(routeChatId);
        choicesBar?.refresh?.();
    }
}

/**
 * Wrap a bad-end flow so a canon self-continuation also resolves the new POV's
 * goals. Fire-and-forget: the continuation returns immediately and never waits
 * for a model pass.
 */
function withContinuationGoalInference(flow, { store = null, season = null, context = null, runner = null } = {}) {
    if (!flow || flow.__neoterraGoalInference === true || typeof flow.continueAsBadEnded !== 'function') {
        return flow;
    }
    const goalInference = createGoalInference({
        runner,
        getSettings: () => getSettings(context),
        log: (message, error) => logger.warn(message, error),
    });
    const runGoals = (characterId) => {
        if (typeof characterId !== 'string' || characterId.length === 0) {
            return;
        }
        void (async () => {
            try {
                let profiles = null;
                try {
                    profiles = await loadProfiles();
                } catch (error) {
                    logger.debug('Card profiles are unavailable; inferring goals without them', error);
                }
                await ensurePlayerGoals({
                    store,
                    profiles,
                    goalInference,
                    settings: getSettings(context),
                    characterId,
                    season,
                    recentScene: store?.get?.()?.recentEvents?.slice?.(-3) ?? null,
                });
            } catch (error) {
                logger.debug('Goal inference after a bad-end continuation failed', error);
            }
        })();
    };
    // Prototype delegation keeps every other flow method (and its live bindings)
    // intact; a spread would freeze getter-backed state and leak a marker key.
    const wrapper = Object.create(flow);
    Object.defineProperty(wrapper, '__neoterraGoalInference', {
        value: true,
        enumerable: false,
    });
    wrapper.continueAsBadEnded = (options = {}) => {
        const result = flow.continueAsBadEnded(options);
        runGoals(result?.characterId ?? options?.characterId ?? null);
        return result;
    };
    wrapper.continueAsConvertedSelf = (options = {}) => {
        const result = flow.continueAsConvertedSelf(options);
        runGoals(result?.characterId ?? options?.characterId ?? null);
        return result;
    };
    wrapper.continueAsSomeoneElse = (options = {}) => {
        const result = flow.continueAsSomeoneElse(options);
        if (result?.identity === 'canon') {
            runGoals(result?.characterId ?? null);
        }
        return result;
    };
    return wrapper;
}

function buildInteractionRuntime(context) {
    const chatId = currentChatId(context);
    const metadata = context?.chatMetadata;
    if (!chatId || !metadata) {
        return null;
    }
    if (interactionRuntime && interactionRuntime.chatId === chatId) {
        return interactionRuntime;
    }
    // A stale runtime for another chat must not keep its registry entry alive.
    if (interactionRuntime && interactionRuntime.chatId !== chatId) {
        releaseSharedWorldStateStore(interactionRuntime.chatId);
        interactionRuntime = null;
    }
    // Share the map runtime's store/graph for this chat: travel mutates the map
    // store, and a second cached copy would give the choices agent (and the
    // turn pipeline) the pre-travel world.
    const shared = mapRuntime && mapRuntime.chatId === chatId ? mapRuntime : null;
    if (mapRuntime && mapRuntime.chatId !== chatId) {
        releaseSharedWorldStateStore(mapRuntime.chatId);
        mapRuntime = null;
    }
    let store;
    try {
        store = shared?.store ?? getSharedWorldStateStore({
            metadata,
            saveMetadataDebounced: () => context?.saveMetadataDebounced?.(),
            storage: readLocalStorage(),
            chatId,
        });
    } catch (error) {
        logger.warn('Could not open the chat world state for ending/choices', error);
        return null;
    }
    if (!store.get()) {
        // Nothing was seeded: do not leave an unowned store in the registry.
        if (!shared) {
            releaseSharedWorldStateStore(chatId);
        }
        return null;
    }
    const season = metadata.neoterra?.seasonDefinition ?? null;
    const { initiative, ending, runner, castDirector } = shared?.initiative
        ? {
            initiative: shared.initiative,
            ending: shared.ending,
            runner: shared.runner,
            castDirector: shared.castDirector,
        }
        : buildStorylineInitiative(context, store, season);
    const scene = shared?.scene ?? createSceneFlow({
        store,
        season,
        director: castDirector ?? null,
        getSettings: () => getSettings(context),
        log: (message, error) => logger.warn(message, error),
    });
    // Villain seasons: warm the form data the knighting needs (the tracker prompt
    // lists each present character's knight card, and accepting a knighting
    // moves them into it).
    if (knightKindOf(season)) {
        void loadKnightContext(context).catch((error) => logger.debug('Knight form data unavailable', error));
    }
    const tracker = shared?.tracker ?? createStateTracker({
        runner,
        getSettings: () => getSettings(context),
        getKnightForms: (state) => {
            const data = cachedKnightContext(chatId);
            return data?.knightFormKind
                ? knightFormsFor({ state, ...data, formKind: data.knightFormKind })
                : null;
        },
        log: (message, error) => logger.warn(message, error),
    });
    const choicesAgent = createChoicesAgent({
        runner,
        getSettings: () => getSettings(context),
        log: (message, error) => logger.warn(message, error),
    });
    const worldTick = shared?.worldTick ?? createWorldTick({
        store,
        getSeason: () => season,
        getSettings: () => getSettings(context),
        log: (message, error) => logger.warn(message, error),
    });
    // The villain strategy layer: orders resolve at each dawn the clock crosses,
    // inside the turn pipeline, so they belong to the reply that crossed it.
    const dawn = shared?.dawn ?? createDawnFlow({
        store,
        getSeason: () => season,
        getSettings: () => getSettings(context),
        // The runtime's Adjudicator judges the dawn's orders in one call.
        adjudicateOrders: (request) => interactionRuntime?.adjudicator?.adjudicateOrders?.(request) ?? Promise.resolve(null),
        getContext: () => formContextOf(cachedKnightContext(chatId)),
        log: (message, error) => logger.warn(message, error),
    });
    const newsroom = shared?.newsroom ?? createNewsroomFlow({
        store,
        getSeason: () => season,
        getSettings: () => getSettings(context),
        agent: createNewspaperAgent({
            runner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        }),
        log: (message, error) => logger.warn(message, error),
    });
    const controller = createChoicesController({
        agent: choicesAgent,
        getState: () => store.get(),
        getSettings: () => getSettings(context),
        getSeason: () => season,
        onSend: (text, choice) => {
            void handleChoiceSend(text, choice);
        },
    });
    const badEndBase = shared?.badEnd ?? createBadEndFlow({
        store,
        detector: createBadEndDetector({
            runner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        }),
        runner,
        getSettings: () => getSettings(context),
        season,
        context: { registry: metadata.neoterra?.registry ?? null },
        log: (message, error) => logger.warn(message, error),
    });
    // A canon self-continuation is an identity change: resolve the goals in the
    // background so the continuation never waits on the model.
    const badEnd = withContinuationGoalInference(badEndBase, {
        store,
        season,
        context,
        runner,
    });
    const downtime = shared?.downtime ?? createDowntimeFlow({
        store,
        season,
        getSettings: () => getSettings(context),
        loadEvents: async () => {
            const document = await loadAgendas();
            return resolveDowntimeEvents(document, season?.id ?? metadata.neoterra?.seasonId ?? null);
        },
        now: Date.now,
        log: (message, error) => logger.warn(message, error),
    });
    closeOldFight(store);
    void refreshStoredPowers(store, chatId);
    void adoptStoredConversions(store, chatId);
    void backfillStoredCorruptionSource(store, chatId);
    interactionRuntime = {
        chatId,
        store,
        season,
        scene,
        tracker,
        initiative,
        ending,
        runner,
        castDirector: castDirector ?? null,
        badEnd,
        downtime,
        worldTick,
        dawn,
        newsroom,
        controller,
        sceneDescriber: createSceneDescriber({
            runner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        }),
        // Weighs one attempt (odds, reason, stakes) before the player commits.
        adjudicator: createAdjudicator({
            runner,
            getSettings: () => getSettings(context),
            log: (message, error) => logger.warn(message, error),
        }),
        combat: createCombatFlow({
            store,
            getSettings: () => getSettings(context),
            now: Date.now,
            log: (message, error) => logger.warn(message, error),
        }),
    };
    return interactionRuntime;
}

/* ------------------------------------------------------------------ */
/* Attempts: the attempt card, its checks and the fight messages        */
/* ------------------------------------------------------------------ */

let attemptController = null;
let attemptCard = null;
let sendGuard = null;

function resetAttemptFlow() {
    attemptController?.reset();
    attemptController = null;
    disposeAttemptCard();
    attemptCard = null;
}

/**
 * The attempt flow for the open chat (one controller per chat). The agent, the
 * preview and the commit all read the live runtime when they run, so a
 * rebuilt runtime never leaves the card holding a stale store.
 */
function ensureAttemptController(runtime) {
    if (attemptController && attemptController.chatId === runtime.chatId) {
        return attemptController;
    }
    resetAttemptFlow();
    const chatId = runtime.chatId;
    const liveRuntime = () => {
        const current = buildInteractionRuntime(refreshContext());
        return current && current.chatId === chatId ? current : null;
    };
    const controller = createAttemptController({
        getState: () => liveRuntime()?.store?.get?.() ?? null,
        adjudicate: (request) => {
            const current = liveRuntime();
            return current?.adjudicator
                ? current.adjudicator.adjudicate(request)
                : Promise.resolve(null);
        },
        commit: (payload) => commitAttempt(chatId, payload),
        onChange: () => attemptCard?.refresh(),
    });
    attemptController = Object.assign(controller, { chatId });
    return attemptController;
}

/**
 * Mount (once per chat runtime) and paint the attempt card. A malformed model
 * must never break the interaction UI: log at debug and hide the card.
 */
function paintAttemptCard(runtime, live) {
    void live;
    try {
        const controller = ensureAttemptController(runtime);
        controller.sync();
        const host = ensureAttemptHost();
        // ST may re-render `#send_form`; remount instead of painting into a
        // detached node.
        if (attemptCard && attemptCard.root !== host) {
            disposeAttemptCard();
            attemptCard = null;
        }
        attemptCard ??= mountAttemptCard({
            root: host,
            controller,
            onAction: (id) => handleEncounterAction(id),
        });
        attemptCard?.refresh();
    } catch (error) {
        logger.debug('Could not refresh the attempt card', error);
        attemptCard?.dispose?.();
        attemptCard = null;
    }
}

/** An error whose message is fit to show the player as is. */
function attemptError(message) {
    const error = new Error(message);
    error.forPlayer = true;
    return error;
}

/**
 * Roll one attempt, apply its state as the open action line's delta, and
 * attach the outcome directive (and the roll record) to that line. The
 * Adjudicator's judgement and the player's push come in; the engine rolls.
 */
async function runAttemptCheck(runtime, live, { attempt, adjudication, push, encounter }) {
    const current = runtime.store.get();
    const check = resolveCheck({
        state: current,
        encounter,
        attempt,
        adjudication,
        push,
        settings: getSettings(live),
    });
    if (check.blocked) {
        throw attemptError(check.blocked);
    }
    const applied = runtime.combat.applyAttempt({ checkResult: check });
    if (!applied.ok) {
        throw new Error(applied.message ?? applied.reason);
    }
    const scope = check.record.key ?? (check.record.fight ? `round-${check.record.fight.round}` : 'scene');
    // The outcome toasts once; its routine side effects (standing, costs) wait
    // in the summary for the reply that narrates them.
    try {
        notify(diffWorldState(current, applied.state), {
            key: `check:${scope}:${check.record.kind}`,
            carry: true,
        });
    } catch (error) {
        logger.debug('Could not show the attempt outcome', error);
    }
    const key = buildSceneKey('check', runtime.chatId, scope, check.record.kind, check.record.roll, current.meta?.turn ?? 0);
    const message = buildSceneChatMessage({ kind: SCENE_KINDS.ENCOUNTER, text: check.directive, key });
    message.extra = { ...(message.extra ?? {}), neoterra: { ...(message.extra?.neoterra ?? {}), check: check.record } };
    // Posting also schedules the narrator's reply to the directive.
    const posted = await postSceneMessage(live, message, { dedupeKey: key });
    if (!posted?.posted && !posted?.deduped) {
        throw new Error(`The outcome could not be recorded (${posted?.reason ?? 'unknown'}).`);
    }
    return { ...check, applied };
}

/**
 * Commit one weighed attempt: anchor it on its own action line (a swipe
 * re-narrates it, deleting the line undoes it), roll, and let the narrator
 * answer the directive. Any failure takes the action line back out.
 */
async function commitAttempt(chatId, { attempt, adjudication, push }) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime || runtime.chatId !== chatId) {
        return { ok: false, error: 'The chat changed. Try again.' };
    }
    await cancelBackgroundWork('attempt');
    const before = runtime.store.get();
    const inFight = Boolean(before.scene?.combat);
    const encounter = inFight ? null : attemptEncounterFor(before, adjudication);
    const fightEncounter = inFight ? encounterFromCombat(before) : null;
    const began = await beginSceneAction(live, {
        kind: inFight || adjudication.kind === 'engage' ? 'combat' : 'encounter',
        label: attemptActionLabel(attempt),
    });
    if (!began.posted && !began.reused) {
        return { ok: false, error: 'The attempt could not be recorded in the chat.' };
    }
    let check = null;
    try {
        check = await runAttemptCheck(runtime, refreshContext() ?? live, { attempt, adjudication, push, encounter });
    } catch (error) {
        logger.warn('Attempt failed; nothing changed', error);
        await abandonSceneAction(refreshContext() ?? live);
        return { ok: false, error: error?.forPlayer ? error.message : 'The attempt could not be resolved.' };
    }
    if (check.fight?.started && !check.fight?.ended) {
        await announceFightStart(runtime, refreshContext() ?? live);
    }
    if (check.fight?.ended && (fightEncounter ?? encounter)) {
        // The fight is over: do not offer the same encounter again.
        avoidEncounter(runtime.store, fightEncounter ?? encounter);
    }
    bus.emit(EVENTS.MAP_UPDATED, { reason: check.fight?.ended ? 'combat-end' : 'attempt' });
    await refreshInteractionUi(live);
    return { ok: true, record: check.record, check };
}

/** Post the one combat frame for a fight an engage check just opened, and ask for combat choices. */
async function announceFightStart(runtime, live) {
    const combat = runtime.store.get().scene?.combat;
    if (!combat) {
        return;
    }
    const participants = Array.isArray(combat.participants) ? combat.participants : [];
    const key = buildSceneKey('combat', runtime.chatId, combat.id ?? participants.join('-'));
    const message = buildSceneChatMessage({
        kind: SCENE_KINDS.COMBAT,
        text: buildCombatStartFrameText({
            state: runtime.store.get(),
            participants,
            locationId: combat.locationId ?? null,
            stakes: combat.stakes ?? '',
        }),
        key,
        extra: { participants, locationId: combat.locationId ?? null },
    });
    const posted = await postSceneMessage(live, message, {
        dedupeKey: key,
        avatarUrl: resolveSceneAvatar(live),
    });
    decorateSceneAt(live, posted?.index);
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'combat-start' });
    if (posted?.posted || posted?.deduped) {
        try {
            await requestChoicesFor(live, posted.index, { mode: 'combat' });
        } catch (error) {
            logger.warn('Could not request combat choices', error);
        }
    }
}

/**
 * Open the card on one attempt: weigh it and show the preview. Never rolls;
 * the player commits from the card.
 */
async function startAttempt(raw) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime) {
        return { ok: false, reason: 'no-runtime' };
    }
    const controller = ensureAttemptController(runtime);
    // Make sure the card exists before the weighing state asks it to paint.
    await refreshInteractionUi(live);
    return controller.submit(raw);
}

/** Is a fight running in the open chat (so every message is an attempt)? */
function fightIsActive(runtime) {
    const state = runtime?.store?.get?.();
    return Boolean(state?.scene?.combat) && !isEndingScreenActive(state);
}

const MOBILE_AGENT = /android|webos|iphone|ipad|ipod|blackberry|windows phone/i;

/** SillyTavern's "send on Enter" mode as far as the context exposes it. */
function sendKeyOptions() {
    let sendOnEnter = 0;
    try {
        const value = refreshContext()?.powerUserSettings?.send_on_enter;
        sendOnEnter = Number.isInteger(value) ? value : 0;
    } catch {
        sendOnEnter = 0;
    }
    return { sendOnEnter, mobile: MOBILE_AGENT.test(globalThis.navigator?.userAgent ?? '') };
}

/**
 * During an active fight, a message the player sends from the normal input is
 * an attempt, not narration: it is weighed and committed from the card. This
 * runs in the capture phase on the document, before SillyTavern's own send
 * handlers, so the message is never posted and cannot double-send.
 */
function guardSend(event) {
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime || !fightIsActive(runtime)) {
        return;
    }
    const textarea = document.getElementById('send_textarea');
    const controller = ensureAttemptController(runtime);
    const decision = decideMessageSend({
        text: textarea?.value ?? '',
        fightActive: true,
        phase: controller.phase(),
    });
    if (decision.action === 'pass') {
        return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (decision.action === 'hold') {
        showChoiceRouteStatus('Finish the current attempt first.', 'info');
        return;
    }
    const text = String(textarea.value).trim();
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    void startAttempt({ text, source: 'message' });
}

function installSendGuard() {
    removeSendGuard();
    if (!hasDom()) {
        return;
    }
    const onClick = (event) => {
        if (event.target?.closest?.('#send_but')) {
            guardSend(event);
        }
    };
    const onKeydown = (event) => {
        if (event.target?.id === 'send_textarea' && isSendKeyEvent(event, sendKeyOptions())) {
            guardSend(event);
        }
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeydown, true);
    sendGuard = { onClick, onKeydown };
}

function removeSendGuard() {
    if (!sendGuard) {
        return;
    }
    document.removeEventListener('click', sendGuard.onClick, true);
    document.removeEventListener('keydown', sendGuard.onKeydown, true);
    sendGuard = null;
}

/**
 * One delegated action from the attempt card that is not an attempt: yield or
 * end the fight. (The Talk / Avoid / Engage chips arrive here only from older
 * callers; they open an attempt.) Every branch re-reads the live context and
 * the shared runtime.
 */
async function handleEncounterAction(actionId) {
    if (actionId === 'talk' || actionId === 'avoid' || actionId === 'engage') {
        return startAttempt({ text: actionId, source: 'chip', approach: actionId });
    }
    await cancelBackgroundWork('encounter');
    const live = refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime) {
        return null;
    }
    const state = runtime.store.get();

    if (actionId === 'surrender' || actionId === 'end') {
        // Capture the encounter before resolving: `detectEncounter` clears
        // scene.encounter while combat runs.
        const encounter = state.scene?.encounter
            ?? encounterFromCombat(state)
            ?? buildEncounterBarModel({ state, settings: getSettings(live) }).encounter;
        const result = actionId === 'surrender'
            ? surrenderEncounterCombat(runtime.combat)
            : endEncounterCombat(runtime.combat, { reason: 'scene-end' });
        if (!result?.ok) {
            showChoiceRouteStatus(result?.message ?? 'The conflict could not be closed.', 'warning');
            return null;
        }
        // A fight that is over takes any attempt weighed for it with it.
        attemptController?.reset();
        avoidEncounter(runtime.store, encounter);
        const ended = runtime.store.get();
        const key = buildSceneKey(
            'resolution',
            runtime.chatId,
            ended?.flags?.lastCombat?.id ?? result.combatId ?? 'ended',
            result.endReason ?? 'ended',
        );
        const message = buildSceneChatMessage({
            kind: SCENE_KINDS.RESOLUTION,
            text: buildCombatResolutionFrameText({ state: ended, result }),
            key,
        });
        const postedResolution = await postSceneMessage(live, message, {
            dedupeKey: key,
            avatarUrl: resolveSceneAvatar(live),
        });
        decorateSceneAt(live, postedResolution?.index);
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'combat-end' });
        await refreshInteractionUi(live);
    }
    return null;
}

async function refreshInteractionUi(context = null) {
    if (!hasDom()) {
        return null;
    }
    const live = context ?? refreshContext();
    const runtime = buildInteractionRuntime(live);
    if (!runtime) {
        choicesBar = null;
        disposeChoicesBar();
        disposeConfirmBar();
        resetAttemptFlow();
        disposeEndingPanel();
        disposeBadEndPanel();
        return null;
    }
    if (!choicesBar) {
        choicesBar = mountChoicesBar({
            root: ensureChoicesHost(),
            controller: runtime.controller,
        });
    }
    const state = runtime.store.get();
    if (isEndingScreenActive(state) || state?.ending?.status === 'continued') {
        mountEndingPanel({
            root: ensureEndingHost(),
            store: runtime.store,
            flow: runtime.ending,
        });
    } else {
        disposeEndingPanel();
    }
    try {
        const settingsNow = getSettings(live);
        const playerId = state?.player?.identity === 'canon' ? state.player.characterId : null;
        const continuationId = state?.flags?.badEndContinuation?.characterId ?? null;
        const hasPlayerBadEnd = [playerId, continuationId]
            .filter(Boolean)
            .some((id) => Boolean(state?.badEnds?.[id]));
        if (settingsNow?.badEnds?.enabled === true && hasPlayerBadEnd && runtime.badEnd) {
            mountBadEndPanel({
                root: ensureBadEndHost(),
                store: runtime.store,
                flow: runtime.badEnd,
            });
        } else {
            disposeBadEndPanel();
        }
    } catch (error) {
        logger.debug('Could not refresh the bad-end panel', error);
        disposeBadEndPanel();
    }
    paintAttemptCard(runtime, live);
    paintConfirmations(runtime, live);
    syncStrip();
    return runtime;
}

/* ------------------------------------------------------------------ */
/* Knighting                                                           */
/* ------------------------------------------------------------------ */

let knightContextCache = null;
// Characters whose knight form is being written, so a second accept never
// starts a second run.
const knightGenerations = new Set();

/**
 * The form data a transform needs (the full registry: a chat's roster slice
 * leaves the alternate forms out) plus the season's knight kind. Cached per
 * chat; the loaders cache the documents themselves.
 */
async function loadKnightContext(context) {
    const chatId = currentChatId(context);
    if (chatId && knightContextCache?.chatId === chatId) {
        return knightContextCache.data;
    }
    const season = currentSeasonDefinition(context);
    const [registry, formGroups, formRules, profiles] = await Promise.all([
        loadRegistry(),
        loadFormGroups(),
        loadFormRules(),
        loadProfiles().catch(() => null),
    ]);
    const data = { registry, formGroups, formRules, profiles, knightFormKind: knightKindOf(season), season };
    knightContextCache = { chatId, data };
    return data;
}

function cachedKnightContext(chatId) {
    return knightContextCache && knightContextCache.chatId === chatId ? knightContextCache.data : null;
}

/** The reducer's form context from the loaded knight data. */
function formContextOf(data) {
    return data
        ? {
            registry: data.registry,
            formGroups: data.formGroups,
            formRules: data.formRules,
            profiles: data.profiles,
            knightFormKind: data.knightFormKind,
        }
        : {};
}

/**
 * Write a world change that lands after the accept (a generated form). The
 * timeline attributes store changes to the message they belong to: while a
 * background pass already holds the anchor it is the newest analysed reply, so
 * the change rides on that; otherwise anchor it to the reply that was current
 * when the player accepted, and drop it if that reply has since changed.
 */
function commitAnchored(runtime, messageIndex, next) {
    if (isBackgroundWorkRunning() || !worldTimeline || !Number.isInteger(messageIndex) || messageIndex < 0) {
        runtime.store.replace(next);
        return true;
    }
    const anchor = worldTimeline.anchorTo(messageIndex);
    try {
        if (anchor.stale()) {
            return false;
        }
        runtime.store.replace(next);
        return true;
    } finally {
        anchor.release();
    }
}

/**
 * Generate the knight card a knighting still owes, in the background. The
 * character is already marked knighted; this only gives them a form. A failure
 * leaves a Journal note and a toast, never an error in play.
 */
function startKnightFormGeneration(runtime, live, followUp, data) {
    const chatId = currentChatId(live);
    const key = `${chatId}:${followUp.characterId}`;
    if (knightGenerations.has(key)) {
        return;
    }
    knightGenerations.add(key);
    const store = runtime.store;
    const name = store.get()?.characters?.[followUp.characterId]?.displayName ?? followUp.characterId;
    const messages = Array.isArray(live?.chat) ? live.chat : [];
    const messageIndex = messages.length - 1;
    notify([{
        id: `knight-form-${followUp.characterId}`,
        type: 'notice',
        title: followUp.methodId ? 'Converted' : 'Knighted',
        message: followUp.methodId
            ? `${name} has been converted; the Form Architect is writing their form.`
            : `${name} is a knight now; the Form Architect is writing their form.`,
        tone: 'info',
        ttlMs: 8000,
    }]);
    void (async () => {
        let outcome = { ok: false, reason: 'failed' };
        try {
            const formArchitect = createFormArchitect({
                runner: runtime.runner,
                getSettings: () => getSettings(live),
                log: (message, error) => logger.warn(message, error),
            });
            outcome = await generateKnightForm({
                store,
                formArchitect,
                followUp,
                season: data?.season ?? currentSeasonDefinition(live),
                context: formContextOf(data),
                log: (message, error) => logger.warn(message, error),
                shouldApply: () => chatStillCurrent(chatId) && interactionRuntime?.chatId === chatId,
                commit: (next) => commitAnchored(runtime, messageIndex, next),
            });
        } catch (error) {
            logger.warn('Knight form generation failed', error);
        } finally {
            knightGenerations.delete(key);
        }
        if (outcome.reason === 'aborted' || outcome.reason === 'stale' || !chatStillCurrent(chatId)) {
            return;
        }
        notify([{
            id: `knight-form-done-${followUp.characterId}`,
            type: 'notice',
            title: followUp.methodId ? 'Converted' : 'Knighted',
            message: outcome.ok
                ? `${name} has taken their new form (see the Domain tab).`
                : `${name} could not get a new form; they stay as they are.`,
            tone: outcome.ok ? 'info' : 'warning',
            ttlMs: 10000,
        }]);
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'knight-form' });
        void refreshInteractionUi(refreshContext() ?? live);
    })();
}

/** Keep / Set aside rows for the big changes the tracker is holding. */
function paintConfirmations(runtime, live) {
    try {
        reconcileStalledTraining(runtime);
        paintConfirmBar(buildConfirmBarModel(runtime.store.get()), {
            onResolve: async (id, accept) => {
                let data = null;
                if (accept) {
                    try {
                        data = await loadKnightContext(refreshContext() ?? live);
                    } catch (error) {
                        logger.warn('Form data unavailable; the change applies without it', error);
                    }
                }
                const result = resolvePendingOp(runtime.store.get(), id, accept, { context: formContextOf(data) });
                if (!result.ok) {
                    globalThis.toastr?.warning?.(`Could not apply: ${result.entry?.summary ?? 'change'} (${result.error})`);
                }
                runtime.store.replace(result.state);
                bus.emit(EVENTS.MAP_UPDATED, { reason: 'tracker-confirm' });
                for (const followUp of result.followUps ?? []) {
                    if (followUp?.type === 'generate-knight-form' || followUp?.type === 'generate-conversion-form') {
                        startKnightFormGeneration(runtime, refreshContext() ?? live, followUp, data);
                    }
                }
                await refreshInteractionUi(refreshContext() ?? live);
            },
        });
    } catch (error) {
        logger.debug('Could not refresh the confirmation bar', error);
    }
}

/** The player's own words that this reply answers (empty for an action line). */
function playerMessageBefore(messages, messageIndex) {
    if (!Array.isArray(messages) || !Number.isInteger(messageIndex)) {
        return '';
    }
    for (let index = messageIndex - 1; index >= 0; index -= 1) {
        const entry = messages[index];
        if (entry?.is_user !== true) {
            if (entry?.extra?.neoterra?.context === true || entry?.is_system === true) continue;
            return '';
        }
        if (entry?.extra?.neoterra?.action) continue;
        return typeof entry.mes === 'string' ? entry.mes : '';
    }
    return '';
}

/**
 * True when this reply narrates an action check: the nearest player line
 * before it carries the check record, so the engine already charged the
 * push and the drain and the tracker must not charge them again.
 */
function answersCheckedAction(messages, messageIndex) {
    if (!Array.isArray(messages) || !Number.isInteger(messageIndex)) {
        return false;
    }
    for (let index = messageIndex - 1; index >= 0; index -= 1) {
        const entry = messages[index];
        if (entry?.extra?.neoterra?.check) return true;
        if (entry?.is_user === true) return false;
    }
    return false;
}

function recentMessagesBefore(messages, messageIndex) {
    if (!Array.isArray(messages) || !Number.isInteger(messageIndex) || messageIndex <= 0) {
        return [];
    }
    return messages
        .slice(0, messageIndex)
        .map((entry) => (typeof entry?.mes === 'string' ? entry.mes : ''))
        .filter((text) => text.trim().length > 0)
        .slice(-4);
}

function chatStillCurrent(chatId) {
    if (!chatId) {
        return true;
    }
    const current = refreshContext();
    return !current || currentChatId(current) === chatId;
}

/* ------------------------------------------------------------------ */
/* Turn progress and delta toasts                                      */
/* ------------------------------------------------------------------ */

let turnStatusController = null;
let toastStack = null;
// Keyed by toast id so each Play-as toast downloads its own card, even when
// several are on screen.
let pendingPlayerCards = new Map();
// The HUD's "This turn" summary (routine deltas) and the ids of once-only
// attention toasts (held changes, leads, items, outcomes) already shown.
let turnSummary = emptyTurnSummary();
let shownOnceToasts = new Set();

/**
 * The one way UI code raises toasts. Attention and discovery toast; routine
 * deltas go to the "This turn" summary. `key` names the turn they belong to:
 * a new key replaces the summary, none appends. `carry` merges the summary
 * into the next turn (an encounter check or a trip the reply narrates).
 */
function notify(toasts = [], { key = null, carry = false } = {}) {
    const { attention, routine } = splitToasts(toasts, { seen: shownOnceToasts });
    if (attention.length > 0) {
        ensureToasts()?.push(attention);
    }
    if (routine.length > 0 || key !== null) {
        const chatId = currentChatId(refreshContext() ?? ctx) ?? null;
        turnSummary = updateTurnSummary(turnSummary, routine, { key, chatId, carry });
        try {
            hudPanel?.refresh?.();
        } catch (error) {
            logger.debug('Could not repaint the HUD summary', error);
        }
    }
    return { attention, routine };
}

/** Forget the summary (chat switch, swipe, delete, edit: it would lie). */
function resetTurnSummary({ chat = false } = {}) {
    turnSummary = emptyTurnSummary();
    if (chat) {
        shownOnceToasts = new Set();
    }
    try {
        hudPanel?.refresh?.();
    } catch (error) {
        logger.debug('Could not repaint the HUD after a summary reset', error);
    }
}

/**
 * The summary after the world was rebuilt: the routine changes of the latest
 * reply on the active timeline (same `turn:<index>` key a live turn uses, so
 * the next turn replaces it). Empty when there is no such reply.
 */
function rebuildTurnSummary(context = null) {
    const chatId = currentChatId(context ?? refreshContext() ?? ctx) ?? null;
    try {
        const turn = worldTimeline?.latestTurn?.();
        if (turn) {
            return summarizeTurnChange(turn.before, turn.after, { key: `turn:${turn.index}`, chatId });
        }
    } catch (error) {
        logger.debug('Could not rebuild the turn summary', error);
    }
    return emptyTurnSummary(chatId);
}

/** The summary for the open chat only. */
function currentTurnSummary(context = null) {
    const chatId = currentChatId(context ?? refreshContext() ?? ctx) ?? null;
    return turnSummary.chatId === null || turnSummary.chatId === chatId ? turnSummary : null;
}

/** JSON-safe snapshot; WorldState is plain data, so this is cheap and exact. */
function snapshotWorldState(state) {
    if (!state || typeof state !== 'object') {
        return null;
    }
    try {
        return typeof structuredClone === 'function'
            ? structuredClone(state)
            : JSON.parse(JSON.stringify(state));
    } catch (error) {
        logger.debug('Could not snapshot the world state for the turn diff', error);
        return null;
    }
}

function ensureTurnStatusHost() {
    let host = document.getElementById('neoterra-turn-status-host');
    if (host) {
        return host;
    }
    host = document.createElement('div');
    host.id = 'neoterra-turn-status-host';
    host.className = 'neoterra-turn-status-host';
    const form = document.getElementById('send_form');
    if (form) {
        form.prepend(host);
    } else {
        document.body.append(host);
    }
    return host;
}

function beginTurnStatus() {
    turnStatusController?.dispose?.();
    turnStatusController = mountTurnStatus({ host: ensureTurnStatusHost() });
    turnStatusController?.start?.();
    return turnStatusController;
}

function ensureToasts() {
    toastStack ??= mountToasts();
    if (toastStack?.container && !toastStack.container.dataset.neoterraLogLink) {
        toastStack.container.dataset.neoterraLogLink = '1';
        toastStack.container.addEventListener('click', (event) => {
            const action = event.target.closest?.('[data-neoterra-toast-action]');
            if (action) {
                event.preventDefault();
                if (action.dataset.neoterraToastAction === 'return-to-chat') {
                    closeMapSurface();
                    document.getElementById('send_textarea')?.focus?.();
                    action.closest?.('.neoterra-toast')?.remove?.();
                }
                if (action.dataset.neoterraToastAction === 'download-player-card') {
                    const toastEl = action.closest?.('.neoterra-toast');
                    const toastId = toastEl?.dataset?.neoterraToast ?? null;
                    const card = toastId ? pendingPlayerCards.get(toastId) : null;
                    if (card) {
                        downloadJson(card.filename, card.document);
                        pendingPlayerCards.delete(toastId);
                        toastEl?.remove?.();
                    }
                }
                return;
            }
            const link = event.target.closest?.('.neoterra-toast-details');
            if (!link) {
                return;
            }
            if (String(link.getAttribute('href') ?? '').includes('agent-log')) {
                event.preventDefault();
                openWindowTab('log');
            }
        });
    }
    return toastStack;
}

function disposeTurnSurfaces() {
    turnStatusController?.dispose?.();
    turnStatusController = null;
    toastStack?.dispose?.();
    toastStack = null;
    pendingPlayerCards = new Map();
}

/** Drop a runtime the queued turn created for a chat that is no longer open. */
function abortStaleTurnRuntime(chatId) {    if (!chatId) {
        return;
    }
    if (mapRuntime?.chatId === chatId) {
        mapRuntime = null;
    }
    if (interactionRuntime?.chatId === chatId) {
        interactionRuntime = null;
    }
    releaseSharedWorldStateStore(chatId);
    turnGate.reset();
}

/** True when the reply answers an action line whose time is already spent. */
function answersTimedAction(messages, messageIndex) {
    const previous = Array.isArray(messages) ? messages[messageIndex - 1] : null;
    const kind = previous?.extra?.neoterra?.action?.kind;
    return isActionMessage(previous) && (kind === 'opening' || kind === 'travel');
}

async function handleAssistantMessage(message, messageIndex, context = null) {
    const live = context ?? refreshContext();
    // A queued turn may run after a chat switch; never apply it to the new chat.
    const liveChatId = currentChatId(live);
    if (!chatStillCurrent(liveChatId)) {
        logger.debug('Chat changed before the assistant turn ran; skipping');
        return;
    }
    const runtime = await refreshInteractionUi(live);
    if (!runtime) {
        return;
    }
    const chatId = currentChatId(live);
    if (!chatStillCurrent(chatId)) {
        logger.debug('Chat changed while building the turn runtime; skipping');
        abortStaleTurnRuntime(chatId);
        return;
    }
    // A swipe or a re-render of the same message is not a new turn: only a
    // genuinely new assistant message ticks the clock and runs the trackers.
    // A swipe that already ran (swiping back) is not a new turn; a fresh swipe
    // was rolled back by the timeline and runs again. Without a timeline the
    // in-memory gate keeps the old behaviour.
    const isNewTurn = worldTimeline
        ? !worldTimeline.wasTurnProcessed(messageIndex)
            && messageIndex === (Array.isArray(live?.chat) ? live.chat.length - 1 : messageIndex)
        : turnGate.accept({
            chatId,
            messageIndex,
            identity: messageTurnIdentity(message),
        });
    if (isNewTurn) {
        worldTimeline?.markTurnProcessed(messageIndex);
    }
    let turnResult = null;
    let status = null;
    if (isNewTurn) {
        const messages = Array.isArray(live?.chat) ? live.chat : [];
        const beforeState = snapshotWorldState(runtime.store.get());
        status = beginTurnStatus();
        let backgroundJob = null;
        try {
            // A newer reply supersedes the previous reply's background passes;
            // stopping them is part of the work the next prompt waits for.
            turnResult = await trackWorldWork(cancelBackgroundWork('new-turn').then(() => runTurnPipeline({
                store: runtime.store,
                tracker: runtime.tracker,
                initiative: runtime.initiative,
                scene: runtime.scene,
                getSettings: () => getSettings(live),
                message: typeof message?.mes === 'string' ? message.mes : '',
                recentMessages: recentMessagesBefore(messages, messageIndex),
                playerMessage: playerMessageBefore(messages, messageIndex),
                engineCharged: answersCheckedAction(messages, messageIndex),
                tickTurns: 1,
                // An opening or an arrival was already timed by the action
                // that produced it; its narration costs no extra time.
                elapsedMinutes: answersTimedAction(messages, messageIndex) ? 0 : undefined,
                worldTick: runtime.worldTick,
                dawn: runtime.dawn,
                onStage: (event) => status?.event(event),
                // Storyline, lore, auditor, and the Cast Director never hold up
                // the next reply: they run after this, anchored to this message.
                defer: (job) => { backgroundJob = job; },
                log: (m, e) => logger.warn(m, e),
            })));
        } catch (error) {
            status?.finish({ errors: [{ stage: 'pipeline', error: error?.message ?? String(error) }] });
            throw error;
        }
        if (!chatStillCurrent(chatId)) {
            logger.debug('Chat changed during the turn pipeline; skipping the UI handoff');
            status?.finish({ errors: turnResult?.errors ?? [] });
            abortStaleTurnRuntime(chatId);
            return;
        }
        // Relationship stages: once per turn, after the tracker's ops are in.
        runRelationshipThresholds(runtime, live, chatId);
        runMethodDrafts(runtime, live, chatId);
        if (backgroundJob) {
            startBackgroundWork(backgroundJob, { live, runtime, chatId, messageIndex });
        }
        noticeAgentProfilesOnce(live);
        // Bad-end detection is opt-in. When disabled the flow makes zero
        // calls; a failure is reported as a non-blocking turn error.
        try {
            const settingsNow = getSettings(live);
            if (settingsNow?.badEnds?.enabled === true
                && settingsNow?.agents?.badEnd?.enabled !== false
                && runtime.badEnd?.detectAndRecord) {
                status?.event({ stage: 'bad-end', status: 'start' });
                const report = await runtime.badEnd.detectAndRecord({
                    message: typeof message?.mes === 'string' ? message.mes : '',
                    recentProse: typeof message?.mes === 'string' ? message.mes : '',
                    continuityKey: messageTurnIdentity(message),
                });
                if (Array.isArray(report?.recorded) && report.recorded.length > 0) {
                    bus.emit(EVENTS.MAP_UPDATED, { reason: 'bad-end' });
                }
                status?.event({ stage: 'bad-end', status: 'done' });
            }
        } catch (error) {
            logger.warn('Bad-end detection failed; the turn stands', error);
            turnResult?.errors?.push({ stage: 'bad-end', error: error?.message ?? String(error) });
            status?.event({ stage: 'bad-end', status: 'failed', error: error?.message ?? String(error) });
        }
        // Batch the visible deltas once per turn; the toast stack dedupes ids so
        // a repeated MAP_UPDATED cannot repeat a line.
        try {
            const extra = buildContinuityToasts(turnResult?.auditor, turnResult?.turn);
            notify([
                ...diffWorldState(beforeState, runtime.store.get()),
                ...extra,
                ...buildOpsToasts(turnResult?.tracker?.ops, beforeState, turnResult?.turn),
                ...buildErrorToasts(turnResult?.errors ?? [], { detailsHref: '#neoterra-agent-log' }),
            ], { key: `turn:${messageIndex}` });
        } catch (error) {
            logger.debug('Could not build state-delta toasts', error);
        }
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'turn', turn: turnResult?.turn ?? null });
        mapRuntime?.panelRef?.refresh?.();
        // The newspaper is detached: a slow agent call must never delay CYOA.
        if (runtime.newsroom && typeof runtime.newsroom.publish === 'function') {
            void runtime.newsroom.publish({
                chatId,
                isCurrent: () => chatStillCurrent(chatId),
            }).then((report) => {
                if (report?.ok === true) {
                    bus.emit(EVENTS.MAP_UPDATED, { reason: 'newsroom', date: report.edition?.date ?? null });
                    mapRuntime?.panelRef?.refresh?.();
                }
            }).catch((error) => {
                logger.warn('Detached newspaper publication failed', error);
            });
        }
        // CYOA is requested only after the new state is written.
        await refreshInteractionUi(live);
    }
    if (!chatStillCurrent(chatId)) {
        logger.debug('Chat changed before the choices request; skipping');
        status?.finish({ errors: turnResult?.errors ?? [] });
        abortStaleTurnRuntime(chatId);
        return;
    }
    const messages = Array.isArray(live?.chat) ? live.chat : [];
    status?.event({ stage: 'choices', status: 'start' });
    let view = null;
    try {
        const connections = await buildChoiceConnections(runtime, runtime.store.get());
        view = await runtime.controller.request({
            messages,
            messageIndex,
            swipeId: Number.isInteger(message?.swipe_id) ? message.swipe_id : 0,
            connections,
        });
        status?.event({ stage: 'choices', status: 'done' });
    } catch (error) {
        status?.event({ stage: 'choices', status: 'failed', error: error?.message ?? String(error) });
        throw error;
    } finally {
        status?.finish({ errors: turnResult?.errors ?? [] });
    }
    if (view?.visible) {
        choicesBar?.refresh?.();
    }
}

/** Serialize turns so two events for one index cannot interleave a tick. */
/* ------------------------------------------------------------------ */
/* Background agent passes (off the critical path)                     */
/* ------------------------------------------------------------------ */

/** The one running background job: { abort, promise, chatId, index }. */
let backgroundWork = null;
const BACKGROUND_CANCEL_WAIT_MS = 3000;

/**
 * Abort the running background passes and wait (briefly) for them to stop, so
 * no late change is attributed to the wrong message.
 */
async function cancelBackgroundWork(reason = 'cancel') {
    const current = backgroundWork;
    if (!current) {
        return;
    }
    logger.debug(`Cancelling background agent passes (${reason})`);
    try {
        current.abort.abort();
    } catch {
        // ignore
    }
    let timer = null;
    await Promise.race([
        current.promise.catch(() => {}),
        new Promise((resolve) => { timer = setTimeout(resolve, BACKGROUND_CANCEL_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    current.release();
    if (backgroundWork === current) {
        backgroundWork = null;
    }
}

function isBackgroundWorkRunning() {
    return backgroundWork !== null;
}

const AGENT_LABELS_SHORT = Object.freeze({
    lore: 'lore',
    auditor: 'continuity auditor',
    newspaper: 'newspaper',
    sceneDescriber: 'scene descriptions',
});
let agentProfileNoticeShown = false;

/** Once per page load: name the optional agents that wait for a profile. */
function noticeAgentProfilesOnce(live) {
    if (agentProfileNoticeShown) {
        return;
    }
    try {
        const { waiting } = describeAgentProfiles(getSettings(live));
        if (waiting.length === 0) {
            return;
        }
        agentProfileNoticeShown = true;
        const names = waiting.map((id) => AGENT_LABELS_SHORT[id] ?? id);
        notify([{
            id: 'agent-profile-notice',
            type: 'notice',
            title: 'Agents',
            message: `Off until an agent connection profile is set: ${names.join(', ')}. `
                + 'Choose one under Extensions → Neo Terra → Agents.',
            tone: 'info',
            ttlMs: 20000,
        }]);
    } catch (error) {
        logger.debug('Could not build the agent profile notice', error);
    }
}

function startBackgroundWork(job, { live, runtime, chatId, messageIndex }) {
    const abort = new AbortController();
    const anchor = worldTimeline?.anchorTo(messageIndex) ?? null;
    const before = snapshotWorldState(runtime.store.get());
    const entry = {
        abort,
        chatId,
        index: messageIndex,
        release: () => anchor?.release?.(),
        promise: null,
    };
    entry.promise = (async () => {
        let report = null;
        try {
            report = await job({
                signal: abort.signal,
                onStage: (event) => logger.debug(`background ${event.stage}: ${event.status}`),
            });
        } catch (error) {
            logger.warn('Background agent passes failed', error);
        } finally {
            entry.release();
            if (backgroundWork === entry) {
                backgroundWork = null;
            }
        }
        if (abort.signal.aborted || !chatStillCurrent(chatId) || anchor?.stale?.()) {
            return report;
        }
        try {
            notify([
                ...diffWorldState(before, runtime.store.get()),
                ...buildContinuityToasts(report?.auditor, runtime.store.get()?.meta?.turn),
                ...buildErrorToasts(report?.errors ?? [], { detailsHref: '#neoterra-agent-log' }),
            ], { key: `turn:${messageIndex}` });
        } catch (error) {
            logger.debug('Could not build background toasts', error);
        }
        bus.emit(EVENTS.MAP_UPDATED, { reason: 'background' });
        mapRuntime?.panelRef?.refresh?.();
        void refreshInteractionUi(refreshContext() ?? live);
        return report;
    })();
    backgroundWork = entry;
    return entry;
}

function enqueueAssistantTurn(message, messageIndex, context = null) {
    turnQueue = turnQueue
        .then(() => handleAssistantMessage(message, messageIndex, context))
        .catch((error) => logger.warn('Assistant turn pipeline failed', error));
    return turnQueue;
}

function subscribeInteractionEvents(context) {
    unsubscribeInteractionEvents();
    const eventSource = context?.eventSource ?? context?.eventTypes;
    const on = typeof eventSource?.on === 'function' ? eventSource.on.bind(eventSource) : null;
    if (!on) {
        void refreshInteractionUi(context);
        return;
    }
    const messageEvent = context?.eventTypes?.MESSAGE_RECEIVED ?? 'message_received';
    const handler = (messageIndex) => {
        const live = refreshContext();
        const messages = Array.isArray(live?.chat) ? live.chat : [];
        const index = Number.isInteger(messageIndex) ? messageIndex : messages.length - 1;
        const message = messages[index] ?? null;
        if (!message || message.is_user === true) {
            return;
        }
        void enqueueAssistantTurn(message, index, live);
    };
    try {
        on(messageEvent, handler);
        interactionSubscription = { eventSource, event: messageEvent, handler };
    } catch (error) {
        logger.debug('MESSAGE_RECEIVED subscription unavailable', error);
    }
    void refreshInteractionUi(context);
}

function unsubscribeInteractionEvents() {
    const subscription = interactionSubscription;
    interactionSubscription = null;
    if (!subscription) {
        return;
    }
    try {
        const off = subscription.eventSource?.removeListener ?? subscription.eventSource?.off;
        off?.call?.(subscription.eventSource, subscription.event, subscription.handler);
        // (event name and handler are passed separately above)

    } catch (error) {
        logger.debug('Could not remove the MESSAGE_RECEIVED listener', error);
    }
}

/* ------------------------------------------------------------------ */
/* Scene render subscription                                          */
/* ------------------------------------------------------------------ */

let sceneRenderSubscription = null;

/** Decorate frames as ST re-renders them (reload, swipe, chat open). */
function subscribeSceneRendering(context) {
    unsubscribeSceneRendering();
    const eventSource = context?.eventSource ?? context?.eventTypes;
    const on = typeof eventSource?.on === 'function' ? eventSource.on.bind(eventSource) : null;
    if (!on) {
        return;
    }
    const event = context?.eventTypes?.CHARACTER_MESSAGE_RENDERED ?? 'character_message_rendered';
    const handler = (messageIndex) => {
        const live = refreshContext();
        const messages = Array.isArray(live?.chat) ? live.chat : [];
        const index = Number.isInteger(messageIndex) ? messageIndex : messages.length - 1;
        decorateSceneAt(live, index);
    };
    try {
        on(event, handler);
        sceneRenderSubscription = { eventSource, event, handler };
    } catch (error) {
        logger.debug('CHARACTER_MESSAGE_RENDERED subscription unavailable', error);
    }
}

function unsubscribeSceneRendering() {
    const subscription = sceneRenderSubscription;
    sceneRenderSubscription = null;
    if (!subscription) {
        return;
    }
    try {
        const off = subscription.eventSource?.removeListener ?? subscription.eventSource?.off;
        off?.call?.(subscription.eventSource, subscription.event, subscription.handler);
    } catch (error) {
        logger.debug('Could not remove the scene-render listener', error);
    }
}

/**
 * Hand off to SillyTavern's Extensions drawer. The shell is a full-screen
 * modal, so it must close first or it keeps occluding the page behind it.
 * A missing host is reported inside the still-open tab; a late failure
 * re-opens the shell so the status stays visible.
 */
function openSettingsPanel(tab = null) {
    const live = refreshContext();
    const result = revealSettingsPanel({ ctx: live, tab });
    if (!result.ok) {
        failSettingsReveal();
        return;
    }
    closeShell();
}

function failSettingsReveal() {
    const reason = describeMissingSettingsHost();
    logger.warn(reason);
    setSettingsStatus(reason, 'error');
}

function setSettingsStatus(text, tone = 'info') {
    const host = document.querySelector('[data-neoterra-settings-status]');
    if (!host) {
        return;
    }
    host.textContent = text ?? '';
    host.dataset.tone = tone;
    host.hidden = !text;
}

export function isShellOpen() {
    if (!hasDom()) {
        return false;
    }
    const root = document.getElementById(UI_IDS.ROOT);
    return Boolean(root && !root.hidden);
}

export function getActiveTab() {
    return activeTab;
}

export function setActiveTab(tabId) {
    const requestedId = String(tabId ?? '').trim().toLowerCase();
    if (requestedId === 'settings') {
        openSettingsPanel();
        return true;
    }
    if (WINDOW_TABS.has(requestedId)) {
        openWindowTab(requestedId);
        return true;
    }
    tabId = canonicalTab(requestedId);
    if (requestedId === 'relations') {
        castView = 'relations';
    } else if (requestedId === 'characters' || requestedId === 'cast') {
        castView = 'people';
    }
    if (!SHELL_TABS.some(tab => tab.id === tabId)) {
        return false;
    }
    // Domain is authored-data conditional. Resolve against the live chat so a
    // hidden domain falls back to Characters instead of trapping focus on a
    // nav button the user cannot see.
    const season = currentSeasonDefinition();
    const state = liveWorldState();
    const visible = resolveVisibleTabs(state, season);
    const visibleIds = new Set(visible.map(tab => tab.id));
    tabId = resolveActiveTab(tabId, state, season);
    activeTab = tabId;
    // Never treat the mount-time default as a user choice: it would overwrite
    // the per-chat last tab before `openShell` can restore it.
    if (!mountingShell) {
        rememberLastTab(tabId);
    }
    if (!hasDom()) {
        return true;
    }
    const root = document.getElementById(UI_IDS.ROOT);
    if (!root) {
        return true;
    }
    root.dataset.activeTab = tabId;
    if (!root.hidden) {
        document.body.dataset.neoterraTab = tabId;
    }
    for (const tab of root.querySelectorAll('[role="tab"]')) {
        const id = tab.dataset.neoterraTab;
        const isVisible = visibleIds.has(id);
        tab.hidden = !isVisible;
        const selected = id === tabId;
        tab.setAttribute('aria-selected', selected ? 'true' : 'false');
        tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of root.querySelectorAll('[data-neoterra-panel]')) {
        panel.hidden = panel.dataset.neoterraPanel !== tabId;
    }
    if (tabId === 'map') {
        mapMounted = true;
        void mountMapPanelForActiveChat();
    }
    if (tabId === 'characters') {
        applyCastView(root);
    }
    if (tabId === 'journal') {
        void mountJournalTab({ opening: true });
    }
    if (tabId === 'newspaper') {
        mountNewsTab();
    }
    if (tabId === 'domain') {
        void mountDomainPanelForActiveChat();
    }
    if (tabId === 'player') {
        void mountPlayerPanelForActiveChat();
    }
    if (tabId === 'season' && !mountingShell) {
        void mountSeasonPanel(refreshContext());
    }
    bus.emit(EVENTS.TAB_CHANGED, { tab: tabId });
    return true;
}

export function openShell(tabId = null) {
    if (!hasDom()) {
        return false;
    }
    const root = document.getElementById(UI_IDS.ROOT);
    if (!root) {
        return false;
    }
    previousFocus = document.activeElement;
    // A gameplay surface goes straight to its floating window: the modal never
    // opens, so the chat stays interactive.
    const requested = tabId ?? readLastTab(refreshContext()) ?? 'season';
    if (requested === 'settings') {
        openSettingsPanel();
        return true;
    }
    if (WINDOW_TABS.has(requested)) {
        openWindowTab(requested);
        return true;
    }
    // Unhide before switching tabs so lazily mounted panels (the map) measure a
    // real viewport instead of a zero-size hidden container.
    root.hidden = false;
    root.classList.add('is-open');
    document.body.classList.add('neoterra-panel-open');
    document.body.dataset.neoterraTab = requested;
    // Restore the last surface used in this chat; the Story tab defaults to
    // Session Home when a world exists, so a reload never forces a season
    // re-selection.
    const target = requested;
    setActiveTab(target);
    root.querySelector('.neoterra-close')?.focus?.();
    bus.emit(EVENTS.SHELL_OPENED, { tab: activeTab });
    return true;
}

export function closeShell() {
    if (!hasDom()) {
        return false;
    }
    disposeNewspaperReader();
    const root = document.getElementById(UI_IDS.ROOT);
    if (!root || root.hidden) {
        return false;
    }
    root.hidden = true;
    root.classList.remove('is-open');
    document.body.classList.remove('neoterra-panel-open');
    delete document.body.dataset.neoterraTab;
    // Reopening a chat that has a world should land on Session Home unless the
    // user explicitly opens the grid again.
    if (hasWorldInChat(refreshContext())) {
        storyGridRequested = false;
    }
    previousFocus?.focus?.();
    previousFocus = null;
    bus.emit(EVENTS.SHELL_CLOSED, { tab: activeTab });
    return true;
}

function registerSlashCommand(context) {
    if (registeredCommand) {
        return;
    }
    const { SlashCommand, SlashCommandParser, ARGUMENT_TYPE, SlashCommandArgument } = context ?? {};
    if (!SlashCommand?.fromProps || !SlashCommandParser?.addCommandObject) {
        logger.debug('Slash command API unavailable; /neoterra not registered');
        return;
    }

    const command = SlashCommand.fromProps({
        name: 'neoterra',
        aliases: ['nt'],
        callback: async (_args, value) => {
            const requested = String(value ?? '').trim().toLowerCase();
            if (!requested) {
                openCommandPalette();
                return '';
            }
            const downtimeId = requested.startsWith('downtime ')
                ? resolveDowntimeAlias(requested.slice('downtime '.length))
                : null;
            if (downtimeId) {
                void performDowntime(downtimeId);
                return '';
            }
            const timeCommand = parseTimeCommand(requested);
            if (timeCommand) {
                const held = setClockHold(timeCommand.active, 'command');
                if (held === null) {
                    return 'No world is open in this chat.';
                }
                return held ? 'Time frozen.' : 'Time released.';
            }
            if (WINDOW_TABS.has(requested)) {
                openWindowTab(requested);
                return '';
            }
            const tab = canonicalTab(requested);
            openShell(requested === 'settings' || requested === 'relations' || SHELL_TABS.some(entry => entry.id === tab) ? requested : 'season');
            return '';
        },
        helpString: 'Open the Neo Terra panel on a tab, the settings window, or the agent log.',
        returns: 'a short status for "time", otherwise an empty string',
        unnamedArgumentList: SlashCommandArgument?.fromProps
            ? [
                SlashCommandArgument.fromProps({
                    description: 'Optional surface: season, map, cast, relations, player, journal, news, domain, settings, log; "downtime <rest|train|patrol|investigate|socialize|work>" (Prowl and Keep up appearances in villain seasons: "downtime prowl", "downtime appearances"); or "time" (optionally "time freeze" / "time release") to toggle the in-game clock',
                    isRequired: false,
                    typeList: ARGUMENT_TYPE?.STRING ? [ARGUMENT_TYPE.STRING] : undefined,
                }),
            ]
            : [],
    });

    try {
        SlashCommandParser.addCommandObject(command);
        registeredCommand = command;
        logger.info('Registered /neoterra slash command');
    } catch (error) {
        logger.warn('Could not register /neoterra slash command', error);
    }
}

function unregisterSlashCommand(context) {
    if (!registeredCommand) {
        return;
    }
    const parser = context?.SlashCommandParser;
    const commands = parser?.commands;
    if (commands && typeof commands === 'object') {
        let removed = 0;
        for (const name of [registeredCommand.name, ...(registeredCommand.aliases ?? [])]) {
            if (commands[name] === registeredCommand) {
                delete commands[name];
                removed += 1;
            }
        }
        if (removed === 0) {
            logger.debug('Slash command entry was already gone; parser API may have changed');
        }
    }
    registeredCommand = null;
}

async function resetChatWorld(context = null) {
    // Always re-read the live context: the settings panel may hold a context
    // object captured before a chat switch.
    const live = refreshContext() ?? context;
    const metadata = live?.chatMetadata;
    if (!metadata?.neoterra) {
        return false;
    }
    const chatId = metadata.neoterra.worldState?.chatId
        ?? live?.chatId
        ?? null;
    const bookName = metadata.neoterra.worldBook?.name ?? null;
    if (bookName) {
        try {
            const adapter = createWorldBookAdapter({
                ctx: live,
                getSettings: () => getSettings(live),
                logger,
            });
            adapter.remove(bookName);
        } catch (error) {
            logger.warn('Could not remove the generated world book', error);
        }
    }
    // Cancel pending debounced saves from every live store before clearing the
    // document; otherwise a stale timer can write the old world back.
    disposeChatRuntimes();
    closeWindowLayer();
    disposeCodex();
    if (chatId) {
        try {
            readLocalStorage()?.removeItem?.(`${WAL_PREFIX}${chatId}`);
        } catch (error) {
            logger.debug('Could not clear the world-state WAL', error);
        }
    }
    // Drop per-swipe snapshots so restoring a swipe cannot splice the old world
    // back into the reset timeline.
    if (Array.isArray(live?.chat)) {
        for (const message of live.chat) {
            if (message?.extra && typeof message.extra === 'object' && message.extra.neoterra) {
                delete message.extra.neoterra;
            }
        }
    }
    metadata.neoterra = { schemaVersion: 1 };
    try {
        live?.saveMetadataDebounced?.();
        live?.saveChat?.();
    } catch (error) {
        logger.debug('Could not persist the world reset', error);
    }
    mapRuntime = null;
    mountedMapChatId = null;
    mountedCodexChatId = null;
    mountedRelationsChatId = null;
    mountedDomainChatId = null;
    mountedPlayerChatId = null;
    storyMode = null;
    storyGridRequested = false;
    storyNotice = null;
    disposeSessionHome();
    disposeSeasonMenu();
    interactionRuntime = null;
    choicesBar = null;
    disposeMapPanel();
    disposeCodex();
    disposeRelationsPanel();
    disposeJournalPanel();
    disposeDomainPanel();
    disposePlayerPanelComponent();
    disposeChoicesBar();
    disposeEndingPanel();
    disposeBadEndPanel();
    if (isShellOpen() && getActiveTab() === 'map') {
        void mountMapPanelForActiveChat();
    }
    if (isShellOpen() && getActiveTab() === 'characters') {
        void mountCodexPanelForActiveChat();
    }
    remountSecondaryTabs();
    if (isShellOpen() && getActiveTab() === 'domain') {
        void mountDomainPanelForActiveChat();
    }
    if (isShellOpen() && getActiveTab() === 'player') {
        void mountPlayerPanelForActiveChat();
    }
    if (isShellOpen() && getActiveTab() === 'season') {
        void mountSeasonPanel(refreshContext());
    }
    void refreshInteractionUi(live);
    bus.emit(EVENTS.MAP_UPDATED, { reason: 'world-reset' });
    return true;
}

/** Live debugging tools: the smoke playthrough and a state/timeline peek. */
function buildDebugTools() {
    const liveChat = () => {
        const live = refreshContext();
        return Array.isArray(live?.chat) ? live.chat : [];
    };
    const liveState = () => {
        const live = refreshContext();
        return buildInteractionRuntime(live)?.store?.get?.() ?? null;
    };
    const hooks = {
        getChat: liveChat,
        getState: liveState,
        send: (text) => sendChoiceText(text),
        follow: (leadId) => followLead(leadId),
        travel: async (to) => {
            const live = refreshContext();
            const runtime = buildInteractionRuntime(live);
            const map = ensureMapRuntimeForChoices(live, runtime);
            if (!map?.travel) {
                return { ok: false, reason: 'no-travel' };
            }
            const panelRef = map.panelRef
                && (typeof map.panelRef.refresh === 'function' || typeof map.panelRef.getSources === 'function')
                ? map.panelRef
                : null;
            return runTravelTo(live, map, panelRef, to);
        },
        neighbours: async () => {
            const live = refreshContext();
            const runtime = buildInteractionRuntime(live);
            const state = runtime?.store?.get?.();
            const connections = await buildChoiceConnections(runtime, state);
            const list = connections?.[state?.scene?.locationId] ?? [];
            return list.map((entry) => entry.id);
        },
        swipe: () => document.querySelector('#chat .last_mes .swipe_right')?.click?.(),
        // The attempt card's model (context, chips, the preview) plus the key
        // of the scene's encounter.
        encounter: () => {
            const live = refreshContext();
            const runtime = buildInteractionRuntime(live);
            const state = runtime?.store?.get?.() ?? null;
            if (!runtime || !state) {
                return { visible: false };
            }
            return {
                ...ensureAttemptController(runtime).getModel(),
                key: encounterKey(attemptEncounter(state)),
            };
        },
        // Weigh one attempt, then (by default) commit it: the same path the
        // card's Weigh it and Commit take. Resolves with the preview that was
        // shown and the roll record that went on the action line.
        attempt: async (text, { push = false, commit = true, approach = null } = {}) => {
            const live = refreshContext();
            const runtime = buildInteractionRuntime(live);
            if (!runtime) {
                return { ok: false, reason: 'no-runtime' };
            }
            const controller = ensureAttemptController(runtime);
            const weighed = await controller.submit({
                text,
                source: approach ? 'chip' : 'free',
                approach,
            });
            if (!weighed.ok) {
                return { ok: false, reason: weighed.reason, preview: null, record: null };
            }
            if (push) {
                controller.setPush(true);
            }
            const preview = controller.getState().preview;
            if (!commit) {
                return { ok: true, preview, record: null };
            }
            const done = await controller.commit();
            return {
                ok: done.ok === true,
                preview,
                record: done.record ?? null,
                reason: done.reason ?? null,
                error: done.error ?? null,
            };
        },
        // Click path of a chip: Talk / Avoid / Engage weigh and commit; Surrender / End act.
        encounterAction: (id) => (['talk', 'avoid', 'engage'].includes(id)
            ? hooks.attempt(id, { approach: id })
            : handleEncounterAction(id)),
        edit: async (index, text) => {
            const live = refreshContext();
            const message = live?.chat?.[index];
            if (!message) {
                return;
            }
            message.mes = text;
            if (Array.isArray(message.swipes)) {
                message.swipes[message.swipe_id ?? 0] = text;
            }
            await live.saveChat?.();
            const type = live.eventTypes?.MESSAGE_EDITED ?? 'message_edited';
            await live.eventSource?.emit?.(type, index);
        },
        deleteLast: async (count = 1) => {
            for (let step = 0; step < count; step += 1) {
                await refreshContext()?.deleteLastMessage?.();
            }
        },
        isSettled: () => {
            const chat = liveChat();
            const stop = document.getElementById('mes_stop');
            const generating = stop ? getComputedStyle(stop).display !== 'none' : false;
            const index = chat.length - 1;
            const last = chat[index];
            const processed = last && last.is_user !== true
                ? worldTimeline?.wasTurnProcessed(index) !== false
                : true;
            return !generating && !isWorldBusy() && processed;
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
    return {
        smoke: (options = {}) => runSmoke(hooks, {
            log: (entry) => logger.info(`smoke ${entry.step}: ${entry.ok ? (entry.skipped ? 'skipped' : 'pass') : 'FAIL'}`, entry.detail),
            ...options,
        }),
        inspect: () => ({ state: liveState(), timeline: worldTimeline?.inspect?.() ?? null }),
        hooks,
    };
}

function exposeDebugApi(context) {
    const api = {
        version: EXTENSION_VERSION,
        open: openShell,
        close: closeShell,
        isOpen: isShellOpen,
        getActiveTab,
        setActiveTab,
        getSettings: () => getSettings(context),
        resetSettings: () => {
            const settings = resetSettings(context);
            refreshSettingsPanel();
            return settings;
        },
        resetWorld: () => resetChatWorld(context),
        openSettings: openSettingsPanel,
        openPalette: openCommandPalette,
        refreshWorld: () => {
            invalidateChatRuntimes(context);
            attachWorldTimeline(refreshContext() ?? context);
            bus.emit(EVENTS.MAP_UPDATED, { reason: 'world-refresh' });
            return true;
        },
        mount: initialize,
        dispose,
        debug: buildDebugTools(),
    };
    globalThis.NeoTerra = Object.assign(globalThis.NeoTerra ?? {}, api);
    return api;
}

/**
 * Mount the extension. Called by the manifest `activate`/`enable` hooks.
 * Repeated calls are safe.
 */
export async function initialize(options = {}) {
    if (!hasDom()) {
        return false;
    }
    if (mounted) {
        return true;
    }
    if (mounting) {
        return mounting;
    }

    const generation = ++mountGeneration;
    mounting = (async () => {
        ctx = options.ctx ?? getContext();
        if (!ctx) {
            logger.warn('SillyTavern context is unavailable; Neo Terra not mounted');
            return false;
        }

        abort?.abort();
        abort = new AbortController();

        // The corruption methods feed the tracker prompt and the offers: have
        // them cached before the first turn (a missing file resolves to none).
        void loadShippedMethods().catch((error) => logger.debug('Corruption methods unavailable', error));
        mountTopButton();
        mountClockChipForShell();
        mountShell();
        refreshHud(ctx);
        void mountSeasonPanel(ctx);
        registerSlashCommand(ctx);
        subscribeChatChanges(ctx);
        startWorldTimeline(ctx);
        subscribeInteractionEvents(ctx);
        subscribeSceneRendering(ctx);
        window.setTimeout(() => decorateSceneFrames(refreshContext()), 250);
        exposeDebugApi(ctx);
        installSendGuard();
        await mountSettingsPanel(ctx, {
            signal: abort.signal,
            onResetWorld: () => resetChatWorld(ctx),
        });

        // A disable/delete hook may have run while the settings template was
        // loading. In that case dispose() owns the teardown; never mark the
        // stale mount as live (and never tear down a newer mount's panel).
        if (generation !== mountGeneration) {
            return false;
        }

        // First-run wizard: open the Story surface once on a fresh install with
        // no world. The flag is per-user, so upgrading an existing install does
        // not reopen it on every chat.
        try {
            const settings = getSettings(refreshContext() ?? ctx);
            if (settings?.ui?.firstRunWizardSeen !== true && !hasWorldInChat(refreshContext() ?? ctx)) {
                setSetting(refreshContext() ?? ctx, 'ui.firstRunWizardSeen', true);
                openShell('season');
            }
        } catch (error) {
            logger.debug('Could not open the first-run wizard', error);
        }

        mounted = true;
        logger.info('Mounted', { version: EXTENSION_VERSION });
        return true;
    })();

    try {
        return await mounting;
    } catch (error) {
        logger.error('Mount failed', error);
        if (generation === mountGeneration) {
            mounted = false;
        }
        throw error;
    } finally {
        if (generation === mountGeneration) {
            mounting = null;
        }
    }
}

/**
 * SillyTavern keeps the module loaded across chats. Drop the chat-bound map
 * runtime as soon as the chat changes so the next map activation rebuilds it.
 */
let chatChangeSubscription = null;

function subscribeChatChanges(context) {
    unsubscribeChatChanges();
    const eventSource = context?.eventSource ?? context?.eventTypes;
    const on = typeof eventSource?.on === 'function' ? eventSource.on.bind(eventSource) : null;
    if (!on) {
        return;
    }
    const handler = () => {
        disposeChatRuntimes();
        // A loaded or branched chat is rebuilt from its own timeline.
        attachWorldTimeline(refreshContext() ?? context);
        disposeTurnSurfaces();
        disposeCommandPalette();
        closeWindowLayer();
        mountedCodexChatId = null;
        disposeMapPanel();
        disposeCodex();
        mountedRelationsChatId = null;
        disposeRelationsPanel();
        disposeJournalPanel();
        mountedDomainChatId = null;
        disposeDomainPanel();
        mountedPlayerChatId = null;
        disposePlayerPanelComponent();
        storyMode = null;
        storyGridRequested = false;
        storyNotice = null;
        disposeSessionHome();
        disposeSeasonMenu();
        disposeChoicesBar();
        disposeConfirmBar();
        resetAttemptFlow();
        disposeEndingPanel();
        disposeBadEndPanel();
        if (isShellOpen() && getActiveTab() === 'map') {
            void mountMapPanelForActiveChat();
        }
        if (isShellOpen() && getActiveTab() === 'characters') {
            void mountCodexPanelForActiveChat();
        }
        remountSecondaryTabs();
        if (isShellOpen() && getActiveTab() === 'domain') {
            void mountDomainPanelForActiveChat();
        }
        if (isShellOpen() && getActiveTab() === 'player') {
            void mountPlayerPanelForActiveChat();
        }
        if (isShellOpen() && getActiveTab() === 'season') {
            void mountSeasonPanel(refreshContext());
        }
        // A chat switch can hide the Domain tab; move focus to Characters
        // rather than leaving an invisible tab selected. Visible tabs keep
        // the mount above, so this never triggers a second concurrent mount.
        if (isShellOpen() && getActiveTab() === 'domain'
            && !isDomainTabVisible(liveWorldState(), currentSeasonDefinition())) {
            setActiveTab('characters');
        }
        refreshSettingsPanel();
        clockChip?.refresh?.();
        resetTurnSummary({ chat: true });
        disposeHudPanel();
        refreshHud(refreshContext());
        void refreshInteractionUi(refreshContext());
        window.setTimeout(() => decorateSceneFrames(refreshContext()), 200);
    };
    try {
        // ST 1.19 ships camelCase event names (`chat_id_changed`); older builds
        // used `chat_changed`. Read the live map so a chat switch always lands.
        const chatChangedEvent = context?.eventTypes?.CHAT_CHANGED ?? 'chat_id_changed';
        on(chatChangedEvent, handler);
        chatChangeSubscription = { eventSource, handler, event: chatChangedEvent };
    } catch (error) {
        logger.debug('chat_changed subscription unavailable', error);
    }
}

function unsubscribeChatChanges() {
    const subscription = chatChangeSubscription;
    chatChangeSubscription = null;
    if (!subscription) {
        return;
    }
    try {
        const off = subscription.eventSource?.removeListener ?? subscription.eventSource?.off;
        off?.call?.(subscription.eventSource, subscription.event ?? 'chat_id_changed', subscription.handler);
    } catch (error) {
        logger.debug('Could not remove the chat_changed listener', error);
    }
}

/** Unmount the extension. Called by the manifest `disable`/`delete` hooks. */
export function dispose() {
    mounted = false;
    mounting = null;
    mountGeneration += 1;
    mapMounted = false;

    unregisterSlashCommand(ctx);
    stopWorldTimeline();
    unsubscribeChatChanges();
    unsubscribeInteractionEvents();
    unsubscribeSceneRendering();
    disposeClockChip();
    disposeChatRuntimes();
    closeWindowLayer();
    mountedCodexChatId = null;
    mountedRelationsChatId = null;
    mountedDomainChatId = null;
    mountedPlayerChatId = null;
    disposeSeasonMenu();
    disposeSessionHome();
    storyMode = null;
    storyGridRequested = false;
    storyNotice = null;
    disposeMapPanel();
    disposeCodex();
    disposeRelationsPanel();
    disposeJournalPanel();
    disposeDomainPanel();
    disposePlayerPanelComponent();
    playerRefreshOff?.();
    playerRefreshOff = null;
    disposeSettingsPanel();
    disposeHudPanel();
    disposeTurnSurfaces();
    disposeCommandPalette();
    disposeChoicesBar();
    disposeConfirmBar();
    removeSendGuard();
    resetAttemptFlow();
    disposeEndingPanel();
    disposeBadEndPanel();
    document.getElementById('neoterra-choices-host')?.remove();
    document.getElementById('neoterra-attempt-host')?.remove();
    disposeStrip();
    document.getElementById('neoterra-turn-status-host')?.remove();
    document.getElementById('neoterra-ending-host')?.remove();
    document.getElementById('neoterra-bad-end-host')?.remove();

    if (hasDom()) {
        document.getElementById(UI_IDS.ROOT)?.remove();
        document.querySelector('[data-neoterra-top-wrapper]')?.remove();
        document.getElementById(UI_IDS.TOP_BUTTON)?.remove();
    }

    abort?.abort();
    abort = null;

    if (typeof globalThis !== 'undefined') {
        delete globalThis.NeoTerra;
    }

    previousFocus = null;
    logger.info('Unmounted');
}
