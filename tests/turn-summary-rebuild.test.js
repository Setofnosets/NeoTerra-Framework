import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import {
    latestTurnIndex,
    readTimeline,
    statesAround,
    writeMessageDelta,
    writeTimeline,
} from '../src/state/timeline.js';
import { createTimelineController } from '../src/state/timeline-controller.js';
import { diffWorldState, splitToasts } from '../src/ui/toasts.js';
import { emptyTurnSummary, summarizeTurnChange, updateTurnSummary } from '../src/ui/turn-summary.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const shellSource = readFileSync(join(ROOT, 'src/ui/shell.js'), 'utf8');
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');

function makeState() {
    return createWorldState({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'timeline-chat', player: { identity: 'custom' }, now: 1_800_000_000_000,
    });
}

function harness() {
    const context = {
        chat: [],
        chatMetadata: {},
        getCurrentChatId: () => 'timeline-chat',
        saveMetadataDebounced: () => {},
    };
    const store = createWorldStateStore({
        metadata: context.chatMetadata,
        chatId: 'timeline-chat',
        schedule: () => null,
        cancel: () => {},
    });
    const controller = createTimelineController({ getContext: () => context });
    controller.attach(store);
    return { context, store, controller };
}

function narratorMessage(text) {
    return { mes: text, is_user: false, swipe_id: 0, swipes: [text], swipe_info: [{ send_date: `d-${text}`, extra: {} }], extra: {}, send_date: `d-${text}` };
}

function userMessage(text) {
    return { mes: text, is_user: true, extra: {}, send_date: `u-${text}` };
}

/* -------------------------------- timeline lookup ------------------ */

test('statesAround and latestTurnIndex find the latest narrator reply and its before/after', () => {
    const metadata = {};
    writeTimeline(metadata, { base: { n: 0 }, baseIndex: 0 });
    const timeline = readTimeline(metadata);
    const chat = [narratorMessage('one'), userMessage('go'), narratorMessage('two'), userMessage('again')];
    assert.equal(latestTurnIndex(timeline, chat), -1, 'no deltas yet');
    assert.equal(latestTurnIndex(null, chat), -1);
    writeMessageDelta(chat[0], [['s', ['n'], 1]]);
    writeMessageDelta(chat[2], [['s', ['n'], 5]]);
    assert.equal(latestTurnIndex(timeline, chat), 2);
    assert.deepEqual(statesAround(timeline, chat, 2), { before: { n: 1 }, after: { n: 5 } });
    assert.deepEqual(statesAround(timeline, chat, 0), { before: { n: 0 }, after: { n: 1 } });
    assert.equal(statesAround(timeline, chat, 7), null);
    assert.equal(statesAround(null, chat, 0), null);
    // A narrator message without a delta (a swipe still being written) is skipped.
    chat.push(narratorMessage('three'));
    assert.equal(latestTurnIndex(timeline, chat), 2);
});

test('messages before the season base are never the latest turn', () => {
    const metadata = {};
    writeTimeline(metadata, { base: { n: 0 }, baseIndex: 2 });
    const timeline = readTimeline(metadata);
    const chat = [narratorMessage('old'), userMessage('go'), userMessage('start')];
    writeMessageDelta(chat[0], [['s', ['n'], 9]]);
    assert.equal(latestTurnIndex(timeline, chat), -1);
    assert.deepEqual(statesAround(timeline, chat, 0).after, { n: 0 });
});

test('the controller reports the latest turn on the active timeline', () => {
    const { context, store, controller } = harness();
    assert.equal(controller.latestTurn(), null);
    store.setInitial(makeState());
    assert.equal(controller.latestTurn(), null);
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    const afterOne = structuredClone(store.get());
    context.chat.push(userMessage('go'));
    context.chat.push(narratorMessage('two'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'morning' });

    const turn = controller.latestTurn();
    assert.equal(turn.index, 2);
    assert.deepEqual(turn.before, afterOne);
    assert.deepEqual(turn.after, store.get());
    assert.equal(controller.statesAround(0).after.meta.timeOfDay, 'night');

    // Deleting the last reply makes the earlier one the latest turn.
    context.chat.length = 2;
    controller.rollback('delete');
    assert.equal(controller.latestTurn().index, 0);
    assert.deepEqual(controller.latestTurn().after, store.get());
});

/* -------------------------------- summary rebuild ------------------ */

function world(overrides = {}) {
    return {
        schemaVersion: 2,
        seasonId: 's1',
        playerRole: 'hero',
        meta: { turn: 3, storyTurn: 3, inGameDate: '2031-04-12', timeOfDay: 'evening' },
        player: { identity: 'canon', characterId: 'a' },
        characters: {
            a: { charId: 'a', displayName: 'Ava', formId: 'a.base', stamina: { current: 8, max: 10 } },
            b: { charId: 'b', displayName: 'Bo', formId: 'b.base' },
        },
        scene: { locationId: 'loc.bar', present: ['a', 'b'] },
        relationships: [],
        recentEvents: [],
        flags: {},
        ...overrides,
    };
}

test('a summary is rebuilt from the world before and after a reply, routine lines only', () => {
    const before = world();
    const after = world({
        meta: { turn: 4, storyTurn: 4, inGameDate: '2031-04-12', timeOfDay: 'night' },
        recentEvents: [{ turn: 4, summary: 'The bar falls quiet.', tags: [] }],
    });
    const summary = summarizeTurnChange(before, after, { key: 'turn:6', chatId: 'chat-1' });
    assert.equal(summary.key, 'turn:6');
    assert.equal(summary.chatId, 'chat-1');
    assert.equal(summary.carry, false);
    assert.deepEqual(summary.items.map((item) => item.text), ['Time: Evening → Night', 'The bar falls quiet.']);
    // Same lines the live turn would show.
    const live = updateTurnSummary(emptyTurnSummary('chat-1'), splitToasts(diffWorldState(before, after)).routine, { key: 'turn:6', chatId: 'chat-1' });
    assert.deepEqual(summary, live);

    // Every kept item is routine: attention toasts are never re-raised.
    for (const item of summary.items) {
        assert.equal(splitToasts([{ id: item.id, type: item.kind, message: item.text }]).attention.length, 0);
    }

    // The next live turn replaces it, as it replaces a live summary.
    const next = updateTurnSummary(summary, [], { key: 'turn:8', chatId: 'chat-1' });
    assert.equal(next.key, 'turn:8');
    assert.deepEqual(next.items, []);
});

test('a reply that changed nothing, or missing worlds, rebuild an empty summary', () => {
    assert.deepEqual(summarizeTurnChange(world(), world(), { key: 'turn:2', chatId: 'chat-1' }).items, []);
    assert.deepEqual(summarizeTurnChange(null, world(), { key: 'turn:2' }), emptyTurnSummary(null));
    assert.equal(summarizeTurnChange(world(), null, { chatId: 'c' }).chatId, 'c');
});

test('the shell rebuilds the summary after a rollback instead of clearing it', () => {
    const rollback = shellSource.slice(shellSource.indexOf('function handleWorldRollback'));
    const body = rollback.slice(0, rollback.search(/\r?\n}\r?\n/));
    assert.match(body, /turnSummary = rebuildTurnSummary\(live\)/);
    assert.doesNotMatch(body, /turnSummary = emptyTurnSummary\(\)/);
    assert.match(shellSource, /key: `turn:\$\{turn\.index\}`/);
    assert.match(shellSource, /worldTimeline\?\.latestTurn\?\.\(\)/);
});
