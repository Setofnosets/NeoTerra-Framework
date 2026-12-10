# Phase 5 plan

Phase 5 makes the story react: corruption follows each villain's own method, relationships unlock scenes, leads point somewhere, villains give orders, and downtime touches the story. The phase 4 rules still hold: no stats, the narrator sees only words, and anything big goes through Keep / Set aside.

Out of scope: parties of companions, point-of-view cuts, and district control (location factions are not changed by anything in this phase).

The shared shapes live in [`src/core/phase5-contract.js`](../src/core/phase5-contract.js). Every phase 5 module imports from it.

## Decisions

| # | Topic | Decision |
|---|---|---|
| M1 | Corruption methods | A method is a record: owner (plus helpers), how it works including its requirements (in words), what victims become (a card kind plus words), a cure (who and how) or none, and three stage words. A method is active whenever its owner is in the story. A character can own several. Seasons need no corruption list of their own. |
| M2 | Shipped methods | `data/corruption/methods.json`, checked by the data build, with a short doc "Adding a corruption method". The canon methods for every current converter, written from canon and reviewed by the user. |
| M3 | Methods added in play | A character with no method whose powers show converting gets one drafted by a small agent call (once per character), offered through Keep / Set aside. Methods can be written or edited by hand in the Codex and exported as JSON. In-play methods are saved in the chat at `flags.methods`. |
| M4 | Conversion | Generalizes knighting. Offered through Keep / Set aside, and only when the owner or a helper is present, or the victim is held by their side. Keep moves the victim to their card of the method's kind; if there is none, the Form Architect writes one, using other victims' cards of the same method as reference. The conversion is recorded on the character (`conversion: {methodId, ownerId, turn}`). |
| M5 | Converted NPCs | They join the converter's side, keep moving off-screen, and can appear in encounters. NPC corruption is binary: converted or not. |
| M6 | Cures | Follow canon per method, offered through Keep / Set aside; the character goes back to their base card (or a cleansed card where canon has one). The data's `permanent` / `reversibleBy` flags are fixed to match. |
| M7 | Player corruption | Stages 0–3; 100 progress makes a stage. Losing a fight to a converter's side adds 50 progress toward that method; a capture by a converter offers a conversion scene; corruption-cost powers add progress as before. One source at a time (the first method that reached the player) until cured. The bar uses the source method's stage words. Stage 3 plays that method's bad end, then the player chooses: continue as their converted self (switch sides, card becomes the victim card) or continue as someone else. A cure event (Keep / Set aside) resets stage, progress and source. |
| M8 | Ascension (villain seasons) | Separate from corruption. It rises when the villain pushes their own power. At the top it unlocks the season's villain-victory scene as a lead. The villain's own dangers (S1Dark: Akui's infection, Jacqueline's poison, Colorgarde's cleansing) are methods aimed at them and work like M7. |
| M9 | Data fixes | Add Ginny's Regime and Kitsune Corporation factions; credit Cyber Dragon and the Cold Front threat to them; recast Claire as a victim in the Ice Queen beat; give `treated` forms a deterministic bad end. |
| T1 | Content tone | Setting "Content tone": restrained / suggestive (PG-13, default) / mature (direct and dark, never graphic sexual content). It changes the instructions of every agent that writes content and adds a tone note to the narrator's context. |
| V1 | Strategy layer | On whenever the player owns a method and has at least one convert, in any season. |
| V2 | Orders | Set in the Domain tab: Hunt (a character), Guard (a location), Scout (a district), Intimidate (a character) or Rest. One standing order per convert, default Rest. Only converts that are alive, not captured and not in the player's scene act. |
| V3 | Resolution | At each dawn crossed, up to 3 per turn (beyond that, one summary line, no rolls). One Adjudicator call judges all orders against each convert's powers; the engine rolls, seeded by the day. Results belong to the reply that crossed dawn: a swipe keeps them, deleting that reply undoes them. |
| V4 | Outcomes | Hunt success: a lead with a conversion scene. Guard: slows the Resistance threat and protects converts there. Scout: leads and intel (can reveal weaknesses). Intimidate: raises tension, can turn the target toward the player's side. Failure: the convert is hurt (sits out the next night), captured (a rescue lead) or cured (only if their method has a cure and the curer is in play). |
| V5 | Dawn Report | A card in the Domain tab, a notice, a Journal entry, and context for the narrator's next reply. Nothing is posted to the chat by itself. |
| V6 | Resistance | The threat still advances daily; Guard orders slow it; each new threat stage creates a visible lead. |
| R1 | Relationship stages | Affinity keeps its five words (hostile, resentful, uncertain, loyal, devoted); tension gets calm / strained / volatile; affection is new (0–100): indifferent / fond / close / smitten. A stage changes only 5 points past its boundary. Shown in the Cast tab and the narrator's context; numbers stay hidden from the narrator. |
| R2 | Thresholds | Detected once per turn (end-of-turn stages against start-of-turn stages). A crossing offers one scene, written by one small agent call, as a lead through Keep / Set aside. At most one offer per reply; each crossing offers once per direction; a set-aside offer is not repeated until the stage changes again. Crossing into hostile or volatile can offer a betrayal or confrontation. A high enough affection can cure S4's winter conditioning. |
| L1 | Leads | New fields: destination (a known location), setup, risk (low / real / grave) and reward (intel / item / ally / lead / none). The tracker fills them. Open leads with a destination are map markers; "Follow" travels there and starts the setup scene. On resolve the reward is applied by kind, and the engine checks it matches what the lead promised. Old leads without a destination stay, without a marker. |
| D1 | Downtime | Investigate works a chosen lead (2 sessions resolve it and give its reward). Socialize changes affinity or affection with someone present. Patrol lowers the current location's heat; in villain seasons it becomes Prowl, which turns up a lead to a possible convert. Work advances the civilian-life side beats; in villain seasons it becomes Keep up appearances. Rest is unchanged. Each action posts a narrated action line. |
| O1 | Older chats | Affection starts at indifferent; leads without a destination keep no marker; the player's corruption gets the season's main method as its source only if the stage is above 0; characters already "corrupted" count as converted by the method their card kind matches, else the season villain's method. |

## Steps

| Step | Wave | What | Files | Status |
|---|---|---|---|---|
| 0 | — | Shared contract and this plan | `src/core/phase5-contract.js`, `docs/phase-5-plan.md` | Done |
| 1 | 1 | Method data (held for the user's review) and data fixes | `data/corruption/methods.json`, `src/data/methods.js`, `tools/build-data.mjs`, `data/factions.json`, `data/seasons/s4.json`, `data/form-rules.json`, `docs/adding-a-corruption-method.md` || Done |
| 2 | 1 | Conversion and cures for characters | `src/agents/tracker-ops.js` (fate), `src/data/knights.js`, `src/agents/knight-forms.js`, `src/agents/form-architect.js`, `src/flows/world-tick.js`, `src/state/world-state.js` (conversion), `src/state/migrations.js`, new `src/flows/corruption.js` || Done |
| 3 | 1 | The player's corruption, bad ends and Ascension | `src/state/reducer.js`, `src/combat/combat-state.js`, `src/flows/action-check.js`, `src/agents/bad-end.js`, `src/flows/bad-end.js`, `src/context/descriptors.js`, `src/ui/resource-labels.js`, `src/ui/player-panel.js` || Done |
| 4 | 1 | Relationship stages, affection, thresholds, scene offers, content tone | `src/state/*` (affection), `src/agents/tracker-ops.js` (relationship op), `src/agents/state-tracker.js`, new `src/flows/thresholds.js`, new `src/agents/scene-offer.js`, `src/core/defaults.js`, `src/ui/settings.js`, `src/context/renderer.js`, Cast tab || Done |
| 5 | 1 | Leads: new fields, map markers, Follow, rewards | `src/agents/tracker-ops.js` (lead op), `src/ui/journal.js`, `src/ui/map-panel.js`, `src/ui/leaflet-adapter.js`, `src/ui/shell.js` || Done |
| 6 | 2 | Villain strategy: orders, dawn, Dawn Report, Resistance leads | new `src/flows/orders.js`, `src/data/domain.js`, `src/ui/sensorium.js`, `src/agents/adjudicator.js`, `src/ui/shell.js` || Done |
| 7 | 2 | Downtime tied to the story | `src/flows/downtime.js`, `src/ui/hud.js`, `src/ui/shell.js` || Done |
| 8 | 2 | Methods added in play: draft agent, Codex editor, export | new `src/agents/method-drafter.js`, `src/ui/codex.js`, `src/ui/shell.js` || Done |
| 9 | — | Live check, smoke run, docs | main session | Done |

## Live check (2026-12-10)

Checked live in SillyTavern on the S1 Vaiva chat (restored afterwards):

- Downtime: Investigate (picker, two sessions, the lead resolves), Socialize
  (picker of characters present), Patrol (Neon Docks contested to
  patrolled); each posts its line and the narrator plays it.
- Method drafting: a drafted method reaches the confirm bar; Set aside marks
  the character checked. Helpers of a shipped method are no longer drafted.
- Codex methods: the shipped method is read-only with Copy as JSON; the
  editor validates, saves a player-owned method, and Copy as JSON gives the
  shipped shape.
- Conversion: the tracker proposed a conversion by the player's method on
  the swipe (not on the first reply); Keep moved the character to their
  existing corrupted card on the player's side.
- Strategy layer in a hero season: the Domain tab appears; a Scout order
  resolved at dawn into a lead with a weakness reward; a swipe of the reply
  that crossed dawn kept the result, deleting it undid it, the narrator line
  showed once.
- Leads: the new lead's map marker, popup and Follow (travel, line, arrival).
- 375 px: the Domain tab, the method form and the downtime picker.
- Content tone setting present (Suggestive by default).

Fixed during the check: a stylesheet brace left open by a merge (all phase 5
styles were dropped), the picker layout, invisible Follow buttons, helpers
being drafted methods, a doubled question in the method summary, and old NPC
corruption numbers in the court card.

The smoke run passes (dialogue, travel, swipe, edit, delete; no encounter in
the scene, so that step was skipped).

Unit tests only, not live: villain-season labels (Prowl, Keep up
appearances) and Ascension; Hunt, Guard, Intimidate and failed orders;
Resistance stage leads; threshold scene offers; capture to conversion offer;
cures (including the affection thaw and the return to the own card); bad
ends and Continue as your converted self; Work side-beat progress.
