import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    HUD_ACTIONS,
    HUD_MIN_HEIGHT,
    buildHudView,
    clampHudGeometry,
    renderHudMarkup,
    resolveHudMode,
} from '../src/ui/hud.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(ROOT, 'style.css'), 'utf8');

function worldState(overrides = {}) {
    return {
        schemaVersion: 2,
        seasonId: 's1',
        playerRole: 'hero',
        meta: {
            turn: 7,
            storyTurn: 5,
            inGameDate: '2031-04-12',
            timeOfDay: 'evening',
            inCombat: false,
        },
        scene: { locationId: 'central-plaza', present: ['s1.vaiva.vaiva', 's1.kai'] },
        locations: { 'central-plaza': { name: 'Central Plaza' } },
        characters: {
            's1.vaiva.vaiva': {
                charId: 's1.vaiva.vaiva',
                displayName: 'Vaiva',
                formId: 's1.vaiva.vaiva',
                status: 'active',
                stamina: { current: 8, max: 10 },
                willpower: { current: 3, max: 6 },
                corruption: { stage: 1, progress: 30 },
            },
            's1.kai': {
                charId: 's1.kai',
                displayName: 'Kai',
                status: 'active',
            },
        },
        threats: [
            {
                id: 's1.main.clarity',
                name: 'The Clarity Signal',
                rank: 'main',
                status: 'active',
                stage: 1,
                stages: ['whisper', 'broadcast', 'dominion'],
                progress: 42,
            },
        ],
        beats: { 's1.opening.first-move': { status: 'open', deadlineTurns: 9 } },
        badEnds: {},
        relationships: [],
        recentEvents: [{ turn: 3, summary: 'Vaiva was spotted at the plaza.' }],
        player: { identity: 'canon', characterId: 's1.vaiva.vaiva' },
        flags: {},
        ...overrides,
    };
}

const season = {
    id: 's1',
    title: 'Season 1 — Emergence',
    era: '2031',
    premise: 'The city wakes up to something new.',
    canonBeats: [
        { id: 's1.opening.first-move', title: 'First Move', act: 'opening', order: 10 },
    ],
};

test('buildHudView summarizes the live world and hides on no world', () => {
    const view = buildHudView({ state: worldState(), season });
    assert.ok(view);
    assert.equal(view.visible, true);
    assert.equal(view.title, 'Season 1 — Emergence');
    assert.equal(view.act, 'opening');
    assert.equal(view.location.name, 'Central Plaza');
    assert.equal(view.player.name, 'Vaiva');
    assert.equal(view.threat.name, 'The Clarity Signal');
    assert.equal(view.beat.title, 'First Move');
    assert.equal(view.beat.deadline.label, '4 turns left');
    assert.deepEqual(view.resources.map((resource) => resource.id), ['stamina', 'willpower']);
    assert.equal(view.resources[0].percent, 80);
    assert.equal(view.corruption.progress, 30);
    assert.deepEqual(view.present.map((entry) => entry.name), ['Kai']);

    assert.equal(buildHudView({ state: null, season }), null);
});

test('the HUD exposes gameplay actions only', () => {
    const view = buildHudView({ state: worldState(), season });
    const ids = view.actions.map((action) => action.id);
    assert.deepEqual(ids, ['map', 'characters', 'player', 'journal', 'newspaper']);
    for (const forbidden of ['settings', 'export', 'import', 'agents', 'diagnostics']) {
        assert.equal(ids.includes(forbidden), false, `${forbidden} must not be a HUD action`);
    }
    assert.equal(HUD_ACTIONS.length, 5);
    assert.deepEqual(
        view.downtimeActions.map((action) => action.id),
        ['rest', 'train', 'patrol', 'investigate', 'socialize', 'work'],
    );
});

test('collapsed state comes from settings', () => {
    const view = buildHudView({
        state: worldState(),
        season,
        settings: { ui: { hudCollapsed: true } },
    });
    assert.equal(view.collapsed, true);
});

test('clampHudGeometry keeps the rail on screen', () => {
    const tall = clampHudGeometry({ top: 900, height: 900 }, { width: 1280, height: 800 });
    assert.equal(tall.height <= 800, true);
    assert.equal(tall.top + tall.height <= 800, true);

    const short = clampHudGeometry({ top: -50, height: 100 }, { width: 1280, height: 800 });
    assert.equal(short.top >= 0, true);
    assert.equal(short.height >= HUD_MIN_HEIGHT, true);
    assert.equal(short.top + short.height <= 800, true);
});

test('resolveHudMode uses the rail on desktop and a sheet on mobile', () => {
    assert.equal(resolveHudMode({ width: 1440 }), 'rail');
    assert.equal(resolveHudMode({ width: 390 }), 'sheet');
});

test('renderHudMarkup renders meters, threat, present cast, and actions', () => {
    const view = buildHudView({ state: worldState(), season });
    const markup = renderHudMarkup(view);
    assert.match(markup, /data-neoterra-hud-toggle/);
    assert.match(markup, /data-neoterra-hud-meter="stamina"/);
    assert.match(markup, /The Clarity Signal/);
    assert.match(markup, /data-neoterra-hud-action="map"/);
    assert.match(markup, /data-neoterra-hud-action="newspaper"/);
    assert.doesNotMatch(markup, /data-neoterra-hud-action="settings"/);
    assert.doesNotMatch(markup, /Reset Neo Terra settings/);
});

test('missing player and malformed meters degrade without throwing', () => {
    assert.equal(buildHudView({ state: { meta: {}, scene: {} }, season }), null);
    const malformed = worldState();
    malformed.characters['s1.vaiva.vaiva'].stamina = { current: 'x', max: null };
    const view = buildHudView({ state: malformed, season });
    assert.ok(view);
    assert.equal(Number.isFinite(view.resources[0].percent), true);
});

test('beat deadlines use the fiction turn and handle passed/date-only beats', () => {
    const passed = worldState({ meta: { ...worldState().meta, storyTurn: 12 } });
    assert.equal(buildHudView({ state: passed, season }).beat.deadline.label, 'Deadline passed');

    const dated = worldState({
        beats: { 's1.opening.first-move': { status: 'open', deadlineDate: '2031-05-01' } },
    });
    assert.equal(buildHudView({ state: dated, season }).beat.deadline.label, 'By 2031-05-01');
});

test('clampHudGeometry tolerates a tiny or missing viewport', () => {
    const tiny = clampHudGeometry({ top: 900, height: 900 }, { width: 320, height: 180 });
    assert.equal(tiny.top >= 0, true);
    assert.equal(tiny.height > 0, true);
    assert.equal(tiny.top + tiny.height <= 180, true);

    const fallback = clampHudGeometry({}, {});
    assert.equal(Number.isFinite(fallback.top), true);
    assert.equal(Number.isFinite(fallback.height), true);
});

test('the HUD view filters the player out of the present row', () => {
    const view = buildHudView({ state: worldState(), season });
    assert.deepEqual(view.present.map((entry) => entry.name), ['Kai']);
    assert.deepEqual(view.presentIds, ['s1.kai']);
});

test('the HUD stylesheet ships rail, sheet, and collapsed rules', () => {
    assert.match(css, /\.neoterra-hud\s*\{/);
    assert.match(css, /\.neoterra-hud-inner\[data-collapsed='true'\] \.neoterra-hud-body\s*\{[^}]*display:\s*none/);
    assert.match(css, /@media \(max-width: 720px\)[\s\S]*?\.neoterra-hud\s*\{/);
});

/* ---------------- glance view (phase 3 step 3) ---------------- */

test('the HUD glance shows condition words, waiting changes, threads and the sub-scene', () => {
    const view = buildHudView({
        season,
        turnSummary: { key: 'turn:7', items: [{ id: 'r', kind: 'relationship', text: 'Relationship: A & B · ally' }] },
        state: worldState({
            flags: {
                subScene: { locationId: 'central-plaza', place: 'Maintenance tunnel', turn: 6 },
                pendingOps: [{ id: 'op-1', summary: 'Go to Rust Yard', op: { kind: 'move' } }],
                leads: [
                    { id: 'a', title: 'A', status: 'open' },
                    { id: 'b', title: 'B', status: 'resolved' },
                ],
                inventory: [{ name: 'Keycard' }],
            },
        }),
    });
    const stamina = view.resources.find((resource) => resource.id === 'stamina');
    assert.equal(stamina.word, 'fresh');
    assert.equal(view.subScene, 'Maintenance tunnel');
    assert.deepEqual(view.pending, ['Go to Rust Yard']);
    assert.equal(view.leadCount, 1);
    assert.equal(view.itemCount, 1);

    const html = renderHudMarkup(view);
    const order = ['Waiting for you', '>Where<', '>Condition<', '>Here<', '>Threads<', '>Story<', 'This turn: 1 change<'];
    const positions = order.map((label) => html.indexOf(label));
    assert.ok(positions.every((position) => position > -1), JSON.stringify(positions));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'glance items keep the agreed order');
    assert.match(html, /8\/10 · fresh/);
    assert.match(html, /1 open lead</);
    assert.match(html, /data-neoterra-hud-action="journal:leads"/);
    assert.match(html, /data-neoterra-hud-action="waiting"/);
});

test('an empty glance hides waiting, threads and a stale sub-scene', () => {
    const view = buildHudView({
        season,
        state: worldState({ flags: { subScene: { locationId: 'elsewhere', place: 'Old room' } } }),
    });
    assert.equal(view.subScene, null);
    const html = renderHudMarkup(view);
    assert.doesNotMatch(html, /Waiting for you/);
    assert.doesNotMatch(html, />Threads</);
});

test('HUD shows the clock hold state and a separate freeze control', async () => {
    const { parseTimeCommand } = await import('../src/ui/clock-chip.js');
    const { PALETTE_ACTIONS } = await import('../src/ui/command-palette.js');

    const flowing = buildHudView({ state: worldState(), season });
    assert.equal(flowing.clock.visible, true);
    assert.equal(flowing.clock.held, false);
    const flowingHtml = renderHudMarkup(flowing);
    assert.match(flowingHtml, /data-neoterra-hud-action="clock"/);
    assert.match(flowingHtml, /Time flows/);

    const frozenState = worldState();
    frozenState.flags = { ...(frozenState.flags ?? {}), clock: { hold: { active: true, reason: 'chip' } } };
    const frozen = buildHudView({ state: frozenState, season });
    assert.equal(frozen.clock.held, true);
    assert.match(renderHudMarkup(frozen), /Time frozen/);

    const off = buildHudView({ state: worldState(), season, settings: { clock: { enabled: false } } });
    assert.equal(off.clock.visible, false);
    assert.doesNotMatch(renderHudMarkup(off), /data-neoterra-hud-action="clock"/);

    const action = PALETTE_ACTIONS.find((entry) => entry.id === 'freeze-time');
    assert.equal(action.command, '/neoterra time');

    assert.deepEqual(parseTimeCommand('time'), { active: null });
    assert.deepEqual(parseTimeCommand('time freeze'), { active: true });
    assert.deepEqual(parseTimeCommand('time release'), { active: false });
    assert.equal(parseTimeCommand('time sideways'), null);
    assert.equal(parseTimeCommand('map'), null);
});
