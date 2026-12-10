import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ATTEMPT_INPUT_MAX,
    ENCOUNTER_CHIPS,
    FIGHT_ACTIONS,
    ODDS_TEXT,
    attemptActionLabel,
    attemptContext,
    attemptContextKey,
    attemptEncounter,
    beginWeighing,
    buildAttemptChips,
    buildAttemptModel,
    buildPreviewView,
    buildPushView,
    cancelWeighing,
    createAttemptController,
    decideMessageSend,
    finishCommit,
    initialAttemptState,
    isSendKeyEvent,
    receivePreview,
    renderAttemptMarkup,
    rethinkAttempt,
} from '../src/ui/attempt-card.js';
import { FIGHT_ROUND_CAP, previewCheck } from '../src/flows/action-check.js';
import { PUSH_COST, fallbackAdjudication, normalizeAdjudication } from '../src/core/attempt-contract.js';
import { encounterKey } from '../src/flows/encounter.js';
import { resolveChoiceRoute } from '../src/ui/choices.js';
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
        metadata: {}, chatId: 'attempt-card', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'attempt-card', player: { identity: 'custom', displayName: 'Alex' }, now: 1700000000000,
    });
    return store.get();
}

function withEncounter(state, { count = 1, threatOnly = false } = {}) {
    const ids = threatOnly
        ? []
        : Object.keys(state.characters)
            .filter((id) => state.characters[id].alive !== false && state.characters[id].controlledBy !== 'player')
            .slice(0, count);
    const encounter = {
        locationId: state.scene.locationId,
        characterIds: ids,
        threatNames: threatOnly ? ['A mob'] : [],
        source: 'scene',
    };
    return { state: { ...state, scene: { ...state.scene, encounter } }, encounter, ids };
}

function inFight(state, ids, extra = {}) {
    return {
        ...state,
        meta: { ...state.meta, inCombat: true },
        scene: {
            ...state.scene,
            encounter: null,
            combat: {
                id: 'combat-test',
                kind: 'skirmish',
                locationId: state.scene.locationId,
                participants: ['player', ...ids],
                sides: { player: 'a', ...Object.fromEntries(ids.map((id) => [id, 'b'])) },
                round: 0,
                maxRounds: FIGHT_ROUND_CAP,
                edges: { player: [], opponents: [] },
                failStreak: 0,
                injuries: [],
                log: [],
                ...extra,
            },
        },
    };
}

function judged(raw = {}, allowed = {}) {
    return normalizeAdjudication({
        odds: 'risky',
        reason: 'Worth a try.',
        kind: 'other',
        strain: 'body',
        stakes: { success: 'You slip through.', failure: 'You are seen.' },
        ...raw,
    }, allowed);
}

/* ------------------------------------------------------------------ */
/* Context and the strip model                                          */
/* ------------------------------------------------------------------ */

test('the context is fight, encounter or scene, and an encounter only applies outside a fight', () => {
    const base = seeded();
    assert.equal(attemptContext(base), 'scene');
    const { state, encounter, ids } = withEncounter(base);
    assert.equal(attemptContext(state), 'encounter');
    assert.deepEqual(attemptEncounter(state), encounter);
    const fight = inFight(state, ids);
    assert.equal(attemptContext(fight), 'fight');
    assert.equal(attemptEncounter(fight), null);
    assert.notEqual(attemptContextKey(base), attemptContextKey(state));
    assert.notEqual(attemptContextKey(fight), attemptContextKey(inFight(state, ids, { round: 1 })));
});

test('elsewhere the card is one "Try something risky" toggle that opens the input', () => {
    const base = seeded();
    const closed = buildAttemptModel({ state: base, attempt: initialAttemptState() });
    assert.equal(closed.visible, true);
    assert.equal(closed.context, 'scene');
    assert.deepEqual(closed.chips, []);
    assert.equal(closed.risky.shown, true);
    assert.equal(closed.risky.open, false);
    assert.equal(closed.input.shown, false);
    const markup = renderAttemptMarkup(closed);
    assert.match(markup, /Try something risky/);
    assert.doesNotMatch(markup, /data-neoterra-attempt-input/);

    const open = buildAttemptModel({ state: base, attempt: { ...initialAttemptState(), open: true, draft: 'jump the gap' } });
    assert.equal(open.input.shown, true);
    assert.equal(open.input.value, 'jump the gap');
    assert.match(renderAttemptMarkup(open), /Never mind/);
    assert.match(renderAttemptMarkup(open), /Weigh it/);
});

test('the card is hidden without a world and on the ending screen', () => {
    assert.equal(buildAttemptModel({ state: null }).visible, false);
    assert.equal(renderAttemptMarkup(buildAttemptModel({ state: null })), '');
    const ended = { ...seeded(), ending: { status: 'ended' } };
    assert.equal(buildAttemptModel({ state: ended }).visible, false);
});

test('an encounter offers Talk, Avoid and Engage chips plus the input', () => {
    const { state } = withEncounter(seeded());
    const model = buildAttemptModel({ state });
    assert.equal(model.context, 'encounter');
    assert.deepEqual(model.chips.map((chip) => chip.id), ENCOUNTER_CHIPS.map((chip) => chip.id));
    assert.deepEqual(model.chips.map((chip) => chip.label), ['Talk', 'Avoid', 'Engage']);
    assert.ok(model.chips.every((chip) => chip.enabled && chip.kind === 'attempt'));
    assert.equal(model.input.shown, true, 'the input is always there during an encounter');
    assert.equal(model.risky.shown, false);
    assert.match(model.title, /Encounter/);
    const markup = renderAttemptMarkup(model);
    assert.match(markup, /data-neoterra-attempt-chip="talk"/);
    assert.match(markup, /data-neoterra-attempt-chip="engage"/);
});

test('a chip already tried is disabled with its reason; a threat with no individual cannot be engaged', () => {
    const { state, encounter } = withEncounter(seeded());
    const key = encounterKey(encounter);
    const tried = { ...state, flags: { ...state.flags, encounter: { checks: { [key]: { talk: { roll: 3 } } } } } };
    const chips = buildAttemptChips(tried, 'encounter');
    const talk = chips.find((chip) => chip.id === 'talk');
    assert.equal(talk.enabled, false);
    assert.equal(talk.label, 'Talk · tried');
    assert.match(talk.reason, /Already tried/);
    assert.equal(chips.find((chip) => chip.id === 'avoid').enabled, true);

    const threat = withEncounter(seeded(), { threatOnly: true });
    const engage = buildAttemptChips(threat.state, 'encounter').find((chip) => chip.id === 'engage');
    assert.equal(engage.enabled, false);
    assert.match(engage.reason, /No individual opponent/);
});

test('in a fight Surrender and End stay, the input is always there, and the fight is described in words', () => {
    const { state, ids } = withEncounter(seeded());
    const fight = inFight(state, ids, {
        edges: { player: [{ id: 'p1-1', text: 'a foothold on the roof' }], opponents: [{ id: 'o1-1', text: 'a clear line at you' }] },
        failStreak: 1,
    });
    const model = buildAttemptModel({ state: fight });
    assert.equal(model.context, 'fight');
    assert.deepEqual(model.chips.map((chip) => chip.id), FIGHT_ACTIONS.map((action) => action.id));
    assert.ok(model.chips.every((chip) => chip.kind === 'action'));
    assert.equal(model.input.shown, true);
    assert.match(model.fightLine, /You have the upper hand: a foothold on the roof/);
    assert.match(model.fightLine, /They have the upper hand: a clear line at you/);
    assert.doesNotMatch(model.fightLine, /\d/, 'no numbers in the fight words');
    const markup = renderAttemptMarkup(model);
    assert.match(markup, /data-neoterra-attempt-action="surrender"/);
    assert.match(markup, /data-neoterra-attempt-action="end"/);
});

/* ------------------------------------------------------------------ */
/* States: idle, weighing, preview, impossible                          */
/* ------------------------------------------------------------------ */

test('weighing hides the chips and the input, shows the state and a Cancel', () => {
    const { state } = withEncounter(seeded());
    const attempt = { text: 'talk', source: 'chip', approach: 'talk' };
    const model = buildAttemptModel({ state, attempt: beginWeighing(initialAttemptState(), attempt, 'k') });
    assert.equal(model.phase, 'weighing');
    assert.deepEqual(model.chips, []);
    assert.equal(model.input.shown, false);
    assert.ok(model.weighing);
    const markup = renderAttemptMarkup(model);
    assert.match(markup, /Weighing it up…/);
    assert.match(markup, /data-neoterra-attempt-cancel/);
    assert.doesNotMatch(markup, /data-neoterra-attempt-commit/);
});

test('the preview shows the label, the reason, factor tags and both stakes, and never a number', () => {
    const { state, encounter } = withEncounter(seeded());
    const adjudication = judged({ odds: 'risky', kind: 'avoid', reason: 'You know these alleys.' });
    const noticed = { ...state, flags: { ...state.flags, encounter: { noticed: { key: encounterKey(encounter) } } } };
    const preview = previewCheck({ state: noticed, encounter, adjudication });
    const view = buildPreviewView({ attempt: { text: 'slip into the alley' }, adjudication, preview });
    assert.equal(view.label, 'desperate');
    assert.equal(view.labelText, ODDS_TEXT.desperate);
    assert.equal(view.reason, 'You know these alleys.');
    assert.deepEqual(view.factors.map((factor) => [factor.name, factor.tone]), [['noticed first', 'bad']]);
    assert.equal(view.stakes.success, 'You slip through.');
    assert.equal(view.stakes.failure, 'You are seen.');
    for (const hidden of ['chance', 'roll', 'baseLabel']) {
        assert.ok(!(hidden in view), `the view has no ${hidden}`);
    }
    assert.equal(view.commit.shown, true);
    assert.equal(view.rethink.shown, true);
    const markup = renderAttemptMarkup(buildAttemptModel({
        state: noticed,
        attempt: receivePreview(beginWeighing(initialAttemptState(), { text: 'slip into the alley', source: 'free', approach: null }), { adjudication, preview }),
    }));
    assert.match(markup, />Desperate</);
    assert.match(markup, /noticed first/);
    assert.match(markup, /If it works/);
    assert.match(markup, /If it fails/);
    assert.match(markup, /data-neoterra-attempt-commit/);
    assert.match(markup, /data-neoterra-attempt-rethink/);
    const visibleText = markup.replace(/<[^>]*>/g, ' ');
    assert.doesNotMatch(visibleText, /\d/, 'no digits in anything the player reads');
});

test('impossible shows the reason and only Rethink', () => {
    const { state, encounter } = withEncounter(seeded());
    const adjudication = judged({ odds: 'impossible', reason: 'They are far out of reach.' });
    const preview = previewCheck({ state, encounter, adjudication });
    const view = buildPreviewView({ attempt: { text: 'fly' }, adjudication, preview });
    assert.equal(view.impossible, true);
    assert.equal(view.reason, 'They are far out of reach.');
    assert.equal(view.commit.shown, false);
    assert.equal(view.push.shown, false);
    assert.equal(view.rethink.shown, true);
    const markup = renderAttemptMarkup(buildAttemptModel({
        state,
        attempt: receivePreview(beginWeighing(initialAttemptState(), { text: 'fly', source: 'free', approach: null }), { adjudication, preview }),
    }));
    assert.doesNotMatch(markup, /data-neoterra-attempt-commit/);
    assert.doesNotMatch(markup, /data-neoterra-attempt-push/);
    assert.match(markup, /data-neoterra-attempt-rethink/);
});

test('Push says what it costs in words; blocked shows disabled with the reason; nothing to gain hides it', () => {
    const { state, encounter } = withEncounter(seeded());
    const plain = previewCheck({ state, encounter, adjudication: judged({ odds: 'risky' }) });
    const allowed = buildPushView(plain);
    assert.equal(allowed.shown, true);
    assert.equal(allowed.enabled, true);
    assert.equal(allowed.label, 'Push — costs stamina');

    const pushed = previewCheck({ state, encounter, adjudication: judged({ odds: 'risky' }), push: true });
    const active = buildPushView(pushed);
    assert.equal(active.active, true);
    assert.equal(active.label, 'Pushing — costs stamina');
    assert.equal(pushed.label, 'likely');

    const mind = previewCheck({ state, encounter, adjudication: judged({ odds: 'risky', strain: 'mind' }) });
    assert.equal(buildPushView(mind).label, 'Push — costs willpower');

    const tired = { ...state, player: { ...state.player, stamina: { current: PUSH_COST - 1, max: 100 } } };
    const spent = buildPushView(previewCheck({ state: tired, encounter, adjudication: judged({ odds: 'risky' }) }));
    assert.equal(spent.shown, true);
    assert.equal(spent.enabled, false);
    assert.match(spent.reason, /Not enough stamina/);
    const markup = renderAttemptMarkup(buildAttemptModel({
        state: tired,
        attempt: receivePreview(beginWeighing(initialAttemptState(), { text: 'x', source: 'free', approach: null }), {
            adjudication: judged({ odds: 'risky' }),
            preview: previewCheck({ state: tired, encounter, adjudication: judged({ odds: 'risky' }) }),
        }),
    }));
    assert.match(markup, /neoterra-attempt-push[^>]*disabled/);
    assert.match(markup, /Not enough stamina left to push/);

    const likely = previewCheck({ state, encounter, adjudication: judged({ odds: 'likely' }) });
    assert.equal(buildPushView(likely).shown, false);
    assert.equal(buildPushView(null).shown, false);
});

test('rethink keeps free text, messages and worded chips for editing but not the plain chips', () => {
    const free = beginWeighing(initialAttemptState(), { text: 'pick the lock', source: 'free', approach: null }, 'k');
    const back = rethinkAttempt(free);
    assert.equal(back.phase, 'idle');
    assert.equal(back.draft, 'pick the lock');
    assert.equal(back.open, true);
    const chip = rethinkAttempt(beginWeighing(initialAttemptState(), { text: 'talk', source: 'chip', approach: 'talk' }, 'k'));
    assert.equal(chip.draft, '');
    assert.equal(chip.open, false);
    // A suggested attempt in the player's own words (a fight chip) is editable.
    const idea = rethinkAttempt(beginWeighing(initialAttemptState(), { text: 'Kick the door into him', source: 'chip', approach: null }, 'k'));
    assert.equal(idea.draft, 'Kick the door into him');
    assert.equal(idea.open, true);
    assert.equal(cancelWeighing(free).draft, 'pick the lock');
    assert.equal(finishCommit(free).phase, 'idle');
    assert.equal(finishCommit(free).draft, '');
});

test('the action line carries the attempt text; chips use their plain name', () => {
    assert.equal(attemptActionLabel({ text: 'talk', source: 'chip', approach: 'talk' }), 'Talk');
    assert.equal(attemptActionLabel({ text: 'engage', source: 'chip', approach: 'engage' }), 'Engage');
    assert.equal(attemptActionLabel({ text: 'Climb the fire escape', source: 'free', approach: null }), 'Attempt: Climb the fire escape');
    assert.ok(attemptActionLabel({ text: 'x'.repeat(ATTEMPT_INPUT_MAX), source: 'message', approach: null }).length < 110);
});

/* ------------------------------------------------------------------ */
/* The controller                                                       */
/* ------------------------------------------------------------------ */

function harness({ state, adjudication = judged({ odds: 'risky', kind: 'talk' }), commitResult = { ok: true, record: { roll: 40 } } } = {}) {
    const world = { state };
    const calls = { adjudicate: 0, commit: [], changes: 0, signals: [] };
    const controller = createAttemptController({
        getState: () => world.state,
        adjudicate: async ({ signal }) => {
            calls.adjudicate += 1;
            calls.signals.push(signal);
            return { ok: true, adjudication };
        },
        commit: async (payload) => {
            calls.commit.push(payload);
            return typeof commitResult === 'function' ? commitResult(payload) : commitResult;
        },
        onChange: () => { calls.changes += 1; },
    });
    return { controller, calls, world };
}

test('submit weighs once and shows the preview; toggling Push re-runs the preview locally, never the agent', async () => {
    const { state } = withEncounter(seeded());
    const { controller, calls } = harness({ state });
    const weighed = await controller.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    assert.equal(weighed.ok, true);
    assert.equal(controller.phase(), 'preview');
    assert.equal(controller.getState().preview.label, 'risky');
    assert.equal(calls.adjudicate, 1);

    controller.togglePush();
    assert.equal(controller.getState().preview.label, 'likely');
    assert.equal(controller.getState().push, true);
    assert.equal(calls.adjudicate, 1, 'no new agent call');
    controller.togglePush();
    assert.equal(controller.getState().preview.label, 'risky');
    assert.equal(controller.getState().push, false);
    assert.equal(calls.adjudicate, 1);
    assert.ok(calls.changes >= 4);
});

test('commit hands the adjudication and the push flag over and returns to idle', async () => {
    const { state } = withEncounter(seeded());
    const { controller, calls } = harness({ state });
    await controller.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    controller.setPush(true);
    const done = await controller.commit();
    assert.equal(done.ok, true);
    assert.equal(done.record.roll, 40);
    assert.equal(calls.commit.length, 1);
    assert.equal(calls.commit[0].push, true);
    assert.equal(calls.commit[0].attempt.approach, 'talk');
    assert.equal(calls.commit[0].adjudication.kind, 'talk');
    assert.equal(controller.phase(), 'idle');
});

test('a failed commit returns to the preview with the error; nothing is lost', async () => {
    const { state } = withEncounter(seeded());
    const { controller } = harness({ state, commitResult: { ok: false, error: 'The attempt could not be resolved.' } });
    await controller.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    const done = await controller.commit();
    assert.equal(done.ok, false);
    assert.equal(controller.phase(), 'preview');
    assert.equal(controller.getState().error, 'The attempt could not be resolved.');
    assert.match(renderAttemptMarkup(controller.getModel()), /The attempt could not be resolved\./);
});

test('an impossible attempt cannot be committed; Rethink goes back to the input with the words', async () => {
    const { state } = withEncounter(seeded());
    const { controller, calls } = harness({ state, adjudication: judged({ odds: 'impossible', kind: 'other' }) });
    await controller.submit({ text: 'fly away', source: 'free' });
    assert.equal(controller.getState().preview.label, 'impossible');
    assert.equal((await controller.commit()).reason, 'impossible');
    assert.equal(calls.commit.length, 0);
    assert.equal(controller.setPush(true).ok, true);
    assert.equal(controller.getState().push, false, 'impossible cannot be pushed');
    controller.rethink();
    assert.equal(controller.phase(), 'idle');
    assert.equal(controller.getState().draft, 'fly away');
});

test('a preview the world has moved past is dropped, not committed', async () => {
    const { state, ids } = withEncounter(seeded());
    const { controller, world, calls } = harness({ state });
    await controller.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    world.state = inFight(state, ids);
    assert.equal(controller.sync(), true);
    assert.equal(controller.phase(), 'idle');
    assert.match(controller.getState().error, /situation changed/i);

    await controller.submit({ text: 'strike', source: 'free' });
    world.state = state;
    const done = await controller.commit();
    assert.equal(done.reason, 'stale');
    assert.equal(calls.commit.length, 0);
});

test('cancel aborts the agent call; a newer attempt supersedes an older one', async () => {
    const { state } = withEncounter(seeded());
    const pending = [];
    const controller = createAttemptController({
        getState: () => state,
        adjudicate: ({ signal }) => new Promise((resolveCall) => {
            pending.push({ signal, resolveCall });
        }),
    });
    const first = controller.submit({ text: 'first idea', source: 'free' });
    assert.equal(controller.phase(), 'weighing');
    assert.equal(controller.cancel(), true);
    assert.equal(pending[0].signal.aborted, true);
    assert.equal(controller.phase(), 'idle');
    pending[0].resolveCall({ ok: false, reason: 'aborted' });
    assert.equal((await first).reason, 'superseded');

    const older = controller.submit({ text: 'older', source: 'free' });
    const newer = controller.submit({ text: 'newer', source: 'free' });
    assert.equal(pending[1].signal.aborted, true, 'the older call was aborted');
    pending[1].resolveCall({ ok: true, adjudication: judged() });
    pending[2].resolveCall({ ok: true, adjudication: judged({ odds: 'likely' }) });
    assert.equal((await older).reason, 'superseded');
    assert.equal((await newer).ok, true);
    assert.equal(controller.getState().attempt.text, 'newer');
    assert.equal(controller.getState().preview.label, 'likely');
});

test('an agent failure or a missing agent falls back to a risky judgement', async () => {
    const { state } = withEncounter(seeded());
    const broken = createAttemptController({ getState: () => state, adjudicate: async () => { throw new Error('boom'); } });
    const result = await broken.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    assert.equal(result.ok, true);
    assert.equal(result.adjudication.fallback, true);
    assert.equal(result.preview.label, 'risky');
    const none = createAttemptController({ getState: () => state });
    assert.equal((await none.submit({ text: 'engage', source: 'chip', approach: 'engage' })).adjudication.kind, 'engage');
    assert.equal((await none.submit({ text: '   ' })).reason, 'empty');
});

test('a second attempt cannot start while one is being committed', async () => {
    const { state } = withEncounter(seeded());
    let release;
    const { controller } = harness({
        state,
        commitResult: () => new Promise((resolveCommit) => { release = () => resolveCommit({ ok: true, record: {} }); }),
    });
    await controller.submit({ text: 'talk', source: 'chip', approach: 'talk' });
    const committing = controller.commit();
    assert.equal(controller.phase(), 'committing');
    assert.equal((await controller.submit({ text: 'again', source: 'free' })).reason, 'busy');
    assert.equal(controller.rethink(), false);
    release();
    assert.equal((await committing).ok, true);
});

/* ------------------------------------------------------------------ */
/* Fight messages are attempts                                          */
/* ------------------------------------------------------------------ */

test('a message becomes an attempt only during a fight', () => {
    const send = (overrides) => decideMessageSend({ text: 'I swing the pipe at his knee', fightActive: true, ...overrides });
    assert.deepEqual(send({}), { action: 'attempt', reason: 'fight' });
    assert.equal(send({ fightActive: false }).action, 'pass');
    assert.equal(send({ fightActive: false }).reason, 'no-fight');
    assert.equal(send({ text: '   ' }).reason, 'empty');
    assert.equal(send({ text: '/neoterra open' }).reason, 'command');
    assert.equal(send({ text: '/neoterra open' }).action, 'pass');
    assert.equal(send({ endingActive: true }).action, 'pass');
    assert.deepEqual(send({ phase: 'committing' }), { action: 'hold', reason: 'committing' });
    // Weighing or a preview on screen does not block: the new message replaces it.
    assert.equal(send({ phase: 'weighing' }).action, 'attempt');
    assert.equal(send({ phase: 'preview' }).action, 'attempt');
});

test('only a plain Enter sends, and not on a phone unless "always"', () => {
    const key = (overrides) => ({ key: 'Enter', ...overrides });
    assert.equal(isSendKeyEvent(key({}), { sendOnEnter: 0, mobile: false }), true);
    assert.equal(isSendKeyEvent(key({}), { sendOnEnter: 0, mobile: true }), false);
    assert.equal(isSendKeyEvent(key({}), { sendOnEnter: 1, mobile: true }), true);
    assert.equal(isSendKeyEvent(key({}), { sendOnEnter: -1, mobile: false }), false);
    for (const modifier of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey', 'isComposing']) {
        assert.equal(isSendKeyEvent(key({ [modifier]: true }), { sendOnEnter: 1 }), false, modifier);
    }
    assert.equal(isSendKeyEvent({ key: 'a' }, { sendOnEnter: 1 }), false);
    assert.equal(isSendKeyEvent(null), false);
});

test('chip routing: an engage chip opens a fight only outside one; in a fight it is prose', () => {
    const { state, ids } = withEncounter(seeded());
    const engage = { kind: 'combat', target: 'engage', action: 'strike' };
    assert.equal(resolveChoiceRoute(engage, state).route, 'combat');
    assert.equal(resolveChoiceRoute(engage, inFight(state, ids)).route, 'prose');
    assert.equal(resolveChoiceRoute({ label: 'Hit him with the pipe' }, inFight(state, ids)).route, 'prose');
});

/* ------------------------------------------------------------------ */
/* Wiring (source-level: the shell needs a DOM to run)                  */
/* ------------------------------------------------------------------ */

test('the shell wires the Adjudicator, the send guard and the debug hooks', () => {
    const source = readFileSync(join(ROOT, 'src/ui/shell.js'), 'utf8');
    assert.match(source, /adjudicator: createAdjudicator\(\{/);
    assert.match(source, /document\.addEventListener\('click', onClick, true\)/);
    assert.match(source, /document\.addEventListener\('keydown', onKeydown, true\)/);
    assert.match(source, /event\.stopImmediatePropagation\(\)/);
    assert.match(source, /attempt: async \(text, \{ push = false, commit = true, approach = null \} = \{\}\)/);
    assert.match(source, /encounterAction: \(id\) =>/);
    assert.match(source, /source: 'message'/);
    // The retired bar is gone from the shell.
    assert.doesNotMatch(source, /mountEncounterBar|disposeEncounterBar|runEncounterCheck/);
});
