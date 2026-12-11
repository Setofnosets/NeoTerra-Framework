# Data schema

This page describes the authored and generated data consumed by the Neo Terra
Framework. Published JSON Schemas live in `data/schemas/`; the runtime
validators are plain ESM and add stricter cross-file checks (resolved IDs,
season scope, map bindings).

## File map

| Path | Kind | Purpose |
| --- | --- | --- |
| `data/characters/index.json` | generated | Season-scoped character/form registry |
| `data/characters/profiles.json` | generated | Parsed card profiles keyed by registry id |
| `data/characters/overrides.json` | authored | ID fixes, aliases, multi-actor cards |
| `data/seasons/index.json` | generated | Season manifest used by the loader |
| `data/seasons/<id>.json` | authored | Season definition |
| `data/seasons/s5.aux.json` | authored | Non-playable auxiliary season metadata |
| `data/locations.json` | authored | Named-location lore and map bindings |
| `data/districts.json` | authored | Canonical lore districts |
| `data/factions.json` | authored | Faction registry |
| `data/form-groups.json` | authored | Mutually exclusive form groups |
| `data/form-rules.json` | authored | Legal transformations and reversals |
| `data/agendas.json` | authored | Off-screen faction/threat rates and rumor templates |
| `data/map/*.json` / `*.geojson` | generated | SVG geometry, graph, report |
| `data/map/overrides.json` | authored | Labels, names, factions, parent districts |
| `data/schemas/*.schema.json` | authored | Published schemas |

Run `npm run build:data` and `npm run build:map` after editing authored data.
Both `--check` modes fail if generated files are stale.

## Character registry entry

```json
{
  "id": "s1dark.carol.bleeding-heart",
  "file": "Chars/S1Dark/Carol-Bleeding Heart.json",
  "cardPath": "Chars/S1Dark/Carol-Bleeding Heart.json",
  "seasonId": "s1dark",
  "dataName": "Carol Fate",
  "displayName": "Carol",
  "aliases": ["Bleeding Heart"],
  "side": "villain",
  "threatLevel": "OMEGA",
  "formRole": "base",
  "altOf": null,
  "formKind": "base",
  "formGroup": "s1dark.carol",
  "tags": ["villain", "corruption"],
  "bundle": false,
  "actors": null,
  "npcEligible": true
}
```

- `id` is `"<seasonId>.<slug>"`, derived from the card filename stem. IDs are
  stable and season-scoped; the same name in another season is another entry.
- Only `data.*` in a character card is authoritative. The legacy duplicated
  top-level block is ignored.
- Filename parentheses decide `formKind`: `corrupted`, `cleansed`, `treated`,
  `infected`, `coldhearted`, `knighted`, `poisoned`, `alt-version`, or `base`.
- `bundle: true` marks a multi-actor card (e.g. `Atropos couple`,
  `The Sensational Sirens`). Bundles are never auto-added as one NPC;
  `actors` lists the separate people.
- `npcEligible` is false for bundles and is filtered again by the Cast Director
  for `controlledBy: 'player'` characters.

### Overrides

`data/characters/overrides.json` is keyed by the card path relative to `Chars/`:

```json
{
  "schemaVersion": 1,
  "entries": {
    "S3/Selina Cross-Umbra).json": {
      "id": "s3.selina.cross.umbra",
      "displayName": "Selina Cross-Umbra"
    }
  }
}
```

Supported fields: `id`, `displayName`, `aliases`, `side`, `threatLevel`,
`formKind`, `tags`, `bundle`, `actors`, `npcEligible`. Unknown keys are
ignored, so notes may be kept in the file.

## Character profiles

`data/characters/profiles.json` is generated from the labelled sections of each
card's `data.description` (`tools/build-data.mjs`). Never hand-edit it; run
`npm run build:data`. `--check` fails when the file is stale.

```json
{
  "schemaVersion": 1,
  "generatedBy": "tools/build-data.mjs",
  "source": "Chars",
  "counts": { "profiles": 78, "missingAppearance": 0 },
  "profiles": {
    "s1.vaiva.colorgarde": {
      "name": "Vaiva",
      "gender": "Female",
      "species": "Human",
      "appearance": "…",
      "attire": "…",
      "abilities": "…",
      "abilitySummary": [{ "lead": "Light manipulation", "detail": "Bends light to cloak and create illusions" }],
      "skills": ["Illusions out of light"],
      "traits": ["Genius intellect", "Invisibility"],
      "aliases": ["Colorgarde"],
      "personality": "…",
      "speech": "…",
      "likes": ["…"],
      "dislikes": ["…"],
      "goals": [],
      "background": "…",
      "sensitive": [{ "label": "Sexual Information", "text": "…" }],
      "extras": [{ "label": "History with Vaiva", "text": "…" }],
      "forms": { "Light Shade": "…" },
      "missing": ["goals"],
      "source": {
        "file": "Chars/S1/Vaiva-Colorgarde.json",
        "cardPath": "Chars/S1/Vaiva-Colorgarde.json",
        "dataName": "Vaiva"
      }
    }
  }
}
```

- Keys are the **final registry ids**, after `overrides.json` and form-group
  resolution. Every registry entry must have exactly one profile.
- `source.cardPath` is validated against the registry entry, so a renamed or
  dropped card becomes a build error instead of a silently empty profile.
- A card whose `data.description` is missing or not a string is a build error.
- `missing` lists the canonical fields the card did not provide (for example
  `appearance`). `missingAppearance` counts profiles where appearance is absent
  after variant labels such as `Civilian Appearance` are resolved.
- `likes`, `dislikes`, and `goals` are arrays: short, clearly separated items are
  split; prose bodies stay a single item.
- `abilities` keeps the raw `Abilities:` prose because the card block renders
  it. The derived fields beside it are what the codex tiles and the prompt use:
  - `abilitySummary`: `[{ lead, detail }]` (lead = capability name, ≤40 chars;
    detail = one-line gloss, ≤120 chars), at most 8 items. Deterministic
    sentence splitting over the abilities prose; quoted dialogue is dropped.
  - `skills`: short active capabilities (≤6 items, ≤60 chars each).
  - `traits`: passive qualities (≤8 items, ≤60 chars each), from explicit
    trait labels plus a deterministic passive-pattern pass. A card's
    `weakness` is never folded into traits.
  - `goals`: label-only. Populated exclusively from goal labels
    (`Goals/Motives`, `Goals/Motive`, `Goal/Motives`, `Motive`, `Ultimate Goal`,
    `Goals`, `Motivation`, `Motivations`, `Drive`, `Main drive`, `Ambition`,
    `Objective`), split with `splitListText`, capped at 5 items of ≤160 chars.
    There is no prose mining and no invention; most cards legitimately have
    none.
  - `aliases`: derived by one shared `parseAliases` implementation (registry
    and profile agree). Compound lists split on `.`, `;`, newlines, `/`, `,`
    and parenthetical role markers (`X (supervillain name)` → `X`); at most 6
    aliases, fragments >60 chars or containing `:` dropped. Cards without an
    alias label still yield `known as X` / `is X, a …` names.
  - `missing` reports `skills`/`traits` when neither a label nor derivation
    produced a value, and keeps reporting `goals` for cards without a goal
    label.
  `New Traits` / `Corrupted Traits` / `Former Traits` are form-scoped trait
  text, not `extras`.

Derivation counts for the current 78-card checkout (recorded 2026-11-19;
`docs/data-schema.md` step 3 before/after):

| Measure | Before | After |
| --- | --- | --- |
| Profiles with goals | 26 | 26 |
| Profiles with skills | 0 (field did not exist) | 57 |
| Profiles with traits | 0 (field did not exist) | 59 |
| Profiles with an ability summary | 0 (field did not exist) | 61 |
| Profiles with no goal label | 52 | 52 |

Before this change a profile had no `skills`, `traits`, or `abilitySummary`
fields at all; seeding guessed traits from `personality`/`speech` and left
`skills` empty.

Skills are still empty for 21 cards and traits for 19 (mostly cards whose
`Abilities:` block is missing or describe a normal human). The optional
enricher (plan step 7) exists for that gap but stays off by default.
- `corruptionMethod` is the `Corruption Method:` section (how this character
  converts the people they defeat). It is card prose; the playable rules for a
  method still live in `data/corruption/methods.json`.
- `relationships` holds named ties: `Relationship with X`, `History with X`,
  `Rivalry with X`, and `Dynamic with X` become `{ with, label, text }`.
- `counters` holds matchup sections whose label ends in `Countermeasures` or
  `Counters` (for example `Draconic Countermeasures`) as `{ label, text }`.
  `Weaknesses`, `Main Weaknesses/Counters`, and `Weaknesses/Counters` map to
  `weakness`.
- The card's closing `]` is stripped from the last section.
- `sensitive` keeps NSFW-labelled sections (`Sexual Information`,
  `Sexual Preference`, `Sexual Personality`, `Kink`) verbatim so the content
  gate, not the parser, decides visibility.
- `forms` maps a `Transformation into <form>` / `Transform into <form>` label to
  its body; the codex renders the entry matching the selected form.
- Bundle cards with `[Character N;` framing expose one profile per actor under
  `actors` (with the shared preamble fields merged in). The top-level fields
  describe the first actor; the framing lines never leak into a body.
- Unknown labels are kept in `extras`; `Setting/World`, aliases, side, threat
  level, `OOC reminder`, and `IMPORTANT` are ignored because they are already
  registry metadata or season-level text.

## Season definition

A season declares:

| Field | Meaning |
| --- | --- |
| `id` | Lowercase id; must match the filename and `Chars/<Folder>` |
| `title`, `era`, `anchorDate`, `premise`, `toneNotes` | Presentation and opening frame |
| `playerRole` | `hero`, `villain`, or `neutral` |
| `defaultPlayerCharacterId` | Optional canon player (S1Dark = Carol) |
| `playable`, `notPlayableReason` | The S5 auxiliary card uses `false` |
| `alt`, `altOf` | Alternate season marker (S1Dark) |
| `sandbox`, `allowAnyCharacter` | Sandbox has no threats or canon beats |
| `roster[]` | `{ characterId, formId, locationId }` |
| `factions[]` | `{ id, influence, status }` |
| `threats[]` | `{ id, rank, name, agenda, stages, progress, ... }` |
| `startLocationId` | Must resolve to a named location |
| `openingBeats[]` | Immediate scene hooks |
| `canonBeats[]` | Canon Beat Ledger entries (see `canon-beats.md`) |
| `finalDeadline` | `{ turns, date }`; one may be null |
| `failureState` | `villain-victory`, `neutral-bad-ending`, or `none` |
| `manualOnly`, `altFormsAllowed` | Roster/form policy |
| `postVictory` | Optional post-victory arcs and beats |
| `domain` | Optional villain-POV domain dashboard (see `sensorium.md`) |

A new season is added by dropping `Chars/<Season>/` and
`data/seasons/<id>.json`; `data/seasons/index.json` is generated. See
`adding-a-season.md`.

## WorldState

`WorldState` is a plain versioned JSON document. The top-level shape is:

```text
WorldState {
  schemaVersion, chatId, seasonId, mode,
  meta { turn, storyTurn, inGameDate, timeOfDay, sceneId, inCombat, startedAt },
  arc: 'season' | 'post-victory',
  ending { status, path?, epilogueText?, firedTurn? },
  playerRole: 'hero' | 'villain' | 'neutral',
  player { identity, characterId?, ...CharacterState, personaNotes },
  characters { [charId]: CharacterState },
  locations  { [locId]: LocationState },
  factions   { [factionId]: FactionState },
  threats: ThreatState[],
  beats { [beatId]: { status, resolvedTurn?, adaptedFrom?, adaptedTo?, reason? } },
  badEnds { [charId]: BadEndRecord },
  relationships: Relationship[],
  recentEvents: Event[],
  scene { locationId, present[], combat?, framing },
  flags, log
}
```

`CharacterState` carries identity, side, control, status, location, threat
level, stamina/willpower, agenda, appearance, abilities, corruption, and the
last updated turn. Player-controlled characters are mirrored in `player` and
remain in `characters` with `controlledBy: 'player'`. Characters created by the
character creator also carry optional `personality` and `speech` strings (capped
at 1000 and 700 characters, and rendered in the prompt as two lines of at most
180 characters each, label included).

Writes go through `applyWorldEvent(state, event)`. Agents emit events, never
state diffs, so merges are deterministic and replayable. Unknown events are
rejected. Beat status transitions are monotonic; ending triggers are
idempotent; bad-end records are keyed by character and `continuityKey`.

### Feature flags

All V1.1 feature state lives under `flags.*` so it exports and imports with the
world bundle and old chats keep validating:

| Flag | Owner | Shape |
| --- | --- | --- |
| `flags.clock` | world clock | `{ hold: { active, reason, sinceTurn, sinceDate } }` |
| `flags.worldTick` | off-screen tick | `{ lastDate, lastTurn, lastStoryTurn, totalDays, suppressedDays, pendingRumorIds, carry* }` |
| `flags.pacing` | scene director | `{ level, reasons, codes, score, suggestion, canCut, lastAnalyzedTurn, lastCutTurn, snoozedUntilTurn, suggestedSlots, sceneTurns, sceneStartedTurn, sceneLocationId, held }` |
| `flags.newsroom` | newspaper | `{ lastEditionDate, lastEditionTurn, editions[] }` |
| `flags.map.exploration` | fog of war | `{ regions, keyLocations, updatedAt }` |
| `flags.generatedCards` | character creator | `{ [charId]: { card, profile, portrait, model, generatedAt, approved, warnings } }` |
| `flags.manualCharacters` | cast/manual adds | `string[]` of character ids that are not in the season roster |

`meta.storyTurn` is the only structural addition: it tracks in-game elapsed
turns and is migrated from `meta.turn` for old worlds.

Storage:

- durable: `chatMetadata.neoterra.worldState`
- per-swipe snapshots: `message.extra.neoterra.snapshots[swipeId]`
- crash WAL: `localStorage['neoterra:wal:<chatId>']`

## Map data

Generated files use the canonical **2048 × 1536**, y-down coordinate space.

| File | Shape |
| --- | --- |
| `data/map/map.json` | canvas, source hashes, layers, expected/actual counts, bounds |
| `data/map/regions.geojson` | 36 district Polygon Features |
| `data/map/bridges.geojson` | 12 bridge Features with `connects`, `endpoints`, `length` |
| `data/map/key-locations.json` | 22 point markers with `regionId` and `locationId?` |
| `data/map/report.json` | duplicate labels, unassigned bridges/locations, warnings |
| `data/locations.json` | named lore registry with `mapRef`, `regionId`, `districtId`, `travel` |

The runtime never parses SVG. The map falls back to the base image plus
`locations.json` markers if generated data is missing. See
`map-authoring.md`.

## Content limits

```json
{
  "contentGate": "full",
  "contentLimits": {
    "player": "",
    "characters": {
      "s4.claire.atropos.recorrupted": "strict"
    }
  }
}
```

`full` is a no-op. Hard limits are combined with the global gate by taking the
strictest level, so turning the global gate off can never bypass a character or
player limit.

## Validation commands

```bash
node tools/build-data.mjs --check
node tools/build-map.mjs --check
node tools/map-coords.mjs --check
node --test tests/*.test.js
```
