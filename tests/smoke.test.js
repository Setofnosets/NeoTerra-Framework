import test from 'node:test';
import assert from 'node:assert/strict';

import { runSmoke, waitForReply } from '../src/debug/smoke.js';

/** A tiny simulated chat + world that behaves like the timeline should. */
function fakeWorld({ breakDelete = false, leak = false, noNeighbours = false } = {}) {
    const history = [];
    const state = {
        scene: { locationId: 'plaza' },
        meta: { turn: 1, storyTurn: 0, timeOfDay: 'evening' },
        flags: { clock: { minutesBank: 0 } },
    };
    const chat = [{ is_user: false, mes: 'Opening.', extra: { neoterra: { delta: { swipe: 0 } } } }];
    const snapshot = () => JSON.parse(JSON.stringify(state));
    const reply = (text) => ({ is_user: false, mes: text, swipes: [text], swipe_id: 0, extra: { neoterra: { delta: { swipe: 0 } } } });
    const hooks = {
        getChat: () => chat,
        getState: () => state,
        send: (text) => {
            history.push(snapshot());
            chat.push({ is_user: true, mes: text });
            state.meta.turn += 1;
            state.flags.clock.minutesBank += 5;
            chat.push(reply(leak ? 'Location changed: nowhere' : 'She answers.'));
        },
        travel: async (to) => {
            history.push(snapshot());
            chat.push({ is_user: true, mes: '*[Travel]*', extra: { neoterra: { action: { directives: [{ text: 'arrive' }] } } } });
            state.scene.locationId = to;
            state.meta.turn += 1;
            chat.push(reply('You arrive.'));
            return { ok: true };
        },
        neighbours: async () => (noNeighbours ? [] : ['docks']),
        swipe: () => {
            const last = chat[chat.length - 1];
            last.swipes.push('Another arrival.');
            last.swipe_id = last.swipes.length - 1;
            last.extra.neoterra.delta.swipe = last.swipe_id;
        },
        edit: async (index, text) => { chat[index].mes = text; },
        deleteLast: async (count) => {
            chat.splice(chat.length - count, count);
            if (!breakDelete) {
                Object.assign(state, history.pop());
            }
        },
        isSettled: () => true,
        sleep: async () => {},
    };
    return { hooks, chat, state };
}

test('the smoke run passes every step on a world that rolls back correctly', async () => {
    const { hooks } = fakeWorld();
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.deepEqual(result.steps.map((entry) => [entry.step, entry.ok]), [
        ['world', true],
        ['dialogue', true],
        ['travel', true],
        ['swipe', true],
        ['edit', true],
        ['delete', true],
        ['encounter', true],
    ]);
    assert.equal(result.ok, true);
    assert.equal(result.steps.at(-1).skipped, true);
});

test('a delete that does not roll the world back fails the delete step', async () => {
    const { hooks } = fakeWorld({ breakDelete: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.ok, false);
    assert.equal(result.steps.at(-1).step, 'delete');
    assert.equal(result.steps.at(-1).ok, false);
});

test('frame text leaking into a reply fails the dialogue step and stops the run', async () => {
    const { hooks } = fakeWorld({ leak: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.steps.at(-1).step, 'dialogue');
    assert.equal(result.steps.at(-1).ok, false);
});

test('no reachable location fails travel with a reason', async () => {
    const { hooks } = fakeWorld({ noNeighbours: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.steps.at(-1).step, 'travel');
    assert.equal(result.steps.at(-1).detail.reason, 'no reachable location');
});

test('waitForReply times out when no reply arrives', async () => {
    const hooks = { getChat: () => [{ is_user: true }], isSettled: () => true, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    assert.equal(await waitForReply(hooks, { afterLength: 0, timeoutMs: 30, pollMs: 5, settleMs: 0 }), false);
});
