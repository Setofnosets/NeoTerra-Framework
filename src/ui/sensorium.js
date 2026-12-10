/**
 * Domain tab (villain-POV sensorium).
 *
 * Everything here is a view over `buildDomainView`: the tab never writes state
 * and never calls an agent (the one exception is the order pickers, which hand
 * a standing order to `onSetOrder`). The tab is hidden for hero seasons and for
 * seasons that do not author a `domain` block, unless the strategy layer is on:
 * the player owns a method and has at least one convert (any season).
 */

import { EVENTS, bus } from '../core/events.js';
import { buildDomainView } from '../data/domain.js';

export function escapeDomainHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function section(title, body, empty = null) {
    const content = body && String(body).trim().length > 0
        ? body
        : `<p class="neoterra-hint">${escapeDomainHtml(empty ?? 'Nothing here yet.')}</p>`;
    return `
        <section class="neoterra-domain-section">
            <h4 class="neoterra-domain-title">${escapeDomainHtml(title)}</h4>
            ${content}
        </section>`;
}

function renderKnights(knights) {
    if (knights.length === 0) {
        return '';
    }
    const rows = knights.map((knight) => `
        <li class="neoterra-domain-row${knight.active ? ' is-active' : ''}">
            <div class="neoterra-domain-row-head">
                <strong>${escapeDomainHtml(knight.name)}</strong>
                <span class="neoterra-overlay-chip">${escapeDomainHtml(knight.active ? 'on duty' : knight.status)}</span>
                ${knight.converted ? '<span class="neoterra-overlay-chip">converted</span>' : ''}
            </div>
            <span class="neoterra-hint">
                ${escapeDomainHtml(knight.locationName ?? 'location unknown')}
                · corruption ${knight.corruptionStage}
                · affinity ${knight.affinity}
            </span>
        </li>`).join('');
    return `<ul class="neoterra-domain-list">${rows}</ul>`;
}

function renderCourt(view) {
    const spread = view.corruptionSpread;
    const stages = Object.entries(spread.byStage ?? {})
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([stage, count]) => `<span class="neoterra-overlay-chip">stage ${escapeDomainHtml(stage)}: ${count}</span>`)
        .join('');
    const court = (view.court ?? []).map((member) => `
        <li class="neoterra-domain-row">
            <div class="neoterra-domain-row-head">
                <strong>${escapeDomainHtml(member.name)}</strong>
                <span class="neoterra-overlay-chip">${escapeDomainHtml(member.reasons.join(', '))}</span>
            </div>
            <span class="neoterra-hint">
                ${member.methodName ? `${escapeDomainHtml(member.methodName)} · ` : ''}${escapeDomainHtml(member.locationName ?? 'elsewhere')}
                · corruption ${member.corruptionStage} (${member.corruptionProgress}%)
            </span>
        </li>`).join('');
    const top = (spread.top ?? []).map((row) => `
        <li class="neoterra-domain-meter">
            <span>${escapeDomainHtml(row.name)}</span>
            <span class="neoterra-domain-meter-track"><span style="width:${Math.max(0, Math.min(100, row.progress))}%"></span></span>
            <span>${row.progress}%</span>
        </li>`).join('');
    return `
        <div class="neoterra-domain-chips">${stages || '<span class="neoterra-hint">No corruption recorded.</span>'}</div>
        ${court ? `<ul class="neoterra-domain-list">${court}</ul>` : '<p class="neoterra-hint">No corrupted or sworn characters yet.</p>'}
        ${top ? `<ul class="neoterra-domain-meters">${top}</ul>` : ''}`;
}

function renderTerritory(territory) {
    const counts = territory.counts ?? {};
    const chips = [
        `${counts.controlled ?? 0} controlled`,
        `${counts.contested ?? 0} contested`,
        `${counts.hostile ?? 0} hostile`,
        `${counts.unclaimed ?? 0} unclaimed`,
    ].map((text) => `<span class="neoterra-overlay-chip">${escapeDomainHtml(text)}</span>`).join('');
    const districts = (territory.districts ?? []).map((district) => `
        <li class="neoterra-domain-row is-${escapeDomainHtml(district.status)}">
            <div class="neoterra-domain-row-head">
                <strong>${escapeDomainHtml(district.name)}</strong>
                <span class="neoterra-overlay-chip">${escapeDomainHtml(district.status)}</span>
                ${district.watched ? '<span class="neoterra-overlay-chip">watched</span>' : ''}
            </div>
            <span class="neoterra-hint">
                ${district.controlled} ours · ${district.hostile} hostile · ${district.neutral} unclaimed
            </span>
        </li>`).join('');
    const hq = territory.headquartersName
        ? `<p class="neoterra-hint">Seat of power: ${escapeDomainHtml(territory.headquartersName)}</p>`
        : '';
    return `<div class="neoterra-domain-chips">${chips}</div>${hq}
        <ul class="neoterra-domain-list">${districts}</ul>`;
}

function renderResistance(resistance) {
    if (resistance.length === 0) {
        return '';
    }
    const rows = resistance.map((threat) => `
        <li class="neoterra-domain-row">
            <div class="neoterra-domain-row-head">
                <strong>${escapeDomainHtml(threat.name)}</strong>
                <span class="neoterra-overlay-chip">${escapeDomainHtml(threat.status)}</span>
            </div>
            <span class="neoterra-hint">
                ${escapeDomainHtml(threat.stageLabel)}${threat.stageCount > 0
        ? ` (stage ${threat.stageIndex + 1}/${threat.stageCount})`
        : ''}
                · ${threat.progress}% · ${escapeDomainHtml(threat.locationName ?? 'unknown')}
            </span>
            <span class="neoterra-domain-meter-track"><span style="width:${Math.max(0, Math.min(100, threat.progress))}%"></span></span>
        </li>`).join('');
    return `<ul class="neoterra-domain-list">${rows}</ul>`;
}

function renderFeed(feed) {
    if (feed.length === 0) {
        return '';
    }
    const rows = feed.map((entry) => `
        <li class="neoterra-domain-feed-item">
            <span class="neoterra-hint">${escapeDomainHtml(entry.tags.filter((tag) => tag !== 'offscreen' && tag !== 'tick').join(', '))}</span>
            <span>${escapeDomainHtml(entry.summary)}</span>
        </li>`).join('');
    return `<ul class="neoterra-domain-feed">${rows}</ul>`;
}

/* ------------------------------------------------------------------ */
/* Phase 5: orders and the Dawn Report                                 */
/* ------------------------------------------------------------------ */

const ORDER_TARGET_GROUPS = Object.freeze({ hunt: 'character', intimidate: 'character', guard: 'location', scout: 'district' });
const TARGET_LISTS = Object.freeze({ character: 'characters', location: 'locations', district: 'districts' });

function renderTargetSelect(group, options, order, convert) {
    const wanted = ORDER_TARGET_GROUPS[order.kind] === group ? order.targetId : null;
    const visible = ORDER_TARGET_GROUPS[order.kind] === group;
    const choices = options.map((option) => `<option value="${escapeDomainHtml(option.id)}"${option.id === wanted ? ' selected' : ''}>${escapeDomainHtml(option.name)}</option>`).join('');
    return `<select class="neoterra-order-target" data-neoterra-order-target data-target-for="${group}"
            aria-label="${escapeDomainHtml(`${convert.name}: target`)}"${visible ? '' : ' hidden'}${convert.canOrder ? '' : ' disabled'}>
            <option value=""${wanted ? '' : ' selected'}>Choose…</option>${choices}</select>`;
}

function renderConvertRow(convert, strategy) {
    const kinds = strategy.kinds.map((kind) => `<option value="${escapeDomainHtml(kind.id)}"${kind.id === convert.order.kind ? ' selected' : ''}>${escapeDomainHtml(kind.label)}</option>`).join('');
    const targets = ['character', 'location', 'district']
        .map((group) => renderTargetSelect(group, strategy.targets[TARGET_LISTS[group]] ?? [], convert.order, convert))
        .join('');
    return `
        <li class="neoterra-domain-row neoterra-order-row is-${escapeDomainHtml(convert.status)}" data-neoterra-order-row data-convert-id="${escapeDomainHtml(convert.id)}">
            <div class="neoterra-domain-row-head">
                <strong>${escapeDomainHtml(convert.name)}</strong>
                <span class="neoterra-overlay-chip">${escapeDomainHtml(convert.methodName)}</span>
                <span class="neoterra-overlay-chip" data-neoterra-order-status>${escapeDomainHtml(convert.statusWords)}</span>
            </div>
            <span class="neoterra-hint">${escapeDomainHtml(convert.locationName ?? 'location unknown')} · ${escapeDomainHtml(convert.order.words)}</span>
            <div class="neoterra-order-controls">
                <select class="neoterra-order-kind" data-neoterra-order-kind aria-label="${escapeDomainHtml(`${convert.name}: standing order`)}"${convert.canOrder ? '' : ' disabled'}>${kinds}</select>
                ${targets}
            </div>
            <span class="neoterra-hint neoterra-order-note" data-neoterra-order-note role="status" aria-live="polite"></span>
        </li>`;
}

function renderStrategy(strategy) {
    if (!strategy?.active || strategy.converts.length === 0) {
        return '';
    }
    return `<ul class="neoterra-domain-list neoterra-order-list" data-neoterra-orders>${strategy.converts.map((convert) => renderConvertRow(convert, strategy)).join('')}</ul>
        <p class="neoterra-hint">Orders stand until you change them and play out at dawn. A convert who is with you, held, or hurt sits it out.</p>`;
}

function renderReportCard(report, { open = false } = {}) {
    const entries = report.entries.map((entry) => `<li>${escapeDomainHtml(entry.text)}</li>`).join('');
    return `
        <details class="neoterra-dawn-report"${open ? ' open' : ''} data-neoterra-dawn-report>
            <summary>${escapeDomainHtml(report.day ? `Dawn of ${report.day}` : 'At dawn')}</summary>
            ${entries ? `<ul class="neoterra-dawn-entries">${entries}</ul>` : `<p>${escapeDomainHtml(report.summary)}</p>`}
            ${report.skippedDawns ? `<p class="neoterra-hint">${escapeDomainHtml(report.summary.split('. ').slice(-1)[0])}</p>` : ''}
        </details>`;
}

function renderDawnReports(strategy) {
    const reports = (strategy?.reports ?? []).filter((report) => report.entries.length > 0 || report.summary);
    if (!strategy?.active || reports.length === 0) {
        return '';
    }
    return `<div class="neoterra-dawn-reports">${reports.map((report, index) => renderReportCard(report, { open: index === 0 })).join('')}</div>`;
}

/** Full tab markup. Empty when the domain is not active. */
export function renderDomainMarkup(view) {
    if (!view?.active) {
        return `<p class="neoterra-empty" data-neoterra-domain-empty>This season has no domain view.</p>`;
    }
    return `
    <div class="neoterra-domain" data-neoterra-domain>
        <header class="neoterra-domain-head">
            <h3>${escapeDomainHtml(view.wonderland.name)}</h3>
            <p class="neoterra-hint">${escapeDomainHtml(view.wonderland.description)}</p>
            ${view.wonderland.flavorText ? `<p class="neoterra-domain-flavor">${escapeDomainHtml(view.wonderland.flavorText)}</p>` : ''}
        </header>
        ${view.strategy?.active ? `<div class="neoterra-domain-grid neoterra-domain-orders">
            ${section('Dawn report', renderDawnReports(view.strategy), 'Nothing has happened at dawn yet.')}
            ${section('Your people', renderStrategy(view.strategy))}
        </div>` : ''}
        ${view.reason === 'strategy' ? `<div class="neoterra-domain-grid">
            ${section('Court & corruption', renderCourt(view))}
        </div>` : `<div class="neoterra-domain-grid">
            ${section('Knights', renderKnights(view.knights), 'No knighted characters are registered.')}
            ${section('Court & corruption', renderCourt(view))}
            ${section('Territory', renderTerritory(view.territory))}
            ${section('The resistance', renderResistance(view.resistance), 'No organized resistance is visible.')}
        </div>
        ${section('Feed', renderFeed(view.feed), 'No off-screen activity yet.')}`}
    </div>`;
}

const ORDER_REFUSALS = Object.freeze({
    'needs-target': 'Choose a target to set this order.',
    'not-a-convert': 'Only your converts take orders.',
    'unknown-target': 'That target is not known.',
    'self-target': 'An order cannot be aimed at you or at the one carrying it out.',
    'own-convert': 'That is one of your own people.',
    'target-gone': 'That target is out of reach for good.',
    'already-held': 'They are already held.',
    'target-with-you': 'They are here with you.',
    'unknown-location': 'That place is not known.',
    'unknown-district': 'That district is not known.',
});

/**
 * Mount the Domain tab into a host element.
 *
 * @param {{
 *   root: HTMLElement,
 *   getState: () => object|null,
 *   getSeason: () => object|null,
 *   getRegistry?: () => object|null,
 *   getLocations?: () => object|null,
 *   getDistricts?: () => object|null,
 *   getSettings?: () => object,
 *   getMethods?: () => object[]|null,       // methods in play (default: from the state)
 *   onSetOrder?: (convertId, { kind, targetId }) => { ok, reason? },
 *   subscribe?: boolean,
 * }} options
 */
export function mountSensorium({
    root,
    getState,
    getSeason,
    getRegistry = () => null,
    getLocations = () => null,
    getDistricts = () => null,
    getSettings = () => ({}),
    getMethods = () => null,
    onSetOrder = null,
    subscribe = true,
} = {}) {
    if (typeof document === 'undefined' || !root) {
        return null;
    }
    let disposed = false;

    function refresh() {
        if (disposed) {
            return null;
        }
        const view = buildDomainView({
            state: typeof getState === 'function' ? getState() : null,
            season: typeof getSeason === 'function' ? getSeason() : null,
            registry: typeof getRegistry === 'function' ? getRegistry() : null,
            locations: typeof getLocations === 'function' ? getLocations() : null,
            districts: typeof getDistricts === 'function' ? getDistricts() : null,
            settings: typeof getSettings === 'function' ? getSettings() : {},
            methods: typeof getMethods === 'function' ? getMethods() : null,
        });
        root.innerHTML = renderDomainMarkup(view);
        return view;
    }

    /** Hand one convert's order to the shell; say how it went next to the row. */
    function save(row, raw) {
        const convertId = row?.dataset?.convertId;
        const note = row?.querySelector('[data-neoterra-order-note]');
        if (!convertId || typeof onSetOrder !== 'function') {
            return null;
        }
        const result = onSetOrder(convertId, raw) ?? { ok: false, reason: 'unavailable' };
        if (result.ok === false) {
            if (note) note.textContent = ORDER_REFUSALS[result.reason] ?? 'That order cannot be set.';
            return result;
        }
        refresh();
        return result;
    }

    function onChange(event) {
        const row = event.target?.closest?.('[data-neoterra-order-row]');
        if (!row) {
            return;
        }
        const kindSelect = row.querySelector('[data-neoterra-order-kind]');
        const kind = kindSelect?.value ?? 'rest';
        const group = ORDER_TARGET_GROUPS[kind] ?? null;
        for (const select of row.querySelectorAll('[data-neoterra-order-target]')) {
            select.hidden = select.dataset.targetFor !== group;
        }
        if (kind === 'rest') {
            save(row, { kind: 'rest' });
            return;
        }
        const target = row.querySelector(`[data-neoterra-order-target][data-target-for="${group}"]`);
        if (target?.value) {
            save(row, { kind, targetId: target.value });
        } else {
            const note = row.querySelector('[data-neoterra-order-note]');
            if (note) note.textContent = 'Choose a target to set this order.';
        }
    }
    root.addEventListener('change', onChange);

    const offMap = subscribe
        ? bus.on(EVENTS.MAP_UPDATED, () => {
            if (root.offsetParent !== null) {
                refresh();
            }
        })
        : () => {};
    const offTab = subscribe
        ? bus.on(EVENTS.TAB_CHANGED, () => {
            if (root.offsetParent !== null) {
                refresh();
            }
        })
        : () => {};

    refresh();

    return {
        refresh,
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            root.removeEventListener('change', onChange);
            offMap();
            offTab();
            root.innerHTML = '';
        },
    };
}
