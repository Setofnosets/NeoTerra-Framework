# Phase 2 plan — narrative ↔ engine link

- **Date:** 2026-12-09
- **Branch:** `narrative-link`, cut from `foundation-timeline`
- **Follows:** [framework-audit-2026-12.md](framework-audit-2026-12.md) §G step 2. Foundation (step 1) landed in `31cf8a1`.
- **Out of scope:** UI consolidation (phase 3) and new gameplay content (phase 4).

## Principles (decided)

1. **The chat is narration only.** The Director writes prose and nothing else: no hidden tags or markers in its replies. Mechanics come out of the prose through sub-agents that return JSON.
2. **The engine owns state; agents propose.** Agents return typed ops with `evidence` and `confidence`. The engine validates them, clamps them, and applies them as message-anchored deltas.
3. **Every change is on the timeline.** Results, including background agent results, are deltas on the message they analysed. A result for a message that was since swiped, deleted, or edited is dropped.

## Order of work

Each step is usable on its own and gets its own commit.

### 1. Close Foundation verification and add the live smoke check

- Verify live: travel (action line, arrival narrated by the Director), swipe and edit rollback, and the main-route HTTP 400 fix.
- Add `window.NeoTerra.debug.smoke()`. It runs a scripted playthrough in the page against the configured model: season start → dialogue → travel → encounter → swipe → delete. It checks world state after each step and reports pass/fail per step.
- The smoke run is the regression gate before any phase is called done.

### 2. Pipeline split and agent profiles

- **Critical path**, awaited by the next prompt through the turn barrier: State Tracker → clock → world tick.
- **Background** (storyline, lore, auditor, cast, newspaper): never blocks the next reply. Results land as deltas on the analysed message and are dropped when that message changes.
- **Agent profile:** agents are meant to run on a fast, non-thinking connection profile.
  - Without one, the critical path falls back to the main model.
  - The optional agents (lore, auditor, newspaper, scene describer) stay off.
  - One notice says so.

### 3. Data and prompt hygiene

- **Build:**
  - stop in-character quotes leaking into Outfit and Appearance;
  - stop splitting ability lines mid-sentence;
  - fix the stale `build-data --check`.
- **Powers:** extract each playable character's powers into a typed shape `{name, description, type, cost}`, with a hand-written override file for the playable cast. `[NEOTERRA_PLAYER]` lists the player's powers. Phase 4 builds mechanics on this.
- **Point of view:** player scenes are always in second person. A season may override.
- **Numbers as words:** the Director's prompt shows world numbers as descriptors (influence 85 → "dominant", threat 30% → "growing"). Agents keep the raw numbers.

### 4. Tracker ops, confirmation chips, sub-scenes, leads

- **Input:** the player line, its hidden directives, the Director reply, and a compact state summary (location, present cast, open leads, pending ops). Not the full prompt.
- **Op vocabulary (v1, closed):** `move`, `present`, `condition`, `relationship`, `lead`, `item`, `faction`, `fate`. Anything else is logged, never applied.
- **Applying ops:**
  - **Auto-apply:** confidence ≥ 0.6. Below that, the op is ignored.
  - **Confirm first:** `fate` (death, capture, transformation), a `faction` allegiance switch, a cross-district `move`, and gaining or losing a knight. These show as Accept / Reject chips in the turn-status strip, in plain style; phase 3 restyles them.
  - **Unconfirmed:** a pending op is shown to the Director as "unconfirmed — do not build on it". After 3 turns it lapses as rejected, and the lapse is noted in the Journal.
- **Places:**
  - A narrated place that is not on the map becomes a sub-scene of the current location: a short description, with no new map node.
  - A narrated move to a known location applies for real and costs the same clock time as map travel.
- **Leads:** a lead is recorded, listed in the Journal, and given to the Director as a known thread. Map markers, risks, and rewards are phase 4.

### 5. Encounter outcomes

- Talk, Avoid, and Engage each work like this:
  1. post an action line;
  2. the engine resolves a check;
  3. a directive gives the Director the outcome to narrate;
  4. state changes land as deltas.
- **Outcomes:** success, success at a cost, failure. The weights come from stats, the situation, and the other side's disposition.
- **Costs:** the engine picks one:
  - stamina or injury;
  - exposure (seen, location heat, faction notice);
  - standing (a relationship drops);
  - time (one extra slot).
- **Rolls:** the roll is stored on the action line. A swipe re-narrates the same outcome; deleting the action line is the only retry.
- **Odds:** buttons show rough odds as text (*likely*, *risky*, *desperate*).
- **Combat** is only linked at its start and end through action lines and directives. Its rules are reworked with powers in phase 4.

### 6. Snapshots

- A full world snapshot every 50 messages, so a rebuild replays at most 50 deltas.

## Status

Done on `narrative-link`: step 1 `2ded16e`, step 2 `9db599c`, step 3 `08caf7c`, step 4 `d393a95`, step 5 `eb374b7`, step 6 (this commit).
