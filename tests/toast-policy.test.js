import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ATTENTION_TYPES,
    ROUTINE_TYPES,
    buildArrivalToast,
    buildContinuityToasts,
    buildErrorToasts,
    buildOpsToasts,
    buildPlayerCardToast,
    classifyToast,
    diffWorldState,
    splitToasts,
} from '../src/ui/toasts.js';
import {
    emptyTurnSummary,
    renderTurnSummaryMarkup,
    turnSummaryLabel,
    turnSummaryLine,
    updateTurnSummary,
} from '../src/ui/turn-summary.js';
import { buildHudView, renderHudMarkup } from '../src/ui/hud.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(ROOT, 'style.css'), 'utf8');
const shellSource = readFileSync(join(ROOT, 'src/ui/shell.js'), 'utf8');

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
            c: { charId: 'c', displayName: 'Cy', formId: 'c.base' },
        },
        scene: { locationId: 'loc.bar', present: ['a', 'b'] },
        relationships: [{ a: 'a', b: 'b', type: 'neutral', affinity: 0, tension: 0 }],
        recentEvents: [],
        flags: {},
        ...overrides,
    };
}

test('every kind the UI raises lands in exactly one bucket', () => {
    const overlap = ATTENTION_TYPES.filter((type) => ROUTINE_TYPES.includes(type));
    assert.deepEqual(overlap, []);
    for (const type of ATTENTION_TYPES) {
        assert.equal(classifyToast({ id: type, type, tone: 'info' }), 'attention', type);
    }
    for (const type of ROUTINE_TYPES) {
        assert.equal(classifyToast({ id: type, type, tone: 'info' }), 'routine', type);
    }
    assert.equal(classifyToast(null), null);
    // Unknown kinds keep toasting; danger and click-to-act always toast.
    assert.equal(classifyToast({ id: 'x', type: 'something-new' }), 'attention');
    assert.equal(classifyToast({ id: 'c', type: 'corruption', tone: 'danger' }), 'attention');
    assert.equal(classifyToast({ id: 'r', type: 'relationship', action: { id: 'go', label: 'Go' } }), 'attention');
});

test('routine world deltas go to the summary, not the toast stack', () => {
    const before = world();
    const after = world({
        meta: { turn: 4, storyTurn: 4, inGameDate: '2031-04-12', timeOfDay: 'night' },
        scene: { locationId: 'loc.bar', present: ['a', 'c'] },
        relationships: [{ a: 'a', b: 'b', type: 'ally', affinity: 10, tension: 0 }],
        recentEvents: [
            { turn: 4, summary: 'The bar falls quiet.', tags: [] },
            { turn: 4, summary: 'A rumor spreads.', tags: ['offscreen'] },
        ],
        flags: { newsroom: { editions: [{ date: '2031-04-12' }] } },
    });
    const toasts = diffWorldState(before, after);
    const types = toasts.map((toast) => toast.type);
    for (const type of ['clock', 'cast-arrival', 'cast-departure', 'relationship', 'event', 'rumor', 'newspaper']) {
        assert.ok(types.includes(type), `expected ${type}`);
    }
    const { attention, routine } = splitToasts(toasts);
    assert.deepEqual(attention, []);
    assert.equal(routine.length, toasts.length);
    assert.equal(toasts.find((toast) => toast.type === 'clock').message, 'Evening → Night');
});

test('failures toast exactly as before', () => {
    const errors = buildErrorToasts([{ stage: 'tracker', error: 'timeout' }], { detailsHref: '#log' });
    const continuity = buildContinuityToasts({ ran: true, findings: [{}], summary: { warnings: 1 } }, 4);
    const refused = { id: 'travel-refused:in-combat:x', type: 'travel', title: 'Cannot travel', message: 'x', tone: 'warning' };
    const choice = { id: 'choice-route:x', type: 'choice', title: 'Choice', message: 'x', tone: 'warning' };
    const batch = [...errors, ...continuity, refused, choice];
    const seen = new Set();
    const first = splitToasts(batch, { seen });
    assert.deepEqual(first.attention, batch);
    // A failure can recur (another refused trip): it is never "already shown".
    assert.deepEqual(splitToasts(batch, { seen }).attention, batch);
    assert.equal(errors[0].tone, 'danger');
});

test('a new lead toasts once: the Journal event line goes to the summary', () => {
    const before = world();
    const after = world({
        recentEvents: [{ turn: 4, summary: 'New lead: The ledger.', tags: ['lead'] }],
        flags: { leads: [{ id: 'l1', title: 'The ledger', status: 'open' }] },
    });
    const report = {
        ok: true,
        applied: [
            { kind: 'lead', action: 'open', title: 'The ledger' },
            { kind: 'item', action: 'gain', name: 'Keycard' },
            { kind: 'move', place: 'Back room' },
        ],
        pending: [],
    };
    const toasts = [...diffWorldState(before, after), ...buildOpsToasts(report, before, 4)];
    const seen = new Set();
    const { attention, routine } = splitToasts(toasts, { seen });
    const leadToasts = attention.filter((toast) => /New lead/.test(toast.message));
    assert.equal(leadToasts.length, 1, JSON.stringify(attention));
    assert.equal(leadToasts[0].type, 'lead');
    assert.ok(attention.some((toast) => toast.type === 'item' && /Gained: Keycard/.test(toast.message)));
    assert.ok(routine.some((toast) => toast.type === 'event' && /New lead/.test(toast.message)));
    assert.ok(routine.some((toast) => toast.type === 'move' && /Now in: Back room/.test(toast.message)));
    // The same batch again (a repaint, a background re-push) raises nothing.
    assert.deepEqual(splitToasts(toasts, { seen }).attention, []);
});

test('resolved leads, lost items and faction shifts are routine', () => {
    const before = world({ flags: { leads: [{ id: 'l1', title: 'The ledger', status: 'open' }] }, factions: { f: { name: 'Guild' } } });
    const report = {
        ok: true,
        applied: [
            { kind: 'lead', action: 'resolve', leadId: 'l1' },
            { kind: 'item', action: 'lose', name: 'Keycard' },
            { kind: 'faction', factionId: 'f', influenceDelta: 2 },
            { kind: 'relationship', withCharacterId: 'b', affinityDelta: 5 },
        ],
        pending: [],
    };
    const toasts = buildOpsToasts(report, before, 4);
    assert.deepEqual(toasts.map((toast) => toast.type), ['lead-resolved', 'item-lost', 'faction']);
    assert.deepEqual(splitToasts(toasts).attention, []);
    assert.deepEqual(buildOpsToasts({ ok: false }, before, 4), []);
});

test('a held change toasts once, however often the batch is pushed', () => {
    const report = { ok: true, applied: [], pending: [{ id: 'op-4-0-fate', summary: 'Bo is captured' }] };
    const toasts = buildOpsToasts(report, world(), 4);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].type, 'confirm');
    const seen = new Set();
    assert.equal(splitToasts(toasts, { seen }).attention.length, 1);
    assert.equal(splitToasts(toasts, { seen }).attention.length, 0);
    assert.equal(splitToasts(toasts, { seen: new Set() }).attention.length, 1, 'a new chat starts fresh');
});

test('an encounter outcome and a lapsed held change toast; their side effects do not', () => {
    const before = world();
    const after = world({
        relationships: [{ a: 'a', b: 'b', type: 'neutral', affinity: 5, tension: -10 }],
        recentEvents: [
            { turn: 3, summary: 'Talk (even odds): success.', tags: ['encounter', 'check'] },
            { turn: 3, summary: 'Unconfirmed, let go: Bo is captured.', tags: ['tracker', 'lapsed'] },
        ],
    });
    const { attention, routine } = splitToasts(diffWorldState(before, after));
    assert.deepEqual(attention.map((toast) => toast.type).sort(), ['encounter', 'held-lapsed']);
    assert.equal(attention.find((toast) => toast.type === 'encounter').message, 'Talk (even odds): success.');
    assert.deepEqual(routine.map((toast) => toast.type), ['relationship']);
});

test('arrivals: a toast only when the map stayed open (it offers Return to chat)', () => {
    const summary = { key: 'travel:a:b:1', destination: 'Docks', timeSlot: 'Evening', district: 'West', hostiles: [] };
    assert.equal(classifyToast(buildArrivalToast(summary, { mapStayedOpen: true })), 'attention');
    assert.equal(classifyToast(buildArrivalToast(summary, { mapStayedOpen: false })), 'routine');
    assert.equal(classifyToast(buildPlayerCardToast({ characterId: 'a', displayName: 'Ava', instruction: 'x' })), 'attention');
});

test('the turn summary is built from a turn, appended within it, replaced by the next', () => {
    const empty = emptyTurnSummary('chat-1');
    assert.deepEqual(empty.items, []);
    assert.equal(renderTurnSummaryMarkup(empty), '');
    assert.equal(renderTurnSummaryMarkup(null), '');

    const routine = [
        { id: 'relationship:a:b', type: 'relationship', title: 'Relationship', message: 'Ava & Bo · ally' },
        { id: 'event:4:x', type: 'event', title: 'World event', message: 'The bar falls quiet.' },
        { id: 'clock:x', type: 'clock', title: 'Time', message: 'Evening → Night' },
    ];
    let summary = updateTurnSummary(empty, routine, { key: 'turn:7', chatId: 'chat-1' });
    assert.equal(summary.key, 'turn:7');
    assert.deepEqual(summary.items.map((item) => item.text), [
        'Relationship: Ava & Bo · ally',
        'The bar falls quiet.',
        'Time: Evening → Night',
    ]);
    assert.equal(turnSummaryLabel(summary), 'This turn: 3 changes');

    // Background passes for the same reply append; a repeat line is dropped.
    summary = updateTurnSummary(summary, [
        { id: 'arrival:c', type: 'cast-arrival', title: 'Arrival', message: 'Cy joins the scene' },
        { id: 'event:4:y', type: 'event', title: 'World event', message: 'The bar falls quiet' },
    ], { key: 'turn:7', chatId: 'chat-1' });
    assert.equal(summary.items.length, 4);

    // The next reply replaces it, even when it changed nothing.
    const next = updateTurnSummary(summary, [], { key: 'turn:9', chatId: 'chat-1' });
    assert.deepEqual(next.items, []);
    assert.equal(next.key, 'turn:9');

    // Another chat never inherits lines.
    const other = updateTurnSummary(summary, [routine[0]], { key: 'turn:7', chatId: 'chat-2' });
    assert.equal(other.items.length, 1);
    assert.equal(other.chatId, 'chat-2');
});

test('a check or a trip carries its lines into the reply that narrates it', () => {
    let summary = updateTurnSummary(emptyTurnSummary('c'), [
        { id: 'relationship:a:b', type: 'relationship', title: 'Relationship', message: 'Ava & Bo · ally' },
    ], { key: 'check:enc:talk', chatId: 'c', carry: true });
    assert.equal(summary.carry, true);
    summary = updateTurnSummary(summary, [
        { id: 'clock:x', type: 'clock', title: 'Time', message: 'Evening → Night' },
    ], { key: 'turn:8', chatId: 'c' });
    assert.equal(summary.key, 'turn:8');
    assert.equal(summary.carry, false);
    assert.equal(summary.items.length, 2);
    // The turn after that starts fresh.
    summary = updateTurnSummary(summary, [], { key: 'turn:10', chatId: 'c' });
    assert.equal(summary.items.length, 0);
});

test('summary lines are short and the markup expands to a list', () => {
    const long = turnSummaryLine({ type: 'event', message: 'x'.repeat(400) });
    assert.ok(long.length <= 140);
    assert.equal(turnSummaryLine({ type: 'move', title: 'Scene', message: 'Now in: Back room' }), 'Now in: Back room');
    const summary = updateTurnSummary(null, [
        { id: 'e', type: 'event', title: 'World event', message: '<b>Loud</b>' },
    ], { key: 'turn:1', chatId: 'c' });
    const closed = renderTurnSummaryMarkup(summary);
    assert.match(closed, /This turn: 1 change</);
    assert.match(closed, /aria-expanded="false"/);
    assert.match(closed, /<ul class="neoterra-hud-turn-list"[^>]* hidden>/);
    assert.match(closed, /&lt;b&gt;Loud/);
    const open = renderTurnSummaryMarkup(summary, { open: true });
    assert.match(open, /aria-expanded="true"/);
    assert.doesNotMatch(open, / hidden>/);
});

test('the HUD shows "This turn" after Story and before the tab links', () => {
    const season = {
        id: 's1',
        title: 'Season One',
        acts: [{ id: 'opening', title: 'Opening' }],
        beats: [{ id: 'b1', title: 'First Move', act: 'opening', order: 10 }],
        threats: [{ id: 't1', name: 'The Syndicate', stages: ['Whispers'] }],
    };
    const summary = updateTurnSummary(null, [
        { id: 'relationship:a:b', type: 'relationship', title: 'Relationship', message: 'Ava & Bo · ally' },
    ], { key: 'turn:1', chatId: 'c' });
    const view = buildHudView({ season, state: world({ flags: { threats: { t1: { progress: 20 } } } }), turnSummary: summary });
    assert.equal(view.turnSummary.items.length, 1);
    const html = renderHudMarkup(view);
    const story = html.indexOf('>Story<');
    const turn = html.indexOf('This turn: 1 change');
    const nav = html.indexOf('aria-label="Open a panel tab"');
    assert.ok(turn > -1, 'summary rendered');
    if (story > -1) {
        assert.ok(story < turn, 'after Story');
    }
    assert.ok(turn < nav, 'before the tab links');

    const without = renderHudMarkup(buildHudView({ season, state: world() }));
    assert.doesNotMatch(without, /This turn/);
});

test('the shell routes every toast through the policy', () => {
    assert.doesNotMatch(shellSource, /ensureToasts\(\)\.push\(/, 'raise toasts with notify()');
    assert.match(shellSource, /resetTurnSummary\(\{ chat: true \}\)/, 'a chat switch clears the summary');
    assert.match(shellSource, /function handleWorldRollback[\s\S]{0,400}rebuildTurnSummary\(live\)/, 'swipe/delete rebuild it');
});

test('phones hide the top-bar clock chip; the HUD carries the time', () => {
    assert.match(css, /@media \(max-width: 720px\) \{\s*\.neoterra-clock-chip \{\s*display: none !important;/);
});

test("the player's own character never joins or leaves the scene", () => {
    const before = world({ scene: { locationId: 'loc.bar', present: ['b'] } });
    const after = world({ scene: { locationId: 'loc.bar', present: ['a', 'b', 'c'] } });
    const arrivals = diffWorldState(before, after).filter((toast) => toast.type === 'cast-arrival');
    assert.deepEqual(arrivals.map((toast) => toast.id), ['arrival:c']);
    const gone = diffWorldState(after, before).filter((toast) => toast.type === 'cast-departure');
    assert.deepEqual(gone.map((toast) => toast.id), ['departure:c']);
});

test('a POV switch skips the player in each snapshot', () => {
    const before = world({ scene: { locationId: 'loc.bar', present: ['a', 'b'] } });
    const after = world({
        player: { identity: 'canon', characterId: 'b' },
        scene: { locationId: 'loc.bar', present: ['a', 'b'] },
    });
    const casts = diffWorldState(before, after).filter((toast) => toast.type.startsWith('cast-'));
    assert.deepEqual(casts, []);
});
