# Neo Terra framework audit — December 2026

- **Date:** 2026-12-09
- **Scope:** NeoTerra-Framework v1.3.0 at `6e4aaba`. Code read: entry point, shell, turn pipeline, state store and reducer, prompt interceptor and renderer, chat output, agent client, encounter bar, Director card. Compared against the Hyrule Chronicles (`Zelda`) design (`DESIGN.md`, `CLAUDE.md`).
- **Live test:** `clean_ST` at `http://127.0.0.1:8000/`, NanoGPT `deepseek-v4.1-flash` (thinking). New Director chat → S1Dark as Carol Fate → one dialogue turn → map travel to Renya Shrine → encounter bar → a prose turn moving to the Old Subway → Codex. The test chat is still there: `Neo Terra — Director - 2026-12-09@14h21m03s785ms`.

## Bottom line

The data and content are strong: the seasons, cast, map art, bridge graph, typed reducer and agent client are all good. The narration was good too. The problems are architectural. The engine, the narrator and the chat aren't connected properly:

1. The chat isn't pure narration. The extension posts its own templated "Neo Terra" messages into the model's history, and the narrator has started copying their format.
2. State and prose drift apart. The narrator can move the story, but nothing moves the world to match. The only way to move the world is the map, and the map doesn't move the story.
3. Swipes, deletes and edits never roll the world back.
4. Mechanics never come out of the narration. No tag channel exists, and encounters don't do anything.
5. Time is charged per message, not per action.
6. The pipeline runs in series, is slow, and isn't awaited by the next prompt.

Most of the UI clutter comes from these six problems. Several surfaces (HUD, scene cards, toasts, arrival frames) exist to make up for state that isn't kept in sync. Redesigning the UI first would mostly re-skin the problem.

---

## A. Architecture and mechanics (highest impact)

### A1. No rollback on swipe, delete or edit

- `snapshotForSwipe` / `restoreSnapshot` exist (`src/state/store.js:381-425`), but nothing calls them.
- Only `MESSAGE_RECEIVED`, `CHARACTER_MESSAGE_RENDERED` and `CHAT_CHANGED` are subscribed (`src/ui/shell.js:3423-3449, 3473-3492, 3966-4033`). There is nothing for `MESSAGE_SWIPED`, `MESSAGE_DELETED` or `MESSAGE_EDITED`.
- The turn gate keys a message by the **first** swipe's `send_date` (`src/agents/state-tracker.js:1090-1098`). A swipe is therefore never re-tracked. The world keeps swipe 0's consequences while the chat shows swipe 3.
- The README claims "per-swipe snapshots". That isn't true at runtime.
- Zelda's answer: every state change is a delta anchored to a message or swipe, and state = base + the deltas on the active timeline.

### A2. The chat holds game UI, and it is teaching the narrator

- `chat-output.js` posts assistant messages named **"Neo Terra"** with `is_system:false`, on purpose so the model sees them (`src/ui/chat-output.js:96-101`). The content is templated metadata:
  - `Location changed: A → B`
  - `The trip takes 3 turns`
  - `controlled by renya-clan` (a raw id)
  - `Season started —` / `Goals:` / `Your move:` (`:174-262`)
  - the opening frame (`src/flows/scene.js:74-120`), which repeats the premise twice.
- **Live:** after one travel frame, the narrator's next reply began with `Neo Terra: Location changed: Renya Shrine → The Old Subway`. It copied the template word for word.
- Every travel posts **two** frames: the template, then a Scene Describer paragraph. With the narrator's reply, that's three speakers for one arrival.
- These belong in UI (a scene card or toast) plus a hidden directive in the prompt, not in chat history.

### A3. Narration and world state desync

- The State Tracker can only write player fields (`PLAYER_TRACKER_PATHS`, `src/agents/state-tracker.js:23-40`): stamina, willpower, mood, outfit, goals and similar. It can't move the player, change the scene cast, register a place or lead, change an item, or start combat.
- **Live:** the narrator took Carol and Akui into the Old Subway, but `scene.locationId` stayed `renya-shrine`. The Codex then showed Carol's agenda as "Hunt the heat signatures in the Old Subway" with her location as Renya Shrine. The encounter bar kept offering the shrine encounter.
- The leads Akui gave on turn 1 (Old Subway heat signatures, the Marsh cache, the dock signal) were never captured as map pins, leads or quests.
- Zelda's answer: the tracker proposes semantic ops (move, cast, register NPC, items, quest, pending action), each with evidence and confidence. Implied travel becomes a **chip** that runs the real engine action.

### A4. Mechanics never come out of the narration

- The Director card (`assets/neoterra-director.json`) has no tag vocabulary. The narrator can't ask for a check or start a clash, so the dice resolver (`src/combat/resolver.js`) is only reachable from map arrivals and chips.
- Encounters don't do anything (`src/ui/shell.js:3001-3040`):
  - **Talk** focuses the input and asks for CYOA choices, which are off by default. Live: nothing happened.
  - **Avoid** hides the bar. Nothing happens in the story or the game state.
  - **Engage** is disabled for faction threats ("No individual opponent — resolve this in prose"). That covers the encounter at the hostile location I tested.
- Resources never moved: Carol drew blood-whips and went hunting, and stamina and willpower stayed at 100/100. With nothing spending them, the bars are decoration.

### A5. Time is charged per message

- `buildClockTurn` advances one time slot per assistant message (`src/core/world-clock.js:195-215`). **Live:** one line of dialogue moved evening → night. Travel cost 3 more slots (night → next afternoon).
- Beat deadlines and threat progress follow this clock. "12 turns left" became 8 after one exchange and one trip, and the Resistance went 30% → 38% while the player was only talking.
- Talking, the cheapest thing a player can do, is punished as hard as acting. Zelda charges time by **action** (travel, explore, rest) and lets dialogue be free.

### A6. A slow, serial pipeline that the next prompt doesn't wait for

- Each turn runs one after another: clock → world tick → pacing → tracker → storyline → lore → auditor → cast → bad-end → choices (`src/agents/state-tracker.js:731-1000`). **Live:** about 30 s after the narration finished. Travel took about 20 s while the HUD and clock chip still showed the old place, time and cast.
- The interceptor never waits for a running pipeline (`src/context/interceptor.js`; `turnQueue` is only used inside `shell.js`). If the player replies inside that 30 s window, the narrator gets the old state. Zelda's interceptor waits up to 20 s for the tracker.
- **Wasted call on every agent request:** with no connection profile set, the client tries `ChatCompletionService.processRequest` first (`src/agents/client.js:551-570`). On NanoGPT that returned **HTTP 400 every time** (storyline, castDirector, sceneDescriber), then fell back to `generateRaw` on the main (thinking) model. Every agent call is one failed request plus one call to the slowest model.

### A7. Agent contracts are too direct

- Agents return reducer-shaped writes (path/value), with no evidence quote, no confidence, and no "major change needs confirmation" step.
- No Chronicle and no per-change undo. A bad tracker pass can only be fixed by hand in the Codex.
- The agents and the narrator also share the main model by default. Nothing pushes users toward a small, fast model for the agents.

### A8. The game layer is thin

- There is no inventory, money, gear, checks or quest log. "Quests" are canon beats with deadlines.
- Downtime has three buttons (Rest / Train / Patrol) that don't connect to the story.
- The villain Domain (knights, corruption, territory 1/2/5 of 11) is the most game-like system. It is only shown as text in the prompt and a hidden tab, and the player never makes a strategic decision with it.
- "Embody multiple characters" is a single POV swap (Codex → Play as). There's no party or squad, no "cut to" another character, and no orders for the characters you aren't playing.

---

## B. UI and UX

### B1. Too many surfaces at once

During play I counted:

- the top button
- the modal shell (Season / Domain / Player / Settings tabs)
- the right-hand HUD
- floating Map, Codex, Relations and Journal windows
- the clock chip
- a turn-status chip
- toasts
- a scene-card column on every frame
- the encounter bar
- the choices bar
- a command palette
- **274 controls in 21 settings sections**

Several of them show the same thing: threat %, beat and cast appear in the HUD, the map sidebar and the Codex.

### B2. The chat column is squeezed

The scene decorator puts a card in a column on the left of every Neo Terra frame. That takes about a third of the message width, and the prose wraps in a narrow strip.

### B3. Stale indicators

After travel, the HUD and clock chip kept the old location, time and cast until the whole pipeline finished, about 20 s. The clock chip lagged after an ordinary turn too.

### B4. The map is an authoring tool, not a game map

- Labels are authoring ids: `ResidentialDistrictD`, `HighriseDistrictC`, `DockC`, `IslandA`, `UpperMiddleResidentialA`. They overlap at the default zoom.
- The player sidebar includes the full **map editor**: overrides, "Every chat (authored override)", Export/Import, Reset fog, Add virtual node. It also shows raw fields such as `Factionrenya-clan` and `TypenamedLocation`.
- **Travel** is at the bottom of a long sidebar. Clicking a node opens a popup with a name and status but no buttons.
- No route preview, no time or risk cost shown before travelling. I couldn't see a "you are here" marker at the default zoom.
- The map window covers the HUD.

### B5. Season start and the identity picker

- A new Director chat is empty: no first message, nothing pointing to the globe button.
- The S1Dark identity step has **74 radio cards**, and "Begin season" is 4,490 px down.
- Portraits are initials only, with a glitch: "Aurelia (Dark)" becomes `A(`.
- The season screen has a "Filter seasons by character id" box and "Cinematic / Classic / Sandbox" chips without explanation.
- The opening frame says "pick a suggestion below", but CYOA choices are off by default, so nothing is below.

### B6. Codex

- The title appears twice ("Character Codex").
- Buttons are squashed into narrow multi-line stacks ("Sync / card / profiles", "Return / to / custom / persona").
- The same resources are called **Stamina / Willpower** in the Codex and **Dominion / Conviction** in the HUD.

## C. Content and prompt quality

- **Card text leaks into the prompt.** In-character quotes from the cards are inside `Outfit` and `Appearance` (for example Akui's outfit line ends with a threat quote, and Carol's ends with "Done checking me out already?…").
- **Broken ability parsing.** Ability lines are split mid-sentence: `Akui — to fly.`, `Something like it herself.)`, `Overwrite their body to obey — by Akui's subconscious while ger cybernetics…`.
- **The player's own powers are missing.** `[NEOTERRA_PLAYER]` lists no abilities for Carol in human form, so the narrator has to make them up ("blood-whips" came from me).
- **Point of view drifts.** One reply used "Behind Carol" (third person) and then "between you" (second person).
- **Numbers in the prompt.** Influence, stage x/y and % are in the context. That's fine for prompts, but no rule turns them into fiction-level descriptions for the narrator.

## D. What already works (keep it)

- The typed `WorldState` and reducer, the schema validation, the migrations, and the chat-scoped storage.
- The agent client: per-agent routing, one repair attempt, abort handling.
- The Storyline / Cast agents kept NPC agendas in line with the prose. Akui's agenda became "pull the Old Subway first or sit on the dock signal".
- Season data, beats with "if missed" consequences, factions, threats and the villain Domain model.
- Map art, the bridge-graph routing and the fog-of-war model.
- Narration quality was good. The problems are around the narrator, not in it.

---

## E. Target architecture (Zelda-style, adapted)

1. **Engine owns state; agents propose.** All state is a pure engine module with no ST imports. Agents return **semantic ops** with `evidence` and `confidence`. The engine validates them, clamps the numbers, and sends major ops (a death, a faction switch, a transform, losing a knight) to confirmation chips.
2. **Deltas anchored to messages.** `message.extra.neoterra.delta` (and per swipe) holds every change. State = season base + the deltas on the active timeline, with snapshots every N messages. Swipe, delete, edit and branch recompute it. Undo writes a compensating delta.
3. **The chat is narration only.**
   - The extension never posts prose frames.
   - Travel, arrival and encounter setup become **directives** in the prompt plus a **user action message**, e.g. `*[Travel → The Old Subway]*`. The Director then narrates the arrival in its own voice.
   - Scene cards and toasts live in the UI.
4. **A narrator tag channel.** A small set of hidden tags, stripped from the display and turned into UI:
   - `[CHECK: Power/Skill DC n | reason]` → a roll chip
   - `[CLASH: …]` → Engage / Talk / Withdraw with real outcomes
   - possibly `[LEAD: …]` → a map pin or lead
5. **Agent roster with JSON contracts:**
   - Context (before generation, blocking, small)
   - State Tracker (after, non-blocking with a "syncing" chip; the interceptor waits for it)
   - World / Night agent (at day end: faction moves, knight agency, Resistance ops, newspaper)
   - Options (on demand, VN-style, can attach a check)
   - Form / Lore as they are now

   Each agent defaults to a cheap profile. Drop the failing "main" route, or detect it once and cache the result.
6. **Time by action.** Dialogue is free. Travel, patrol, rest, interrogate and plan cost slots. Beats and threats move at day end, not per message.

## F. Opportunities to make it more fun

- **Leads and intel loop.** What NPCs report (heat signatures, a dock signal) becomes a lead on the map. Following it gives a scene setup, a risk, and rewards on resolution.
- **Villain strategy layer (S1Dark).** Each night: give orders to knights (hunt, guard, convert, intimidate), set district pressure, read a "Dawn Report" and the in-world newspaper. Resistance moves are visible, and you can counter them.
- **Powers as mechanics.** Map each character's card abilities to 3–5 typed powers with costs: stamina, willpower, or corruption for transformations. Checks then use powers instead of generic stats.
- **Squad play and POV cutting.** A party with orders for the characters you aren't playing. "Cut to" switches POV to another character's scene, keeps the clock in sync, and gives a summary back.
- **Visible relationships, corruption and conversion.** Thresholds unlock scenes, knight transformations and betrayals, through confirmation chips.
- **VN options on demand,** with a check chip rolled on Send (Zelda §22.5).
- **A Chronicle** with importance levels and undo, feeding the Journal and recaps.
- **One-screen onboarding.** Season → a searchable portrait grid with filters (the 74 radios collapse into one grid) → Begin. The first message is narrated by the Director.

## G. Suggested order of work

1. **Foundation:** delta/rollback store, chat purity (frames → directives + action messages), interceptor waits for the tracker, routing fix, action-based clock.
2. **Narrative ↔ engine link:** semantic-op tracker (location, cast, leads, pending actions), narrator tags, confirmation and undo chips, real encounter outcomes.
3. **UI consolidation:**
   - one HUD and one dock
   - the map as a game map: names, a "you are here" marker, route/cost preview, Travel in the popup, the editor behind a dev mode
   - the Codex cleaned up
   - the picker rebuilt
   - settings cut down to presets plus an Advanced section
4. **Gameplay layer:** powers, leads, night/strategy phase, squad and POV cutting, VN options.
