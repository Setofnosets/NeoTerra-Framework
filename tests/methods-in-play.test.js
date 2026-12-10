import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONVERSION_FORM_KINDS, playerOwnerId } from '../src/core/phase5-contract.js';
import {
    dropChatMethod,
    hasConvertingPower,
    hasPendingMethod,
    isMethodChecked,
    keepChatMethod,
    markMethodChecked,
    methodDraftCandidates,
    methodExport,
    methodExportJson,
    methodToFormFields,
    playerMethodOwnerId,
    validateMethodForm,
} from '../src/flows/methods.js';
import { runMethodDraftCheck } from '../src/flows/method-drafting.js';
import {
    METHOD_DRAFT_SCHEMA,
    buildMethodDraftPrompt,
    createMethodDrafter,
    normalizeMethodDraft,
} from '../src/agents/method-drafter.js';
import {
    addPendingOps,
    describeOp,
    normalizeMethodOp,
    readPendingOps,
    resolvePendingOp,
    ENGINE_OP_KINDS,
} from '../src/agents/tracker-ops.js';
import { chatMethods } from '../src/data/methods.js';
import { buildMethodsPanel, methodCopyText, renderMethodsSection, emptyMethodFormState, methodFieldsFromValues } from '../src/ui/codex-methods.js';
import { buildCodexView, renderCodexMarkup } from '../src/ui/codex.js';
import { createWorldStateStore } from '../src/state/store.js';
import { DEFAULT_SETTINGS } from '../src/core/defaults.js';
import { AGENT_IDS } from '../src/core/constants.js';
import { DEFAULT_AGENT_PROMPTS } from '../src/agents/prompts.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const locations = readJson('data/locations.json');
const formGroups = readJson('data/form-groups.json');
const formRules = readJson('data/form-rules.json');
const season = readJson('data/seasons/s1.json');
const CONTEXT = { registry, factions, locations, formGroups, formRules };

const ME = 's1.vaiva.colorgarde';
const AURELIA = 's1.aurelia.longshot';
const TINDUR = 's1.tindur.sharkbite';

function seeded(player = { identity: 'custom', displayName: 'Alex' }) {
    const store = createWorldStateStore({
        metadata: {}, chatId: 'methods-test', storage: null, schedule: () => 1, cancel: () => {}, context: CONTEXT,
    });
    store.seed({
        season, registry, factions, locations, formGroups, formRules,
        chatId: 'methods-test', player, now: 1700000000000,
    });
    return store;
}

const POWER = { name: 'Fox Fire Kiss', description: 'Turns someone into a loyal fox thrall.', type: 'control', cost: 'willpower' };

/** A store where Aurelia (only) has a converting power and no one owns a method. */
function withConverter(player) {
    const store = seeded(player);
    const state = store.get();
    const characters = Object.fromEntries(Object.entries(state.characters).map(([id, character]) => [
        id, { ...character, powers: id === AURELIA ? [POWER] : [], abilities: [] },
    ]));
    store.replace({ ...state, characters });
    return store;
}

const METHOD = {
    name: 'Kitsune Reconstruction',
    ownerId: AURELIA,
    how: 'She rewrites a captive through a long fox-fire kiss.',
    requirements: 'The victim must be restrained.',
    becomes: { formKind: 'corrupted', text: 'A fox-eared devotee.' },
    cure: { byIds: [TINDUR], how: 'Break the kiss with a stronger will.' },
    stageWords: ['warm', 'fogged', 'hers'],
};

/* ------------------------------------------------------------------ */
/* Detection                                                            */
/* ------------------------------------------------------------------ */

test('hasConvertingPower matches converting language on control or transformation powers', () => {
    const yes = [
        { name: 'Mind Control', description: 'Bends wills.', type: 'control' },
        { name: 'Hypnotic Gaze', description: 'Holds eyes.', type: 'control' },
        { name: 'Siren Song', description: 'Enthralls whoever listens.', type: 'control' },
        { name: 'Plague Touch', description: 'Infects with a slow rot.', type: 'transformation' },
        { name: 'Hex', description: 'Lays a curse on a foe.', type: 'control' },
        { name: 'Rite of Knights', description: 'Knights a chosen servant.', type: 'control' },
        { name: 'Reshape', description: 'Turns someone into a doll.', type: 'transformation' },
        { name: 'Conditioning', description: 'Slow training of the will.', type: 'control' },
        { name: 'Thrall Chain', description: 'Binds a thrall.', type: 'control' },
        { name: 'Convert', description: 'Turns allies against their side.', type: 'control' },
        { name: 'Corrupting Aura', description: 'Corrupts the pure.', type: 'transformation' },
        { name: 'Brainwash', description: 'Overwrites memory.', type: 'control' },
    ];
    for (const power of yes) {
        assert.equal(hasConvertingPower({ powers: [power] }), true, power.name);
    }
});

test('hasConvertingPower ignores plain powers, wrong types and empty characters', () => {
    assert.equal(hasConvertingPower({ powers: [{ name: 'Fireball', description: 'A blast of flame.', type: 'attack' }] }), false);
    // Converting words on an attack power do not count.
    assert.equal(hasConvertingPower({ powers: [{ name: 'Curse Cannon', description: 'Fires cursed bolts.', type: 'attack' }] }), false);
    assert.equal(hasConvertingPower({ powers: [{ name: 'Telekinesis', description: 'Moves objects.', type: 'control' }] }), false);
    assert.equal(hasConvertingPower({}), false);
    assert.equal(hasConvertingPower(null), false);
    assert.equal(hasConvertingPower({ powers: [], abilities: ['Fast runner'] }), false);
});

test('hasConvertingPower reads ability lines when there are no typed powers', () => {
    assert.equal(hasConvertingPower({ abilities: ['Hypnotic voice that enthralls'] }), true);
    assert.equal(hasConvertingPower({ powers: [], abilities: ['Can infect people'] }), true);
});

test('candidates need a converting power, no method and no earlier check', () => {
    const store = withConverter();
    let state = store.get();
    assert.deepEqual(methodDraftCandidates(state, []), [AURELIA]);
    // A method she owns removes her.
    assert.deepEqual(methodDraftCandidates(keepChatMethod(state, METHOD), []), []);
    // A shipped method owned by her removes her too.
    const shipped = [{ ...METHOD, id: 'kr', helperIds: [], factionId: null, origin: 'data', stageWords: [...METHOD.stageWords] }];
    assert.deepEqual(methodDraftCandidates(state, shipped), []);
    // So does being a helper of someone else's method.
    const helped = [{ ...shipped[0], id: 'other', ownerId: 's1.claire.atropos', helperIds: [AURELIA] }];
    assert.deepEqual(methodDraftCandidates(state, helped), []);
    // Checked once, never again.
    state = markMethodChecked(state, AURELIA);
    assert.equal(isMethodChecked(state, AURELIA), true);
    assert.deepEqual(methodDraftCandidates(state, []), []);
    // A dead character is not in the story.
    const dead = { ...store.get(), characters: { ...store.get().characters, [AURELIA]: { ...store.get().characters[AURELIA], alive: false } } };
    assert.deepEqual(methodDraftCandidates(dead, []), []);
});

test('the detection runs once per character, however the draft goes', async () => {
    const store = withConverter();
    let calls = 0;
    const failing = { async draft() { calls += 1; return { ok: false, reason: 'error' }; } };
    const first = await runMethodDraftCheck({ store, drafter: failing, chatKey: 'a' });
    assert.equal(first.characterId, AURELIA);
    assert.equal(first.queued, false);
    assert.equal(isMethodChecked(store.get(), AURELIA), true);
    const second = await runMethodDraftCheck({ store, drafter: failing, chatKey: 'a' });
    assert.equal(second.characterId, null);
    assert.equal(calls, 1);
    assert.equal(readPendingOps(store.get()).length, 0);
});

test('a good draft is queued as a method op, with a confirm summary, and not repeated', async () => {
    const store = withConverter();
    const drafter = { async draft({ characterId }) { return { ok: true, method: normalizeMethodDraft({ ...METHOD }, { ownerId: characterId }) }; } };
    let refreshed = 0;
    const result = await runMethodDraftCheck({ store, drafter, chatKey: 'b', onQueued: () => { refreshed += 1; } });
    assert.equal(result.queued, true);
    assert.equal(refreshed, 1);
    const pending = readPendingOps(store.get());
    assert.equal(pending.length, 1);
    assert.equal(pending[0].op.kind, 'method');
    assert.match(pending[0].summary, /has a way of turning people: Kitsune Reconstruction$/);
    assert.ok(hasPendingMethod(store.get()));
    // While one waits, nothing else is drafted.
    const again = await runMethodDraftCheck({ store, drafter, chatKey: 'b' });
    assert.equal(again.queued, false);
});

test('a failed or stale draft still leaves the character checked', async () => {
    const store = withConverter();
    const drafter = { async draft() { return { ok: true, method: normalizeMethodDraft({ ...METHOD }, { ownerId: AURELIA }) }; } };
    const result = await runMethodDraftCheck({ store, drafter, chatKey: 'c', isCurrent: () => false });
    assert.equal(result.reason, 'stale');
    assert.equal(isMethodChecked(store.get(), AURELIA), true);
    assert.equal(readPendingOps(store.get()).length, 0);
});

/* ------------------------------------------------------------------ */
/* The agent                                                            */
/* ------------------------------------------------------------------ */

function runnerReturning(value) {
    return { calls: [], async runAgent(request) { this.calls.push(request); return { value }; } };
}

const RAW_DRAFT = {
    name: 'Kitsune Reconstruction',
    how: 'She rewrites a captive through a long fox-fire kiss.',
    requirements: 'The victim must be restrained.',
    becomes: { formKind: 'corrupted', text: 'A fox-eared devotee.' },
    cure: { byIds: [TINDUR, 'nobody-here'], how: 'Break the kiss with a stronger will.' },
    stageWords: ['warm', 'fogged', 'hers'],
};

test('normalizeMethodDraft owns the method, keeps known cure givers and falls back to plain stage words', () => {
    const method = normalizeMethodDraft(RAW_DRAFT, { ownerId: AURELIA, characterIds: [AURELIA, TINDUR] });
    assert.equal(method.ownerId, AURELIA);
    assert.equal(method.origin, 'chat');
    assert.equal(method.id, 'kitsune-reconstruction');
    assert.deepEqual(method.cure.byIds, [TINDUR]);
    assert.deepEqual(method.stageWords, ['warm', 'fogged', 'hers']);
    const plain = normalizeMethodDraft({ ...RAW_DRAFT, stageWords: ['one'], cure: null }, { ownerId: AURELIA });
    assert.deepEqual(plain.stageWords, ['touched', 'spreading', 'deep']);
    assert.equal(plain.cure, null);
    // A taken id gets a suffix.
    assert.equal(normalizeMethodDraft(RAW_DRAFT, { ownerId: AURELIA, takenIds: ['kitsune-reconstruction'] }).id, 'kitsune-reconstruction-2');
    // Unusable output.
    assert.equal(normalizeMethodDraft({ ...RAW_DRAFT, becomes: { formKind: 'nope', text: '' } }, { ownerId: AURELIA }), null);
    assert.equal(normalizeMethodDraft({ ...RAW_DRAFT, how: '' }, { ownerId: AURELIA }), null);
    assert.equal(normalizeMethodDraft(null, { ownerId: AURELIA }), null);
});

test('the drafter sends the character, the tone line and words only; off or failing drafts nothing', async () => {
    const store = withConverter();
    const state = store.get();
    const runner = runnerReturning(RAW_DRAFT);
    const settings = { ...DEFAULT_SETTINGS, contentTone: 'restrained' };
    const agent = createMethodDrafter({ runner, getSettings: () => settings });
    const outcome = await agent.draft({ state, characterId: AURELIA });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.method.ownerId, AURELIA);
    const call = runner.calls[0];
    assert.equal(call.agentId, 'methodDrafter');
    assert.match(call.overrides.prompt, /Content tone: restrained/);
    assert.match(call.prompt, /Fox Fire Kiss/);
    assert.match(call.prompt, /Known characters/);
    assert.deepEqual(call.schema.required, METHOD_DRAFT_SCHEMA.required);
    assert.ok(buildMethodDraftPrompt({ state, characterId: AURELIA }).includes('Write in words only'));

    const off = createMethodDrafter({ runner: runnerReturning(RAW_DRAFT), getSettings: () => ({ agents: { methodDrafter: { enabled: false } } }) });
    assert.deepEqual(await off.draft({ state, characterId: AURELIA }), { ok: false, reason: 'disabled' });
    const bad = createMethodDrafter({ runner: runnerReturning({ nope: true }), getSettings: () => DEFAULT_SETTINGS });
    assert.equal((await bad.draft({ state, characterId: AURELIA })).reason, 'invalid-output');
    const throwing = createMethodDrafter({ runner: { async runAgent() { throw new Error('boom'); } }, getSettings: () => DEFAULT_SETTINGS, log: () => {} });
    assert.equal((await throwing.draft({ state, characterId: AURELIA })).reason, 'error');
    assert.equal((await agent.draft({ state, characterId: 'ghost' })).reason, 'no-character');
});

test('the drafter is registered like the other agents', () => {
    assert.ok(AGENT_IDS.includes('methodDrafter'));
    assert.match(DEFAULT_AGENT_PROMPTS.methodDrafter, /read-only/);
    assert.equal(DEFAULT_SETTINGS.agents.methodDrafter.enabled, true);
    assert.equal(DEFAULT_SETTINGS.agents.methodDrafter.cadence, 'onRequest');
    assert.ok(ENGINE_OP_KINDS.includes('method'));
});

/* ------------------------------------------------------------------ */
/* Keep / Set aside                                                     */
/* ------------------------------------------------------------------ */

function queued(store, method = METHOD) {
    const op = normalizeMethodOp({ kind: 'method', method }, store.get());
    assert.equal(op.ok, true);
    store.replace(addPendingOps(store.get(), [op.op]));
    return readPendingOps(store.get()).at(-1);
}

test('Keep pushes the method into flags.methods with origin chat', () => {
    const store = withConverter();
    const entry = queued(store);
    const result = resolvePendingOp(store.get(), entry.id, true, { context: CONTEXT });
    assert.equal(result.ok, true);
    assert.equal(result.state.flags.methods.length, 1);
    assert.equal(result.state.flags.methods[0].origin, 'chat');
    assert.equal(chatMethods(result.state)[0].ownerId, AURELIA);
    assert.equal(readPendingOps(result.state).length, 0);
});

test('Keep replaces a chat method with the same id', () => {
    const store = withConverter();
    let state = keepChatMethod(store.get(), METHOD);
    state = keepChatMethod(state, { ...METHOD, how: 'A newer, longer rite of fox-fire.' });
    assert.equal(state.flags.methods.length, 1);
    assert.equal(chatMethods(state)[0].how, 'A newer, longer rite of fox-fire.');
    // Through the op, too.
    store.replace(state);
    const entry = queued(store, { ...METHOD, how: 'Third version of the rite.' });
    const kept = resolvePendingOp(store.get(), entry.id, true, { context: CONTEXT });
    assert.equal(kept.state.flags.methods.length, 1);
    assert.equal(chatMethods(kept.state)[0].how, 'Third version of the rite.');
});

test('Set aside drops the draft and adds nothing', () => {
    const store = withConverter();
    const entry = queued(store);
    const result = resolvePendingOp(store.get(), entry.id, false, { context: CONTEXT });
    assert.equal(result.ok, true);
    assert.equal(chatMethods(result.state).length, 0);
    assert.equal(readPendingOps(result.state).length, 0);
});

test('a method op needs a known owner and a usable method; unknown cure givers are dropped', () => {
    const state = withConverter().get();
    assert.equal(normalizeMethodOp({ kind: 'method', method: { ...METHOD, ownerId: 'ghost' } }, state).ok, false);
    assert.equal(normalizeMethodOp({ kind: 'method', method: { ...METHOD, how: '' } }, state).ok, false);
    const ok = normalizeMethodOp({ kind: 'method', method: { ...METHOD, cure: { byIds: [TINDUR, 'ghost'], how: 'Break it.' } } }, state);
    assert.deepEqual(ok.op.method.cure.byIds, [TINDUR]);
    assert.match(describeOp(ok.op, state), /has a way of turning people: Kitsune Reconstruction$/);
});

test('dropChatMethod removes by id', () => {
    const state = keepChatMethod(withConverter().get(), METHOD);
    const id = chatMethods(state)[0].id;
    assert.equal(chatMethods(dropChatMethod(state, id)).length, 0);
    assert.equal(dropChatMethod(state, 'other'), state);
});

/* ------------------------------------------------------------------ */
/* Editor: save validation, export, the player's own method             */
/* ------------------------------------------------------------------ */

const FORM = {
    name: 'Honey Trap',
    how: 'A long dinner and a drugged cup.',
    requirements: 'Alone with the target.',
    formKind: 'treated',
    becomesText: 'A pliant companion.',
    cureBy: [TINDUR, 'unknown'],
    cureHow: 'Cleanse with sea salt.',
    stageWords: ['dazed', 'soft', 'hers'],
};

test('validateMethodForm builds a method and rejects bad forms', () => {
    const state = withConverter().get();
    const base = { ownerId: AURELIA, state, knownIds: Object.keys(state.characters) };
    const ok = validateMethodForm(FORM, base);
    assert.equal(ok.ok, true);
    assert.equal(ok.method.id, 'honey-trap');
    assert.equal(ok.method.origin, 'chat');
    assert.deepEqual(ok.method.cure.byIds, [TINDUR]);

    const badKind = validateMethodForm({ ...FORM, formKind: 'wizard' }, base);
    assert.equal(badKind.ok, false);
    assert.match(badKind.errors.join(' '), /victims become/i);
    for (const kind of CONVERSION_FORM_KINDS) {
        assert.equal(validateMethodForm({ ...FORM, formKind: kind }, base).ok, true, kind);
    }
    assert.equal(validateMethodForm({ ...FORM, how: '   ' }, base).ok, false);
    assert.equal(validateMethodForm({ ...FORM, name: '' }, base).ok, false);
    assert.equal(validateMethodForm(FORM, { ...base, ownerId: null }).ok, false);

    const partial = validateMethodForm({ ...FORM, stageWords: ['dazed', '', 'hers'] }, base);
    assert.equal(partial.ok, false);
    assert.match(partial.errors.join(' '), /stage words/i);
    const none = validateMethodForm({ ...FORM, stageWords: ['', '', ''] }, base);
    assert.equal(none.ok, true);
    assert.deepEqual(none.method.stageWords, ['touched', 'spreading', 'deep']);

    // Cure rules: cure givers need a how; "no cure" clears both.
    assert.equal(validateMethodForm({ ...FORM, cureHow: '' }, base).ok, false);
    assert.equal(validateMethodForm({ ...FORM, cureBy: [], cureHow: '' }, base).method.cure, null);
    assert.equal(validateMethodForm({ ...FORM, noCure: true }, base).method.cure, null);
});

test('a new method never takes a taken id; editing keeps its own id', () => {
    const state = keepChatMethod(withConverter().get(), { ...METHOD, name: 'Honey Trap', id: 'honey-trap' });
    const base = { ownerId: AURELIA, state, knownIds: Object.keys(state.characters) };
    assert.equal(validateMethodForm(FORM, base).method.id, 'honey-trap-2');
    assert.equal(validateMethodForm(FORM, { ...base, existingId: 'honey-trap' }).method.id, 'honey-trap');
});

test('the edit form round-trips a method', () => {
    const method = validateMethodForm(FORM, { ownerId: AURELIA, state: withConverter().get() }).method;
    const fields = methodToFormFields(method);
    const again = validateMethodForm(fields, { ownerId: AURELIA, state: withConverter().get(), existingId: method.id });
    assert.deepEqual(again.method, method);
    assert.deepEqual(methodFieldsFromValues({ name: 'x', stageWord0: 'a', stageWord1: 'b', stageWord2: 'c' }).stageWords, ['a', 'b', 'c']);
});

test('Copy as JSON gives the shipped file shape: no origin, same keys', () => {
    const state = keepChatMethod(withConverter().get(), METHOD);
    const id = chatMethods(state)[0].id;
    const json = JSON.parse(methodCopyText(state, id));
    assert.equal('origin' in json, false);
    assert.deepEqual(Object.keys(json).sort(), ['becomes', 'cure', 'factionId', 'helperIds', 'how', 'id', 'name', 'ownerId', 'requirements', 'stageWords']);
    assert.equal(json.ownerId, AURELIA);
    assert.equal(methodExport(null), null);
    assert.equal(methodExportJson(chatMethods(state)[0]), JSON.stringify(json, null, 2));
    assert.equal(methodCopyText(state, 'missing'), null);
});

test('the player can own a method: canon card id or "player" for a custom persona', () => {
    const canon = seeded({ identity: 'canon', characterId: ME }).get();
    const custom = seeded().get();
    assert.equal(playerMethodOwnerId(canon), ME);
    assert.equal(playerMethodOwnerId(custom), 'player');
    assert.equal(playerOwnerId(custom), 'player');
    for (const state of [canon, custom]) {
        const owner = playerMethodOwnerId(state);
        const saved = validateMethodForm(FORM, { ownerId: owner, state, knownIds: Object.keys(state.characters) });
        assert.equal(saved.ok, true);
        const kept = keepChatMethod(state, saved.method);
        assert.equal(buildMethodsPanel(kept, owner).methods[0].ownerId, owner);
    }
});

test('the Codex shows methods: shipped read-only, chat editable, player section for a custom persona', () => {
    const shipped = [{ ...METHOD, id: 'shipped-one', name: 'Shipped One', helperIds: [], factionId: null, origin: 'data', stageWords: [...METHOD.stageWords] }];
    let state = keepChatMethod(withConverter().get(), { ...METHOD, name: 'Played One', id: 'played-one' });
    const panel = buildMethodsPanel(state, AURELIA, 'Aurelia', shipped);
    assert.deepEqual(panel.methods.map((m) => [m.id, m.readOnly]).sort(), [['played-one', false], ['shipped-one', true]]);
    const html = renderMethodsSection(panel, { choices: [{ id: TINDUR, name: 'Tindur' }] });
    assert.match(html, /Corruption methods/);
    assert.match(html, /data-neoterra-method-copy="shipped-one"/);
    assert.match(html, /data-neoterra-method-edit="played-one"/);
    assert.doesNotMatch(html, /data-neoterra-method-edit="shipped-one"/);
    assert.doesNotMatch(html, /data-neoterra-method-delete="shipped-one"/);
    assert.match(html, /data-neoterra-method-add="/);
    const formHtml = renderMethodsSection(panel, { form: emptyMethodFormState(AURELIA), choices: [{ id: TINDUR, name: 'Tindur' }] });
    assert.match(formHtml, /data-neoterra-method-form/);
    assert.match(formHtml, /stageWord2/);
    assert.match(formHtml, /No cure/);
    assert.doesNotMatch(renderMethodsSection(panel, { form: emptyMethodFormState('someone-else') }), /data-neoterra-method-form/);

    const view = buildCodexView({ state, season, registry, formGroups, formRules, selectedId: AURELIA });
    assert.equal(view.selected.methods.ownerId, AURELIA);
    assert.ok(view.playerMethods, 'custom persona gets its own section');
    assert.equal(view.playerMethods.ownerId, 'player');
    const markup = renderCodexMarkup(view);
    assert.match(markup, /Your corruption methods/);
    assert.match(markup, /data-neoterra-methods="s1\.aurelia\.longshot"/);

    state = seeded({ identity: 'canon', characterId: ME }).get();
    const canonView = buildCodexView({ state, season, registry, formGroups, formRules, selectedId: ME });
    assert.equal(canonView.playerMethods, null);
    assert.equal(canonView.selected.methods.ownerId, ME);
});
