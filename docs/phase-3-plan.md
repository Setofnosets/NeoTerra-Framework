# Phase 3 plan — UI consolidation

- **Date:** 2026-12-09
- **Branch:** `ui-consolidation`, cut from `narrative-link`
- **Follows:** [phase-2-plan.md](phase-2-plan.md). Phase 2 added leads, carried items, typed powers, held changes and encounter odds; most of it reaches the player only through toasts and Journal lines.
- **Out of scope:** visual restyle or a new theme; new gameplay (phase 4); Codex internals, map and map-editor internals, newspaper layout. Those get only the small additions phase 2 data needs (for example powers on a Codex card).

## Goal (decided)

Consolidation, not redesign. Every piece of game state has one obvious home, and the player can answer "what do I have, what is going on, what can I do" without reading toasts or the Journal log.

## Decisions

1. **One navigation model.**
   - The **HUD rail** is the glance view: time, place, condition in words, who is here, open-lead count, anything waiting for the player. Each item opens its panel tab.
   - The **floating panel** is the deep view. Tabs: Story · Map · Cast (Relations is a view inside Cast) · Player · Journal · News · Domain (villain seasons only).
   - One entry point per thing: the HUD's own Map/Cast/Player/Journal/News buttons become links to those tabs. Settings is not a tab; it opens the settings window.
2. **One interaction strip above the input** replaces the confirmation, encounter and choices bars. Fixed order: changes waiting for the player (Keep / Set aside), then encounter or combat actions with odds, then choices. It collapses when empty; phase 4 actions plug into it.
3. **Toasts only for attention and discovery:** held changes, new leads and items, failures, encounter outcomes. Routine changes (relationships, clock, cast moves) go to an expandable "this turn" summary on the HUD and to the Journal.
4. **Numbers for the player, words for the narrator.** The Player tab and HUD show meters with the value and the word ("Stamina 30/100 · worn down").
5. **Homes for phase 2 data.**
   - Player tab: new **Powers**, **Injuries** and **Carrying** cards.
   - Journal: a **Leads** view (open first, then resolved; detail and where found).
   - HUD: counts only ("2 open leads"), linking there.
6. **Settings window.**
   - A floating window opened from an **Open settings** button in the Extensions drawer (which keeps only that button and the master switch), from the panel, and from the command palette.
   - Seven tabs:

     | Tab | Sections |
     |---|---|
     | Story | narrator card, per-character hard limits, season kickoff, villain-victory epilogue, bad ends |
     | World | clock, pacing, off-screen world tick, newspaper, domain sensorium |
     | Play | choices, combat choices, gameplay interface, portraits |
     | Connections | shared defaults, presets, every agent |
     | Map | overlay and editor |
     | Budgets | token budgets |
     | Data | data and this chat, world export/import, card import |

   - A filter box searches field labels across all tabs.
   - **Connections:** shared defaults, presets and "Test all" on top; one collapsed row per agent (on/off switch, one-line summary of profile and model, status dot: ready / waiting for profile / off / last test failed, its own Test button); expanding shows profile, model, temperature, max tokens, cadence; the system prompt sits in a nested collapsible.
7. **Screen sizes.** Desktop first; the strip, HUD and settings window stay usable at 375 px wide.

## Open until the playtest

- What exactly the HUD rail shows at a glance, and in what order.
- Strip details: how many choices are visible, compact vs. full rows.

## Order of work

Each step gets its own commit and must pass `npm test` and the live smoke playthrough, with screenshots at desktop width and 375 px.

1. **Playtest** of 30+ turns in the test SillyTavern (travel, encounters, a fate, items, leads); findings report in `docs/playtest-2026-12.md`. Settle the open questions above.
2. **Settings window.**
3. **Panel and HUD navigation.**
4. **Player and Journal contents.**
5. **Interaction strip.**
6. **Toast policy and the per-turn summary.**

## Status (2026-12-09): complete

| Step | Commit |
|---|---|
| Plan | `87dce6a` |
| 1. Playtest findings ([playtest-2026-12.md](playtest-2026-12.md)) | `1d153e3` |
| 1b. Playtest bugs B1–B7 (combat end, player moves, sub-scenes, agent salvage, leads, Talk odds) | `5ab1355` |
| 2. Settings window | `a237f55` |
| 3. One panel; HUD as the glance view | `d8bb3c8` |
| 4. Player cards and Journal leads | `3ab228e` |
| 5. Interaction strip; real smoke encounter step | `e52d076` |
| 6. Toast policy and "This turn" summary; clock chip hidden on phones | `68de1cb` |

Tests: 1259 passing. The smoke playthrough passes live, encounter included.

Open after phase 3:
- Freezing time has no control on phones (the top-bar clock chip, its only control, is hidden there).
- The player character can appear as "joins the scene" in the turn summary (existing cast diff).
- "Set aside" wraps to a second line at 375 px.
- Combat mode of the strip (Surrender / End) and a real held change were checked by unit tests only.
- Card-derived powers need hand-written entries for playable characters (`data/characters/powers.json`).
