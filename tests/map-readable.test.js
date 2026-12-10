import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    applyMapFog,
    buildMapSubmenu,
    buildMapViewModel,
    buildTravelGraph,
    factionDisplayName,
    humanizeMapId,
    readableMapName,
} from '../src/data/map.js';
import { DEFAULT_SETTINGS } from '../src/core/defaults.js';
import { migrateSettings } from '../src/core/migrations.js';
import { createCityMap, labelTiersForZoom, playerMarkerPoint } from '../src/ui/leaflet-adapter.js';
import {
    buildLocationPopupModel,
    buildPanelTravelGraph,
    buildTravelPreview,
    formatTurns,
    renderLocationPopupMarkup,
    renderRoutePreviewMarkup,
} from '../src/ui/map-popup.js';
import { isDeveloperMode, isEditorVisible, renderSubmenuMarkup } from '../src/ui/map-panel.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

const SOURCES = {
    locations: readJson('data/locations.json'),
    generated: {
        regions: readJson('data/map/regions.geojson'),
        bridges: readJson('data/map/bridges.geojson'),
    },
    overrides: readJson('data/map/overrides.json'),
};
const districts = readJson('data/districts.json');
const keyLocations = readJson('data/map/key-locations.json');

const FACTIONS = {
    'crisis-coalition': { id: 'crisis-coalition', name: 'Crisis Coalition' },
    'renya-clan': { id: 'renya-clan', name: 'Renya Clan' },
};

function viewModelFor(state = null) {
    return buildMapViewModel({
        regions: SOURCES.generated.regions,
        bridges: SOURCES.generated.bridges,
        keyLocations,
        overrides: SOURCES.overrides,
        districts,
        locations: SOURCES.locations,
        state,
    });
}

function stateAt(locationId, extra = {}) {
    return {
        scene: { locationId, present: [] },
        player: { identity: 'custom' },
        factions: FACTIONS,
        locations: {},
        ...extra,
    };
}

/** An authoring id: camel case with no spaces ("ResidentialDistrictD"). */
const looksLikeAuthoringId = (text) => /^[A-Za-z0-9]+$/.test(text) && /[a-z][A-Z]/.test(text);

/* ------------------------------------------------------------------ *
 * Readable names
 * ------------------------------------------------------------------ */

test('humanizeMapId splits camel case, kebab case and ids', () => {
    assert.equal(humanizeMapId('ResidentialDistrictD'), 'Residential District D');
    assert.equal(humanizeMapId('DockC'), 'Dock C');
    assert.equal(humanizeMapId('IslandA'), 'Island A');
    assert.equal(humanizeMapId('UpperMiddleResidentialA'), 'Upper Middle Residential A');
    assert.equal(humanizeMapId('region:high-class-residential-a'), 'High Class Residential A');
    assert.equal(humanizeMapId('renya-clan'), 'Renya Clan');
    assert.equal(humanizeMapId(null), '');
});

test('readableMapName keeps authored names and humanizes echoed ids', () => {
    assert.equal(readableMapName('Lake Park', 'LakePark', 'region:lake-park'), 'Lake Park');
    assert.equal(readableMapName('SlumA', 'SlumA', 'region:slum-a'), 'Slum A');
    assert.equal(readableMapName(undefined, 'MajorDockB'), 'Major Dock B');
    assert.equal(readableMapName('', 'region:center'), 'Center');
});

test('factionDisplayName prefers the world name and never prints a raw id', () => {
    assert.equal(factionDisplayName('renya-clan', FACTIONS), 'Renya Clan');
    assert.equal(factionDisplayName('renya-clan', {}), 'Renya Clan');
    assert.equal(factionDisplayName('renya-clan', null), 'Renya Clan');
    assert.equal(factionDisplayName(null, FACTIONS), null);
});

test('no region, bridge, key location or location name is an authoring id', () => {
    const vm = viewModelFor(stateAt('central-plaza'));
    for (const feature of [...vm.regions, ...vm.bridges, ...vm.keyLocations, ...vm.namedLocations, ...vm.districts]) {
        assert.equal(looksLikeAuthoringId(feature.name), false, `${feature.id}: ${feature.name}`);
        assert.ok(feature.name.length > 0, feature.id);
    }
    const byId = (id) => vm.regions.find((region) => region.id === id);
    assert.equal(byId('region:residential-district-d').name, 'Residential District D');
    assert.equal(byId('region:dock-c').name, 'Dock C');
    assert.equal(byId('region:island-a').name, 'Island A');
    // An authored name still wins.
    assert.equal(byId('region:airport').name, 'Neo Terra International Airport');
});

test('districts come from district data, anchored on land', () => {
    const vm = viewModelFor();
    assert.deepEqual(vm.districts.map((district) => district.name).sort(), [
        'Coast', 'Downtown', 'Fashion Row', 'Harbor', 'Industrial Belt', 'Maple Heights', 'Old Hills', 'Outskirts',
    ]);
    // Every region belongs to a listed district, and the label anchors are distinct points.
    const anchors = new Set(vm.districts.map((district) => `${district.centroid.x},${district.centroid.y}`));
    assert.equal(anchors.size, vm.districts.length);
    const coast = vm.districts.find((district) => district.id === 'coast');
    const bay = vm.regions.find((region) => region.id === 'region:bay');
    assert.notDeepEqual(coast.centroid, bay.centroid, 'the Coast label is not on the water');
    assert.equal(vm.counts.districts, 8);
});

test('fog hides district names that have no discovered region', () => {
    const vm = viewModelFor();
    const exploration = { schemaVersion: 1, regions: { 'region:center': { state: 'discovered', at: 1 } } };
    const fogged = applyMapFog(vm, exploration, { mode: 'rumors', revealNeighbors: false, showRumoredLabels: false });
    const downtown = fogged.districts.find((district) => district.id === 'downtown');
    const outskirts = fogged.districts.find((district) => district.id === 'outskirts');
    assert.equal(downtown.name, 'Downtown');
    assert.equal(downtown.labelHidden, false);
    assert.equal(outskirts.name, 'Uncharted');
    assert.equal(outskirts.labelHidden, true);
});

test('the submenu prints readable faction, district and type, never raw ids', () => {
    const state = stateAt('central-plaza', {
        locations: { 'renya-shrine': { id: 'renya-shrine', factionId: 'renya-clan', status: 'patrolled', present: [] } },
    });
    const vm = viewModelFor(state);
    const menu = buildMapSubmenu({ kind: 'namedLocation', id: 'renya-shrine' }, vm, { state });
    assert.equal(menu.factionName, 'Renya Clan');
    assert.equal(menu.typeName, 'Named location');
    assert.equal(menu.typeLabel, 'namedLocation');
    const player = renderSubmenuMarkup(menu);
    assert.match(player, /Faction<\/dt><dd>Renya Clan/);
    assert.doesNotMatch(player, /renya-clan/);
    assert.doesNotMatch(player, /namedLocation/);
    assert.doesNotMatch(player, /<dt>Type<\/dt>/, 'the type row is developer detail');
    const developer = renderSubmenuMarkup(menu, { developer: true });
    assert.match(developer, /<dt>Type<\/dt><dd>named location<\/dd>/);
});

test('travel summaries name bridges, not their authoring labels', () => {
    const graph = buildTravelGraph({
        locations: SOURCES.locations,
        bridges: SOURCES.generated.bridges,
        regions: SOURCES.generated.regions,
        overrides: SOURCES.overrides,
        state: {},
    });
    for (const bridge of graph.bridgeById.values()) {
        assert.equal(looksLikeAuthoringId(bridge.name), false, bridge.name);
    }
});

/* ------------------------------------------------------------------ *
 * Label tiers and the "you are here" marker
 * ------------------------------------------------------------------ */

test('label tiers: districts at the default fit, regions and places when zoomed in', () => {
    assert.deepEqual(labelTiersForZoom(-2), { districts: true, regions: false, locations: false });
    assert.deepEqual(labelTiersForZoom(-1.5), { districts: true, regions: false, locations: false });
    assert.deepEqual(labelTiersForZoom(-0.25), { districts: true, regions: false, locations: true });
    assert.deepEqual(labelTiersForZoom(0.5), { districts: false, regions: true, locations: true });
    assert.deepEqual(labelTiersForZoom(undefined), { districts: true, regions: false, locations: true });
});

test('playerMarkerPoint follows scene.locationId and is null when unknown', () => {
    const plaza = SOURCES.locations.locations.find((location) => location.id === 'central-plaza');
    assert.deepEqual(playerMarkerPoint(viewModelFor(stateAt('central-plaza'))), { x: plaza.x, y: plaza.y });
    const tower = SOURCES.locations.locations.find((location) => location.id === 'petrabyte-tower');
    assert.deepEqual(playerMarkerPoint(viewModelFor(stateAt('petrabyte-tower'))), { x: tower.x, y: tower.y });
    assert.equal(playerMarkerPoint(viewModelFor(stateAt('nowhere'))), null);
    assert.equal(playerMarkerPoint(viewModelFor(null)), null);
});

/** A just-enough Leaflet double for the adapter's marker/route/label calls. */
function miniLeaflet() {
    const log = { markers: [], polylines: [], removed: [] };
    class Layer {
        constructor(options = {}) { this.options = options; this.handlers = {}; }
        on(event, handler) { this.handlers[event] = handler; return this; }
        addTo(parent) { (parent.layers ?? log.markers).push(this); this.parent = parent; return this; }
        bindTooltip() { return this; }
        unbindTooltip() { return this; }
        bindPopup(content, options) { this.popupContent = content; this.popupOptions = options; return this; }
        unbindPopup() { this.popupContent = null; return this; }
        setStyle(style) { Object.assign(this.options, style); }
        setIcon() { return this; }
        setLatLng(latlng) { this.latlng = latlng; return this; }
        getElement() { return { style: {} }; }
    }
    class Marker extends Layer {}
    class Polyline extends Layer {}
    class Group extends Layer {
        constructor() { super(); this.layers = []; }
        addTo(parent) { parent.layers.push(this); return this; }
    }
    const classes = new Set();
    const map = {
        layers: [],
        zoom: -1.5,
        handlers: {},
        fitBounds() { return this; },
        setView() { return this; },
        on(event, handler) { this.handlers[event] = handler; return this; },
        hasLayer: (layer) => map.layers.includes(layer),
        removeLayer(layer) { log.removed.push(layer); map.layers = map.layers.filter((entry) => entry !== layer); },
        getZoom: () => map.zoom,
        getContainer: () => ({ classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } }),
        closePopup() { log.closed = true; },
        remove() {},
    };
    const L = {
        version: 'mini',
        CRS: { Simple: {} },
        latLng: (lat, lng) => ({ lat, lng }),
        latLngBounds: (a, b) => ({ pad: () => ({ a, b }), a, b }),
        map: () => map,
        imageOverlay: () => new Layer(),
        layerGroup: () => new Group(),
        polygon: (points, options) => Object.assign(new Layer(options), { points }),
        polyline: (points, options) => { const line = Object.assign(new Polyline(options), { points }); log.polylines.push(line); return line; },
        circleMarker: (point, options) => Object.assign(new Layer(options), { point }),
        marker: (point, options) => Object.assign(new Marker(options), { latlng: point }),
        divIcon: (options) => ({ options }),
        Polygon: class {},
        Polyline,
        CircleMarker: class {},
        Marker,
    };
    // Markers/routes added straight to the map land in `map.layers`.
    Layer.prototype.addTo = function addTo(parent) {
        (parent.layers ?? log.markers).push(this);
        return this;
    };
    return { L, map, log, classes };
}

test('the adapter draws a "You are here" marker, moves it, and removes it', () => {
    const { L, map } = miniLeaflet();
    const vm = viewModelFor(stateAt('central-plaza'));
    const cityMap = createCityMap({ L, container: {}, viewModel: vm });
    const here = () => map.layers.filter((layer) => layer.options?.icon?.options?.className === 'neoterra-map-here');
    assert.equal(here().length, 1);
    assert.equal(here()[0].options.interactive, false, 'it must not swallow clicks on the place under it');
    assert.match(here()[0].options.icon.options.html, /You are here/);
    const plaza = SOURCES.locations.locations.find((location) => location.id === 'central-plaza');
    assert.equal(here()[0].latlng.lat, -plaza.y);
    assert.equal(here()[0].latlng.lng, plaza.x);

    cityMap.setPlayerLocation({ x: 100, y: 200 });
    assert.equal(here().length, 1, 'moving reuses the one marker');
    assert.deepEqual([here()[0].latlng.lat, here()[0].latlng.lng], [-200, 100]);

    cityMap.setPlayerLocation(null);
    assert.equal(here().length, 0);
});

test('the adapter labels districts and applies the zoom tier classes', () => {
    const { L, map, classes } = miniLeaflet();
    const vm = viewModelFor(stateAt('central-plaza'));
    const cityMap = createCityMap({ L, container: {}, viewModel: vm });
    const districtLabels = [...cityMap.labelsById.keys()].filter((key) => key.startsWith('district:'));
    assert.equal(districtLabels.length, 8);
    assert.match(cityMap.labelsById.get('district:downtown').options.icon.options.html, />Downtown</);
    assert.deepEqual([...classes].sort(), ['neoterra-show-districts']);
    map.zoom = 1;
    map.handlers.zoomend();
    assert.deepEqual([...classes].sort(), ['neoterra-show-locations', 'neoterra-show-regions']);
});

test('the adapter draws and clears the previewed route', () => {
    const { L, map, log } = miniLeaflet();
    const cityMap = createCityMap({ L, container: {}, viewModel: viewModelFor(stateAt('central-plaza')) });
    const routes = () => log.polylines.filter((line) => line.options.className === 'neoterra-map-route');
    cityMap.showRoute([{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }]);
    assert.equal(routes().length, 1);
    assert.equal(routes()[0].points.length, 3);
    assert.ok(map.layers.includes(routes()[0]));
    cityMap.showRoute([]);
    assert.equal(map.layers.includes(routes()[0]), false);
    cityMap.showRoute([{ x: 1, y: 2 }]);
    assert.equal(routes().length, 1, 'one point is not a route');
});

test('location markers build their popup from live state and wire Travel', () => {
    const { L, map } = miniLeaflet();
    const vm = viewModelFor(stateAt('central-plaza'));
    const asked = [];
    const cityMap = createCityMap({
        L,
        container: {},
        viewModel: vm,
        getPopupHtml: (selection) => `<p>${selection.kind}:${selection.id}</p>`,
        onTravelRequest: (id) => asked.push(id),
    });
    const marker = cityMap.layersById.get('central-plaza');
    assert.equal(typeof marker.popupContent, 'function', 'the body is a function, rebuilt on each open');
    assert.equal(marker.popupContent(), '<p>namedLocation:central-plaza</p>');
    // A key location that is a named place gets one too; a plain one does not.
    const named = vm.keyLocations.find((key) => key.named);
    const plain = vm.keyLocations.find((key) => !key.named);
    assert.equal(typeof cityMap.layersById.get(named.id).popupContent, 'function');
    assert.equal(cityMap.layersById.get(plain.id).popupContent, undefined);

    // Clicking Travel inside the popup asks the panel and closes the popup.
    const button = {
        disabled: false,
        listeners: {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        getAttribute: () => 'petrabyte-tower',
    };
    map.handlers.popupopen({ popup: { getElement: () => ({ querySelector: () => button }) } });
    button.listeners.click({});
    assert.deepEqual(asked, ['petrabyte-tower']);
});

/* ------------------------------------------------------------------ *
 * Route preview and popup
 * ------------------------------------------------------------------ */

function previewFrom(from, to, { state = {}, submenuState = null } = {}) {
    const world = stateAt(from, state);
    const vm = viewModelFor(world);
    const submenu = buildMapSubmenu({ kind: 'namedLocation', id: to }, vm, { state: submenuState ?? world });
    const graph = buildPanelTravelGraph(SOURCES, world);
    return { world, vm, submenu, preview: buildTravelPreview({ graph, state: world, destinationId: to, submenu }) };
}

test('preview: a route shows the time cost, the bridges and the path', () => {
    const { preview } = previewFrom('central-plaza', 'matic-estate');
    assert.equal(preview.state, 'route');
    assert.ok(preview.turns >= 1);
    assert.equal(preview.turnsLabel, formatTurns(preview.turns));
    assert.deepEqual(preview.via, ['Center Bridge A']);
    assert.equal(preview.path[0].id, 'central-plaza');
    assert.equal(preview.path.at(-1).id, 'matic-estate');
    assert.ok(preview.path.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y)));
    const markup = renderRoutePreviewMarkup(preview);
    assert.match(markup, /Center Bridge A/);
    assert.match(markup, new RegExp(preview.turnsLabel));
});

test('preview: the current location is "here"', () => {
    const { preview, submenu } = previewFrom('central-plaza', 'central-plaza');
    assert.equal(preview.state, 'here');
    const popup = renderLocationPopupMarkup(buildLocationPopupModel({ submenu, preview }));
    assert.match(popup, /You are here/);
    assert.doesNotMatch(popup, /data-neoterra-popup-travel/, 'no Travel button on the place you stand in');
});

test('preview: the same path and cost the travel flow computes', () => {
    const { preview, world } = previewFrom('central-plaza', 'corvus-corp');
    assert.equal(preview.state, 'route');
    const graph = buildPanelTravelGraph(SOURCES, world);
    // 4 turns via the Old Hills Viaduct, as asserted in the travel tests' graph.
    assert.equal(preview.turns, 4);
    assert.deepEqual(preview.via, ['Old Hills Viaduct']);
    assert.ok(graph.getNode('corvus-corp'));
});

test('preview: a blocked bridge disables Travel with the flow\'s own reason', () => {
    // Block every bridge so no ground route exists to the far side.
    const blocked = {
        ...stateAt('central-plaza'),
        flags: {
            map: {
                bridges: Object.fromEntries(
                    SOURCES.generated.bridges.features.map((bridge) => [bridge.label, { status: 'blocked' }]),
                ),
            },
        },
    };
    const vm = viewModelFor(blocked);
    const submenu = buildMapSubmenu({ kind: 'namedLocation', id: 'matic-estate' }, vm, { state: blocked });
    const graph = buildPanelTravelGraph(SOURCES, blocked);
    const preview = buildTravelPreview({ graph, state: blocked, destinationId: 'matic-estate', submenu });
    assert.equal(preview.state, 'blocked');
    assert.match(preview.reason, /blocked/i);
    const popup = renderLocationPopupMarkup(buildLocationPopupModel({ submenu, preview }));
    assert.match(popup, /data-neoterra-popup-travel="matic-estate"\s+disabled/);
    assert.match(popup, /neoterra-popup-hint/);
});

test('preview: combat disables Travel with its reason', () => {
    const { preview, submenu } = previewFrom('central-plaza', 'matic-estate', {
        state: { scene: { locationId: 'central-plaza', combat: { round: 1 } } },
    });
    assert.equal(preview.state, 'blocked');
    assert.equal(preview.reason, 'Travel is disabled during combat');
    const model = buildLocationPopupModel({ submenu, preview });
    assert.equal(model.travel.enabled, false);
    assert.equal(model.travel.reason, 'Travel is disabled during combat');
});

test('preview: risk comes only from the destination and bridge statuses', () => {
    const calm = previewFrom('central-plaza', 'matic-estate').preview;
    assert.equal(calm.risk, null);
    const hostile = previewFrom('central-plaza', 'matic-estate', {
        state: { locations: { 'matic-estate': { id: 'matic-estate', status: 'hostile', present: [] } } },
    }).preview;
    assert.equal(hostile.risk?.level, 'high');
    assert.match(hostile.risk.reasons.join(' '), /Hostile/);
    const world = stateAt('central-plaza', {
        flags: { map: { bridges: { BridgeA: { status: 'contested' } } } },
    });
    const graph = buildPanelTravelGraph(SOURCES, world);
    const vm = viewModelFor(world);
    const submenu = buildMapSubmenu({ kind: 'namedLocation', id: 'matic-estate' }, vm, { state: world });
    const preview = buildTravelPreview({ graph, state: world, destinationId: 'matic-estate', submenu });
    assert.equal(preview.state, 'route');
    assert.equal(preview.risk?.level, 'elevated');
    assert.match(renderRoutePreviewMarkup(preview), /Risk: elevated/);
});

test('the popup shows name, district, faction, status and an enabled Travel button', () => {
    const { preview, submenu } = previewFrom('central-plaza', 'matic-estate', {
        state: { locations: { 'matic-estate': { id: 'matic-estate', status: 'patrolled', factionId: 'renya-clan', present: [] } } },
    });
    const popup = renderLocationPopupMarkup(buildLocationPopupModel({ submenu, preview }));
    assert.match(popup, /Matic Estate/);
    assert.match(popup, /Faction: Renya Clan/);
    assert.match(popup, /Status: Patrolled/);
    assert.match(popup, /data-neoterra-popup-travel="matic-estate"/);
    assert.doesNotMatch(popup, /data-neoterra-popup-travel="matic-estate"\s+disabled/);
    assert.doesNotMatch(popup, /renya-clan|namedLocation/);
});

/* ------------------------------------------------------------------ *
 * Developer mode
 * ------------------------------------------------------------------ */

test('developer mode defaults off and migrates', () => {
    assert.equal(DEFAULT_SETTINGS.map.developerMode, false);
    assert.equal(migrateSettings({ schemaVersion: 1, map: {} }).map.developerMode, false);
    assert.equal(migrateSettings({ schemaVersion: 1, map: { developerMode: true } }).map.developerMode, true);
    assert.equal(migrateSettings({ schemaVersion: 1, map: { developerMode: 'yes' } }).map.developerMode, false);
    assert.equal(isDeveloperMode({ developerMode: true }), true);
    assert.equal(isDeveloperMode({ editorEnabled: true }), false);
    assert.equal(isDeveloperMode(undefined), false);
    // The editor needs developer mode AND the editor setting (default on).
    assert.equal(isEditorVisible({ editorEnabled: true }), false);
    assert.equal(isEditorVisible({ developerMode: true }), true);
    assert.equal(isEditorVisible({ developerMode: true, editorEnabled: false }), false);
});

test('the player sidebar markup carries no authoring controls', () => {
    const { preview, submenu } = previewFrom('central-plaza', 'matic-estate');
    const html = renderSubmenuMarkup(submenu, { preview });
    for (const authoring of [
        'data-neoterra-editor', 'data-neoterra-node-add', 'data-neoterra-exploration',
        'Every chat', 'Export overrides', 'Reset fog', 'Add a virtual node',
    ]) {
        assert.equal(html.includes(authoring), false, authoring);
    }
    assert.match(html, /data-neoterra-map-travel/);
    assert.match(html, /neoterra-route/);
});
