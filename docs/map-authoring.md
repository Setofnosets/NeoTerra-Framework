# Map authoring

The SVGs are the **geometry source of truth**. The authored overrides supply
names, lore districts, factions, and statuses. The runtime never parses SVG; it
consumes the generated files in `data/map/`.

## Canvas and coordinate space

- Canonical canvas: **2048 × 1536**, y-down, origin top-left.
- The base PNG is **2017 × 1512** and is stretched to the canonical box. The
  mismatch is intentional; every data coordinate uses 2048 × 1536, never raw
  PNG pixels.
- Runtime conversion: `toLatLng({ x, y }) => L.latLng(-y, x)` with
  `L.CRS.Simple` and bounds `[[-1536, 0], [0, 2048]]`.
- Never store Leaflet lat/lng in `WorldState`.

## SVG layer contract

Four files at the repo root:

| File | Contents |
| --- | --- |
| `NeoTerra.svg` | Combined reference (image + all three layers) |
| `NeoTerra_Districts.svg` | Transparent district overlay |
| `NeoTerra_Bridges.svg` | Transparent bridge overlay |
| `NeoTerra_Locs.svg` | Transparent key-location overlay |

Rules:

- Layer membership comes from the **ancestor group label** (`Districts`,
  `Bridges`, `KeyLocations`). Do **not** trust `sodipodi:docname` or
  `inkscape:export-filename`; they are cross-wired in the current exports.
- Every feature needs a non-empty, unique `inkscape:label`.
- Labels are generic placeholders (`Center`, `ResidentialDistrictA`,
  `BridgeA`, `BigOfficeA`). They are stable keys for overrides; do not rename
  them casually.
- Districts are `<ellipse>` or `<path>` polygons; bridges are `<rect>` or thin
  `<path>` slivers; key locations are 5-point `<path>` stars with
  `sodipodi:cx` / `sodipodi:cy`.
- No `<text>` labels are required. Text labels are rendered by Leaflet.
- Expected counts: **36 districts, 12 bridges, 22 key locations**. Counts are
  configurable in `map.json` but `--check` fails on drift from the baseline.
- A missing layer, duplicate/empty label, or zero-area geometry is a hard
  error.

## Build pipeline

```bash
npm run build:map            # writes data/map/* and updates data/locations.json
node tools/build-map.mjs --check   # validates and verifies generated files are current
node tools/build-map.mjs --report  # regenerates, then prints the extraction report
```

The tool:

1. Parses each feature under the three layer groups by `inkscape:label`.
2. Approximates ellipses/rects as polygons and flattens paths.
3. Computes `bbox`, `centroid`, `area`, and `sourceColor`.
4. Infers a coarse `kind` from the label prefix.
5. Derives bridge endpoints and `connects: [regionId, regionId]`.
6. Assigns each key location to a region by point-in-polygon (with a report
   warning if none).
7. Merges `data/map/overrides.json`.
8. Fills derived `regionId`s in `data/locations.json` and preserves every
   existing location id.
9. Writes `data/map/map.json`, `regions.geojson`, `bridges.geojson`,
   `key-locations.json`, and `report.json`.

`--check` fails if any committed generated file is stale, so a geometry change
cannot be merged without regenerating the JSON.

## Overrides

Edit `data/map/overrides.json`, never the SVGs. Keys are the current
`inkscape:label`s.

```json
{
  "schemaVersion": 1,
  "canvas": { "width": 2048, "height": 1536 },
  "regions": {
    "BigOfficeA": {
      "name": "PetraByte Tower",
      "districtId": "downtown",
      "factionId": "petrabyte",
      "status": "patrolled"
    }
  },
  "bridges": {
    "BridgeC": { "name": "West Approach", "status": "open" }
  },
  "keyLocations": {
    "HomeA": { "name": "Unnamed Residence", "locationId": null }
  },
  "namedLocations": {}
}
```

- `districtId` must exist in `data/districts.json`.
- `factionId` must exist in `data/factions.json`.
- A key-location override's `districtId` takes precedence over the
  polygon-derived region for that marker (useful for virtual districts such as
  `civic-center`).
- `underground` is a virtual lore district with no polygon.

### Named location bindings

`data/locations.json` is the canonical named-location registry. Each entry has:

- `x`, `y` in 2048 × 1536;
- `mapRef` (`{ layer: "keyLocation"|"region", id }`) or `virtual: true`;
- `regionId` (derived district polygon) and `districtId` (lore district);
- `travel` modes (`walk`, `bridge`, `flight`, `secret`);
- symmetric `connections`.

A location with no plausible marker becomes `virtual: true` with manual
coordinates and a warning; it is never dropped. A new or unlabeled site can be
placed manually, or with the dev-only `tools/map-coords.mjs` spike.

## Adding a district, bridge, or key location

1. Draw it in Inkscape on the 2048 × 1536 canvas, inside the correct layer
   group.
2. Give it a unique `inkscape:label`.
3. Export/save the three overlay SVGs and the combined reference.
4. Add an override for the label.
5. Run `npm run build:map`.
6. Read `data/map/report.json` for duplicate labels, unassigned bridges, key
   locations with no region, or area outliers.
7. Run `node tools/build-map.mjs --check` and the map tests.

## Travel handoff and closing the map

Travel uses the bridge graph and keeps the current chat. On a successful move
the shell posts a travel arrival frame into the chat (see
[scene-output.md](scene-output.md)), refreshes the map, and then:

- if `map.closeOnTravel` is **on** (the default), closes the Neo Terra shell
  right after the frame is posted so the chat is visible; the choices request
  continues in the background. The setting lives in the Settings → Map section
  (`data-neoterra-path="map.closeOnTravel"`).
- if it is off, leaves the shell open on the map tab.

Every accepted arrival also announces itself from the travel flow (never the
turn diff): a destination toast with the time slot, district, and encounter
line. While the map stays open the toast carries a **Return to chat** action.
`map.arrivalFeedback` (default `true`) is the single switch for these cues;
turning it off restores the earlier behavior without a revert.

A rejected travel (blocked route, combat active, no route) keeps the map open
and posts nothing. Merely refreshing the map, switching tabs, or re-rendering
the panel never closes the shell.

## No world and returning to chat

- With no `WorldState` in the chat, the Map tab shows a single **Start a season**
  CTA that switches to the Story tab; it never renders an empty map with
  disabled travel.
- The map toolbar carries a **Return to chat** button in both travel modes, so
  keep-open never traps the player in the map.
- The sidebar shows a structured arrival card (`data-neoterra-arrival-summary`):
  destination, district, time slot, travel turns, the encounter line, and a
  **Full arrival text** disclosure that keeps the prose reachable
  (`details[data-neoterra-map-intro]`). The card is derived from `WorldState`
  and the persisted `chatMetadata.neoterra.ui.map.lastArrivalIntro`, so it
  renders after close → reopen and after a tab switch.
- Dismissing the card writes `chatMetadata.neoterra.ui.map.arrivalDismissedKey`;
  it stays hidden only for that arrival, and the next travel has a new key.
  With no travel history there is no card. `map.arrivalFeedback:false` hides it
  (and the toast/Return cue) without a revert.
- The top **active** main threat's stage and progress render as a compact badge
  above the overlay. A defeated/contained threat is not shown as current.
- `map.closeOnTravel` defaults to `true`. Spike B's follow-up re-run is recorded
  in `docs/travel-feedback-research.md`; the decision (2026-11-19) is to keep
  the default and ship the cues for keep-open users.
- **Deferred:** a dedicated district-control overlay toggle with a faction
  legend is not part of Milestone 1. The Map keeps the existing faction layer
  and per-district editor until the HUD/window pass revisits the overlay.

### Player map vs developer map

- **Names.** Every label, tooltip, popup and sidebar heading shows a display
  name: an authored name, else the humanized authoring id (`ResidentialDistrictD`
  becomes "Residential District D"; see `humanizeMapId`). Faction and district
  rows use the faction/district names, never their ids.
- **Label tiers.** At the default fit the map shows one label per *district*
  (`viewModel.districts`, anchored on the district's largest land region).
  Region names appear from zoom 0.25, location names from zoom -0.5
  (`labelTiersForZoom`). Hover tooltips still name everything.
- **You are here.** A pulsing ring (`neoterra-map-here`) follows
  `scene.locationId` on every `MAP_UPDATED`.
- **Popup.** Clicking a named location opens a popup with its name, district,
  faction, status, the route the travel flow would take (time in turns, bridges,
  risk from the destination/bridge status), and a Travel button that runs the
  same path as the sidebar. The route is also drawn on the map. Nothing in
  `src/ui/map-popup.js` changes a travel rule; it only reads
  `buildTravelGraph`/`findTravelPath`.
- **Developer mode.** `map.developerMode` (default `false`, Settings > Map) gates
  the override editor, Export/Import, Reset fog, "Add virtual node", the feature
  type row and the feature counts. `map.editorEnabled` still switches the editor
  off inside developer mode.

The toolbar **×** (`data-neoterra-map-close`) sends `CLOSE` to the map state
machine and invokes the host's `onClose` callback, which closes the shell.
Before this, the X only reached the panel's internal `closed` state and hid
nothing.

The panel's stored geometry is versioned: a value exactly equal to the old
`1080×700` default is treated as unset and replaced with the taller default;
custom sizes survive and are re-clamped to the map host. Drag and resize use
the host box, not the browser window, so the panel cannot be dragged outside
the shell.

## Player marker and travel frames

The map is a view over the same `WorldState`; it never invents presence. Because
presence is NPC-only, `buildMapViewModel` carries `playerLocationId` (from
`state.player.locationId ?? state.scene.locationId`) and the panel renders
`data-neoterra-map-player-here` ("You are here") on that location instead of
listing the played character in the `Present:` avatar strip. The submenu keeps
the NPC list and adds `isPlayerHere`.

A successful travel still posts the deterministic arrival frame (one message,
dedupe key `travel:<chatId>:<from>:<to>:<turn>`) and then may post:

- one `encounter` notice/ambush frame when a hostile notices the player
  (`travel.noticeFirst`, `travel.ambush`), and
- one generated `scene` frame keyed `scene-desc:<chatId>:<travelKey>` when
  `agents.sceneDescriber.enabled` is on.

Neither extra frame changes the travel dedupe key, delays the map close, or
writes state beyond `flags.travelDescriptions` (last 10 entries). See
[docs/scene-output.md](docs/scene-output.md#encounter-notice-and-scene-description-frames).

## Per-chat overrides

Global edits belong in `data/map/overrides.json`. A destroyed bridge, captured
district, or virtual node for one timeline belongs in `WorldState.locations`.
Per-chat state never leaks to other chats, and **Reset this chat's world** only
clears that timeline.

## Fallback

If generated map data is missing or invalid, the map falls back to the base
`NeoTerra.png` image plus `locations.json` markers. The UI still opens, but
districts and bridges lose interactivity.

## DeepSeek coordinate spike

`tools/map-coords.mjs` is a **dev-only fallback** for unlabeled or newly drawn
sites. It asks a vision model for pixel coordinates and writes
`data/locations.draft.json`; it never writes `data/locations.json`. Every
proposal must be human-verified. It requires `DEEPSEEK_API_KEY` for `--draft`.
`--check` validates `locations.json` and, when present, the draft.

## Leaflet

Leaflet is vendored under `vendor/leaflet/` (JS, CSS, images, `LICENSE`,
`VERSION`), pinned to the version proven in `silly-teyvat-dist`. No CDN, npm,
or another extension's global. The vendored files are never edited.
