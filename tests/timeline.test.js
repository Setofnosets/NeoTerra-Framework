import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWorldState } from '../src/state/world-state.js';
import { createWorldStateStore } from '../src/state/store.js';
import {
    applyOps,
    diffState,
    SNAPSHOT_INTERVAL,
    nearestSnapshotIndex,
    readMessageDelta,
    readMessageSnapshot,
    readTimeline,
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

/* -------------------------------- diff/patch ----------------------- */

test('diffState/applyOps round-trip objects, deletions, and nested arrays', () => {
    const prev = { a: 1, b: { c: 2, d: [1, 2, 3] }, gone: true, list: [{ x: 1 }, { x: 2 }] };
    const next = { a: 2, b: { c: 2, d: [1, 2, 3, 4] }, added: { y: 'z' }, list: [{ x: 1 }, { x: 5 }] };
    const ops = diffState(prev, next);
    assert.deepEqual(applyOps(prev, ops), next);
    assert.deepEqual(prev.a, 1, 'input is not mutated');
    assert.ok(ops.some((op) => op[0] === 'a'), 'append is compact');
    assert.ok(ops.some((op) => op[0] === 'd' && op[1].join('.') === 'gone'));
});

test('a capped log that drops from the front diffs as a trim', () => {
    const prev = { log: [1, 2, 3, 4] };
    const next = { log: [3, 4, 5] };
    const ops = diffState(prev, next);
    assert.deepEqual(ops, [['t', ['log'], 2, [5]]]);
    assert.deepEqual(applyOps(prev, ops), next);
});

test('identical states produce no ops', () => {
    const state = makeState();
    assert.deepEqual(diffState(state, structuredClone(state)), []);
});

test('a real world-state change is small and replays exactly', () => {
    const prev = makeState();
    const next = structuredClone(prev);
    next.meta.timeOfDay = 'night';
    next.scene.present = [...next.scene.present, 'someone'];
    const ops = diffState(prev, next);
    assert.ok(JSON.stringify(ops).length < 300, 'delta stays small');
    assert.deepEqual(applyOps(prev, ops), next);
});

/* -------------------------------- anchoring ------------------------ */

test('a delta belongs to one swipe; other swipes ignore it', () => {
    const message = { mes: 'a', swipe_id: 0, swipes: ['a'], swipe_info: [{ extra: {} }], extra: {} };
    writeMessageDelta(message, [['s', ['x'], 1]]);
    assert.deepEqual(readMessageDelta(message).ops, [['s', ['x'], 1]]);
    assert.deepEqual(message.swipe_info[0].extra.neoterra.delta.ops, [['s', ['x'], 1]]);
    // A new swipe that copied the old extra must not inherit the delta.
    message.swipes.push('b');
    message.swipe_info.push({ extra: structuredClone(message.extra) });
    message.swipe_id = 1;
    assert.equal(readMessageDelta(message), null);
});

test('rebuildState applies deltas of the active timeline from the base', () => {
    const metadata = {};
    writeTimeline(metadata, { base: { n: 0 }, baseIndex: 1 });
    const chat = [{ mes: 'pre-season' }, { mes: 'one' }, { mes: 'two' }];
    writeMessageDelta(chat[0], [['s', ['n'], 99]]); // before the base: ignored
    writeMessageDelta(chat[1], [['s', ['n'], 1]]);
    writeMessageDelta(chat[2], [['s', ['n'], 2]]);
    const timeline = readTimeline(metadata);
    assert.deepEqual(rebuildState(timeline, chat), { n: 2 });
    assert.deepEqual(rebuildState(timeline, chat, 1), { n: 1 });
    assert.deepEqual(rebuildState(timeline, chat, 0), { n: 0 });
});

/* -------------------------------- controller ----------------------- */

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
    const rollbacks = [];
    const controller = createTimelineController({
        getContext: () => context,
        onRollback: (event) => rollbacks.push(event.reason),
    });
    controller.attach(store);
    return { context, store, controller, rollbacks };
}

function narratorMessage(text) {
    return { mes: text, is_user: false, swipe_id: 0, swipes: [text], swipe_info: [{ send_date: `d-${text}`, extra: {} }], extra: {}, send_date: `d-${text}` };
}

test('season start sets the base; changes anchor to the last message', () => {
    const { context, store } = harness();
    store.setInitial(makeState());
    assert.equal(readTimeline(context.chatMetadata).baseIndex, 0);
    context.chat.push({ mes: '*[story begins]*', is_user: true, extra: {} });
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    assert.ok(readMessageDelta(context.chat[1]).ops.length > 0);
    assert.equal(readMessageDelta(context.chat[0]), null);
});

test('a Director greeting before the season start stays outside the timeline', () => {
    const { context, store, controller } = harness();
    // A new Director chat opens with the card's greeting at index 0.
    context.chat.push(narratorMessage('Neo Terra never really sleeps.'));
    store.setInitial(makeState());
    const timeline = readTimeline(context.chatMetadata);
    assert.equal(timeline.baseIndex, 1, 'the season base sits after the greeting');
    assert.equal(readMessageDelta(context.chat[0]), null);

    const before = store.get().meta.timeOfDay;
    context.chat.push({ mes: '*[story begins]*', is_user: true, extra: {}, send_date: 'u0' });
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    assert.equal(readMessageDelta(context.chat[0]), null);
    assert.ok(readMessageDelta(context.chat[2]).ops.length > 0);

    // Deleting back to the greeting restores the season base, not an error.
    context.chat.length = 1;
    controller.rollback('delete');
    assert.equal(store.get().meta.timeOfDay, before);
    assert.equal(readMessageDelta(context.chat[0]) === null || readMessageDelta(context.chat[0]).ops.length === 0, true);
});

test('a new swipe rolls back its message; swiping back restores it', () => {
    const { context, store, controller, rollbacks } = harness();
    store.setInitial(makeState());
    const before = store.get().meta.timeOfDay;
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    controller.markTurnProcessed(0);
    assert.equal(store.get().meta.timeOfDay, 'night');

    // Swipe right: a fresh swipe with a copied extra.
    const message = context.chat[0];
    message.swipes.push('two');
    message.swipe_info.push({ send_date: 'd-two', extra: structuredClone(message.extra) });
    message.swipe_id = 1;
    controller.rollback('swipe');
    assert.equal(store.get().meta.timeOfDay, before);
    assert.equal(controller.wasTurnProcessed(0), false);
    assert.deepEqual(rollbacks, ['swipe']);

    // The new swipe's turn records its own delta.
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'afternoon' });
    assert.equal(store.get().meta.timeOfDay, 'afternoon');

    // Swipe back to the first one.
    message.swipe_id = 0;
    message.extra = structuredClone(message.swipe_info[0].extra);
    controller.rollback('swipe');
    assert.equal(store.get().meta.timeOfDay, 'night');
    assert.equal(controller.wasTurnProcessed(0), true);
});

test('deleting messages rebuilds the world without their changes', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    context.chat.push({ mes: 'I go', is_user: true, extra: {}, send_date: 'u1' });
    context.chat.push(narratorMessage('two'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'morning' });
    assert.equal(store.get().meta.timeOfDay, 'morning');
    context.chat.length = 1;
    controller.rollback('delete');
    assert.equal(store.get().meta.timeOfDay, 'night');
});

test('revertLast clears the last delta so a re-read can run again', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    const before = store.get().meta.timeOfDay;
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    controller.markTurnProcessed(0);
    controller.revertLast('edit');
    assert.equal(store.get().meta.timeOfDay, before);
    assert.equal(controller.wasTurnProcessed(0), false);
});

test('a legacy chat with a world but no timeline gets a base at its last message', () => {
    const context = {
        chat: [narratorMessage('old')],
        chatMetadata: { neoterra: { worldState: makeState() } },
        getCurrentChatId: () => 'timeline-chat',
        saveMetadataDebounced: () => {},
    };
    const store = createWorldStateStore({ metadata: context.chatMetadata, chatId: 'timeline-chat', schedule: () => null, cancel: () => {} });
    const controller = createTimelineController({ getContext: () => context });
    controller.attach(store);
    assert.equal(readTimeline(context.chatMetadata).baseIndex, 0);
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    assert.ok(readMessageDelta(context.chat[0]).ops.length > 0);
    context.chat[0].swipes.push('new');
    context.chat[0].swipe_info.push({ extra: {} });
    context.chat[0].swipe_id = 1;
    controller.rollback('swipe');
    assert.notEqual(store.get().meta.timeOfDay, 'night');
});

test('an anchored background change lands on the reply it analysed, not the newer message', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    controller.markTurnProcessed(0);

    const anchor = controller.anchorTo(0);
    // The player answers while the background passes still run.
    context.chat.push({ mes: 'I wait.', is_user: true, extra: {}, send_date: 'u1' });
    store.dispatch({ type: 'SET_CLOCK_HOLD', active: true, reason: 'manual' });
    anchor.release();
    assert.equal(readMessageDelta(context.chat[1]), null, 'the player line has no delta');
    assert.ok(readMessageDelta(context.chat[0]).ops.some((op) => op[1].includes('hold')));
    assert.equal(controller.wasTurnProcessed(0), true, 'the turn flag survives the merge');

    // The next reply's delta starts from a world that already has the hold.
    context.chat.push(narratorMessage('two'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'morning' });
    assert.ok(!readMessageDelta(context.chat[2]).ops.some((op) => op[1].includes('hold')));

    // Deleting the newer messages keeps the background result.
    context.chat.length = 1;
    controller.rollback('delete');
    assert.equal(store.get().flags.clock.hold.active, true);
    assert.equal(store.get().meta.timeOfDay, 'night');
});

test('a background change for a reply that was swiped away is dropped', async () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    context.chat.push(narratorMessage('one'));
    store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1, timeOfDay: 'night' });
    const anchor = controller.anchorTo(0);

    const message = context.chat[0];
    message.swipes.push('two');
    message.swipe_info.push({ send_date: 'd-two', extra: structuredClone(message.extra) });
    message.swipe_id = 1;
    controller.rollback('swipe');
    assert.equal(anchor.stale(), true);

    // A late result from the old swipe's passes.
    store.dispatch({ type: 'SET_CLOCK_HOLD', active: true, reason: 'manual' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    anchor.release();
    assert.notEqual(store.get().flags?.clock?.hold?.active, true, 'the stale change was rebuilt away');
    assert.equal(readMessageDelta(context.chat[0]), null);
});


/* -------------------------------- snapshots ------------------------ */

/** Play `count` exchanges, each reply moving the clock one turn. */
function play(context, store, count) {
    for (let index = 0; index < count; index += 1) {
        context.chat.push({ mes: `go ${index}`, is_user: true, extra: {}, send_date: `u${context.chat.length}` });
        context.chat.push(narratorMessage(`r${context.chat.length}`));
        store.dispatch({ type: 'TICK_TIME', turns: 1, storyTurns: 1 });
    }
}

test('a long chat stores a world snapshot every SNAPSHOT_INTERVAL messages', () => {
    const { context, store } = harness();
    store.setInitial(makeState());
    play(context, store, 60);
    const snapshots = context.chat
        .map((message, index) => (readMessageSnapshot(message, index) ? index : null))
        .filter((index) => index !== null);
    assert.ok(snapshots.length >= 2, `snapshots at ${snapshots}`);
    const timeline = readTimeline(context.chatMetadata);
    let previous = timeline.baseIndex - 1;
    for (const index of snapshots) {
        assert.ok(index - previous >= SNAPSHOT_INTERVAL && index - previous <= SNAPSHOT_INTERVAL + 2, `gap ${previous}→${index}`);
        previous = index;
    }
    assert.ok(context.chat.length - 1 - nearestSnapshotIndex(timeline, context.chat, context.chat.length - 1) <= SNAPSHOT_INTERVAL + 2);
    // A rebuild from the snapshot matches the live world.
    assert.deepEqual(rebuildState(timeline, context.chat), store.get());
    // And from the base alone (snapshots removed) too.
    const bare = context.chat.map((message) => {
        const copy = structuredClone(message);
        delete copy.extra?.neoterra?.snapshot;
        return copy;
    });
    assert.deepEqual(rebuildState(timeline, bare), store.get());
});

test('the rebuild starts at the snapshot: earlier deltas are not replayed', () => {
    const base = makeState();
    const chat = [narratorMessage('a'), narratorMessage('b'), narratorMessage('c')];
    const timeline = { baseIndex: 0, base };
    writeMessageDelta(chat[0], [['s', ['meta', 'timeOfDay'], 'garbage-never-replayed']]);
    const atB = { ...base, meta: { ...base.meta, timeOfDay: 'night' } };
    writeMessageSnapshot(chat[1], atB, 1);
    writeMessageDelta(chat[2], diffState(atB, { ...atB, meta: { ...atB.meta, inGameDate: '2037-03-02' } }));
    const rebuilt = rebuildState(timeline, chat);
    assert.equal(rebuilt.meta.timeOfDay, 'night');
    assert.equal(rebuilt.meta.inGameDate, '2037-03-02');
});

test('a snapshot is dropped when its message moves, swipes, or its delta changes', () => {
    const state = makeState();
    const message = narratorMessage('x');
    writeMessageSnapshot(message, state, 5);
    assert.ok(readMessageSnapshot(message, 5));
    assert.equal(readMessageSnapshot(message, 4), null, 'an earlier message was deleted');
    message.swipe_id = 1;
    assert.equal(readMessageSnapshot(message, 5), null, 'another swipe');
    message.swipe_id = 0;
    writeMessageDelta(message, []);
    assert.equal(readMessageSnapshot(message, 5), null, 'the delta was rewritten');
});

test('deleting back past a snapshot rebuilds correctly; an anchored change clears later snapshots', () => {
    const { context, store, controller } = harness();
    store.setInitial(makeState());
    play(context, store, 30);
    const turnAt60 = store.get().meta.turn;
    const snapshotIndex = context.chat.findIndex((message, index) => readMessageSnapshot(message, index));
    assert.ok(snapshotIndex > 0);
    context.chat.length = 21;
    controller.rollback('delete');
    assert.equal(store.get().meta.turn, turnAt60 - 20);

    play(context, store, 30);
    const later = context.chat.findIndex((message, index) => readMessageSnapshot(message, index));
    assert.ok(later > 0);
    const handle = controller.anchorTo(later - 1);
    store.dispatch({ type: 'SET_SCENE_FRAMING', framing: 'Found by a background pass.' });
    handle.release();
    assert.equal(readMessageSnapshot(context.chat[later], later), null);
    const rebuilt = rebuildState(readTimeline(context.chatMetadata), context.chat);
    assert.equal(rebuilt.scene.framing, 'Found by a background pass.');
    assert.deepEqual(rebuilt, store.get());
});
