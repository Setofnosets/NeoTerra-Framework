# Adding a corruption method

A corruption method is a record: who converts people, how, what victims become
and how they are cured. It is data. A method is active whenever its owner is in
the story, and a season needs no corruption list of its own.

## Where methods live

- Shipped methods: `data/corruption/methods.json`, `{ "methods": [ ... ] }`.
  The data build (`node tools/build-data.mjs`, and `--check`) validates it and
  never rewrites it.
- Methods added during play live in the chat (`flags.methods`) and replace a
  shipped method with the same id. Drafting a method in play and the Codex
  editor arrive in a later step; until then edit the JSON file.

## The fields

```json
{
  "id": "winter-rebirth-program",
  "name": "Winter Rebirth Program",
  "ownerId": "s4.ginny.aylesworth.avalanche",
  "helperIds": [],
  "factionId": "ginnys-regime",
  "how": "What the converter does, in words.",
  "requirements": "What has to be true first, in words.",
  "becomes": { "formKind": "coldhearted", "text": "What victims turn into." },
  "cure": { "byIds": [], "how": "Who can undo it, and how." },
  "stageWords": ["chilled", "numbed", "frozen"]
}
```

- `id` is a unique slug (it is made from `name` when left out).
- `ownerId` and every id in `helperIds` and `cure.byIds` must be character ids in
  `data/characters/index.json`. The owner should be a character who is on the
  season's roster, because a method is only in play while its owner is.
- `factionId` is an id from `data/factions.json`, or `null`.
- `how` and `requirements` are plain words. The narrator and the Adjudicator
  respect the requirements ("needs a seduced surrender first", "only on troubled
  civilians", "the victim must be captured").
- `becomes.formKind` is one of `corrupted`, `treated`, `infected`, `coldhearted`,
  `knighted`, `poisoned`, `cleansed`. `becomes.text` says what the victim card
  is like; list any tiers there.
- `cure` is `null` when there is no cure. Otherwise `byIds` names who can cure
  and `how` says how, in words. A thaw through a strong bond, for example, is
  written plainly and the engine links it to high affection.
- `cure.byAffection: true` (optional) marks a cure by a close bond: a victim whose
  affection with the player rises to close or smitten is offered the cure. Use it
  with an empty `byIds` (S4's Winter Rebirth).
- `stageWords` is exactly three words: the player's corruption bar at stage 1,
  2 and 3 while this method is their source.

Text is clipped to the limits in `src/core/phase5-contract.js` (name 60, how 400,
requirements 240, becomes text 280, cure 240, stage word 24); the shipped-data
test fails if anything would be clipped.

## Order

Group methods by season in this order: S1, S1Dark, S2, S3, S4. Within a season
put the **main method first**: `seasonMainMethod` takes the first method in play
whose owner is not the player, and uses it as the source for older chats. In
S1Dark the player is Carol, so her own Knighting is listed first but the first
method aimed at her is the one that becomes her source.

## Form rules

A method's cure should agree with the form rules in `data/form-rules.json`.
Set `permanent` and `reversibleBy` on each rule for the form kind the method
makes: no cure means `permanent: true, reversibleBy: null`; a cure means
`permanent: false` and a `reversibleBy` word such as `antidote`, `lachesis`,
`reclaim`, `hivemind`, `emotional` or `cure`. `sourceFaction` may name the
faction that applies the conversion.

## Tone

Shipped methods are PG-13: suggestive at most, never explicit, in the style of
`data/characters/powers.json`. The "Content tone" setting changes how agents
write conversions (restrained, suggestive by default, or mature, which is direct
and dark but never graphic sexual content); the method text itself stays
PG-13 so any setting can use it.

## Checking

`npm test` runs `tests/corruption-methods-data.test.js`, and
`node tools/build-data.mjs --check` fails with a readable message when an id,
faction or field is wrong.
