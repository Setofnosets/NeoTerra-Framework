import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { validateCorruptionMethods } from '../tools/build-data.mjs';
import { normalizeMethods, seasonMainMethod } from '../src/data/methods.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

const document = readJson('data/corruption/methods.json');
const registry = readJson('data/characters/index.json');
const factions = readJson('data/factions.json');
const rules = readJson('data/form-rules.json').rules;
const s4 = readJson('data/seasons/s4.json');
const { methods, errors } = normalizeMethods(document);

const seasonOf = (method) => /^(s1dark|s1|s2|s3|s4)\./.exec(method.ownerId)?.[1];

test('the shipped methods file normalizes with no errors and loses nothing', () => {
    assert.deepEqual(errors, []);
    assert.equal(methods.length, document.methods.length);
    methods.forEach((method, index) => {
        const raw = document.methods[index];
        // Text beyond the contract's limits would be clipped silently.
        assert.equal(method.how, raw.how, `${method.id}.how`);
        assert.equal(method.requirements, raw.requirements, `${method.id}.requirements`);
        assert.equal(method.becomes.text, raw.becomes.text, `${method.id}.becomes.text`);
        assert.equal(method.name, raw.name, `${method.id}.name`);
        assert.deepEqual(method.stageWords, raw.stageWords, `${method.id}.stageWords`);
        assert.equal(method.cure?.how ?? null, raw.cure?.how ?? null, `${method.id}.cure.how`);
        assert.equal(method.cure === null, raw.cure === null);
        assert.ok(method.requirements.length > 0, `${method.id} needs requirements`);
    });
});

test('every owner, helper, cure id and faction exists', () => {
    const ids = new Set(registry.entries.map((entry) => entry.id));
    const factionIds = new Set(factions.factions.map((faction) => faction.id));
    for (const method of methods) {
        assert.ok(ids.has(method.ownerId), `${method.id} owner ${method.ownerId}`);
        for (const id of method.helperIds) assert.ok(ids.has(id), `${method.id} helper ${id}`);
        for (const id of method.cure?.byIds ?? []) assert.ok(ids.has(id), `${method.id} cure ${id}`);
        if (method.factionId) assert.ok(factionIds.has(method.factionId), `${method.id} faction ${method.factionId}`);
    }
    assert.deepEqual(validateCorruptionMethods(document, registry, factions), []);
});

test('each of the five seasons has a method and each season lists its main method first', () => {
    for (const season of ['s1', 's1dark', 's2', 's3', 's4']) {
        assert.ok(methods.some((method) => seasonOf(method) === season), `${season} has a method`);
    }
    const order = methods.map(seasonOf);
    const firstSeen = [...new Set(order)];
    assert.deepEqual(firstSeen, ['s1', 's1dark', 's2', 's3', 's4'], 'grouped by season in order');
    assert.deepEqual(order, [...order].sort((a, b) => firstSeen.indexOf(a) - firstSeen.indexOf(b)));
    const first = (season) => methods.find((method) => seasonOf(method) === season).id;
    assert.equal(first('s1'), 'beast-conversion-program');
    assert.equal(first('s1dark'), 'carols-knighting');
    assert.equal(first('s2'), 'leilas-living-curse');
    assert.equal(first('s3'), 'virezes-treats');
    assert.equal(first('s4'), 'noahs-hivemind-hosts');
});

test('the main method of each season is what seasonMainMethod picks', () => {
    const state = (characterIds, player = { identity: 'custom' }) => ({
        player,
        characters: Object.fromEntries(characterIds.map((id) => [id, { id }])),
    });
    assert.equal(seasonMainMethod(state(['s1.claire.atropos']), methods).id, 'beast-conversion-program');
    assert.equal(seasonMainMethod(state(['s2.leila.renya']), methods).id, 'leilas-living-curse');
    assert.equal(seasonMainMethod(state(['s4.noah.atropos.phage.clotho']), methods).id, 'noahs-hivemind-hosts');
    // S1Dark: the player is Carol, so her own method is not the source.
    const dark = state(
        ['s1dark.carol.bleeding-heart', 's1dark.akui.koden.cyber.sakura'],
        { identity: 'canon', characterId: 's1dark.carol.bleeding-heart' },
    );
    assert.equal(seasonMainMethod(dark, methods).id, 'akuis-overwrite');
});

test('methods carry the canon becomes kinds and cures', () => {
    const byId = Object.fromEntries(methods.map((method) => [method.id, method]));
    assert.equal(byId['beast-conversion-program'].becomes.formKind, 'corrupted');
    assert.equal(byId['carols-knighting'].becomes.formKind, 'knighted');
    assert.equal(byId['carols-knighting'].ownerId, 's1dark.carol.bleeding-heart');
    assert.equal(byId['akuis-overwrite'].becomes.formKind, 'infected');
    assert.equal(byId['jacquelines-poison'].becomes.formKind, 'poisoned');
    assert.equal(byId['cleansing-redemption'].becomes.formKind, 'cleansed');
    assert.deepEqual(byId['leilas-living-curse'].stageWords, ['marked', 'cursed', 'Renya-ized']);
    assert.match(byId['leilas-living-curse'].becomes.text, /grunts/i);
    assert.match(byId['leilas-living-curse'].becomes.text, /inner circle/i);
    assert.equal(byId['virezes-treats'].becomes.formKind, 'treated');
    assert.equal(byId['winter-rebirth-program'].becomes.formKind, 'coldhearted');
    assert.match(byId['winter-rebirth-program'].cure.how, /emotional thaw/i);
    assert.match(byId['noahs-hivemind-hosts'].cure.how, /hivemind/i);
    assert.equal(byId['kitsune-reconstruction'].becomes.formKind, 'infected');
    for (const method of methods) assert.equal(method.stageWords.length, 3, method.id);
});

test('the build check catches broken method data', () => {
    const bad = {
        methods: [
            { ...document.methods[0], id: 'one', ownerId: 'nobody.here' },
            { ...document.methods[0], id: 'two', factionId: 'no-such-faction', helperIds: ['ghost'] },
            { ...document.methods[0], id: 'one' },
            { ...document.methods[0], id: 'three', how: '' },
            { ...document.methods[0], id: 'four', cure: { byIds: ['missing.id'], how: 'x' } },
            { ...document.methods[0], id: 'five', stageWords: ['a', 'b'] },
        ],
    };
    const problems = validateCorruptionMethods(bad, registry, factions).join('\n');
    assert.match(problems, /ownerId "nobody\.here"/);
    assert.match(problems, /factionId "no-such-faction"/);
    assert.match(problems, /helperIds "ghost"/);
    assert.match(problems, /duplicate id one/);
    assert.match(problems, /methods\[3\]/);
    assert.match(problems, /cure\.byIds "missing\.id"/);
    assert.match(problems, /stageWords must be exactly three words/);
    assert.match(validateCorruptionMethods({}, registry, factions).join('\n'), /must be an array/);
});

test('Ginny\'s Regime and Kitsune Corporation exist and the S4 data credits them', () => {
    const byId = Object.fromEntries(factions.factions.map((faction) => [faction.id, faction]));
    assert.equal(byId['ginnys-regime'].name, "Ginny's Regime");
    assert.equal(byId['kitsune-corporation'].name, 'Kitsune Corporation');
    assert.equal(byId['ginnys-regime'].side, 'villain');
    assert.equal(byId['kitsune-corporation'].side, 'villain');

    const threats = Object.fromEntries(s4.threats.map((threat) => [threat.id, threat]));
    assert.equal(threats['s4.threat.cold-front'].sourceFactionId, 'ginnys-regime');
    assert.equal(threats['s4.threat.ginny-avalanche'].sourceFactionId, 'ginnys-regime');
    assert.deepEqual(
        s4.factions.map((faction) => faction.id).filter((id) => id === 'ginnys-regime' || id === 'kitsune-corporation').sort(),
        ['ginnys-regime', 'kitsune-corporation'],
    );

    const beats = Object.fromEntries(s4.canonBeats.map((beat) => [beat.id, beat]));
    const dragon = beats['s4.escalation.phage-clotho'];
    assert.match(dragon.description, /Ginny's Regime/);
    assert.match(dragon.description, /Kitsune Corporation/);
    const iceQueen = beats['s4.escalation.ice-queen'];
    assert.match(iceQueen.description, /Winter Rebirth Program freezes Claire/);
    assert.doesNotMatch(iceQueen.description, /Claire coldheartedly rewrites/);
});

test('form rules match each method\'s canon cure', () => {
    const rule = (id) => rules.find((entry) => entry.id === id);
    for (const id of ['rule.s1.aurelia.corrupted', 'rule.s1.tindur.corrupted', 'rule.s1.vaiva.corrupted']) {
        assert.equal(rule(id).reversibleBy, 'lachesis', id);
        assert.equal(rule(id).permanent, false, id);
    }
    for (const who of ['amy', 'annabelle', 'monika', 'laura', 'vaiva']) {
        assert.equal(rule(`rule.s2.${who}.corrupted`).reversibleBy, 'antidote');
        assert.equal(rule(`rule.s2.${who}.corrupted`).permanent, false);
    }
    for (const who of ['zara', 'lucia', 'ellie', 'keira', 'melissa', 'miracle']) {
        assert.equal(rule(`rule.s3.${who}.treated`).reversibleBy, 'reclaim');
        assert.equal(rule(`rule.s3.${who}.treated`).permanent, false);
    }
    // No canon cure for the vampire thrall.
    assert.equal(rule('rule.s3.umbra.corrupted').permanent, true);
    for (const who of ['brie', 'christina', 'rosy', 'vaiva']) {
        assert.equal(rule(`rule.s4.${who}.corrupted`).reversibleBy, 'hivemind');
        assert.equal(rule(`rule.s4.${who}.corrupted`).permanent, false);
    }
    // Event Horizon's mind was rebuilt from nothing: no cure.
    assert.equal(rule('rule.s4.anastasia.corrupted').permanent, true);
    for (const id of rules.filter((entry) => entry.trigger === 'coldhearted').map((entry) => entry.id)) {
        assert.equal(rule(id).reversibleBy, 'emotional', id);
        assert.equal(rule(id).sourceFaction, 'ginnys-regime', id);
    }
    for (const id of ['rule.s4.christina.infected', 'rule.s4.christina.infected.reverse']) {
        assert.equal(rule(id).reversibleBy, 'cure');
        assert.equal(rule(id).sourceFaction, 'kitsune-corporation');
    }
});
