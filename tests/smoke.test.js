import test from 'node:test';
import assert from 'node:assert/strict';

import { judgeEncounterCheck, pickEncounterApproach, runSmoke, waitForReply } from '../src/debug/smoke.js';

const lastStep = (result) => result.steps.filter((entry) => entry.step !== 'cleanup').at(-1);

/** A tiny simulated chat + world that behaves like the timeline should. */
function fakeWorld({ breakDelete = false, leak = false, noNeighbours = false, encounter = 'open', noRoll = false } = {}) {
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
    if (encounter) {
        hooks.encounter = () => (encounter === 'none'
            ? { visible: false }
            : {
                visible: true,
                context: encounter === 'combat' ? 'fight' : 'encounter',
                key: 'enc.1',
                chips: [
                    { id: 'talk', enabled: encounter !== 'talk-tried' },
                    { id: 'avoid', enabled: encounter !== 'avoid-tried' },
                    { id: 'engage', enabled: false },
                ],
            });
        hooks.encounterAction = async (id) => {
            history.push(snapshot());
            const record = { approach: id, key: 'enc.1', chance: 70, label: 'likely', roll: 42, outcome: 'success', cost: null };
            state.flags.encounter = { checks: { 'enc.1': { [id]: record } } };
            state.meta.turn += 1;
            chat.push({
                is_user: true,
                mes: `*[${id}]*`,
                extra: { neoterra: { action: { kind: 'encounter', directives: [{ text: 'Engine check' }] }, ...(noRoll ? {} : { check: record }) } },
            });
            chat.push(reply('You slip past.'));
        };
    }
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
        ['cleanup', true],
    ]);
    assert.equal(result.ok, true);
    // The encounter step really runs now (it was a skipped placeholder).
    const last = lastStep(result);
    assert.equal(last.skipped, undefined);
    assert.equal(last.detail.approach, 'talk');
    assert.equal(last.detail.roll, 42);
    assert.equal(last.detail.outcome, 'success');
    assert.equal(last.detail.undone, true);
});

test('no encounter in the scene skips the encounter step with a reason, not a pass', async () => {
    const { hooks } = fakeWorld({ encounter: 'none' });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    const last = lastStep(result);
    assert.equal(last.step, 'encounter');
    assert.equal(last.skipped, true);
    assert.equal(last.detail.reason, 'no encounter in the scene');
});

test('without encounter hooks the step is skipped with a reason', async () => {
    const { hooks } = fakeWorld({ encounter: null });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(lastStep(result).skipped, true);
    assert.equal(lastStep(result).detail.reason, 'no encounter hooks');
});

test('a check with no roll on the action line fails the encounter step', async () => {
    const { hooks } = fakeWorld({ noRoll: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    const last = lastStep(result);
    assert.equal(last.step, 'encounter');
    assert.equal(last.ok, false);
    assert.ok(last.detail.problems.includes('no roll recorded on the action line'));
});

test('a check that deleting does not take back fails the encounter step', async () => {
    const { hooks } = fakeWorld();
    let deletes = 0;
    const original = hooks.deleteLast;
    hooks.deleteLast = async (count) => {
        deletes += 1;
        if (deletes === 2) {
            hooks.getChat().splice(-count, count);
            return;
        }
        await original(count);
    };
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(lastStep(result).ok, false);
    assert.equal(lastStep(result).detail.undone, false);
});

test('pickEncounterApproach prefers the Talk chip, falls back to Avoid, explains a skip', () => {
    assert.deepEqual(pickEncounterApproach({ visible: false }), { approach: null, reason: 'no encounter in the scene' });
    assert.equal(pickEncounterApproach({ visible: true, context: 'scene', chips: [] }).approach, null);
    assert.match(pickEncounterApproach({ visible: true, context: 'fight', chips: [] }).reason, /fight is running/);
    const chips = (talk, avoid) => [{ id: 'talk', enabled: talk }, { id: 'avoid', enabled: avoid }];
    assert.equal(pickEncounterApproach({ visible: true, context: 'encounter', chips: chips(true, true) }).approach, 'talk');
    assert.equal(pickEncounterApproach({ visible: true, context: 'encounter', chips: chips(false, true) }).approach, 'avoid');
    assert.match(pickEncounterApproach({ visible: true, context: 'encounter', chips: chips(false, false) }).reason, /already tried/);
});

test('judgeEncounterCheck needs the roll on the action line, in state, and a narration after it', () => {
    const check = { approach: 'talk', key: 'k', roll: 7, outcome: 'cost', chance: 40 };
    const chat = [
        { is_user: false, mes: 'Before.' },
        { is_user: true, mes: '*[Talk]*', extra: { neoterra: { action: { directives: [{ text: 'x' }] }, check } } },
        { is_user: false, mes: 'They listen, for a price.' },
    ];
    const state = { flags: { encounter: { checks: { k: { talk: check } } } } };
    assert.equal(judgeEncounterCheck({ chat, state, length: 1, approach: 'talk' }).ok, true);
    const noState = judgeEncounterCheck({ chat, state: {}, length: 1, approach: 'talk' });
    assert.ok(noState.problems.includes('roll not recorded in the world state'));
    const noReply = judgeEncounterCheck({ chat: chat.slice(0, 2), state, length: 1, approach: 'talk' });
    assert.ok(noReply.problems.includes('no narration right after the action line'));
});

test('a delete that does not roll the world back fails the delete step', async () => {
    const { hooks } = fakeWorld({ breakDelete: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.ok, false);
    assert.equal(lastStep(result).step, 'delete');
    assert.equal(lastStep(result).ok, false);
});

test('frame text leaking into a reply fails the dialogue step and stops the run', async () => {
    const { hooks } = fakeWorld({ leak: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(lastStep(result).step, 'dialogue');
    assert.equal(lastStep(result).ok, false);
});

test('no reachable location fails travel with a reason', async () => {
    const { hooks } = fakeWorld({ noNeighbours: true });
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(lastStep(result).step, 'travel');
    assert.equal(lastStep(result).detail.reason, 'no reachable location');
});

test('waitForReply times out when no reply arrives', async () => {
    const hooks = { getChat: () => [{ is_user: true }], isSettled: () => true, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    assert.equal(await waitForReply(hooks, { afterLength: 0, timeoutMs: 30, pollMs: 5, settleMs: 0 }), false);
});

test('cleanup removes the dialogue exchange and restores the turn', async () => {
    const { hooks, chat, state } = fakeWorld();
    const result = await runSmoke(hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.steps.at(-1).step, 'cleanup');
    assert.equal(chat.length, 1);
    assert.equal(state.meta.turn, 1);
});

test('cleanup also runs after a failed step, and keep skips it', async () => {
    const failed = fakeWorld({ noNeighbours: true });
    const result = await runSmoke(failed.hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1 });
    assert.equal(result.ok, false);
    assert.equal(result.steps.at(-1).step, 'cleanup');
    assert.equal(failed.chat.length, 1);
    const kept = fakeWorld();
    const keptResult = await runSmoke(kept.hooks, { timeoutMs: 1000, settleMs: 0, pollMs: 1, keep: true });
    assert.equal(keptResult.steps.some((entry) => entry.step === 'cleanup'), false);
    assert.equal(kept.chat.length, 3);
});
