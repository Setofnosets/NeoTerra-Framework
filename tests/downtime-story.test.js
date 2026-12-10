import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    HEAT_LADDER,
    buildDowntimePlan,
    createDowntimeFlow,
    downtimeActionsFor,
    downtimeNeeds,
    prowlCandidates,
    resolveDowntimeAlias,
} from '../src/flows/downtime.js';
import { INVESTIGATE_SESSIONS } from '../src/core/phase5-contract.js';
import { isBeatCompleted } from '../src/data/beats.js';
import { createWorldStateStore } from '../src/state/store.js';
import { buildHudView, renderHudMarkup } from '../src/ui/hud.js';
import { paletteActionsFor } from '../src/ui/command-palette.js';
import { buildDowntimePickerModel, renderDowntimePickerMarkup } from '../src/ui/downtime-picker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const seasons = { s1: readJson('data/seasons/s1.json'), s1dark: readJson('data/seasons/s1dark.json') };
const CONTEXT = { registry, factions, locations, formGroups, formRules };
const NOW = 1700000000000;

function makeStore(seasonId = 's1', player = { identity: 'custom', displayName: 'Alex' }) {
    const store = createWorldStateStore({
        metadata: {}, chatId: `story-${seasonId}`, storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT, now: () => NOW,
    });
    store.seed({
        season: seasons[seasonId], registry, factions, locations, formGroups, formRules, chatId: `story-${seasonId}`, player, now: NOW,
    });
    return store;
}

function flowFor(store, seasonId = 's1') {
    return createDowntimeFlow({ store, season: seasons[seasonId], getSettings: () => ({}), now: () => NOW });
}

function withFlags(store, flags) {
    const state = store.get();
    store.replace({ ...state, flags: { ...state.flags, ...flags } });
}

const lead = (extra = {}) => ({
    id: 'dock-ledger',
    title: 'The dock ledger',
    detail: 'Someone keeps a second set of books.',
    status: 'open',
    createdTurn: 0,
    setup: 'A night clerk guards the ledger.',
    risk: 'real',
    reward: { kind: 'item', text: 'A ledger with names in it', itemName: 'Dock ledger' },
    source: 'tracker',
    sessions: 0,
    ...extra,
});

const noDigits = (text) => assert.doesNotMatch(text, /\d/, text);

test('Investigate asks for a lead when there are open ones, and is generic with none', () => {
    const store = makeStore();
    const generic = buildDowntimePlan({ actionId: 'investigate', state: store.get(), season: seasons.s1 });
    assert.equal(generic.ok, true);
    assert.equal(downtimeNeeds(store.get(), 'investigate').pick, null);
    withFlags(store, { leads: [lead()] });
    const needs = downtimeNeeds(store.get(), 'investigate');
    assert.equal(needs.pick, 'lead');
    assert.equal(needs.options[0].id, 'dock-ledger');
    assert.equal(buildDowntimePlan({ actionId: 'investigate', state: store.get(), season: seasons.s1 }).reason, 'needs-lead');
    assert.equal(buildDowntimePlan({ actionId: 'investigate', state: store.get(), season: seasons.s1, leadId: 'nope' }).reason, 'unknown-lead');
});

test('Investigate adds a session, then resolves the lead and pays its reward', async () => {
    const store = makeStore();
    withFlags(store, { leads: [lead()] });
    const flow = flowFor(store);
    const first = await flow.perform('investigate', { leadId: 'dock-ledger' });
    assert.equal(first.ok, true);
    assert.equal(first.label, 'Downtime: Investigate — The dock ledger');
    let current = store.get().flags.leads.find((entry) => entry.id === 'dock-ledger');
    assert.equal(current.sessions, 1);
    assert.equal(current.status, 'open');
    assert.equal((store.get().flags.inventory ?? []).length, 0);

    const second = await flow.perform('investigate', { leadId: 'dock-ledger' });
    assert.equal(second.ok, true);
    current = store.get().flags.leads.find((entry) => entry.id === 'dock-ledger');
    assert.equal(current.sessions, INVESTIGATE_SESSIONS);
    assert.equal(current.status, 'resolved');
    assert.equal(current.resolvedTurn, store.get().meta.turn - 1);
    assert.match(current.resolution, /dock ledger/i);
    assert.deepEqual(store.get().flags.inventory.map((item) => item.name), ['Dock ledger']);
    assert.match(second.directive, /settled/);
    assert.match(second.directive, /Something to find/);
    // A resolved lead no longer shows in the picker.
    assert.equal(downtimeNeeds(store.get(), 'investigate').pick, null);
});

test('a lead that promised nothing resolves without a reward', async () => {
    const store = makeStore();
    withFlags(store, { leads: [lead({ reward: { kind: 'none', text: '' }, sessions: 1 })] });
    const result = await flowFor(store).perform('investigate', { leadId: 'dock-ledger' });
    assert.equal(result.ok, true);
    assert.equal(store.get().flags.leads[0].status, 'resolved');
    assert.equal((store.get().flags.inventory ?? []).length, 0);
});

test('Socialize needs someone present and applies the deltas for a custom persona', async () => {
    const store = makeStore();
    const target = store.get().scene.present[0];
    const needs = downtimeNeeds(store.get(), 'socialize');
    assert.equal(needs.pick, 'character');
    assert.deepEqual(needs.options.map((entry) => entry.id), [target]);
    assert.equal(buildDowntimePlan({ actionId: 'socialize', state: store.get(), season: seasons.s1 }).reason, 'needs-target');
    assert.equal(buildDowntimePlan({ actionId: 'socialize', state: store.get(), season: seasons.s1, characterId: 'ghost' }).reason, 'unknown-target');

    const result = await flowFor(store).perform('socialize', { characterId: target });
    assert.equal(result.ok, true);
    const event = result.events.find((entry) => entry.type === 'PLAYER_RELATIONSHIP_DELTA');
    assert.deepEqual(
        [event.withCharacterId, event.affinityDelta, event.tensionDelta, event.affectionDelta],
        [target, 5, -5, 5],
    );
    const record = store.get().player.relationships.find((entry) => entry.withCharacterId === target);
    assert.equal(record.affinity, 5);
    assert.equal(record.affection, 5);
    assert.equal(record.tension, -5);
    assert.equal(result.label, `Downtime: Socialize — ${store.get().characters[target].displayName}`);
});

test('Socialize uses the canon relationship delta for a canon player', async () => {
    const store = makeStore('s1', { identity: 'canon', characterId: 's1.aurelia.longshot' });
    const state = store.get();
    const other = Object.keys(state.characters).find((id) => id !== 's1.aurelia.longshot');
    store.replace({ ...state, scene: { ...state.scene, present: ['s1.aurelia.longshot', other] } });
    assert.deepEqual(downtimeNeeds(store.get(), 'socialize').options.map((entry) => entry.id), [other]);
    const result = await flowFor(store).perform('socialize', { characterId: other });
    assert.equal(result.ok, true);
    const event = result.events.find((entry) => entry.type === 'RELATIONSHIP_DELTA');
    assert.equal(event.a, 's1.aurelia.longshot');
    assert.equal(event.b, other);
    const record = store.get().relationships.find((entry) => [entry.a, entry.b].includes(other) && [entry.a, entry.b].includes('s1.aurelia.longshot'));
    assert.equal(record.affinity, 5);
    assert.equal(record.affection, 5);
    assert.equal(record.tension, -5);
});

test('Socialize is unavailable with nobody present', async () => {
    const store = makeStore();
    const state = store.get();
    store.replace({ ...state, scene: { ...state.scene, present: [] } });
    const needs = downtimeNeeds(store.get(), 'socialize');
    assert.equal(needs.pick, null);
    assert.match(needs.unavailable, /Nobody is here/);
    const result = await flowFor(store).perform('socialize', { characterId: 's1.aurelia.longshot' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'nobody-present');
    assert.equal(store.get().meta.turn, state.meta.turn);
    const view = buildHudView({ state: store.get(), season: seasons.s1 });
    assert.match(view.downtimeActions.find((entry) => entry.id === 'socialize').hint, /Nobody is here/);
});

test('Patrol lowers the heat one step down the ladder and stops at peaceful', async () => {
    assert.deepEqual([...HEAT_LADDER], ['hostile', 'contested', 'patrolled', 'peaceful']);
    const store = makeStore();
    const here = store.get().scene.locationId;
    const setStatus = (status) => {
        const state = store.get();
        store.replace({ ...state, locations: { ...state.locations, [here]: { ...state.locations[here], status } } });
    };
    setStatus('hostile');
    const flow = flowFor(store);
    const seen = [];
    for (let index = 0; index < 4; index += 1) {
        const result = await flow.perform('patrol');
        assert.equal(result.ok, true);
        seen.push(store.get().locations[here].status);
    }
    assert.deepEqual(seen, ['contested', 'patrolled', 'peaceful', 'peaceful']);
    setStatus('locked');
    await flow.perform('patrol');
    assert.equal(store.get().locations[here].status, 'locked');
});

test('Prowl turns up a possible convert as a lead, by how dangerous they look', async () => {
    const store = makeStore('s1dark');
    assert.equal(store.get().playerRole, 'villain');
    const pool = prowlCandidates(store.get());
    assert.ok(pool.length > 0);
    for (const id of pool) {
        const character = store.get().characters[id];
        assert.notEqual(character.side, 'villain');
        assert.ok(!character.conversion);
        assert.ok(store.get().locations[character.locationId]);
    }
    const result = await flowFor(store, 's1dark').perform('patrol');
    assert.equal(result.ok, true);
    assert.equal(result.action.label, 'Prowl');
    const made = store.get().flags.leads.find((entry) => entry.source === 'prowl');
    assert.ok(made);
    assert.equal(made.status, 'open');
    assert.equal(made.reward.kind, 'none');
    assert.ok(pool.includes(made.id.replace(/^prowl-/, '')));
    const who = store.get().characters[made.id.replace(/^prowl-/, '')];
    assert.equal(made.destinationId, who.locationId);
    assert.match(made.setup, /is often alone near .+ after dark\./);
    assert.ok(['low', 'real', 'grave'].includes(made.risk));
    assert.match(result.label, /^Downtime: Prowl — /);
});

test('Prowl rates danger from the powers a person has', () => {
    const state = structuredClone(makeStore('s1dark').get());
    const [id] = prowlCandidates(state);
    const risk = (powers) => {
        const next = structuredClone(state);
        next.characters[id].powers = powers;
        // Only this one is a candidate.
        for (const other of prowlCandidates(next).filter((entry) => entry !== id)) {
            next.characters[other].side = 'villain';
        }
        const plan = buildDowntimePlan({ actionId: 'patrol', state: next, season: seasons.s1dark });
        return plan.flags.leads.find((entry) => entry.source === 'prowl').risk;
    };
    assert.equal(risk([]), 'low');
    assert.equal(risk([{ type: 'sense' }, { type: 'movement' }]), 'real');
    assert.equal(risk([{ type: 'attack' }, { type: 'control' }]), 'grave');
});

test('Prowl with no candidate says so and only writes the generic Journal event', async () => {
    const store = makeStore('s1dark');
    const state = structuredClone(store.get());
    for (const id of prowlCandidates(state)) {
        state.characters[id].conversion = { methodId: 'm', ownerId: 'player', turn: 0 };
    }
    store.replace(state);
    assert.equal(prowlCandidates(store.get()).length, 0);
    const result = await flowFor(store, 's1dark').perform('patrol');
    assert.equal(result.ok, true);
    assert.match(result.directive, /finds no one/);
    assert.equal((store.get().flags.leads ?? []).filter((entry) => entry.source === 'prowl').length, 0);
    assert.ok(store.get().recentEvents.some((event) => event.tags.includes('downtime') && event.tags.includes('patrol')));
});

test('Work moves a civilian side beat and completes it on the second session', async () => {
    const store = makeStore();
    const flow = flowFor(store);
    const beat = seasons.s1.canonBeats.find((entry) => entry.id === 's1.side.docks-favor');
    assert.equal(isBeatCompleted(beat, store.get()), false);
    const first = await flow.perform('work');
    assert.equal(first.ok, true);
    assert.equal(store.get().flags.sideBeatProgress['s1.side.docks-favor'], 1);
    assert.equal(first.label, 'Downtime: Work — A Favor at the Docks');
    assert.equal(isBeatCompleted(beat, store.get()), false);
    const second = await flow.perform('work');
    assert.equal(store.get().flags.sideBeatProgress['s1.side.docks-favor'], 2);
    assert.equal(isBeatCompleted(beat, store.get()), true);
    assert.match(second.directive, /brings it to a close/);
});

test('Keep up appearances advances the villain side beats', async () => {
    const store = makeStore('s1dark');
    const result = await flowFor(store, 's1dark').perform('work');
    assert.equal(result.ok, true);
    assert.equal(result.action.label, 'Keep up appearances');
    assert.equal(store.get().flags.sideBeatProgress['s1dark.side.knight-proving'], 1);
    assert.match(result.directive, /keeps up appearances/);
});

test('Work with no side beat in reach is just a shift', async () => {
    const store = makeStore();
    const state = store.get();
    store.replace({ ...state, meta: { ...state.meta, turn: 500 } });
    const result = await flowFor(store).perform('work');
    assert.equal(result.ok, true);
    assert.equal(store.get().flags.sideBeatProgress, undefined);
});

test('villain seasons name Prowl and Keep up appearances everywhere', () => {
    const hero = makeStore('s1').get();
    const villain = makeStore('s1dark').get();
    const names = (state) => Object.fromEntries(downtimeActionsFor(state).map((action) => [action.id, action.label]));
    assert.equal(names(hero).patrol, 'Patrol');
    assert.equal(names(hero).work, 'Work');
    assert.equal(names(villain).patrol, 'Prowl');
    assert.equal(names(villain).work, 'Keep up appearances');

    const view = buildHudView({ state: villain, season: seasons.s1dark, registry, locations });
    assert.deepEqual(view.downtimeActions.map((action) => action.label).slice(2, 6), ['Prowl', 'Investigate', 'Socialize', 'Keep up appearances']);
    assert.match(renderHudMarkup(view), /Keep up appearances/);

    const palette = Object.fromEntries(paletteActionsFor(villain).map((action) => [action.id, action]));
    assert.equal(palette.patrol.label, 'Prowl');
    assert.equal(palette.work.label, 'Keep up appearances');
    assert.match(palette.patrol.command, /prowl/);
    assert.equal(paletteActionsFor(hero).find((action) => action.id === 'patrol').label, 'Patrol');

    assert.equal(resolveDowntimeAlias('Prowl'), 'patrol');
    assert.equal(resolveDowntimeAlias('keep up appearances'), 'work');
    assert.equal(resolveDowntimeAlias('rest'), 'rest');
    assert.equal(resolveDowntimeAlias('dance'), null);
});

test('every action line and directive is words only', async () => {
    for (const seasonId of ['s1', 's1dark']) {
        const store = makeStore(seasonId);
        const state = store.get();
        withFlags(store, { leads: [lead({ id: 'a-lead', title: 'The old ledger' })] });
        for (const action of ['rest', 'train', 'patrol', 'investigate', 'socialize', 'work']) {
            const plan = buildDowntimePlan({
                actionId: action,
                state: store.get(),
                season: seasons[seasonId],
                leadId: 'a-lead',
                characterId: state.scene.present[0],
            });
            assert.equal(plan.ok, true, `${seasonId}:${action}`);
            assert.ok(plan.directive.length > 20, action);
            noDigits(plan.directive);
            noDigits(plan.label);
            assert.match(plan.label, /^Downtime: /);
        }
    }
});

test('the picker model and markup carry words and escape text', () => {
    const model = buildDowntimePickerModel({
        kind: 'lead',
        options: [{ id: 'x', title: 'A <b>lead</b>', place: 'Neon Docks', progress: 'Not started' }],
    });
    assert.equal(model.title, 'Which lead will you work?');
    const markup = renderDowntimePickerMarkup(model);
    assert.match(markup, /data-neoterra-downtime-choice="x"/);
    assert.match(markup, /A &lt;b&gt;lead&lt;\/b&gt;/);
    assert.match(markup, /Neon Docks · Not started/);
    assert.equal(buildDowntimePickerModel({ kind: 'character', options: [] }).title, 'Who will you spend time with?');
});
