import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createGenerationInterceptor,
    injectDirectives,
    isContextMessage,
    stripLegacySceneFrames,
    NARRATION_RULES,
} from '../src/context/interceptor.js';
import { buildSceneChatMessage } from '../src/ui/chat-output.js';
import { trackWorldWork, waitForWorldIdle, isWorldBusy } from '../src/core/turn-barrier.js';
import { createAgentClient, resetMainRouteHealth } from '../src/agents/client.js';
import { cloneDefaults } from '../src/core/defaults.js';

const silent = { warn() {}, debug() {}, info() {}, error() {} };

function minimalState() {
    return {
        chatId: 'c1',
        seasonId: 's1',
        player: { identity: 'custom', displayName: 'Player', characterId: null },
        characters: {},
        locations: { 'loc.a': { id: 'loc.a', name: 'Arcade', district: 'Center', factionId: null, status: 'quiet' } },
        factions: {},
        threats: [],
        beats: {},
        badEnds: {},
        relationships: [],
        recentEvents: [],
        scene: { locationId: 'loc.a', present: [], combat: null, framing: 'Rain on the glass.' },
        meta: { turn: 0, inGameDate: '2038-01-01', timeOfDay: 'night', sceneId: 'opening', inCombat: false },
        flags: {},
        log: [],
    };
}

const SETTINGS = { context: { enabled: true, depth: 4, blocks: {} }, contentGate: 'full', contentLimits: {}, tokenBudget: {} };

test('the interceptor drops legacy frames, adds the narration rules, and puts directives last', async () => {
    const legacy = buildSceneChatMessage({ kind: 'travel', text: 'Location changed: A → B', key: 'travel:1' });
    const chat = [
        { is_user: false, mes: 'Earlier narration.' },
        legacy,
        {
            is_user: true,
            mes: '*[Travel → B]*',
            extra: { neoterra: { action: { kind: 'travel', open: false, directives: [{ kind: 'travel', text: 'You arrive at B.\n\nIt is raining.' }] } } },
        },
    ];
    const intercept = createGenerationInterceptor({
        getContext: () => ({ chat, chatMetadata: { neoterra: { worldState: minimalState() } } }),
        getSettings: () => SETTINGS,
        waitForIdle: async () => true,
        log: silent,
    });
    const prompt = chat.slice();
    await intercept(prompt, 4096, () => {}, 'normal');

    assert.ok(!prompt.includes(legacy), 'the legacy frame never reaches the prompt');
    assert.ok(chat.includes(legacy), 'the real chat is untouched');
    const last = prompt[prompt.length - 1];
    assert.ok(isContextMessage(last));
    assert.match(last.mes, /^\[NEOTERRA_DIRECTIVE\]/);
    assert.match(last.mes, /- You arrive at B\. It is raining\./);
    const context = prompt.find((entry) => isContextMessage(entry) && /NEOTERRA_SCENE/.test(entry.mes));
    assert.ok(context.mes.includes(NARRATION_RULES));

    // A second pass (a swipe) replaces rather than duplicates both blocks.
    await intercept(prompt, 4096, () => {}, 'swipe');
    assert.equal(prompt.filter(isContextMessage).length, 2);
});

test('no pending action means no directive block', () => {
    const prompt = [{ is_user: true, mes: 'I look around.' }];
    assert.equal(injectDirectives(prompt, []), null);
    assert.equal(prompt.length, 1);
    assert.equal(stripLegacySceneFrames([{ is_user: true, mes: 'x', extra: { neoterra: { scene: { kind: 'x' } } } }]), 0,
        'a user message is never stripped');
});

test('the interceptor waits for running world work before rendering', async () => {
    let release;
    const work = new Promise((resolve) => { release = resolve; });
    trackWorldWork(work);
    assert.equal(isWorldBusy(), true);
    let rendered = false;
    const intercept = createGenerationInterceptor({
        getContext: () => ({ chat: [], chatMetadata: { neoterra: { worldState: minimalState() } } }),
        getSettings: () => SETTINGS,
        render: () => { rendered = true; return { text: '[NEOTERRA_SCENE]\nx' }; },
        log: silent,
    });
    const pending = intercept([], 4096, () => {}, 'normal');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(rendered, false, 'still waiting for the world');
    release();
    await pending;
    assert.equal(rendered, true);
    assert.equal(await waitForWorldIdle(10), true);
});

test('waitForWorldIdle gives up after its timeout', async () => {
    trackWorldWork(new Promise(() => {}));
    assert.equal(await waitForWorldIdle(15), false);
});

test('the main route sends the connection source and model, and is skipped after it fails', async () => {
    resetMainRouteHealth();
    const mainCalls = [];
    let rawCalls = 0;
    const ctx = {
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'nanogpt', custom_url: '' },
        getChatCompletionModel: () => 'model-x',
        ChatCompletionService: {
            async processRequest(payload) {
                mainCalls.push(payload);
                throw new Error('Response not OK');
            },
        },
        generateRaw: async () => { rawCalls += 1; return '{"ok":true}'; },
    };
    const client = createAgentClient({
        ctx,
        getSettings: () => cloneDefaults(),
        log: null,
        logger: silent,
    });
    const request = { agentId: 'architect', prompt: 'probe' };
    await client.sendAgentRequest(request);
    assert.equal(mainCalls.length, 1);
    assert.equal(mainCalls[0].chat_completion_source, 'nanogpt');
    assert.equal(mainCalls[0].model, 'model-x');
    await client.sendAgentRequest(request);
    assert.equal(mainCalls.length, 1, 'a failed main route is not retried on every call');
    assert.equal(rawCalls, 2);
    resetMainRouteHealth();
});

test('optional agents wait for a profile; the critical path never does', async () => {
    const { isAgentEnabled, describeAgentProfiles, agentProfileId } = await import('../src/agents/availability.js');
    const { resolveAgentConfig } = await import('../src/agents/prompts.js');
    const settings = cloneDefaults();
    assert.equal(isAgentEnabled(settings, 'stateTracker'), true);
    assert.equal(isAgentEnabled(settings, 'storyline'), true);
    for (const id of ['lore', 'auditor', 'newspaper', 'sceneDescriber']) {
        assert.equal(isAgentEnabled(settings, id), false, `${id} waits for a profile`);
    }
    assert.deepEqual(describeAgentProfiles(settings).waiting, ['lore', 'auditor', 'newspaper', 'sceneDescriber']);

    // A shared default unlocks them and becomes every agent's route.
    settings.agentDefaults.connectionProfileId = 'fast-profile';
    assert.equal(isAgentEnabled(settings, 'lore'), true);
    assert.equal(agentProfileId(settings, 'lore'), 'fast-profile');
    assert.equal(resolveAgentConfig(settings, 'stateTracker').connectionProfileId, 'fast-profile');
    settings.agents.stateTracker.connectionProfileId = 'own';
    assert.equal(resolveAgentConfig(settings, 'stateTracker').connectionProfileId, 'own');

    // Turning the rule off restores the old behaviour; the toggle still wins.
    settings.agentDefaults.connectionProfileId = '';
    settings.agentDefaults.optionalNeedProfile = false;
    assert.equal(isAgentEnabled(settings, 'lore'), true);
    settings.agents.lore.enabled = false;
    assert.equal(isAgentEnabled(settings, 'lore'), false);
});
