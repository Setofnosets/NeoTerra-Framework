import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createProject,
    createSeasonLayer,
    createFormLayer,
    compileCard,
    cardFileInfo,
    lintCard,
    importCard,
    diffLayer,
    embedCardInPng,
    readCardFromPng,
    normalizeProject,
    buildDraftRequest,
    readDraftResponse,
} from '../tools/character-creator/core.js';
import { parseCardProfile } from '../src/data/card-profile.js';
import { classifyFilename, slugify } from '../tools/build-data.mjs';
import { extractPngCard } from '../tools/png-card.mjs';
import { buildCreatorData, buildCreatorPage } from '../tools/build-creator.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = buildCreatorData();

function sampleProject() {
    const project = createProject({ name: 'Bai Laohu', codename: 'Ivory Empress' });
    Object.assign(project.base.fields, {
        gender: 'Female',
        species: 'Goddess (White tiger)',
        side: 'Villain',
        faction: 'The Zodiacs (Tiger sect)',
        threatLevel: 'EX+',
        appearance: 'A tall woman with white hair.',
        abilities: 'Aerokinesis. Partial tiger transformation.',
        background: 'An ancient tiger deity.',
        personality: 'Graceful and condescending.',
        corruptionMethod: 'A roar that compels the defeated to kneel.',
        weakness: 'Overwhelming flame.',
    });
    project.base.relationships.push({ with: 'Crimson Crush', text: 'Calls her "little dragon".' });
    project.base.counters.push({ label: 'Draconic Countermeasures', text: 'Her wind disrupts dragon flight.' });
    project.base.card.firstMes = 'The tea house goes quiet when she enters.';
    return project;
}

test('a base card has the house layout and the parser reads every new field', () => {
    const card = compileCard(sampleProject(), { data: DATA });
    assert.equal(card.spec, 'chara_card_v3');
    assert.match(card.data.description, /^\[\{\{char\}\} is Bai Laohu, a supervillainess known as Ivory Empress\.\n\nSetting\/World: Neo Terra/);
    assert.match(card.data.description, /\]$/);
    const profile = parseCardProfile(card);
    assert.equal(profile.corruptionMethod, 'A roar that compels the defeated to kneel.');
    assert.deepEqual(profile.relationships.map((entry) => entry.with), ['Crimson Crush']);
    assert.deepEqual(profile.counters.map((entry) => entry.label), ['Draconic Countermeasures']);
    assert.equal(profile.weakness, 'Overwhelming flame.');
    assert.equal(profile.faction, 'The Zodiacs (Tiger sect)');
    assert.deepEqual(profile.extras, []);
});

test('a season overlay changes only what it sets and splits new abilities', () => {
    const project = sampleProject();
    const season = createSeasonLayer('s4');
    season.fields.threatLevel = 'OMEGA';
    season.newAbilities = 'Summons a district-wide storm.';
    season.events.push({ label: 'The Cold Front', text: 'In January 2043 she sided with Ginny.' });
    season.card.scenario = 'Current Events: Starting January 2043, the city is at war.';
    project.seasons.push(season);

    const base = compileCard(project, { data: DATA });
    const s4 = compileCard(project, { seasonId: 's4', data: DATA });
    assert.match(base.data.description, /Threat Level: EX\+/);
    assert.match(s4.data.description, /Threat Level: OMEGA/);
    assert.match(s4.data.description, /Original Abilities: Aerokinesis/);
    assert.match(s4.data.description, /New Abilities: Summons/);
    assert.match(s4.data.description, /Background: An ancient tiger deity\.\n\nThe Cold Front: In January 2043/);
    assert.equal(s4.data.scenario, 'Current Events: Starting January 2043, the city is at war.');
    assert.equal(base.data.scenario, '');
    // Season defaults: the S4 cards share eight lorebook entries.
    assert.ok(s4.data.character_book.entries.length >= 5);
    assert.ok(s4.data.character_book.entries.some((entry) => entry.keys.includes('Threat Level')));
});

test('an empty overlay entry removes an inherited relationship', () => {
    const project = sampleProject();
    const season = createSeasonLayer('s3');
    season.relationships.push({ with: 'crimson crush', text: '' });
    project.seasons.push(season);
    const card = compileCard(project, { seasonId: 's3', data: DATA });
    assert.doesNotMatch(card.data.description, /Relationship with/);
});

test('forms inherit their season and get build-data compatible filenames', () => {
    const project = sampleProject();
    const season = createSeasonLayer('s4');
    season.fields.attire = 'Winter robes.';
    project.seasons.push(season);
    const form = createFormLayer({ seasonId: 's4', kind: 'coldhearted', name: 'Frost Tiger' });
    form.fields.personality = 'Cold and obedient.';
    project.forms.push(form);

    const card = compileCard(project, { formId: form.id, data: DATA });
    assert.equal(card.data.name, 'Frost Tiger');
    assert.match(card.data.description, /Attire: Winter robes\./);
    assert.match(card.data.description, /Personality: Cold and obedient\./);

    const file = cardFileInfo(project, { formId: form.id, data: DATA });
    assert.equal(file.path, 'Chars/S4/Frost Tiger (Coldhearted Ivory Empress).json');
    assert.equal(classifyFilename(file.jsonName).formKind, 'coldhearted');
    assert.equal(file.registryId, `s4.${slugify(file.stem)}`);

    const baseFile = cardFileInfo(project, { seasonId: 's4', data: DATA });
    assert.equal(baseFile.path, 'Chars/S4/Bai Laohu-Ivory Empress.json');
    assert.equal(classifyFilename(baseFile.jsonName).formKind, 'base');
});

test('lint flags future knowledge, label leaks, and name speaker labels', () => {
    const project = sampleProject();
    const season = createSeasonLayer('s2');
    season.fields.background = 'She remembers the war of 2043.';
    season.card.firstMes = 'Appearance: tall.';
    season.card.mesExample = '<START>\nBai: Kneel.';
    project.seasons.push(season);
    const messages = lintCard(project, { seasonId: 's2', data: DATA }).map((issue) => issue.message).join('\n');
    assert.match(messages, /Mentions 2043/);
    assert.match(messages, /scene prose only/);
    assert.match(messages, /\{\{char\}\}:/);
    assert.deepEqual(lintCard(sampleProject(), { seasonId: 's4', data: DATA }).filter((issue) => issue.level !== 'info'), []);
});

test('importing a repo card round-trips its sections', () => {
    const raw = JSON.parse(readFileSync(join(ROOT, 'Chars/S4/Vaiva Petrauskaite-Colorgarde (Season 4 ver.).json'), 'utf8'));
    const imported = importCard(raw);
    assert.match(imported.name, /^Vaiva/);
    assert.match(imported.layer.fields.abilities, /\S/);
    assert.match(imported.layer.newAbilities, /\S/);
    const project = createProject({ name: imported.name, codename: imported.codename });
    project.base = imported.layer;
    const card = compileCard(project, { data: DATA });
    const before = parseCardProfile(raw);
    const after = parseCardProfile(card);
    for (const key of ['gender', 'species', 'appearance', 'personality', 'background']) {
        assert.equal(after[key], before[key], key);
    }
});

test('a season imported over a base keeps only the differences', () => {
    const s2 = importCard(JSON.parse(readFileSync(join(ROOT, 'Chars/S2/Vaiva Petrauskait-Colorgarde (Season 2 ver.).json'), 'utf8')));
    const s4 = importCard(JSON.parse(readFileSync(join(ROOT, 'Chars/S4/Vaiva Petrauskaite-Colorgarde (Season 4 ver.).json'), 'utf8')));
    const overlay = diffLayer(s2.layer, s4.layer);
    assert.ok(overlay.fields.personality);
    assert.ok(overlay.fields.threatLevel);
    assert.equal(overlay.fields.gender, undefined);
});

test('PNG export embeds a card SillyTavern and the repo reader can read', () => {
    // 1×1 transparent PNG.
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
    const card = compileCard(sampleProject(), { data: DATA });
    const out = embedCardInPng(png, card);
    assert.deepEqual(readCardFromPng(out).data.description, card.data.description);
    const again = embedCardInPng(out, card);
    assert.equal(again.length, out.length, 're-embedding replaces old card chunks');
    const viaRepo = extractPngCard(Buffer.from(out));
    assert.equal((viaRepo.card ?? viaRepo).data.name, 'Bai Laohu');
});

test('project files round-trip through normalizeProject', () => {
    const project = sampleProject();
    project.seasons.push(createSeasonLayer('s3'));
    const loaded = normalizeProject(JSON.parse(JSON.stringify(project)));
    assert.equal(compileCard(loaded, { seasonId: 's3', data: DATA }).data.description, compileCard(project, { seasonId: 's3', data: DATA }).data.description);
    assert.throws(() => normalizeProject({ format: 'other' }));
});

test('AI requests target the chosen provider', () => {
    const prompt = { system: 's', user: 'u' };
    const anthropic = buildDraftRequest({ provider: 'anthropic', apiKey: 'k', model: 'claude-sonnet-5-5' }, prompt);
    assert.equal(anthropic.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(anthropic.init.headers['anthropic-dangerous-direct-browser-access'], 'true');
    const openai = buildDraftRequest({ provider: 'openai', baseUrl: 'https://nano-gpt.com/api/v1/', apiKey: 'k', model: 'm' }, prompt);
    assert.equal(openai.url, 'https://nano-gpt.com/api/v1/chat/completions');
    assert.equal(readDraftResponse({ provider: 'anthropic' }, { content: [{ type: 'text', text: ' Hi ' }] }), 'Hi');
    assert.equal(readDraftResponse({ provider: 'openai' }, { choices: [{ message: { content: '```\nHi\n```' } }] }), 'Hi');
});

test('the committed creator page is up to date', () => {
    assert.equal(readFileSync(join(ROOT, 'tools/character-creator.html'), 'utf8'), buildCreatorPage());
});
