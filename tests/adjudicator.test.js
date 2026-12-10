import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ADJUDICATOR_SCHEMA,
    adjudicationAllowed,
    buildAdjudicatorPrompt,
    createAdjudicator,
} from '../src/agents/adjudicator.js';
import {
    buildTechniquePrompt,
    createTechniqueWriter,
    normalizeTechnique,
} from '../src/agents/technique-writer.js';
import { AgentAbortedError } from '../src/agents/client.js';
import { AGENT_IDS } from '../src/core/constants.js';
import { DEFAULT_SETTINGS } from '../src/core/defaults.js';
import { DEFAULT_AGENT_PROMPTS } from '../src/agents/prompts.js';

function makeState({ fight = false } = {}) {
    return {
        player: {
            identity: 'canon',
            characterId: 'c.hero',
        },
        characters: {
            'c.hero': {
                charId: 'c.hero',
                displayName: 'Hero',
                stamina: { current: 31, max: 100 },
                willpower: { current: 90, max: 100 },
                skills: ['Parkour'],
                injuries: ['Bruised ribs'],
                powers: [{ name: 'Flame Lash', type: 'attack', cost: 'stamina', description: 'A whip of fire.' }],
                learnedPowers: [{ name: 'Cinder Veil', description: 'Smoke cover.', type: 'defense', cost: 'none' }],
            },
            'c.foe': {
                charId: 'c.foe',
                displayName: 'Foe',
                powers: [{ name: 'Iron Skin', type: 'defense', cost: 'none', description: 'Hard as steel.' }],
                weaknesses: [
                    { id: 'water', name: 'Fears water', description: 'Rust spreads.', hint: 'h1' },
                    { id: 'secret-hidden', name: 'Glass jaw', description: 'UNDISCOVERED TEXT', hint: 'h2' },
                ],
            },
        },
        locations: { 'loc.a': { id: 'loc.a', name: 'Dockside', status: 'hostile' } },
        flags: {
            inventory: [
                { name: 'Bolt Cutters', enables: 'cut chain-link', status: 'ok' },
                { name: 'Broken Radio', enables: 'call for help', status: 'damaged' },
            ],
            intel: { weaknesses: { 'c.foe': ['water'] } },
        },
        scene: {
            locationId: 'loc.a',
            present: ['c.foe'],
            encounter: { characterIds: ['c.foe'], threatNames: [] },
            combat: fight ? {
                status: 'active',
                participants: ['c.hero', 'c.foe'],
                sides: { 'c.hero': 'a', 'c.foe': 'b' },
                edges: { player: [{ id: 'e1', text: 'high ground' }], opponents: [{ id: 'o1', text: 'cornered you' }] },
                failStreak: 1,
                stakes: 'the docks',
            } : null,
        },
    };
}

const attempt = { text: 'Lash the pipes and drench him', source: 'free', approach: null };

test('prompt lists powers, gear and only discovered weaknesses, with condition in words', () => {
    const prompt = buildAdjudicatorPrompt({ state: makeState(), attempt });
    assert.match(prompt, /Flame Lash/);
    assert.match(prompt, /Cinder Veil/);
    assert.match(prompt, /Iron Skin/);
    assert.match(prompt, /Bolt Cutters/);
    assert.doesNotMatch(prompt, /Broken Radio/);
    assert.match(prompt, /Fears water/);
    assert.doesNotMatch(prompt, /Glass jaw|UNDISCOVERED/);
    assert.match(prompt, /"body":"strained/);
    assert.match(prompt, /"mind":"fresh/);
    assert.doesNotMatch(prompt, /"current"|\b31\b/);
    assert.match(prompt, /talk, avoid, engage, other/);
});

test('a fight prompt shows edges and fight kinds; a chip pins the kind', () => {
    const fight = buildAdjudicatorPrompt({ state: makeState({ fight: true }), attempt });
    assert.match(fight, /setup, finisher, escape/);
    assert.match(fight, /high ground/);
    assert.match(fight, /cornered you/);
    const chip = buildAdjudicatorPrompt({ state: makeState(), attempt: { text: 'talk', approach: 'talk', source: 'chip' } });
    assert.match(chip, /must be one of: talk\./);
});

test('allowed object carries powers, ok items, discovered weaknesses and edges', () => {
    const scene = adjudicationAllowed({ state: makeState() });
    assert.equal(scene.inFight, false);
    assert.deepEqual(scene.edges, []);
    assert.deepEqual(scene.weaknesses['c.foe'].map((w) => w.id), ['water']);
    assert.ok(scene.powers.some((p) => p.name === 'Cinder Veil'));
    const fight = adjudicationAllowed({ state: makeState({ fight: true }) });
    assert.equal(fight.inFight, true);
    assert.deepEqual(fight.edges.map((e) => e.id), ['e1']);
});

function runnerReturning(value) {
    return { calls: [], async runAgent(request) { this.calls.push(request); return { value }; } };
}

test('adjudicate normalizes through the contract and drops invented references', async () => {
    const runner = runnerReturning({
        odds: 'likely',
        reason: 'Water and fire.',
        kind: 'other',
        powersUsed: ['Flame Lash', 'Mind Blast'],
        itemUsed: 'Broken Radio',
        weaknessId: 'water',
        edgesUsed: ['e1'],
        stakes: { success: 'drenched', failure: 'burned' },
    });
    const adjudicator = createAdjudicator({ runner, getSettings: () => DEFAULT_SETTINGS });
    const result = await adjudicator.adjudicate({ state: makeState(), attempt });
    assert.equal(result.ok, true);
    assert.equal(result.fallback, undefined);
    assert.equal(result.adjudication.odds, 'likely');
    assert.deepEqual(result.adjudication.powersUsed, ['Flame Lash']);
    assert.equal(result.adjudication.itemUsed, null);
    assert.equal(result.adjudication.weaknessId, 'water');
    assert.equal(result.adjudication.weaknessOf, 'c.foe');
    assert.deepEqual(result.adjudication.edgesUsed, []);
    assert.equal(runner.calls[0].agentId, 'adjudicator');
});

test('adjudicate falls back when disabled, failing or invalid', async () => {
    const disabled = createAdjudicator({
        runner: runnerReturning({}),
        getSettings: () => ({ agents: { adjudicator: { enabled: false } } }),
    });
    const off = await disabled.adjudicate({ state: makeState(), attempt });
    assert.equal(off.ok, true);
    assert.equal(off.fallback, true);
    assert.equal(off.reason, 'disabled');
    assert.equal(off.adjudication.odds, 'risky');
    assert.equal(off.adjudication.fallback, true);

    const boom = createAdjudicator({
        runner: { runAgent: async () => { throw new Error('net'); } },
        getSettings: () => DEFAULT_SETTINGS,
    });
    assert.equal((await boom.adjudicate({ state: makeState(), attempt })).reason, 'error');

    const junk = createAdjudicator({ runner: runnerReturning({ odds: 'great' }), getSettings: () => DEFAULT_SETTINGS });
    const invalid = await junk.adjudicate({ state: makeState({ fight: true }), attempt });
    assert.equal(invalid.reason, 'invalid-output');
    assert.equal(invalid.adjudication.kind, 'setup');

    const timeout = createAdjudicator({
        runner: { runAgent: async () => { throw new AgentAbortedError('t', { timedOut: true }); } },
        getSettings: () => DEFAULT_SETTINGS,
    });
    assert.equal((await timeout.adjudicate({ state: makeState(), attempt })).fallback, true);
});

test('adjudicate resolves aborted without throwing, and a chip pins the kind', async () => {
    const aborting = createAdjudicator({
        runner: { runAgent: async () => { throw new AgentAbortedError('x'); } },
        getSettings: () => DEFAULT_SETTINGS,
    });
    assert.deepEqual(await aborting.adjudicate({ state: makeState(), attempt }), { ok: false, reason: 'aborted' });

    const pinned = createAdjudicator({
        runner: runnerReturning({ odds: 'risky', reason: 'r', kind: 'other' }),
        getSettings: () => DEFAULT_SETTINGS,
    });
    const result = await pinned.adjudicate({ state: makeState(), attempt: { text: 'talk', approach: 'talk', source: 'chip' } });
    assert.equal(result.adjudication.kind, 'talk');
});

test('both agents are registered with defaults and prompts', () => {
    for (const id of ['adjudicator', 'techniqueWriter']) {
        assert.ok(AGENT_IDS.includes(id));
        assert.equal(DEFAULT_SETTINGS.agents[id].enabled, true);
        assert.equal(DEFAULT_SETTINGS.agents[id].cadence, 'onRequest');
        assert.ok(DEFAULT_AGENT_PROMPTS[id].length > 50);
    }
    assert.equal(DEFAULT_SETTINGS.agents.adjudicator.temperature, 0.3);
    assert.equal(DEFAULT_SETTINGS.agents.adjudicator.maxTokens, 600);
    assert.ok(ADJUDICATOR_SCHEMA.required.includes('odds'));
});

test('normalizeTechnique validates type, cost, lengths and extendsPower', () => {
    const powers = [{ name: 'Flame Lash' }];
    const t = normalizeTechnique({
        name: 'Searing Coil', description: 'x'.repeat(400), type: 'bogus', cost: 'gold', extendsPower: 'flame lash',
    }, { powers });
    assert.equal(t.type, 'utility');
    assert.equal(t.cost, 'none');
    assert.equal(t.description.length, 200);
    assert.equal(t.extendsPower, 'Flame Lash');
    assert.equal(normalizeTechnique({ name: 'A', description: 'Fine text here', type: 'attack', cost: 'stamina', extendsPower: 'Nope' }, { powers }).extendsPower, null);
    assert.equal(normalizeTechnique({ name: '', description: 'x' }), null);
    assert.equal(normalizeTechnique('str'), null);
});

test('technique writer prompt and run', async () => {
    const prompt = buildTechniquePrompt({ state: makeState(), characterId: 'c.hero', goal: 'Control fire better', sessions: 3, mentor: 'c.foe' });
    assert.match(prompt, /Flame Lash/);
    assert.match(prompt, /Control fire better/);
    const runner = runnerReturning({ name: 'Coil', description: 'Fire that bends around cover.', type: 'attack', cost: 'stamina', extendsPower: 'Flame Lash' });
    const writer = createTechniqueWriter({ runner, getSettings: () => DEFAULT_SETTINGS });
    const ok = await writer.write({ state: makeState(), characterId: 'c.hero', goal: 'g' });
    assert.equal(ok.ok, true);
    assert.equal(ok.technique.extendsPower, 'Flame Lash');

    const bad = createTechniqueWriter({ runner: runnerReturning({ name: '' }), getSettings: () => DEFAULT_SETTINGS });
    assert.deepEqual(await bad.write({ state: makeState(), characterId: 'c.hero', goal: 'g' }), { ok: false, reason: 'invalid-output' });
    const boom = createTechniqueWriter({ runner: { runAgent: async () => { throw new Error('x'); } }, getSettings: () => DEFAULT_SETTINGS });
    assert.equal((await boom.write({ state: makeState(), characterId: 'c.hero', goal: 'g' })).ok, false);
    const abort = createTechniqueWriter({ runner: { runAgent: async () => { throw new AgentAbortedError('x'); } }, getSettings: () => DEFAULT_SETTINGS });
    assert.equal((await abort.write({ state: makeState(), characterId: 'c.hero', goal: 'g' })).reason, 'aborted');
});
