# Playtest — 2026-12-09

- **Build:** `narrative-link` at `c3325ff` (phase 2 complete).
- **Setup:** test SillyTavern, season S1 (Clarity Arc), canon hero Vaiva Colorgarde, chat "Neo Terra — Director - 2026-12-09@18h39m42s256ms".
- **Run:** 33 scripted steps driven in the page: 21 typed actions, 8 choice clicks, 3 encounter actions (Avoid, Talk, Engage), 3 map trips, a swipe, a two-message delete, and a HUD click. Choices were switched off in the test install's settings and switched on at step 7.
- **Recorded per step:** reply, world state, the tracker's ops, toasts, the bars above the input, console errors, timing. Screenshots at 800 px and 375 px.

## Summary

The engine side mostly held: items, leads and sub-scenes came out of the prose, the swipe kept its roll, the delete rolled back two items and two leads, and there were no console errors. Three things went wrong in the story, and the UI made two of them hard to notice:

1. **A fight never ended.** Engage started combat at step 14; the prose then knocked the enforcer out and moved on, but combat stayed active for the remaining 19 steps. Travel was refused without a message, the clock stayed frozen at "morning", and combat choices kept appearing while Vaiva went home to rest.
2. **The engine lost track of where the player was.** The player's own message took Vaiva to the Rust Yard. That is a cross-district move, so it waited for confirmation; nobody clicked Keep, and it lapsed after 3 turns. Meanwhile the tracker filed "Across the street from gate 3, Rust Yard" and later "Stairwell landing outside her apartment" as sub-scenes of Central Plaza.
3. **Leads piled up.** 7 open leads after 20 turns, several near-duplicates ("Clarity's unmanifested harbor shipments" and "Clarity manifest — berth seventeen, Addendum C").

## Bugs and tuning (engine, phase 2 follow-ups)

| # | Finding | Evidence | Proposed fix |
|---|---|---|---|
| B1 | Combat cannot end from the story | Steps 17–32: combat active after the prose ended the fight; travel refused (step 23, 151 s wait, no message); clock frozen; combat choices while resting | The tracker reports `combat-end` (knockout, surrender, escape, fight over) as an op; it applies at once. Travel during combat says why it is refused and offers End combat. |
| B2 | Moves the player asked for wait for confirmation and lapse | Step 24: "Go to Rust Yard" held, lapsed at step 28 | A move the player's own message asked for applies at once. Only moves the Director made on its own need confirming. |
| B3 | Sub-scenes name other places | "…gate 3, Rust Yard", "…outside her apartment" filed under Central Plaza | Reject a `place` that names another known location (turn it into a move) or clearly lies outside the current one. |
| B4 | One bad field throws away the whole tracker result | 2 of 32 tracker replies failed on one invalid `changes[].value`, losing an item and a lead; 5 more needed a second attempt | Validate field by field: drop the bad change, keep the rest. |
| B5 | Choices fail on text limits | 2 of 23 choice replies failed: `theme`/`intent` over 40 characters | Trim instead of failing. |
| B6 | Too many leads | 7 open after 20 turns, near-duplicates | Lead confidence ≥ 0.75, at most one new lead per reply, skip titles close to an open lead, cap open leads (oldest go stale). |
| B7 | Talk odds too generous | "Talk · likely" against Claire, Crystal Cat and Twisting Fate together (0.65); it failed | Outnumbered also counts for Talk; the opposing side starts with a negative disposition. |

Phase 4 notes, not fixed now:

- Using a power cost nothing ("I paint a wall of shimmering color" — no stamina or willpower change).
- Three combat rounds left stamina at 100/100.
- Vaiva's card-derived powers are all "utility", and "Infinite resources" is not a power. Playable canon characters need hand-written entries in `data/characters/powers.json`.

## UI findings

| # | Finding | Evidence |
|---|---|---|
| U1 | The HUD rail covers the chat text at 800 px | Screenshot during step 8 |
| U2 | The panel covers the whole chat at 800 px | Player tab, step 20 |
| U3 | Choice buttons cut their text to one line, on desktop and mobile; the input area is 209–258 px tall, about 35–43% of an 800×600 window and about 40% at 375 px | Bars log; screenshots |
| U4 | The encounter bar keeps "Already tried. Delete that action line to try again." as a permanent line | Steps 11–13 |
| U5 | The Player tab has no Powers, Carrying or Leads; powers show up as "Skills" | Step 20 |
| U6 | 57 toasts in 33 steps. Relationship 13, world event 12 (repeating the Journal), every new lead twice ("World event" and "Journal") | Toast log |
| U7 | The one change that needed confirming was easy to miss: one toast and one row; it lapsed | Steps 24–28 |
| U8 | The clock chip is clipped at 375 px | Mobile screenshot |
| U9 | No message when a trip is refused | Step 23 |

## Timing

- Typed action or choice: median 14 s from send to settled (range 10–38 s).
- Map trip: 25–29 s.
- Agent calls: state tracker 32 (5 needed a second attempt, 2 failed), choices 23 (1 repaired, 2 failed), Cast Director 19 (6 cancelled by a newer turn, as designed), storyline 5 (1 cancelled).

## Proposed answers to the open phase 3 questions

**HUD glance, top to bottom:**
1. **Waiting for you:** held changes with Keep / Set aside, highlighted. This is the fix for U7; it also stays in the strip.
2. **Where and when:** location, sub-scene, time; "in combat" when it is.
3. **Condition:** stamina and willpower meters with the number and the word, plus injuries.
4. **Here:** avatars of who is present.
5. **Threads:** "N open leads · N items", linking to the Journal and Player tabs.
6. **Story:** current threat and beat, compact.
7. **This turn:** the collapsed per-turn summary (toast step).

**Interaction strip:**
- Choices are compact rows that wrap to at most two lines, never cut off.
- At most 35% of the window height; beyond that the choices scroll inside the strip.
- On phones the choices collapse behind a "Choices (4)" toggle, open by default after a new reply.
- Encounter and combat actions take one line; reasons (like "already tried") are a tooltip, not a permanent line.
