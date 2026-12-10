import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import {
    applyOps,
    readMessageDelta,
    readMessageSnapshot,
    readTimeline,
    reanchorDeltas,
    rebuildState,
    writeMessageDelta,
    writeMessageSnapshot,
    writeTimeline,
} from '../src/state/timeline.js';
import { createTimelineController } from '../src/state/timeline-controller.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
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

/* -------------------------------- late background changes ---------- */

test('an anchored clock change survives a newer reply that set the clock', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    controller.markTurnProcessed(0);
    context.chat.push(userMessage('I wait.'));
    context.chat.push(narratorMessage('two'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'morning' });
    controller.markTurnProcessed(2);

    // A background pass analysed reply one and fixes the clock late.
    const handle = controller.anchorTo(0);
    store.dispatch({ type: 'TICK_TIME', turns: 0, storyTurns: 0, timeOfDay: 'dusk' });
    handle.release();

    const timeline = readTimeline(context.chatMetadata);
    assert.equal(store.get().meta.timeOfDay, 'dusk');
    assert.deepEqual(rebuildState(timeline, context.chat), store.get());
    assert.equal(rebuildState(timeline, context.chat, 0).meta.timeOfDay, 'dusk');
    assert.equal(controller.wasTurnProcessed(0), true);
    assert.equal(controller.wasTurnProcessed(2), true, 'the newer reply keeps its turn marker');
    assert.equal(readMessageDelta(context.chat[1]), null, 'the player line still has no delta');

    // The newer reply's own recording continues from the corrected world.
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    assert.deepEqual(rebuildState(timeline, context.chat), store.get());

    // Deleting the newer messages keeps the background result.
    context.chat.length = 1;
    controller.rollback('delete');
    assert.equal(store.get().meta.timeOfDay, 'dusk');
});

test('an anchored event survives newer replies that appended to the same log', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'ADD_EVENT', summary: 'First reply event.' });
    context.chat.push(userMessage('Next.'));
    context.chat.push(narratorMessage('two'));
    store.dispatch({ type: 'ADD_EVENT', summary: 'Second reply event.' });
    context.chat.push(userMessage('And then.'));
    context.chat.push(narratorMessage('three'));
    store.dispatch({ type: 'ADD_EVENT', summary: 'Third reply event.' });

    const handle = controller.anchorTo(0);
    store.dispatch({ type: 'ADD_EVENT', summary: 'Found late by a background pass.' });
    handle.release();

    const timeline = readTimeline(context.chatMetadata);
    const live = store.get();
    assert.deepEqual(live.recentEvents.map((event) => event.summary).slice(-4), [
        'First reply event.', 'Second reply event.', 'Third reply event.', 'Found late by a background pass.',
    ]);
    assert.deepEqual(rebuildState(timeline, context.chat), live);
    assert.ok(rebuildState(timeline, context.chat, 0).recentEvents
        .some((event) => event.summary.startsWith('Found late')));

    controller.rollback('swipe');
    assert.deepEqual(store.get(), live);
});

test('rewriting later deltas handles a season base inside the chat and messages without a delta', () => {
    const metadata = {};
    writeTimeline(metadata, { base: { clock: 'day', log: ['a'], meta: { turn: 0 } }, baseIndex: 1 });
    const timeline = readTimeline(metadata);
    const chat = [userMessage('pre'), narratorMessage('one'), userMessage('go'), narratorMessage('two'), narratorMessage('three')];
    writeMessageDelta(chat[1], [['s', ['clock'], 'dusk'], ['a', ['log'], ['b']]], { turn: true });
    writeMessageDelta(chat[3], [['s', ['clock'], 'night'], ['a', ['log'], ['c']]], { turn: true });
    writeMessageDelta(chat[4], [['s', ['meta', 'turn'], 2]]);
    writeMessageSnapshot(chat[3], rebuildState(timeline, chat, 3), 3);
    const live = rebuildState(timeline, chat);

    const ops = [['s', ['clock'], 'dawn'], ['a', ['log'], ['late']]];
    const result = reanchorDeltas(timeline, chat, 1, ops, { finalState: applyOps(live, ops) });
    const rebuilt = rebuildState(timeline, chat);
    assert.deepEqual(rebuilt, applyOps(live, ops));
    assert.deepEqual(result.state, rebuilt);
    assert.deepEqual(result.preState, rebuildState(timeline, chat, chat.length - 2));
    assert.equal(readMessageDelta(chat[2]), null, 'a message without a delta stays without one');
    assert.equal(readMessageDelta(chat[0]), null);
    assert.equal(readMessageDelta(chat[3]).turn, true);
    assert.equal(readMessageDelta(chat[4]).turn, undefined);
    assert.equal(readMessageSnapshot(chat[3], 3), null, 'snapshots after the anchor are dropped');

    // The anchor must be on the timeline.
    assert.equal(reanchorDeltas(timeline, chat, 0, ops), null);
    assert.equal(reanchorDeltas(timeline, chat, 9, ops), null);
});

test('rewriting later deltas without a final state still replays to the changed world', () => {
    const metadata = {};
    writeTimeline(metadata, { base: { n: 0, list: [1] }, baseIndex: 0 });
    const timeline = readTimeline(metadata);
    const chat = [narratorMessage('one'), narratorMessage('two')];
    writeMessageDelta(chat[0], [['s', ['n'], 1]]);
    writeMessageDelta(chat[1], [['a', ['list'], [2]]]);
    const result = reanchorDeltas(timeline, chat, 0, [['a', ['list'], [9]]]);
    // The late append lands at the end of the live log, after the newer one.
    assert.deepEqual(rebuildState(timeline, chat), { n: 1, list: [1, 2, 9] });
    assert.deepEqual(result.preState, { n: 1, list: [1, 9] });
});
