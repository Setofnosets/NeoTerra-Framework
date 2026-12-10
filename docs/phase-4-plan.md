# Phase 4 — gameplay layer: abilities, not stats

Agreed with the user in a grilling session on 2026-12-10. Branch: `phase-4`, cut from `origin/master` after PR #7.

## Principles

- **No stats.** There are no attributes, skill numbers or target defenses. An attempt succeeds or fails on what the character can actually do — their powers, learned techniques, gear and what they know about the opponent — and on how creatively they use it. Dice still decide the outcome.
- **Getting stronger is a story event.** You get stronger through training, new equipment, discovered weaknesses and plot developments, never through a bonus number.
- **The narrator sees words, the player sees labels.** No odds percentages, rolls or resource numbers reach the narrator. The player sees the odds label, the reasons and the stakes.
- **Stamina and willpower still matter.** Failures and costs drain them, pushing spends them, and running out in a fight is a defeat. The narrator only gets their words (fresh / strained / spent, via `src/context/descriptors.js`).

## Decisions

| # | Question | Decision |
|---|---|---|
| R1.1 | Who sets the odds | A new **Adjudicator** agent judges the attempt; fixed engine rules shift the result (noticed first, outnumbered, hostile ground, spent, seriously hurt). The player sees the label and reasons, never a number. |
| R1.2 | One system or two | One **action check** for encounters and fights. The d20 attribute resolver and the fixed combat move list go away. |
| R1.3 | Player input | Suggested chips built from the player's real powers plus a free-text "Try something" box. The odds show before committing. |
| R1.4 | Stamina / willpower / corruption | They are spent to push and drained by failures and costs. Running out in a fight means defeat. Injuries and consequences replace HP damage. |
| R1.5 | Progression | New or extended powers (training), equipment with effects, discovered weaknesses, plot developments. Never a number. |
| R1.6 | Opponent strength | Their power lists, plus hidden weaknesses that leads can reveal. No tier label. |
| R1.7 | Scope | Resolution, power use with costs, training, items, weaknesses through leads. The villain strategy layer, squad play, POV cuts and relationship thresholds move to phase 5. |
| R2.1 | When a check happens | Encounters and fights, plus "Try something risky" anywhere. During an active fight every player message is a check. |
| R2.2 | Fight end | Edges and injuries (below). A finisher that succeeds wins. Defeat: 2 serious injuries, 3 failures in a row, or stamina or willpower at 0. |
| R2.3 | Enemy turns | None. Opponents act through the player's failures and costs. |
| R2.4 | Training | Downtime "Train" with a goal in the player's words. 3 sessions (2 with a mentor or facility). An agent writes the technique, which goes through Keep / Set aside. |
| R2.5 | Equipment | Items carry a description and an "enables" line. Gained through the story only (no shop). "Gear damaged" is a possible cost. |
| R2.6 | Weaknesses | Hand-written hidden weaknesses for the 40 roster characters (user reviews them). Leads reveal them as intel. Only discovered ones reach the Adjudicator. |
| R2.7 | Push | Normal power use is free. A push costs 20 of the power's resource (corruption powers add 10 corruption progress instead) and improves the odds one step. Can't push below 20. |
| R2.8 | Flow | Attempt → Adjudicator preview (label, reason, stakes) → Commit / Push / Rethink → roll → outcome directive for the narrator. The fallback is "risky". |
| R2.9 | Old systems | Retire the d20 resolver, the `neoterra_roll` tool and the combat move list. Talk / Avoid / Engage become chips. An old open fight is closed on chat load with a Journal note. |

## The shared contract

`src/core/attempt-contract.js` (committed before any agent work) holds the vocabulary and normalizers every module uses. Read it first; do not redefine its shapes.

- **Attempt:** `{ text, source: 'free'|'chip'|'message', approach: 'talk'|'avoid'|'engage'|null }`.
- **Adjudication:** `{ odds, reason, kind, strain, powersUsed, itemUsed, weaknessId, weaknessOf, edgesUsed, stakes: { success, failure }, edgeGained, fallback }`, produced by `normalizeAdjudication(raw, allowed)`.
- **Powers:** `effectivePowers(character)` = stored `powers` (or a custom persona's `abilities`) plus `character.learnedPowers`.
- **Items:** `flags.inventory[] = { name, description, enables, status: 'ok'|'damaged', gainedTurn }` (`normalizeItem`, `readInventory`).
- **Weaknesses:** `character.weaknesses[] = { id, name, description, hint }`. Discovered ids live in `flags.intel.weaknesses[characterId]` (`discoveredWeaknesses`, `withDiscoveredWeakness`).
- **Constants:** `ODDS_LABELS`, `ODDS_STEPS`, `ATTEMPT_KINDS`, `FIGHT_KINDS`, `SCENE_KINDS`, `STRAINS`, `STRAIN_RESOURCE`, `PUSH_COST`, `PUSH_CORRUPTION`, `DRAIN`, `DEFEAT_SERIOUS_INJURIES`, `DEFEAT_FAIL_STREAK`.

## The action check

`src/flows/action-check.js` (pure; replaces `src/flows/encounter-check.js`).

**Odds.**
1. The base label comes from the adjudication.
2. Fixed rules shift it one step each:
   - noticed first: −1 for avoid and escape;
   - two or more extra opponents: −1;
   - hostile ground for avoid: −1;
   - a serious injury: −1;
   - the strain resource spent (below 20): −1;
   - each player edge used: +1, capped at +1 total;
   - a discovered weakness used: +1;
   - a push: +1.
3. The result is clamped to desperate..likely. `impossible` never rolls.

**Roll and outcome.**
- Chances by label: likely 0.75, risky 0.5, desperate 0.25.
- One d100 roll gives success, success at a cost or failure. Reuse today's band logic: 65 % of the chance is a clean success, and a cost band of 30 % follows it.

**Push.**
- The resource comes from the first used power's `cost`; if that is `none`, or no power is used, it comes from the strain resource.
- It costs `PUSH_COST`, or adds `PUSH_CORRUPTION` for corruption.
- A push is not allowed when that resource is below `PUSH_COST`.

**Costs and failures.**
- **Drain:** a cost or a failure drains `DRAIN[outcome]` from the strain resource (stamina for body, willpower for mind).
- **One extra consequence** is picked by the engine:
  - injury (light);
  - exposure (raises the location's heat);
  - standing;
  - time;
  - gear damaged (only when `itemUsed`).
- **Outside a fight:**
  - a talk that succeeds defuses the encounter;
  - an avoid that succeeds slips past it, and one that fails means you are noticed;
  - an engage starts the fight. A success gives the player an opening edge; a failure gives the opponents one.
- **The roll record** goes on the action line (`extra.neoterra.check`), as today, so a swipe re-narrates the same outcome and deleting the line undoes it.
- **The directive** is words only, for example "The attempt: … Outcome: success at a cost. The cost: … Narrate exactly this; never mention dice, odds or numbers."

## Fights

`scene.combat` keeps `id, participants, sides, stakes, kind, locationId, round, status, hold`, and adds:

```
edges:     { player: [{ id, text }], opponents: [{ id, text }] }
failStreak: 0
injuries:  [{ text, serious }]     // taken in this fight
log:       [{ round, attempt, odds, roll, outcome, kind }]   // capped
```

**Setup.**
- A success adds a player edge (the adjudication's `edgeGained`).
- A cost adds the edge and a consequence.

**Finisher.**
- A success wins: the opponents are beaten, yield or flee, following the stakes.
- A cost wins with a consequence.
- Without an edge in use, the Adjudicator should rate finishers desperate.

**Escape.**
- A success ends the fight and the player gets away.

**Any failure.**
- The opponents gain an edge (taken from `stakes.failure`), the strain resource drains, and `failStreak` goes up by one.
- If the opponents already held an edge, the player takes a serious injury instead, and that edge is used up.

**Defeat.**
- It happens at `DEFEAT_SERIOUS_INJURIES` serious injuries, at `DEFEAT_FAIL_STREAK` failures in a row, or when stamina or willpower is at 0.
- The engine picks "knocked out" (0 stamina or 2 serious injuries) or "overwhelmed, forced to flee". The narrator plays it, and capture is recorded by the tracker's fate op as usual.

**Bookkeeping.**
- Used edges are consumed.
- Injuries carry into `injuries` on the player or the canon character when the fight ends; serious ones are marked "(serious)".
- Surrender and End stay.
- A safety cap of 12 rounds ends the fight as a stalemate.

## Steps

Two waves. Wave 1 tasks touch separate files and run in parallel. Wave 2 builds on wave 1 and runs once it is merged. Each task is one commit (or a few) on its own branch, merged into `phase-4` by the main session, which runs all live testing.

| Step | Wave | What | Main files | Status |
|---|---|---|---|---|
| 0 | — | Shared contract and this plan | `src/core/attempt-contract.js`, `docs/phase-4-plan.md` | Done |
| 1 | 1 | Action check engine and fight rework; retire the d20 resolver and the roll tool | `src/flows/action-check.js` (new), `src/combat/*`, `src/flows/encounter-check.js` (removed), `src/agents/choices.js`, `src/state/migrations.js`, `src/state/world-state.js`, minimal `src/ui/shell.js` and `src/ui/encounter-bar.js` import fixes || Done |
| 2 | 1 | Adjudicator and Technique Writer agents, and their registration | `src/agents/adjudicator.js`, `src/agents/technique-writer.js` (new), `prompts.js`, `availability.js`, `src/core/constants.js`, `src/core/defaults.js`, `src/ui/settings.js` || Done |
| 3 | 1 | Hidden weaknesses for the 40 roster characters (data), copied into state | `data/characters/powers.json`, `tools/build-data.mjs`, `src/data/powers.js`, `data/characters/profiles.json`, `src/state/world-state.js` (character facets), `refreshCanonPowers` || Done |
| 4 | 1 | Items with effects, intel and the tracker | `src/agents/tracker-ops.js`, `src/agents/state-tracker.js`, `src/ui/player-panel.js` (Carrying), `src/ui/journal.js` (intel) || Done |
| 5 | 2 | Attempt UI and wiring: the strip section, preview card, chips, fight messages as checks, HUD fight state, narrator context | `src/ui/interaction-strip.js`, new `src/ui/attempt-card.js`, `src/ui/shell.js`, `src/ui/hud.js`, `src/context/*`, `style.css` || Done |
| 6 | 2 | Training: downtime goal, progress, technique via Keep / Set aside | `src/flows/downtime.js`, `src/agents/tracker-ops.js` (`technique` pending op), `src/ui/player-panel.js` (Training card), small `shell.js` hook || Done |
| 7 | — | Live check, smoke run update, docs | main session || Done (see below) |

## Out of scope (phase 5)

The villain strategy layer (nightly orders, district pressure, Dawn Report), squad play and POV cuts, relationship and corruption thresholds that unlock scenes, and leads as map markers with scene setups.

## Live check (step 7)

Checked live in SillyTavern on the S1 Vaiva chat (restored from a backup afterwards):

- Attempt preview from the strip and from the chat input during a fight (send guard); Push and Rethink; Commit posts the action line and the narrator follows the outcome.
- Engage opens a fight with an opening edge; setup at a cost, finisher with an edge (victory, injury carried out), escape, and a knock-out when the player is spent.
- HUD and Combat card show the fight in words only.
- Training: goal prompt, mentor halves the sessions, the Technique Writer offers a technique, Keep adds it to the Powers card; the Adjudicator then reasons with it.
- Weaknesses are filled into an older chat on load; the Carrying card renders existing items.
- 375 px layout of the attempt card and the training prompt; smoke run passes; no console errors.

Unit tests only: discovering a weakness through a lead or intel and the Known weaknesses list, items with `enables` and damage/repair, Set aside, a facility halving sessions, failure-streak and serious-injury defeats, stalemate, and swipes on an attempt line.
