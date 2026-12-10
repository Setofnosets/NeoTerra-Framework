/**
 * The settings window: the long settings column, split into tabs in a
 * dialog of its own. The template stays one file; this module regroups its
 * sections by their `<h4>` titles, so the field bindings in settings.js keep
 * working on whichever element is the settings root.
 *
 * Pure helpers (tab lookup, filter matching, agent status) are exported for
 * tests; the DOM functions take the document they work on.
 */

import { agentProfileId, isAgentWaitingForProfile } from '../agents/availability.js';

export const SETTINGS_WINDOW_ID = 'neoterra-settings';
export const SETTINGS_DRAWER_ID = 'neoterra-settings-drawer';

export const SETTINGS_TABS = Object.freeze([
    {
        id: 'story',
        label: 'Story',
        sections: ['Narrator card', 'Per-character hard limits', 'Season kickoff', 'Villain-victory epilogue', 'Bad ends (opt-in)'],
    },
    {
        id: 'world',
        label: 'World',
        sections: ['World clock', 'Pacing / scene director', 'Off-screen world tick', 'Newspaper', 'Domain sensorium'],
    },
    {
        id: 'play',
        label: 'Play',
        sections: ['CYOA choices', 'Combat choices (independent)', 'Gameplay interface', 'Character portraits'],
    },
    { id: 'connections', label: 'Connections', sections: ['Agents: routing, prompts, and cadence'] },
    { id: 'map', label: 'Map', sections: ['Map overlay and editor'] },
    { id: 'budgets', label: 'Budgets', sections: ['Token budgets'] },
    { id: 'data', label: 'Data', sections: ['Data and this chat', 'World export and import', 'Import character cards'] },
]);

/** The tab a section title belongs to; unknown sections land in Data. */
export function tabForSection(title) {
    const wanted = String(title ?? '').trim().toLowerCase();
    const tab = SETTINGS_TABS.find((entry) => entry.sections.some((section) => section.toLowerCase() === wanted));
    return tab?.id ?? 'data';
}

/** Case-insensitive, all words of the query somewhere in the text. */
export function matchesFilter(text, query) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;
    const haystack = String(text ?? '').toLowerCase();
    return words.every((word) => haystack.includes(word));
}

/**
 * One agent's state for its row dot:
 * off (switched off) · waiting (needs a profile) · failed (last test) · ready.
 */
export function agentStatus(settings, agentId, lastTest = null) {
    if (settings?.agents?.[agentId]?.enabled === false) {
        return { state: 'off', label: 'Off' };
    }
    if (isAgentWaitingForProfile(settings, agentId)) {
        return { state: 'waiting', label: 'Waiting for a connection profile' };
    }
    if (lastTest && lastTest.ok === false && lastTest.aborted !== true) {
        return { state: 'failed', label: `Last test failed: ${lastTest.error ?? 'unknown error'}` };
    }
    return { state: 'ready', label: lastTest?.ok ? 'Ready (last test passed)' : 'Ready' };
}

/** "Profile name · model" or "Main connection · model" for a collapsed row. */
export function agentSummary(settings, agentId, profiles = []) {
    const profileId = agentProfileId(settings, agentId);
    const own = String(settings?.agents?.[agentId]?.connectionProfileId ?? '').trim();
    let route = 'Main connection';
    if (profileId) {
        const name = profiles.find((profile) => profile.id === profileId)?.name ?? profileId;
        route = own ? name : `${name} (shared)`;
    }
    const model = String(settings?.agents?.[agentId]?.model ?? '').trim();
    return model ? `${route} · ${model}` : route;
}

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

function make(doc, tag, attrs = {}, text = null) {
    const element = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === true) element.setAttribute(key, '');
        else if (value !== false && value !== null && value !== undefined) element.setAttribute(key, String(value));
    }
    if (text !== null) element.textContent = text;
    return element;
}

/**
 * Split the inserted template: the drawer keeps a short intro and an
 * "Open settings" button; every section moves into a tabbed window appended
 * to `doc.body` (a fixed dialog cannot live inside ST's blurred drawer).
 * Returns `{ drawer, window }`; the window is the new settings root.
 */
export function buildSettingsWindow(doc, templateRoot) {
    const content = templateRoot.querySelector('.inline-drawer-content');
    templateRoot.id = SETTINGS_DRAWER_ID;
    templateRoot.classList.add('neoterra-settings-drawer');

    const dialog = make(doc, 'div', {
        id: SETTINGS_WINDOW_ID,
        class: 'neoterra-settings neoterra-settings-window',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Neo Terra settings',
        hidden: true,
    });
    const frame = make(doc, 'div', { class: 'neoterra-settings-frame' });
    const head = make(doc, 'header', { class: 'neoterra-settings-window-head' });
    head.append(make(doc, 'strong', { class: 'neoterra-settings-window-title' }, 'Neo Terra settings'));
    head.append(make(doc, 'input', {
        type: 'search',
        class: 'text_pole neoterra-settings-filter',
        placeholder: 'Find a setting…',
        'aria-label': 'Find a setting',
        'data-neoterra-settings-filter': true,
    }));
    head.append(make(doc, 'button', {
        type: 'button',
        class: 'menu_button neoterra-settings-close',
        'aria-label': 'Close settings',
        title: 'Close (Esc)',
        'data-neoterra-settings-close': true,
    }, '✕'));
    const nav = make(doc, 'nav', { class: 'neoterra-settings-tabs', role: 'tablist' });
    const body = make(doc, 'div', { class: 'neoterra-settings-body' });
    const panels = new Map();
    for (const tab of SETTINGS_TABS) {
        nav.append(make(doc, 'button', {
            type: 'button',
            role: 'tab',
            class: 'neoterra-settings-tab',
            'data-neoterra-settings-tab': tab.id,
            'aria-selected': 'false',
        }, tab.label));
        const panel = make(doc, 'div', {
            class: 'neoterra-settings-tabpanel',
            role: 'tabpanel',
            'data-neoterra-settings-panel': tab.id,
            hidden: true,
        });
        panels.set(tab.id, panel);
        body.append(panel);
    }
    body.append(make(doc, 'p', { class: 'neoterra-hint neoterra-settings-empty', 'data-neoterra-settings-empty': true, hidden: true }, 'No setting matches.'));
    frame.append(head, nav, body);
    dialog.append(frame);

    // Regroup: everything from one <h4> up to the next is one section.
    const intro = [];
    let section = null;
    for (const node of [...(content?.childNodes ?? [])]) {
        if (node.nodeType === 1 && node.matches?.('h4.neoterra-section-title')) {
            const title = node.textContent.trim();
            section = make(doc, 'section', { class: 'neoterra-settings-section', 'data-neoterra-section': title });
            panels.get(tabForSection(title)).append(section);
        }
        if (section) section.append(node);
        else intro.push(node);
    }

    // The drawer: the intro line and one button.
    content.replaceChildren(...intro);
    const actions = make(doc, 'div', { class: 'neoterra-settings-actions' });
    actions.append(make(doc, 'button', {
        type: 'button',
        class: 'menu_button',
        'data-neoterra-open-settings': true,
    }, 'Open settings'));
    content.append(actions);

    doc.body.append(dialog);
    selectSettingsTab(dialog, SETTINGS_TABS[0].id);
    return { drawer: templateRoot, window: dialog };
}

export function selectSettingsTab(dialog, tabId) {
    const known = SETTINGS_TABS.some((tab) => tab.id === tabId) ? tabId : SETTINGS_TABS[0].id;
    dialog.dataset.neoterraActiveTab = known;
    for (const button of dialog.querySelectorAll('[data-neoterra-settings-tab]')) {
        button.setAttribute('aria-selected', String(button.dataset.neoterraSettingsTab === known));
    }
    applySettingsFilter(dialog, dialog.querySelector('[data-neoterra-settings-filter]')?.value ?? '');
    return known;
}

function fieldText(field) {
    return field.querySelector(':scope > span, :scope > strong')?.textContent ?? field.textContent ?? '';
}

/**
 * Show only fields whose label matches, across all tabs. An empty query
 * shows the active tab only. A match inside a collapsed agent row opens it.
 */
export function applySettingsFilter(dialog, query) {
    const active = dialog.dataset.neoterraActiveTab ?? SETTINGS_TABS[0].id;
    const filtering = String(query ?? '').trim() !== '';
    dialog.classList.toggle('neoterra-settings-filtering', filtering);
    let anyVisible = false;
    for (const panel of dialog.querySelectorAll('[data-neoterra-settings-panel]')) {
        let panelVisible = false;
        for (const section of panel.querySelectorAll('[data-neoterra-section]')) {
            const titleHit = filtering && matchesFilter(section.dataset.neoterraSection, query);
            let sectionHit = !filtering || titleHit;
            const loose = [...section.querySelectorAll('.neoterra-field, .neoterra-check')]
                .filter((field) => !field.closest('[data-neoterra-agent]'));
            for (const field of loose) {
                const hit = !filtering || titleHit || matchesFilter(fieldText(field), query);
                field.classList.toggle('neoterra-filtered-out', !hit);
                if (hit) sectionHit = true;
            }
            // Agent rows: the name shows the whole row; a field match opens it
            // and shows only the matching fields.
            for (const row of section.querySelectorAll('[data-neoterra-agent]')) {
                const inner = [...row.querySelectorAll('.neoterra-field, .neoterra-check')];
                const nameHit = !filtering || titleHit || matchesFilter(row.dataset.neoterraAgentLabel, query);
                let rowHit = nameHit;
                for (const field of inner) {
                    const hit = nameHit || matchesFilter(fieldText(field), query);
                    field.classList.toggle('neoterra-filtered-out', !hit);
                    if (hit && !nameHit) rowHit = true;
                }
                row.classList.toggle('neoterra-filtered-out', !rowHit);
                if (filtering && rowHit && !nameHit && !row.classList.contains('neoterra-agent-open')) {
                    setAgentRowOpen(row, true);
                    row.dataset.neoterraFilterOpened = 'true';
                } else if (!filtering && row.dataset.neoterraFilterOpened) {
                    // Rows the filter opened close again when it clears.
                    setAgentRowOpen(row, false);
                }
                if (rowHit) sectionHit = true;
            }
            section.hidden = !sectionHit;
            if (sectionHit) panelVisible = true;
        }
        const show = filtering ? panelVisible : panel.dataset.neoterraSettingsPanel === active;
        panel.hidden = !show;
        if (show && panelVisible) anyVisible = true;
    }
    const empty = dialog.querySelector('[data-neoterra-settings-empty]');
    if (empty) empty.hidden = !filtering || anyVisible;
}

export function setAgentRowOpen(row, open) {
    delete row.dataset.neoterraFilterOpened;
    const body = row.querySelector('[data-neoterra-agent-body]');
    const toggle = row.querySelector('[data-neoterra-agent-toggle]');
    if (body) body.hidden = !open;
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
    row.classList.toggle('neoterra-agent-open', open);
}

export function openSettingsWindow(doc, { tab = null, focusFilter = false } = {}) {
    const dialog = doc.getElementById(SETTINGS_WINDOW_ID);
    if (!dialog || !dialog.classList.contains('neoterra-settings-window')) {
        return false;
    }
    if (tab) selectSettingsTab(dialog, tab);
    dialog.hidden = false;
    doc.body.classList.add('neoterra-settings-open');
    const target = focusFilter
        ? dialog.querySelector('[data-neoterra-settings-filter]')
        : dialog.querySelector('[data-neoterra-settings-tab][aria-selected="true"]');
    target?.focus?.();
    return true;
}

export function closeSettingsWindow(doc) {
    const dialog = doc.getElementById(SETTINGS_WINDOW_ID);
    if (!dialog) return false;
    dialog.hidden = true;
    doc.body.classList.remove('neoterra-settings-open');
    return true;
}
