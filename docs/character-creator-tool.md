# Standalone character creator

`tools/character-creator.html` is a single-file web page for writing Neo Terra
character cards outside SillyTavern. Open it from disk in any modern browser;
it needs no server and no install. (The in-game creator under Codex →
Characters → Create character is a different tool: it drafts a non-canon card
inside a running chat.)

## The model: base, season versions, forms

A character project has three kinds of layers:

| Layer | Holds | Example |
| --- | --- | --- |
| **Base character** | The stable core used in every season | Name, gender, species, appearance, origin background |
| **Season version** | Only what changes in that season | S4 personality, `New Abilities`, Threat Level, `Current Events` scenario, a dated event such as `Going Public` |
| **Form** | Only what a transformation changes, on top of its season | A `corrupted` or `coldhearted` version with its own name |

Empty fields inherit and show the inherited text greyed out. Named lists
(relationships, counters, events, other sections) merge by name; an entry with
an empty text in a later layer removes the inherited one. When a season sets
**New Abilities**, the card lists the inherited powers as `Original Abilities`
and the new ones as `New Abilities`, the way the Season 4 cards do.

## Sections

The description is written in house order inside a `[{{char}} is …]` block:
`Setting/World`, `Gender`, `Species`, `Identity Status`, `Aliases`,
`Occupation`, `Side`, `Faction`, `Threat Level`, `Appearance`, `Attire`,
`Civilian Attire`, `Abilities`, `Gear`, `Fighting Style`, matchup sections,
`Background`, timeline events, `Goals/Motives`, `Relationship with …`,
`Personality`, `Speech/Mannerisms`, `Sexual Preference`, `Corruption Method`,
`Weaknesses/Counters`, `Likes`, `Dislikes`, then any other sections.

`Corruption Method`, `Relationship with X`, matchup sections and
`Weaknesses/Counters` are read by the profile parser into `corruptionMethod`,
`relationships`, `counters` and `weakness` (see `data-schema.md`) and shown in
the Codex.

## Lorebook

Each season version can include the season's shared lorebook entries: the
entries that at least half of that season's repo cards carry (for S4: Neo
Terra, PetraByte, Metahuman, Superheroes, Coalition, Multiverse, Threat Level).
Any layer can add its own entries.

## Checks

The preview lists advisory checks: missing core sections, a Threat Level off
the D–OMEGA scale, an unknown faction, a relationship target that matches no
known character, years later than the season's era (future knowledge), card
sections leaking into the first message, and example messages that use the
character's name instead of `{{char}}:`.

## Export

- **Download JSON**: a `chara_card_v3` card named for the repo, e.g.
  `Chars/S4/Bai Laohu-Ivory Empress.json` or
  `Chars/S4/Frost Tiger (Coldhearted Ivory Empress).json`, so `build-data`
  derives the right registry id and `formKind`. The preview shows the
  predicted id.
- **Download PNG**: the portrait (or an initials placeholder) with the card in
  `chara` and `ccv3` text chunks, importable by SillyTavern.
- **Save project** writes a `.ntchar.json` project file with every layer; the
  page also autosaves to the browser.
- **Import card** reads a JSON or PNG card as a new character, or adds it to
  the current one as a season version or form, keeping only the differences.

## AI drafting (optional)

AI settings adds a ✨ Draft button to every section. It sends the card so far,
the season's era, premise and tone, and the house rules to Anthropic or any
OpenAI-compatible endpoint (OpenAI, OpenRouter, NanoGPT, a local server). The
key stays in the browser: session storage by default, local storage only when
"Remember" is checked. Drafts land in the field for review; nothing is
exported automatically.

## Editing the tool

Edit the sources in `tools/character-creator/` (`core.js` for card logic,
`app.js` and `app.html` for the page), then run `npm run build:creator`. The
build inlines them with a snapshot of the season, faction, character and
lorebook data. `npm run check` fails when the page is stale, so rebuild after
`npm run build:data` as well. Tests: `tests/character-creator-tool.test.js`.
