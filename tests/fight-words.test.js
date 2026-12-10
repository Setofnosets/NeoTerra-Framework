import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { conditionLevel, describeFight } from '../src/context/descriptors.js';
import { renderContext } from '../src/context/renderer.js';
import { buildHudView, renderHudMarkup } from '../src/ui/hud.js';
import { buildStateTrackerPrompt } from '../src/agents/state-tracker.js';
import { cloneDefaults } from '../src/core/defaults.js';
import { FIGHT_ROUND_CAP, resolveCheck } from '../src/flows/action-check.js';
import { normalizeAdjudication } from '../src/core/attempt-contract.js';
import { createWorldStateStore } from '../src/state/store.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

function seeded() {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'fight-words', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'fight-words', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    return store.get();
}

function fightState(combat = {}, player = {}) {
    const base = seeded();
    const ids = Object.keys(base.characters)
        .filter((id) => base.characters[id].alive !== false && base.characters[id].controlledBy !== 'player')
        .slice(0, 1);
    return {
        ...base,
        player: { ...base.player, ...player },
        meta: { ...base.meta, inCombat: true },
        scene: {
            ...base.scene,
            combat: {
                id: 'combat-words',
                kind: 'skirmish',
                stakes: 'Keep the bridge',
                locationId: base.scene.locationId,
                participants: ['player', ...ids],
                sides: { player: 'a', ...Object.fromEntries(ids.map((id) => [id, 'b'])) },
                round: 0,
                maxRounds: FIGHT_ROUND_CAP,
                status: 'active',
                edges: { player: [], opponents: [] },
                failStreak: 0,
                injuries: [],
                log: [],
                ...combat,
            },
        },
    };
}

const DIGIT = /\d/;

/* ------------------------------------------------------------------ */
/* conditionLevel                                                       */
/* ------------------------------------------------------------------ */

test('conditionLevel cuts at half and a fifth, and reads a bad resource as fresh', () => {
    assert.equal(conditionLevel({ current: 100, max: 100 }), 'fresh');
    assert.equal(conditionLevel({ current: 50, max: 100 }), 'fresh');
    assert.equal(conditionLevel({ current: 49, max: 100 }), 'strained');
    assert.equal(conditionLevel({ current: 20, max: 100 }), 'strained');
    assert.equal(conditionLevel({ current: 19, max: 100 }), 'spent');
    assert.equal(conditionLevel({ current: 0, max: 100 }), 'spent');
    assert.equal(conditionLevel(null), 'fresh');
    assert.equal(conditionLevel({ current: 5, max: 0 }), 'fresh');
});

/* ------------------------------------------------------------------ */
/* describeFight                                                        */
/* ------------------------------------------------------------------ */

test('no fight, no words', () => {
    const idle = describeFight(seeded());
    assert.equal(idle.active, false);
    assert.deepEqual(idle.lines, []);
    assert.equal(describeFight(null).active, false);
});

test('an even fight says so; edges name who has the upper hand', () => {
    const even = describeFight(fightState());
    assert.equal(even.active, true);
    assert.deepEqual(even.lines, ['Neither side has the upper hand yet.']);
    assert.equal(even.danger, 'none');

    const edged = describeFight(fightState({
        edges: {
            player: [{ id: 'p1-1', text: 'A foothold on the roof.' }, { id: 'p1-2', text: 'a clear lane to the exit' }],
            opponents: [{ id: 'o1-1', text: 'they know the alley' }],
        },
    }));
    assert.ok(edged.lines.includes('You have the upper hand: a foothold on the roof; a clear lane to the exit.'));
    assert.ok(edged.lines.includes('They have the upper hand: they know the alley.'));
    assert.equal(edged.danger, 'pressed');
});

test('the narrator voice talks about the player, not "you"', () => {
    const state = fightState({ edges: { player: [{ id: 'p1-1', text: 'cover behind the van' }], opponents: [] } });
    const player = describeFight(state, { perspective: 'player' });
    assert.ok(player.lines.includes('The player has the upper hand: cover behind the van.'));
    assert.doesNotMatch(player.text, /\byou\b/i);
});

test('three failures in a row is one slip from the end; two serious injuries plus their edge too', () => {
    const streak = describeFight(fightState({ failStreak: 2 }));
    assert.equal(streak.danger, 'critical');
    assert.ok(streak.lines.includes('One more slip could finish you.'));
    assert.equal(describeFight(fightState({ failStreak: 1 })).danger, 'pressed');

    const hurt = describeFight(fightState({
        injuries: [{ text: 'Cracked ribs', serious: true }],
        edges: { player: [], opponents: [{ id: 'o1-1', text: 'a clear shot' }] },
    }));
    assert.equal(hurt.hurt, 'badly');
    assert.equal(hurt.danger, 'critical');
    assert.ok(hurt.lines.includes('You are badly hurt: cracked ribs.'));
    assert.ok(hurt.lines.includes('One more slip could finish you.'));
    assert.deepEqual(hurt.injuries, [{ text: 'Cracked ribs', serious: true }]);

    // A serious injury alone, with no opposing edge, is hurt but not at the brink.
    const alone = describeFight(fightState({ injuries: [{ text: 'Cracked ribs', serious: true }] }));
    assert.equal(alone.hurt, 'badly');
    assert.equal(alone.danger, 'none');

    const light = describeFight(fightState({ injuries: [{ text: 'Cut forearm', serious: false }] }));
    assert.equal(light.hurt, 'hurt');
    assert.ok(light.lines.includes('You are hurt: cut forearm.'));
});

test('a serious injury carried from an earlier fight still counts', () => {
    const carried = describeFight(fightState(
        { edges: { player: [], opponents: [{ id: 'o1-1', text: 'the high ground' }] } },
        { injuries: ['Broken hand (serious)'] },
    ));
    assert.equal(carried.hurt, 'badly');
    assert.equal(carried.danger, 'critical');
    assert.ok(carried.lines.includes('You are badly hurt: broken hand.'));
});

test('worn resources show as plain words', () => {
    const tired = describeFight(fightState({}, {
        stamina: { current: 10, max: 100 },
        willpower: { current: 40, max: 100 },
    }));
    assert.ok(tired.lines.includes('You are spent.'));
    assert.ok(tired.lines.some((line) => /^Your will is /.test(line)));
    const fresh = describeFight(fightState({}, {
        stamina: { current: 100, max: 100 },
        willpower: { current: 100, max: 100 },
    }));
    assert.ok(!fresh.lines.some((line) => /spent|winded|worn|Your will/.test(line)));
});

test('a fight is never described with a digit, whatever its state', () => {
    const states = [
        fightState(),
        fightState({ failStreak: 2, round: 7 }),
        fightState({
            failStreak: 1,
            round: 11,
            injuries: [{ text: 'Cracked ribs', serious: true }, { text: 'Cut forearm', serious: false }],
            edges: {
                player: [{ id: 'p3-1', text: 'a moment of advantage' }],
                opponents: [{ id: 'o2-1', text: 'the upper hand' }],
            },
        }),
        fightState({}, { stamina: { current: 1, max: 100 }, willpower: { current: 3, max: 6 } }),
    ];
    for (const state of states) {
        for (const perspective of ['you', 'player']) {
            const words = describeFight(state, { perspective });
            assert.doesNotMatch(words.text, DIGIT, words.text);
        }
    }
});

/* ------------------------------------------------------------------ */
/* The narrator's combat block                                          */
/* ------------------------------------------------------------------ */

function blockText(result, id) {
    return result.blocks.find((block) => block.id === id)?.text ?? null;
}

test('the narrator sees the fight in words: edges, injuries and the last attempt, with no digits', () => {
    const state = fightState({
        round: 3,
        failStreak: 1,
        injuries: [{ text: 'Cracked ribs', serious: true }],
        edges: {
            player: [{ id: 'p2-1', text: 'a foothold on the roof' }],
            opponents: [{ id: 'o3-1', text: 'a clear line at you' }],
        },
        log: [
            { round: 2, attempt: 'Shove him off the ledge', odds: 'risky', roll: 71, outcome: 'cost', kind: 'setup' },
            { round: 3, attempt: 'Rush the door', odds: 'desperate', roll: 88, outcome: 'failure', kind: 'finisher' },
        ],
    });
    const text = blockText(renderContext(state, { settings: cloneDefaults(), descriptive: true }), 'combat');
    assert.ok(text);
    assert.match(text, /The player has the upper hand: a foothold on the roof/);
    assert.match(text, /The opposition has the upper hand: a clear line at you/);
    assert.match(text, /The player is badly hurt: cracked ribs/);
    assert.match(text, /Last attempt: Rush the door — it failed\./);
    assert.doesNotMatch(text, /Round:|tier|margin|risk|odds|roll/i);
    assert.doesNotMatch(text, DIGIT, 'no number anywhere in the combat block');
});

test('an old fight without a log still renders, in words', () => {
    const state = fightState();
    const text = blockText(renderContext(state, { settings: cloneDefaults() }), 'combat');
    assert.match(text, /Neither side has the upper hand yet/);
    assert.doesNotMatch(text, /Last attempt/);
    assert.doesNotMatch(text, DIGIT);
});

test('the narrator sees learned techniques next to the base powers', () => {
    const base = seeded();
    const state = {
        ...base,
        player: {
            ...base.player,
            powers: [{ name: 'Static Burst', type: 'attack', cost: 'stamina', description: 'A burst of charge.' }],
            learnedPowers: [
                { name: 'Chain Arc', description: 'The burst arcs to a second target.', type: 'attack', cost: 'stamina', extendsPower: null },
                { name: 'Grounded', description: 'Steadier footing.', extendsPower: 'Static Burst' },
            ],
        },
    };
    const text = blockText(renderContext(state, { settings: cloneDefaults() }), 'player');
    assert.match(text, /Static Burst/);
    assert.match(text, /Chain Arc/);
    assert.match(text, /Learned: Steadier footing/);
});

/* ------------------------------------------------------------------ */
/* The state tracker and the HUD                                        */
/* ------------------------------------------------------------------ */

test('the state tracker reads the attempt log instead of the removed actions', () => {
    const state = fightState({
        log: [{ round: 1, attempt: 'Slam the shutter on him', odds: 'risky', roll: 33, outcome: 'success', kind: 'setup' }],
    });
    const prompt = buildStateTrackerPrompt({ state, message: 'The shutter slams.', recentMessages: [] });
    const text = typeof prompt === 'string' ? prompt : (prompt.prompt ?? prompt.user ?? JSON.stringify(prompt));
    assert.match(text, /## Combat/);
    assert.match(text, /Last attempt: Slam the shutter on him — success/);
    assert.doesNotMatch(text, /Round: \d/);
    assert.doesNotMatch(text, /tier|contract/i);
});

test('the HUD shows a fight block in words, only during a fight', () => {
    const idle = buildHudView({ state: seeded(), season, registry, locations: null });
    assert.equal(idle.fight, null);
    assert.doesNotMatch(renderHudMarkup(idle), /data-neoterra-hud-fight/);

    const state = fightState({
        failStreak: 2,
        edges: { player: [], opponents: [{ id: 'o1-1', text: 'a wall at your back' }] },
    });
    const view = buildHudView({ state, season, registry, locations: null });
    assert.equal(view.fight.danger, 'critical');
    const markup = renderHudMarkup(view);
    assert.match(markup, /data-neoterra-hud-fight/);
    assert.match(markup, /They have the upper hand: a wall at your back\./);
    assert.match(markup, /One more slip could finish you\./);
    const fightBlock = markup.slice(markup.indexOf('data-neoterra-hud-fight'), markup.indexOf('</section>', markup.indexOf('data-neoterra-hud-fight')));
    assert.doesNotMatch(fightBlock.replace(/<[^>]*>/g, ' '), DIGIT);
});

test('a resolved attempt feeds the words: a failure gives them the upper hand', () => {
    const base = fightState();
    const adjudication = normalizeAdjudication({
        odds: 'desperate',
        reason: 'A long shot.',
        kind: 'finisher',
        strain: 'body',
        stakes: { success: 'He goes down.', failure: 'He pins you against the wall.' },
    }, { inFight: true });
    const result = resolveCheck({
        state: base,
        attempt: { text: 'Take him down now', source: 'message', approach: null },
        adjudication,
        random: () => 0.999,
    });
    assert.equal(result.record.outcome, 'failure');
    const next = { ...base, scene: { ...base.scene, combat: { ...base.scene.combat, ...result.combatPatch } } };
    const words = describeFight(next);
    assert.ok(words.lines.some((line) => /^They have the upper hand: he pins you against the wall/.test(line)), words.text);
    assert.doesNotMatch(words.text, DIGIT);
});
