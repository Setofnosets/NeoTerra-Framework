/**
 * Location popup and travel preview for the city map.
 *
 * Pure view-model code (no DOM, no Leaflet) so it is unit-tested in Node. It
 * only *shows* what the travel flow already computes: the same graph builder,
 * the same `findTravelPath`, the same player abilities and the same failure
 * wording. Nothing here changes a travel rule.
 */

import {
    buildTravelGraph,
    findTravelPath,
    humanizeMapId,
} from '../data/map.js';
import { describeTravelFailure, getPlayerTravelAbilities } from '../flows/travel.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

/** "1 turn", "3 turns". */
export function formatTurns(turns) {
    const count = Number(turns);
    if (!Number.isFinite(count) || count <= 0) {
        return 'no time';
    }
    return `${count} turn${count === 1 ? '' : 's'}`;
}

/** "patrolled" -> "Patrolled"; empty for unknown/blank values. */
export function formatStatus(status) {
    if (typeof status !== 'string' || status.length === 0 || status === 'unknown') {
        return '';
    }
    return humanizeMapId(status);
}

/**
 * The graph the travel flow would build right now (same inputs as
 * `createTravelFlow().getGraph`). Cheap: dozens of nodes.
 */
export function buildPanelTravelGraph(sources, state) {
    if (!sources) {
        return null;
    }
    try {
        return buildTravelGraph({
            locations: sources.locations ?? null,
            bridges: sources.generated?.bridges ?? sources.bridges ?? null,
            regions: sources.generated?.regions ?? sources.regions ?? null,
            overrides: sources.overrides ?? null,
            state,
        });
    } catch {
        return null;
    }
}

function pathNodes(graph, path) {
    return (path ?? [])
        .map((id) => graph?.getNode?.(id) ?? null)
        .filter((node) => node && Number.isFinite(node.x) && Number.isFinite(node.y))
        .map((node) => ({ id: node.id, name: node.name ?? humanizeMapId(node.id), x: node.x, y: node.y }));
}

/**
 * Risk is shown only from data the world already carries: the destination's
 * status and the status of the bridges on the route. No invented numbers.
 */
function riskFor({ destinationStatus, bridgeStatuses }) {
    const reasons = [];
    let level = null;
    if (destinationStatus === 'hostile') {
        level = 'high';
        reasons.push('Hostile territory');
    } else if (destinationStatus === 'contested') {
        level = 'elevated';
        reasons.push('Contested territory');
    }
    if (bridgeStatuses.includes('contested')) {
        if (level !== 'high') {
            level = 'elevated';
        }
        reasons.push('Contested bridge on the route');
    }
    return level ? { level, reasons } : null;
}

/**
 * What a trip to `destinationId` would cost, from the current location.
 *
 * `state` is one of:
 * - `here`: the player is already there;
 * - `route`: a trip is possible (`turns`, `via`, `path`, `risk`);
 * - `blocked`: the travel flow would refuse (`reason` is its wording);
 * - `unavailable`: not a travel node, or no origin to plan from.
 *
 * @param {{
 *   graph: object|null,
 *   state: object|null,
 *   destinationId: string|null,
 *   submenu?: object|null,
 * }} input
 */
export function buildTravelPreview({ graph = null, state = null, destinationId = null, submenu = null } = {}) {
    const base = {
        state: 'unavailable',
        destinationId,
        turns: 0,
        turnsLabel: '',
        via: [],
        path: [],
        modes: [],
        ability: null,
        blindTrip: submenu?.travel?.blindTrip === true,
        risk: null,
        reason: null,
    };
    if (!destinationId) {
        return { ...base, reason: submenu?.travel?.reason ?? 'This feature is not a travel node' };
    }
    const from = state?.scene?.locationId ?? null;
    if (from && from === destinationId) {
        return { ...base, state: 'here' };
    }
    // The panel's own gates (combat, uncharted) come first: they are the same
    // ones the Travel button already honours.
    if (submenu?.travel && submenu.travel.enabled === false) {
        return { ...base, state: 'blocked', reason: submenu.travel.reason ?? 'Travel is not possible right now' };
    }
    if (!from) {
        return { ...base, reason: 'Your current location is unknown' };
    }
    if (!graph) {
        return { ...base, reason: 'The route is unavailable' };
    }
    const plan = findTravelPath(graph, from, destinationId, { abilities: getPlayerTravelAbilities(state) });
    if (!plan.ok) {
        return { ...base, state: 'blocked', reason: describeTravelFailure(plan) };
    }
    const bridgeStatuses = (plan.bridges ?? [])
        .map((id) => graph.bridgeById?.get?.(id)?.status)
        .filter(Boolean);
    return {
        ...base,
        state: 'route',
        turns: plan.turns,
        turnsLabel: formatTurns(plan.turns),
        via: plan.bridgeNames ?? [],
        path: pathNodes(graph, plan.path),
        modes: plan.modes ?? [],
        ability: plan.ability ?? null,
        distance: plan.distance ?? 0,
        risk: riskFor({
            // The live status (per chat) wins over the registry default.
            destinationStatus: submenu?.status ?? graph.getNode?.(destinationId)?.status ?? null,
            bridgeStatuses,
        }),
    };
}

/**
 * Everything the popup prints for one location. `submenu` is the result of
 * `buildMapSubmenu`, `preview` of `buildTravelPreview`.
 */
export function buildLocationPopupModel({ submenu, preview } = {}) {
    if (!submenu?.ok) {
        return null;
    }
    const presentCount = (submenu.present ?? []).filter(Boolean).length;
    const status = formatStatus(submenu.status);
    const statusLine = [
        status ? `Status: ${status}` : null,
        presentCount > 0 ? `${presentCount} here` : null,
    ].filter(Boolean).join(' · ');
    return {
        id: submenu.travel?.locationId ?? submenu.selection?.id ?? null,
        name: submenu.title,
        district: submenu.districtName ?? null,
        faction: submenu.factionName ?? null,
        statusLine,
        isHere: preview?.state === 'here' || submenu.isPlayerHere === true,
        preview: preview ?? null,
        travel: {
            enabled: submenu.travel?.enabled === true && preview?.state === 'route',
            reason: preview?.state === 'route' ? null : (preview?.reason ?? submenu.travel?.reason ?? null),
        },
    };
}

/** The route/time/risk lines, shared by the popup and the sidebar. */
export function renderRoutePreviewMarkup(preview) {
    if (!preview || preview.state === 'unavailable') {
        return '';
    }
    if (preview.state === 'here') {
        return '';
    }
    if (preview.state === 'blocked') {
        return `<p class="neoterra-route is-blocked" data-neoterra-route>${escapeHtml(preview.reason ?? '')}</p>`;
    }
    const route = preview.via.length > 0
        ? `via ${preview.via.map(escapeHtml).join(', ')}`
        : (preview.ability ? `by ${escapeHtml(preview.ability)}` : 'on foot');
    const risk = preview.risk
        ? `<span class="neoterra-route-risk is-${escapeHtml(preview.risk.level)}">Risk: ${escapeHtml(preview.risk.level)} (${escapeHtml(preview.risk.reasons.join('; '))})</span>`
        : '';
    const blind = preview.blindTrip
        ? '<span class="neoterra-route-note">Unfamiliar ground</span>'
        : '';
    return `<p class="neoterra-route" data-neoterra-route>
        <span class="neoterra-route-time">${escapeHtml(preview.turnsLabel)}</span>
        <span class="neoterra-route-via">${route}</span>
        ${risk}${blind}
    </p>`;
}

/** The Leaflet popup body. Travel is wired by the adapter on `popupopen`. */
export function renderLocationPopupMarkup(model) {
    if (!model) {
        return '';
    }
    const meta = [model.district, model.faction ? `Faction: ${model.faction}` : null]
        .filter(Boolean)
        .map(escapeHtml)
        .join(' · ');
    const here = model.isHere
        ? `<p class="neoterra-popup-here" data-neoterra-popup-here>
                <span class="neoterra-map-player-here-ring" aria-hidden="true"></span>
                <strong>You are here</strong>
           </p>`
        : '';
    const action = model.isHere
        ? ''
        : `<div class="neoterra-popup-actions">
                <button type="button" class="menu_button neoterra-popup-travel"
                    data-neoterra-popup-travel="${escapeHtml(model.id ?? '')}"
                    ${model.travel.enabled ? '' : 'disabled'}
                    title="${escapeHtml(model.travel.reason ?? 'Travel to this location')}">Travel here</button>
                ${model.travel.enabled || !model.travel.reason
                    ? ''
                    : `<span class="neoterra-popup-hint">${escapeHtml(model.travel.reason)}</span>`}
           </div>`;
    return `<div class="neoterra-popup" data-neoterra-popup>
        <strong class="neoterra-popup-title">${escapeHtml(model.name)}</strong>
        ${meta ? `<div class="neoterra-popup-meta">${meta}</div>` : ''}
        ${model.statusLine ? `<div class="neoterra-popup-status">${escapeHtml(model.statusLine)}</div>` : ''}
        ${here}
        ${model.isHere ? '' : renderRoutePreviewMarkup(model.preview)}
        ${action}
    </div>`;
}
