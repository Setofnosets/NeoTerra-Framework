/**
 * Interaction strip: the one container above SillyTavern's input that holds
 * everything the player can act on right now, in a fixed order:
 *
 *   1. confirm    changes waiting for the player (Keep / Set aside)
 *   2. attempt    the attempt card: chips, a free-text box, the odds preview
 *   3. choices    suggested actions (collapsible behind a toggle on phones)
 *
 * Each section is a host that its own module paints (confirm-bar.js,
 * attempt-card.js, choices.js); the strip only owns the order, the empty
 * collapse, the height cap (CSS) and the phone toggle for the choices.
 * Phase 4 adds sections by appending to `STRIP_SECTIONS`.
 *
 * The model helpers are pure and Node-tested; the DOM layer is thin.
 */

export const STRIP_ID = 'neoterra-strip';

/** Fixed order, top to bottom. `hostId` keeps the ids the painters use. */
export const STRIP_SECTIONS = Object.freeze([
    Object.freeze({ id: 'confirm', hostId: 'neoterra-confirm-host', hostClass: 'neoterra-confirm-host', label: 'Waiting for you' }),
    Object.freeze({ id: 'attempt', hostId: 'neoterra-attempt-host', hostClass: 'neoterra-attempt-host', label: 'Attempt' }),
    Object.freeze({ id: 'choices', hostId: 'neoterra-choices-host', hostClass: 'neoterra-choices-host', label: 'Choices' }),
]);

/** Phones: the choices fold behind a "Choices (N)" toggle at this width. */
export const STRIP_NARROW_QUERY = '(max-width: 720px)';

function hasDom() {
    return typeof document !== 'undefined';
}

function sectionSpec(id) {
    return STRIP_SECTIONS.find((entry) => entry.id === id) ?? null;
}

/** "Choices (4)"; "Choices" when the count is unknown. */
export function choicesToggleLabel(count) {
    const value = Number(count);
    return Number.isInteger(value) && value > 0 ? `Choices (${value})` : 'Choices';
}

/**
 * Phone toggle state. A new set of choices (a new key) opens the section;
 * the same set keeps whatever the player chose. Pure.
 */
export function nextChoicesToggle(previous = null, { key = null } = {}) {
    const prev = previous && typeof previous === 'object' ? previous : { open: true, key: null };
    if (typeof key === 'string' && key.length > 0 && key !== prev.key) {
        return { open: true, key };
    }
    return { open: prev.open !== false, key: prev.key ?? null };
}

/** The player closed or reopened the choices. Pure. */
export function toggleChoices(previous = null) {
    const prev = previous && typeof previous === 'object' ? previous : { open: true, key: null };
    return { ...prev, open: prev.open === false };
}

/**
 * Strip view model. `sections` maps a section id to whether it has content
 * (`true`/`false`) or, for choices, `{ visible, count }`. Sections come back
 * in the fixed order; an empty section is hidden, and an all-empty strip is
 * hidden. Pure.
 */
export function buildStripModel({ sections = {}, narrow = false, choicesOpen = true } = {}) {
    const list = STRIP_SECTIONS.map((spec) => {
        const raw = sections?.[spec.id];
        const visible = raw && typeof raw === 'object' ? raw.visible === true : raw === true;
        const count = raw && typeof raw === 'object' && Number.isInteger(raw.count) ? raw.count : null;
        return { id: spec.id, hostId: spec.hostId, visible, count };
    });
    const choices = list.find((entry) => entry.id === 'choices');
    const toggleShown = narrow === true && choices.visible;
    return {
        visible: list.some((entry) => entry.visible),
        sections: list,
        choicesToggle: {
            shown: toggleShown,
            open: !toggleShown || choicesOpen !== false,
            label: choicesToggleLabel(choices.count),
        },
    };
}

/* ------------------------------------------------------------------ */
/* DOM                                                                  */
/* ------------------------------------------------------------------ */

let toggleState = { open: true, key: null };
let observer = null;
let narrowQuery = null;
let syncing = false;
const onNarrowChange = () => syncStrip();

function isNarrow() {
    try {
        return Boolean(globalThis.matchMedia?.(STRIP_NARROW_QUERY)?.matches);
    } catch {
        return false;
    }
}

/** A host has content when it is not hidden and shows at least one child. */
function hostHasContent(host) {
    if (!host || host.hidden) {
        return false;
    }
    for (const child of host.children ?? []) {
        if (!child.hidden) {
            return true;
        }
    }
    return false;
}

function choicesInfo(host) {
    const root = host?.querySelector?.('[data-neoterra-choices]');
    if (!root || !hostHasContent(host)) {
        return { visible: false, count: 0, key: null };
    }
    return {
        visible: true,
        count: root.querySelectorAll('[data-neoterra-choice-index]').length,
        key: root.dataset.neoterraChoicesKey || null,
    };
}

function onToggleClick(event) {
    if (!event.target?.closest?.('[data-neoterra-strip-choices-toggle]')) {
        return;
    }
    toggleState = toggleChoices(toggleState);
    syncStrip();
}

/** The strip container in `#send_form` (created on first use). */
export function ensureStrip() {
    let strip = document.getElementById(STRIP_ID);
    if (strip) {
        return strip;
    }
    strip = document.createElement('div');
    strip.id = STRIP_ID;
    strip.className = 'neoterra-strip';
    strip.hidden = true;
    strip.setAttribute('role', 'region');
    strip.setAttribute('aria-label', 'Actions');
    for (const spec of STRIP_SECTIONS) {
        const section = document.createElement('div');
        section.className = `neoterra-strip-section neoterra-strip-${spec.id}`;
        section.dataset.neoterraStripSection = spec.id;
        section.hidden = true;
        if (spec.id === 'choices') {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'menu_button neoterra-strip-toggle';
            toggle.dataset.neoterraStripChoicesToggle = '';
            toggle.setAttribute('aria-expanded', 'true');
            toggle.setAttribute('aria-controls', spec.hostId);
            toggle.textContent = 'Choices';
            section.append(toggle);
        }
        strip.append(section);
    }
    strip.addEventListener('click', onToggleClick);
    const form = document.getElementById('send_form');
    if (form) {
        form.prepend(strip);
    } else {
        document.body.append(strip);
    }
    if (typeof MutationObserver === 'function') {
        observer?.disconnect();
        observer = new MutationObserver(() => {
            if (!syncing) {
                syncStrip();
            }
        });
        observer.observe(strip, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    }
    try {
        narrowQuery?.removeEventListener?.('change', onNarrowChange);
        narrowQuery = globalThis.matchMedia?.(STRIP_NARROW_QUERY) ?? null;
        narrowQuery?.addEventListener?.('change', onNarrowChange);
    } catch {
        narrowQuery = null;
    }
    return strip;
}

/**
 * The host for one section, inside the strip and in the fixed order. An
 * existing host elsewhere (an older build, a re-rendered form) is moved in.
 */
export function ensureStripSection(id) {
    const spec = sectionSpec(id);
    if (!spec) {
        throw new TypeError(`Unknown strip section: ${id}`);
    }
    const strip = ensureStrip();
    const section = strip.querySelector(`[data-neoterra-strip-section="${spec.id}"]`);
    let host = document.getElementById(spec.hostId);
    if (host && host.parentNode === section) {
        return host;
    }
    if (!host) {
        host = document.createElement('div');
        host.id = spec.hostId;
        host.className = spec.hostClass;
    }
    section.append(host);
    syncStrip();
    return host;
}

/** Re-read the section hosts and collapse / reveal the strip. */
export function syncStrip() {
    if (!hasDom()) {
        return null;
    }
    const strip = document.getElementById(STRIP_ID);
    if (!strip) {
        return null;
    }
    syncing = true;
    try {
        const choicesHost = document.getElementById('neoterra-choices-host');
        const choices = choicesInfo(choicesHost);
        if (choices.visible) {
            toggleState = nextChoicesToggle(toggleState, { key: choices.key });
        }
        const sections = {};
        for (const spec of STRIP_SECTIONS) {
            sections[spec.id] = spec.id === 'choices'
                ? choices
                : hostHasContent(document.getElementById(spec.hostId));
        }
        const model = buildStripModel({ sections, narrow: isNarrow(), choicesOpen: toggleState.open });
        for (const entry of model.sections) {
            const section = strip.querySelector(`[data-neoterra-strip-section="${entry.id}"]`);
            if (section && section.hidden !== !entry.visible) {
                section.hidden = !entry.visible;
            }
        }
        if (strip.hidden !== !model.visible) {
            strip.hidden = !model.visible;
        }
        strip.dataset.choicesOpen = String(model.choicesToggle.open);
        const toggle = strip.querySelector('[data-neoterra-strip-choices-toggle]');
        if (toggle) {
            if (toggle.textContent !== model.choicesToggle.label) {
                toggle.textContent = model.choicesToggle.label;
            }
            toggle.setAttribute('aria-expanded', String(model.choicesToggle.open));
        }
        return model;
    } finally {
        // Mutation records are delivered after this task; drop ours.
        observer?.takeRecords?.();
        syncing = false;
    }
}

export function disposeStrip() {
    observer?.disconnect();
    observer = null;
    narrowQuery?.removeEventListener?.('change', onNarrowChange);
    narrowQuery = null;
    toggleState = { open: true, key: null };
    if (hasDom()) {
        document.getElementById(STRIP_ID)?.remove();
    }
}
