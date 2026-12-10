import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    abandonTraining,
    addTrainingSession,
    buildTechniqueOp,
    clearTraining,
    isTrainingFacility,
    mentorCandidates,
    readTraining,
    retryTraining,
    sessionsNeeded,
    setTrainingStatus,
    startTraining,
    TECHNIQUE_PENDING_TURNS,
} from '../src/flows/training.js';
import { buildDowntimePlan, createDowntimeFlow } from '../src/flows/downtime.js';
import {
    addPendingOps,
    applyOps,
    describeOp,
    expirePendingOps,
    normalizeOp,
    normalizeTechniqueOp,
    planOps,
    resolvePendingOp,
} from '../src/agents/tracker-ops.js';
import { effectivePowers } from '../src/core/attempt-contract.js';
import { refreshCanonPowers } from '../src/state/migrations.js';
import { createWorldStateStore } from '../src/state/store.js';
import { buildPlayerSheet, buildTrainingCard, playerPowers, renderPlayerPanelMarkup } from '../src/ui/player-panel.js';
import { buildTrainingPromptModel, readTrainingPromptValues, renderTrainingPromptMarkup } from '../src/ui/training-prompt.js';
import { validateWorldState } from '../src/state/world-state.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

function makeStore(player = { identity: 'custom', displayName: 'Alex' }) {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'training-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'training-test', player, now: 1700000000000,
    });
    return store;
}

const TECHNIQUE = {
    name: 'Shared Cloak',
    description: 'The cloak stretches to cover one person standing beside you. It tires you twice as fast.',
    type: 'defense',
    cost: 'stamina',
    extendsPower: 'Light cloak',
};

/** A present non-player character (for mentors). */
function withPresent(state) {
    const id = Object.keys(state.characters).find((key) => key !== state.player.characterId);
    return { id, state: { ...state, scene: { ...state.scene, present: [id] } } };
}

test('facility rule: names, tags, descriptions and faction bases; not hospitals or plazas', () => {
    const at = (location, extra = {}) => ({ scene: { locationId: 'x' }, locations: { x: { id: 'x', ...location } }, ...extra });
    assert.equal(isTrainingFacility(at({ name: 'Hero Training Grounds', tags: [] })), true);
    assert.equal(isTrainingFacility(at({ name: 'Iron Dojo', tags: [] })), true);
    assert.equal(isTrainingFacility(at({ name: 'Annex', tags: ['sparring-hall'] })), true, 'a hyphenated tag still counts as a word');
    assert.equal(isTrainingFacility(at({ name: 'Annex', tags: ['gym'] })), true);
    assert.equal(isTrainingFacility(at({ name: 'Lab', description: 'It has a training room in the basement.', tags: [] })), true);
    assert.equal(isTrainingFacility(at({ name: 'HQ', kind: 'base', tags: ['hero-base'] })), true);
    assert.equal(isTrainingFacility(at({ name: 'Clinic', kind: 'facility', tags: ['hero-base'] })), false, 'only kind base counts');
    assert.equal(isTrainingFacility(at({ name: 'General Hospital', kind: 'facility', tags: ['hospital'] })), false);
    assert.equal(isTrainingFacility(at({ name: 'Central Plaza', kind: 'landmark', tags: ['public'] })), false);
    assert.equal(isTrainingFacility(at({ name: 'Strain Lab', tags: [] })), false);
    assert.equal(isTrainingFacility(at({ name: 'Plaza', tags: [] }, { flags: { subScene: { place: 'the old sparring hall' } } })), true);
    assert.equal(isTrainingFacility({}), false);
});

test('facility rule on the real map: only the hero and villain bases', () => {
    const list = Array.isArray(locations) ? locations : (locations.locations ?? Object.values(locations));
    const yes = list.filter((entry) => isTrainingFacility({ scene: { locationId: entry.id }, locations: { [entry.id]: entry } })).map((entry) => entry.id);
    assert.deepEqual(yes.sort(), ['clarity-hq', 'petrabyte-tower', 'renya-shrine']);
});

test('a solo goal needs 3 sessions; a mentor or facility makes it 2', () => {
    assert.equal(sessionsNeeded({}), 3);
    assert.equal(sessionsNeeded({ mentorId: 'someone' }), 2);
    assert.equal(sessionsNeeded({ facility: true }), 2);
    const state = makeStore().get();
    const solo = startTraining(state, { goal: 'Extend my cloak to someone next to me' });
    assert.equal(solo.ok, true);
    assert.deepEqual(readTraining(solo.state), {
        goal: 'Extend my cloak to someone next to me',
        characterId: null,
        mentorId: null,
        facility: false,
        sessions: 0,
        needed: 3,
        startedTurn: state.meta.turn,
        status: 'active',
    });
    const { id, state: crowded } = withPresent(state);
    const mentored = startTraining(crowded, { goal: 'Sharper strikes', mentorId: id });
    assert.equal(mentored.training.mentorId, id);
    assert.equal(mentored.training.needed, 2);
    const refused = startTraining(state, { goal: 'x', mentorId: id });
    assert.equal(refused.reason, 'mentor-not-present');
    const hq = { ...state, scene: { ...state.scene, locationId: 'petrabyte-tower' } };
    assert.equal(startTraining(hq, { goal: 'Focus' }).training.needed, 2);
    assert.equal(startTraining(hq, { goal: 'Focus' }).training.facility, true);
    assert.deepEqual(mentorCandidates(crowded).map((entry) => entry.id), [id]);
});

test('start rejects an empty goal and a second goal', () => {
    const state = makeStore().get();
    assert.equal(startTraining(state, { goal: '   ' }).reason, 'no-goal');
    const started = startTraining(state, { goal: 'Run faster' });
    assert.equal(startTraining(started.state, { goal: 'Another' }).reason, 'already-training');
});

test('sessions count up; the last one moves the goal to writing', () => {
    let state = startTraining(makeStore().get(), { goal: 'Run faster' }).state;
    let step = addTrainingSession(state);
    assert.equal(step.complete, false);
    assert.equal(step.training.sessions, 1);
    step = addTrainingSession(step.state);
    assert.equal(step.complete, false);
    step = addTrainingSession(step.state);
    assert.equal(step.complete, true);
    assert.equal(step.training.status, 'writing');
    assert.equal(addTrainingSession(step.state).reason, 'not-active');
    assert.equal(addTrainingSession(makeStore().get()).reason, 'no-training');
});

test('abandon works while active or failed, never while writing', () => {
    const started = startTraining(makeStore().get(), { goal: 'Run faster' }).state;
    assert.equal(readTraining(abandonTraining(started).state), null);
    const writing = setTrainingStatus(started, 'writing');
    assert.equal(abandonTraining(writing).reason, 'writing');
    const failed = setTrainingStatus(writing, 'failed');
    assert.equal(abandonTraining(failed).ok, true);
    assert.equal(retryTraining(failed).state.flags.training.status, 'writing');
    assert.equal(retryTraining(started).reason, 'not-failed');
});

test('the downtime Train action counts a session toward the goal and says so', async () => {
    const store = makeStore();
    store.replace(startTraining(store.get(), { goal: 'Run faster' }).state);
    const plan = buildDowntimePlan({ actionId: 'train', state: store.get(), season });
    assert.match(plan.summary, /Training toward: Run faster/);
    const flow = createDowntimeFlow({ store, season });
    const first = await flow.perform('train');
    assert.equal(first.ok, true);
    assert.equal(first.training.sessions, 1);
    assert.equal(first.trainingComplete, false);
    assert.equal(readTraining(store.get()).sessions, 1);
    await flow.perform('train');
    const last = await flow.perform('train');
    assert.equal(last.trainingComplete, true);
    assert.equal(readTraining(store.get()).status, 'writing');
    // Other actions and a goal-less Train leave training alone.
    const rest = await flow.perform('rest');
    assert.equal(rest.training, null);
    assert.equal(readTraining(store.get()).sessions, 3);
    const plain = makeStore();
    const flowPlain = createDowntimeFlow({ store: plain, season });
    const result = await flowPlain.perform('train');
    assert.equal(result.ok, true);
    assert.equal(result.training, null);
    assert.equal(readTraining(plain.get()), null);
    assert.equal(validateWorldState(store.get()).ok, true);
});

test('technique op: engine-only, validated, described, never from the tracker', () => {
    const state = makeStore().get();
    const training = { goal: 'Extend my cloak', characterId: null };
    const op = buildTechniqueOp({ training, technique: TECHNIQUE });
    assert.equal(op.kind, 'technique');
    assert.equal(normalizeOp(op, state).reason, 'unknown-kind', 'the tracker path rejects it');
    assert.deepEqual(planOps({ ops: [op], state }).apply, []);
    assert.equal(planOps({ ops: [op], state }).rejected.length, 1);
    const checked = normalizeTechniqueOp(op, state);
    assert.equal(checked.ok, true);
    assert.equal(checked.op.technique.extendsPower, 'Light cloak');
    assert.equal(normalizeTechniqueOp({ ...op, technique: { name: '', description: '' } }, state).ok, false);
    assert.equal(normalizeTechniqueOp({ ...op, characterId: 'nobody' }, state).reason, 'unknown-character:nobody');
    assert.equal(describeOp(checked.op, state), 'Learned: Shared Cloak - The cloak stretches to cover one person standing beside you.');
});

test('keeping a technique adds it to a custom persona and clears the goal', () => {
    let state = startTraining(makeStore().get(), { goal: 'Extend my cloak' }).state;
    state = { ...state, player: { ...state.player, abilities: ['Light cloak'] } };
    const op = normalizeTechniqueOp(buildTechniqueOp({ training: readTraining(state), technique: TECHNIQUE }), state).op;
    state = setTrainingStatus(addPendingOps(state, [op], { ttl: 3 }), 'ready');
    const [pending] = state.flags.pendingOps;
    assert.equal(pending.expiresTurn, state.meta.turn + 1 + TECHNIQUE_PENDING_TURNS, 'a longer wait than routine ops');
    const kept = resolvePendingOp(state, pending.id, true);
    assert.equal(kept.ok, true);
    assert.equal(kept.state.player.learnedPowers.length, 1);
    assert.equal(kept.state.player.learnedPowers[0].learnedTurn, state.meta.turn);
    assert.equal(readTraining(kept.state), null);
    assert.ok(kept.state.recentEvents.some((event) => event.summary === 'You learned Shared Cloak.'));
    const powers = playerPowers(kept.state.player);
    assert.equal(powers.length, 1);
    assert.deepEqual(powers[0].extendedBy, ['Shared Cloak']);
    assert.match(powers[0].description, /Learned: The cloak stretches/);
    assert.equal(validateWorldState(kept.state).ok, true);
    // Learning the same technique twice fails instead of duplicating it.
    const again = applyOps(kept.state, [op]);
    assert.equal(again.failed.length, 1);
});

test('keeping a technique on a canon character stores it on that character', () => {
    const playerId = season.roster[0].characterId;
    const store = makeStore({ identity: 'canon', characterId: playerId });
    let state = startTraining(store.get(), { goal: 'A new trick' }).state;
    assert.equal(readTraining(state).characterId, playerId);
    const independent = { ...TECHNIQUE, name: 'Dust Veil', extendsPower: null, cost: 'none', type: 'utility' };
    const op = normalizeTechniqueOp(buildTechniqueOp({ training: readTraining(state), technique: independent }), state).op;
    state = addPendingOps(state, [op], { ttl: 3 });
    const kept = resolvePendingOp(state, state.flags.pendingOps[0].id, true);
    assert.equal(kept.ok, true);
    const character = kept.state.characters[playerId];
    assert.deepEqual(character.learnedPowers.map((entry) => entry.name), ['Dust Veil']);
    assert.deepEqual(kept.state.player.learnedPowers, character.learnedPowers, 'the player mirror follows the character');
    const learned = effectivePowers(character).find((power) => power.name === 'Dust Veil');
    assert.ok(learned);
    const sheet = buildPlayerSheet({ state: kept.state, season, registry });
    const shown = sheet.powers.find((power) => power.name === 'Dust Veil');
    assert.equal(shown.learned, true);
    assert.match(renderPlayerPanelMarkup(sheet), /neoterra-chip-learned">learned/);
    assert.equal(readTraining(kept.state), null);
});

test('Set aside ends the training without the technique and notes it in the Journal', () => {
    let state = startTraining(makeStore().get(), { goal: 'Extend my cloak' }).state;
    const op = normalizeTechniqueOp(buildTechniqueOp({ training: readTraining(state), technique: TECHNIQUE }), state).op;
    state = setTrainingStatus(addPendingOps(state, [op], { ttl: 3 }), 'ready');
    const result = resolvePendingOp(state, state.flags.pendingOps[0].id, false);
    assert.equal(result.accepted, false);
    assert.equal(readTraining(result.state), null);
    assert.equal(result.state.player.learnedPowers, undefined);
    const events = result.state.recentEvents.map((event) => event.summary);
    assert.ok(events.some((summary) => summary.startsWith('Set aside: Learned: Shared Cloak')));
    assert.ok(events.includes('The training ended without a new technique.'));
});

test('a technique nobody answers lapses and ends the training too', () => {
    let state = startTraining(makeStore().get(), { goal: 'Extend my cloak' }).state;
    const op = normalizeTechniqueOp(buildTechniqueOp({ training: readTraining(state), technique: TECHNIQUE }), state).op;
    state = setTrainingStatus(addPendingOps(state, [op], { ttl: 3 }), 'ready');
    const later = { ...state, meta: { ...state.meta, turn: state.meta.turn + 4 } };
    assert.equal(expirePendingOps(later).lapsed.length, 0, 'still waiting after a routine ttl');
    const late = { ...state, meta: { ...state.meta, turn: state.meta.turn + 1 + TECHNIQUE_PENDING_TURNS } };
    const expired = expirePendingOps(late);
    assert.equal(expired.lapsed.length, 1);
    assert.equal(readTraining(expired.state), null);
});

test('learned powers survive a canon power refresh', () => {
    const learned = [{ name: 'Dust Veil', description: 'A cloud to hide in.', type: 'utility', cost: 'none', extendsPower: null, learnedTurn: 4 }];
    const OLD = [{ name: 'Infinite resources', description: 'Gadgets.', type: 'utility', cost: 'none' }];
    const NEW = [{ name: 'Light cloak', description: 'Bends light.', type: 'defense', cost: 'stamina' }];
    const raw = { characters: { hero: { formId: 'hero.base', powers: OLD, skills: [], learnedPowers: learned } } };
    const result = refreshCanonPowers(raw, { 'hero.base': { powersSource: 'override', powers: NEW, skills: [] } });
    assert.equal(result.changed, true);
    assert.deepEqual(result.state.characters.hero.powers, NEW);
    assert.deepEqual(result.state.characters.hero.learnedPowers, learned);
    assert.deepEqual(effectivePowers(result.state.characters.hero).map((power) => power.name), ['Light cloak', 'Dust Veil']);
});

test('Training card model covers every status', () => {
    const base = startTraining(makeStore().get(), { goal: 'Run faster' }).state;
    assert.equal(buildTrainingCard(makeStore().get()), null);
    const active = buildTrainingCard(addTrainingSession(base).state);
    assert.equal(active.progress, '1 of 3 sessions done');
    assert.equal(active.canAbandon, true);
    assert.equal(active.canRetry, false);
    const writing = buildTrainingCard(setTrainingStatus(base, 'writing'));
    assert.equal(writing.canAbandon, false);
    assert.match(writing.statusLabel, /Working out/);
    const ready = buildTrainingCard(setTrainingStatus(base, 'ready'));
    assert.equal(ready.canAbandon, false, 'use Keep / Set aside instead');
    const failed = buildTrainingCard(setTrainingStatus(base, 'failed'));
    assert.equal(failed.canRetry, true);
    assert.equal(failed.canAbandon, true);
    const { id, state } = withPresent(makeStore().get());
    const mentored = buildTrainingCard(startTraining(state, { goal: 'Sharper', mentorId: id }).state);
    assert.equal(mentored.needed, 2);
    assert.match(mentored.help, /^With /);
    const markup = renderPlayerPanelMarkup(buildPlayerSheet({ state: setTrainingStatus(base, 'failed'), season, registry }));
    assert.match(markup, /data-neoterra-training-action="retry"/);
    assert.match(markup, /data-neoterra-training-action="abandon"/);
    assert.doesNotMatch(renderPlayerPanelMarkup(buildPlayerSheet({ state: makeStore().get(), season, registry })), /data-neoterra-training\b/);
});

test('goal prompt model and values', () => {
    const { id, state } = withPresent(makeStore().get());
    const model = buildTrainingPromptModel(state);
    assert.equal(model.facility, false);
    assert.deepEqual(model.mentors.map((entry) => entry.id), [id]);
    assert.equal(readTrainingPromptValues({ goal: '  ' }, model).ok, false);
    const values = readTrainingPromptValues({ goal: ' Reach  further ', mentorId: id }, model);
    assert.deepEqual([values.goal, values.mentorId, values.needed], ['Reach further', id, 2]);
    assert.equal(readTrainingPromptValues({ goal: 'x', mentorId: 'stranger' }, model).mentorId, null);
    const markup = renderTrainingPromptMarkup(model, { goal: '<b>', error: 'Say it.' });
    assert.match(markup, /&lt;b&gt;/);
    assert.match(markup, /data-neoterra-training-mentor/);
    assert.match(markup, /Just train/);
    assert.doesNotMatch(renderTrainingPromptMarkup({ ...model, mentors: [] }), /data-neoterra-training-mentor/);
});

test('clearTraining is a no-op without a goal', () => {
    const state = makeStore().get();
    assert.equal(clearTraining(state), state);
});

test('mentors come from your side or neutral, never the opposition', async () => {
    const { mentorCandidates } = await import('../src/flows/training.js');
    const state = {
        player: { identity: 'canon', characterId: 'hero' },
        characters: { hero: { side: 'hero' }, ally: { side: 'hero', displayName: 'Ally' }, cat: { side: 'villain' }, sage: { side: 'neutral' } },
        scene: { present: ['hero', 'ally', 'cat', 'sage'] },
    };
    assert.deepEqual(mentorCandidates(state).map((entry) => entry.id), ['ally', 'sage']);
});
