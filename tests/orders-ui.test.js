import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ORDERS_SCHEMA,
    buildOrdersPrompt,
    createAdjudicator,
    fallbackOrderJudgments,
    normalizeOrderJudgments,
} from '../src/agents/adjudicator.js';
import { AgentAbortedError } from '../src/agents/client.js';
import { DEFAULT_SETTINGS } from '../src/core/defaults.js';
import { buildDomainView, isDomainActive } from '../src/data/domain.js';
import { renderDomainMarkup } from '../src/ui/sensorium.js';
import { isDomainTabVisible, resolveVisibleTabs } from '../src/ui/tab-visibility.js';
import { renderContext } from '../src/context/renderer.js';
import { runTurnPipeline } from '../src/agents/state-tracker.js';
import { createWorldStateStore } from '../src/state/store.js';
import { createWorldState } from '../src/state/world-state.js';
import { applyWorldEvents } from '../src/state/reducer.js';
import { setOrder } from '../src/flows/orders.js';
import { normalizeMethod } from '../src/core/phase5-contract.js';
import { methodsInPlay } from '../src/data/methods.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const profiles = readJson('data/characters/profiles.json').profiles;
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const districts = readJson('data/districts.json');
const s1 = readJson('data/seasons/s1.json');
const s1dark = readJson('data/seasons/s1dark.json');

const AKUI = 's1dark.akui.koden.cyber.sakura';
const CAROL = 's1dark.carol.bleeding-heart';
const AURELIA = 's1dark.aurelia.season-dark-version';

const mine = normalizeMethod({
    id: 'mine', name: 'The Hollow Gift', ownerId: 'player', factionId: 'clarity',
    how: 'A whispered bargain.', becomes: { formKind: 'corrupted', text: 'They kneel.' },
});

function seeded(season, chatId = 'orders-ui') {
    return createWorldState({
        season, registry, factions, locations, formGroups, formRules, profiles,
        chatId, player: { identity: 'custom', displayName: 'Alex' }, now: 1,
    });
}

function withConverts(state, ids = [AKUI], method = mine) {
    let next = { ...state, flags: { ...state.flags, methods: [method] } };
    for (const id of ids) {
        next = applyWorldEvents(next, [{ type: 'SET_CONVERSION', characterId: id, conversion: { methodId: method.id, ownerId: 'player', turn: 0 } }]);
    }
    return next;
}

/* ------------------------------------------------------------------ */
/* Adjudicator: the dawn batch                                         */
/* ------------------------------------------------------------------ */

const orders = [
    { convertId: AKUI, kind: 'hunt', targetId: AURELIA },
    { convertId: CAROL, kind: 'guard', targetId: 'old-subway' },
];

function runnerReturning(value) {
    const calls = [];
    return { calls, runAgent: async (request) => { calls.push(request); return { value }; } };
}

test('order judgments normalize to known converts and known odds; the rest is risky', () => {
    const out = normalizeOrderJudgments({
        judgments: [
            { convertId: AKUI, odds: 'likely', reason: ' Strong  fit ', stakes: { success: 'She is taken.', failure: 'He is hurt.' } },
            { convertId: 'stranger', odds: 'likely', reason: 'no' },
            { convertId: CAROL, odds: 'sure thing', reason: 'x' },
        ],
    }, orders);
    assert.deepEqual(Object.keys(out).sort(), [AKUI, CAROL].sort());
    assert.equal(out[AKUI].odds, 'likely');
    assert.equal(out[AKUI].reason, 'Strong fit');
    assert.equal(out[AKUI].stakes.failure, 'He is hurt.');
    assert.equal(out[AKUI].fallback, false);
    assert.equal(out[CAROL].odds, 'risky');
    assert.equal(out[CAROL].fallback, true);
    assert.deepEqual(Object.values(fallbackOrderJudgments(orders)).map((entry) => entry.odds), ['risky', 'risky']);
    assert.deepEqual(normalizeOrderJudgments(null, orders)[AKUI].odds, 'risky');
});

test('the dawn prompt lists each convert, its powers, the order and its target, with no numbers asked of the model', () => {
    const state = withConverts(seeded(s1dark), [AKUI, CAROL]);
    const prompt = buildOrdersPrompt({ state, orders });
    assert.match(prompt, new RegExp(AKUI.replace(/\./g, '\\.')));
    assert.match(prompt, /The Hollow Gift/);
    assert.match(prompt, /"order":"hunt"/);
    assert.match(prompt, /"order":"guard"/);
    assert.match(prompt, /Old Subway/);
    assert.deepEqual(ORDERS_SCHEMA.properties.judgments.items.properties.odds.enum, ['impossible', 'desperate', 'risky', 'likely']);
});

test('adjudicateOrders: one call for the whole batch, normalized', async () => {
    const state = withConverts(seeded(s1dark), [AKUI, CAROL]);
    const runner = runnerReturning({ judgments: [
        { convertId: AKUI, odds: 'likely', reason: 'Built for it.' },
        { convertId: CAROL, odds: 'desperate', reason: 'Too visible.' },
    ] });
    const adjudicator = createAdjudicator({ runner, getSettings: () => DEFAULT_SETTINGS });
    const result = await adjudicator.adjudicateOrders({ state, orders });
    assert.equal(result.ok, true);
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0].agentId, 'adjudicator');
    assert.equal(result.judgments[AKUI].odds, 'likely');
    assert.equal(result.judgments[CAROL].odds, 'desperate');
    assert.equal(result.fallback, undefined);
});

test('adjudicateOrders falls back to risky when the agent is off, fails, times out or answers junk', async () => {
    const state = withConverts(seeded(s1dark), [AKUI, CAROL]);
    const off = createAdjudicator({
        runner: runnerReturning({ judgments: [] }),
        getSettings: () => ({ ...DEFAULT_SETTINGS, agents: { ...DEFAULT_SETTINGS.agents, adjudicator: { ...DEFAULT_SETTINGS.agents.adjudicator, enabled: false } } }),
    });
    const disabled = await off.adjudicateOrders({ state, orders });
    assert.equal(disabled.fallback, true);
    assert.equal(disabled.reason, 'disabled');
    assert.equal(disabled.judgments[AKUI].odds, 'risky');

    const failing = createAdjudicator({ runner: { runAgent: async () => { throw new Error('net'); } }, getSettings: () => DEFAULT_SETTINGS });
    assert.equal((await failing.adjudicateOrders({ state, orders })).reason, 'error');

    const slow = createAdjudicator({ runner: { runAgent: async () => { throw new AgentAbortedError('t', { timedOut: true }); } }, getSettings: () => DEFAULT_SETTINGS });
    assert.equal((await slow.adjudicateOrders({ state, orders })).reason, 'timeout');

    const junk = createAdjudicator({ runner: runnerReturning({ nope: true }), getSettings: () => DEFAULT_SETTINGS });
    const bad = await junk.adjudicateOrders({ state, orders });
    assert.equal(bad.reason, 'invalid-output');
    assert.equal(bad.judgments[CAROL].odds, 'risky');

    const aborted = createAdjudicator({ runner: { runAgent: async () => { throw new AgentAbortedError('x'); } }, getSettings: () => DEFAULT_SETTINGS });
    assert.deepEqual(await aborted.adjudicateOrders({ state, orders }), { ok: false, reason: 'aborted' });

    const none = await createAdjudicator({ runner: runnerReturning({}), getSettings: () => DEFAULT_SETTINGS }).adjudicateOrders({ state, orders: [] });
    assert.deepEqual(none, { ok: true, judgments: {} });
});

/* ------------------------------------------------------------------ */
/* The Domain view and tab                                              */
/* ------------------------------------------------------------------ */

const domainInputs = { registry, locations, districts };

test('the Domain view lists a convert in the court, keyed on its conversion', () => {
    const state = withConverts(seeded(s1dark), [AKUI]);
    const view = buildDomainView({ state, season: s1dark, ...domainInputs });
    assert.equal(view.active, true);
    const courtRow = view.court.find((entry) => entry.id === AKUI);
    const knight = view.knights.find((entry) => entry.baseCharacterId === AKUI);
    assert.ok(courtRow || knight, 'the convert is listed as a court member or as a knight');
    if (courtRow) {
        assert.equal(courtRow.converted, true);
        assert.ok(courtRow.reasons.includes('converted'));
        assert.equal(courtRow.methodName, 'The Hollow Gift');
    } else {
        assert.equal(knight.converted, true);
    }
    assert.equal(view.strategy.active, true);
    assert.equal(view.strategy.converts[0].id, AKUI);
});

test('a convert of a non-knight kind shows in the court with its method', () => {
    // A fresh character the registry does not know as a knight.
    const base = seeded(s1dark);
    const state = withConverts(base, [AURELIA]);
    const view = buildDomainView({ state, season: s1dark, registry: { entries: [] }, locations, districts });
    const row = view.court.find((entry) => entry.id === AURELIA);
    assert.ok(row);
    assert.ok(row.reasons.includes('converted'));
    assert.equal(row.methodName, 'The Hollow Gift');
});

test('a hero season gets a Domain view only once the strategy layer is on', () => {
    const plain = seeded(s1);
    assert.equal(buildDomainView({ state: plain, season: s1, ...domainInputs }).active, false);
    assert.equal(isDomainActive(plain, s1), false);
    assert.equal(isDomainTabVisible(plain, s1), false);

    const heroConvert = Object.keys(plain.characters).find((id) => plain.characters[id].controlledBy !== 'player');
    const on = withConverts(plain, [heroConvert], { ...mine, factionId: null });
    const view = buildDomainView({ state: on, season: s1, ...domainInputs });
    assert.equal(view.active, true);
    assert.equal(view.reason, 'strategy');
    assert.deepEqual(view.court.map((entry) => entry.id), [heroConvert]);
    assert.deepEqual(view.territory.districts, []);
    assert.equal(isDomainActive(on, s1), true);
    assert.equal(isDomainTabVisible(on, s1), true);
    assert.ok(resolveVisibleTabs(on, s1).some((tab) => tab.id === 'domain'));
    // The player's own prompt framing does not become a villain domain.
    assert.doesNotMatch(renderContext(on, { season: s1 }).text, /NEOTERRA_DOMAIN/);
});

test('a method without a convert, or a convert without a method, leaves the layer off', () => {
    const base = seeded(s1);
    assert.equal(isDomainTabVisible({ ...base, flags: { ...base.flags, methods: [mine] } }, s1), false);
    const heroConvert = Object.keys(base.characters)[0];
    const convertOnly = applyWorldEvents(base, [{ type: 'SET_CONVERSION', characterId: heroConvert, conversion: { methodId: 'x', ownerId: 'player', turn: 0 } }]);
    assert.equal(isDomainTabVisible(convertOnly, s1), false);
});

test('the strategy section renders only when the layer is on, and works as markup', () => {
    const off = renderDomainMarkup(buildDomainView({ state: seeded(s1dark), season: s1dark, ...domainInputs }));
    assert.doesNotMatch(off, /data-neoterra-orders|neoterra-dawn-report/);

    let state = withConverts(seeded(s1dark), [AKUI, CAROL]);
    state = applyWorldEvents(state, [{ type: 'MOVE_CHARACTER', characterId: AKUI, locationId: 'central-plaza' }]);
    state = setOrder(state, AKUI, { kind: 'hunt', targetId: AURELIA }).state;
    const html = renderDomainMarkup(buildDomainView({ state, season: s1dark, ...domainInputs }));
    assert.match(html, /data-neoterra-orders/);
    assert.equal((html.match(/data-neoterra-order-row/g) ?? []).length, 2, 'a row per convert');
    assert.match(html, /data-neoterra-order-kind/);
    for (const label of ['Hunt', 'Guard', 'Scout', 'Intimidate', 'Rest']) {
        assert.match(html, new RegExp(`>${label}</option>`));
    }
    assert.match(html, /data-target-for="character"/);
    assert.match(html, /data-target-for="location"/);
    assert.match(html, /data-target-for="district"/);
    // Akui's order is Hunt: the character picker is shown and set to Aurelia; the others are hidden.
    const akuiRow = html.split('data-neoterra-order-row').find((chunk) => chunk.includes(`data-convert-id="${AKUI}"`));
    assert.match(akuiRow, /<option value="Hunt"|value="hunt" selected/);
    assert.match(akuiRow, new RegExp(`value="${AURELIA.replace(/\./g, '\\.')}" selected`));
    assert.match(akuiRow, /data-target-for="location"[^>]* hidden/);
    // The target picker never offers the player's own people.
    assert.doesNotMatch(akuiRow.split('data-target-for="character"')[1].split('</select>')[0], new RegExp(`value="${CAROL.replace(/\./g, '\\.')}"`));
    assert.match(html, /Dawn report/);
    assert.match(html, /Nothing has happened at dawn yet/);
});

test('a dawn report card shows the night\'s entries', () => {
    let state = withConverts(seeded(s1dark), [AKUI]);
    state = { ...state, flags: { ...state.flags, dawnReports: [{
        day: '2037-03-02', turn: 3, told: false, summary: 'Akui stood watch.',
        entries: [{ convertId: AKUI, order: 'guard', targetId: 'old-subway', outcome: 'success', text: 'Akui stood watch over Old Subway.' }],
    }] } };
    const html = renderDomainMarkup(buildDomainView({ state, season: s1dark, ...domainInputs }));
    assert.match(html, /Dawn of 2037-03-02/);
    assert.match(html, /Akui stood watch over Old Subway\./);
});

/* ------------------------------------------------------------------ */
/* The turn pipeline hook                                               */
/* ------------------------------------------------------------------ */

test('the turn pipeline hands the dawn flow the world as it was before the tick', async () => {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'pipe', storage: null, schedule: () => 1, cancel: () => {}, context: { registry, factions, locations, formGroups, formRules },
    });
    store.seed({ season: s1dark, registry, factions, locations, formGroups, formRules, chatId: 'pipe', player: { identity: 'custom', displayName: 'Alex' }, now: 1 });
    const startTurn = store.get().meta.turn;
    const seen = [];
    const result = await runTurnPipeline({
        store,
        tickTurns: 1,
        getSettings: () => ({ pacing: { enabled: false }, agents: { stateTracker: { enabled: false } } }),
        dawn: { run: async (input) => { seen.push({ before: input.before.meta.turn, now: store.get().meta.turn }); return { ran: true }; } },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(seen, [{ before: startTurn, now: startTurn + 1 }]);
    assert.equal(result.dawn.ran, true);

    // A failing dawn flow never breaks the turn.
    const broken = await runTurnPipeline({
        store,
        tickTurns: 0,
        getSettings: () => ({ pacing: { enabled: false }, agents: { stateTracker: { enabled: false } } }),
        dawn: { run: async () => { throw new Error('boom'); } },
    });
    assert.equal(broken.ok, true);
    assert.equal(broken.errors.some((error) => error.stage === 'dawn'), true);
});

test('methods in play include a chat method for the player', () => {
    const state = withConverts(seeded(s1dark), [AKUI]);
    assert.deepEqual(methodsInPlay(state).map((method) => method.id), ['mine']);
});
