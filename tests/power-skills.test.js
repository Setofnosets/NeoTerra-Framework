import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildProfiles } from '../tools/build-data.mjs';
import {
    MAX_POWERS,
    dropPowerDuplicateSkills,
    normalizeOverrideEntry,
    normalizePower,
    resolveSkills,
} from '../src/data/powers.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const profiles = readJson('data/characters/profiles.json').profiles;
const overrides = readJson('data/characters/powers.json').powers;

test('override entries accept the array form and the { powers, skills } form', () => {
    const list = [{ name: 'Fly', description: 'Flies.', type: 'movement', cost: 'stamina' }];
    assert.deepEqual(normalizeOverrideEntry(list), { powers: list, skills: undefined, weaknesses: undefined, errors: [] });
    assert.deepEqual(normalizeOverrideEntry(undefined), { powers: undefined, skills: undefined, weaknesses: undefined, errors: [] });

    const both = normalizeOverrideEntry({ powers: list, skills: ['  Lockpicking ', 'lockpicking', 'Disguise'] });
    assert.equal(both.powers, list);
    assert.deepEqual(both.skills, ['Lockpicking', 'Disguise']);
    assert.deepEqual(both.errors, []);

    // Each half is optional: no `powers` keeps the derived powers, `skills: []` means none.
    assert.equal(normalizeOverrideEntry({ skills: ['Disguise'] }).powers, undefined);
    assert.equal(normalizeOverrideEntry({ powers: list }).skills, undefined);
    assert.deepEqual(normalizeOverrideEntry({ powers: list, skills: [] }).skills, []);
});

test('override entries report malformed fields instead of guessing', () => {
    assert.equal(normalizeOverrideEntry('Fly').errors.length, 1);
    assert.match(normalizeOverrideEntry({ powers: 'Fly' }).errors[0], /powers must be an array/);
    assert.match(normalizeOverrideEntry({ skills: 'Disguise' }).errors[0], /skills must be an array/);
    assert.match(normalizeOverrideEntry({ skills: ['ok', 3, ''] }).errors.join('|'), /skill 2.*skill 3/);
    assert.match(normalizeOverrideEntry({ extra: 1 }).errors[0], /unknown field "extra"/);
    const crowded = normalizeOverrideEntry({ skills: ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7'] });
    assert.equal(crowded.skills.length, 6);
    assert.match(crowded.errors[0], /at most 6 skills/);
});

test('skills that repeat a power name are dropped, in both directions', () => {
    const powers = [
        { name: 'Light illusions', type: 'control', cost: 'willpower', description: '-' },
        { name: 'Flight', type: 'movement', cost: 'stamina', description: '-' },
        { name: 'Street fighter', type: 'attack', cost: 'stamina', description: '-' },
    ];
    const skills = [
        'Illusions',            // contained in "Light illusions" (plural-insensitive)
        'light  ILLUSION',      // same name, different case, spacing and plural
        'Flight training',      // contains the power name "Flight"
        'Street survival',      // shares a word only: kept
        'Fight',                // a prefix of a word is not a contained word: kept
        'Genius engineer',
        '!!',                   // nothing to compare: dropped
    ];
    assert.deepEqual(dropPowerDuplicateSkills(skills, powers), ['Street survival', 'Fight', 'Genius engineer']);
    assert.deepEqual(dropPowerDuplicateSkills(['Anything'], []), ['Anything']);
    assert.deepEqual(dropPowerDuplicateSkills(undefined, powers), []);
});

test('hand-written skills replace the derived ones; both lose power duplicates', () => {
    const powers = [{ name: 'Fire blasts', type: 'attack', cost: 'stamina', description: '-' }];
    assert.deepEqual(resolveSkills(['Fire', 'Cooking'], powers), ['Cooking']);
    assert.deepEqual(resolveSkills(['Fire', 'Cooking'], powers, ['Sailing', 'Fire blasts']), ['Sailing']);
    assert.deepEqual(resolveSkills(['Cooking'], powers, []), []);
});

function cardFor(description) {
    return { file: 'S1/Test Hero.json', raw: { data: { name: 'Test Hero', description } } };
}

const REGISTRY = {
    entries: [{ id: 's1.test.hero', file: 'S1/Test Hero.json', cardPath: 'Chars/S1/Test Hero.json' }],
};

const CARD = [
    '[{{char}} is Test Hero, a superhero.',
    'Abilities: Test Hero can fire blasts from her palms. She is also skilled at lockpicking.',
    'Skills: Fire blasts, Lockpicking, Baking',
    ']',
].join('\n');

test('buildProfiles applies an array override and drops derived skills that repeat a power', () => {
    const { artifact, errors } = buildProfiles({
        cards: [cardFor(CARD)],
        registry: REGISTRY,
        powerOverrides: {
            powers: { 's1.test.hero': [{ name: 'Fire blasts', description: 'Shoots fire.', type: 'attack', cost: 'stamina' }] },
        },
    });
    assert.deepEqual(errors, []);
    const hero = artifact.profiles['s1.test.hero'];
    assert.equal(hero.powersSource, 'override');
    assert.ok(!hero.skills.some((skill) => /fire blasts/i.test(skill)), JSON.stringify(hero.skills));
    assert.ok(hero.skills.includes('Baking'), JSON.stringify(hero.skills));
});

test('buildProfiles uses hand-written skills and keeps `missing` honest', () => {
    const build = (entry) => buildProfiles({
        cards: [cardFor(CARD)],
        registry: REGISTRY,
        powerOverrides: { powers: { 's1.test.hero': entry } },
    });
    const power = { name: 'Fire blasts', description: 'Shoots fire.', type: 'attack', cost: 'stamina' };

    const written = build({ powers: [power], skills: ['Genius engineer', 'Fire blasts', 'Socialite cover'] });
    assert.deepEqual(written.errors, []);
    assert.deepEqual(written.artifact.profiles['s1.test.hero'].skills, ['Genius engineer', 'Socialite cover']);
    assert.ok(!written.artifact.profiles['s1.test.hero'].missing.includes('skills'));

    const none = build({ powers: [power], skills: [] });
    assert.deepEqual(none.artifact.profiles['s1.test.hero'].skills, []);
    assert.ok(none.artifact.profiles['s1.test.hero'].missing.includes('skills'));

    const skillsOnly = build({ skills: ['Genius engineer'] });
    assert.equal(skillsOnly.artifact.profiles['s1.test.hero'].powersSource, 'derived');
    assert.deepEqual(skillsOnly.artifact.profiles['s1.test.hero'].skills, ['Genius engineer']);

    const bad = build({ powers: [power], skills: 'Genius engineer' });
    assert.match(bad.errors.join('|'), /s1\.test\.hero.*skills must be an array/);
});

function rosterIds() {
    const ids = new Set();
    for (const season of ['s1', 's1dark', 's2', 's3', 's4']) {
        const document = readJson(`data/seasons/${season}.json`);
        for (const member of document.roster) {
            ids.add(member.characterId);
            if (member.formId) ids.add(member.formId);
        }
    }
    return [...ids];
}

test('every season roster character ships hand-written, valid powers and skills', () => {
    const ids = rosterIds();
    assert.ok(ids.length >= 40);
    for (const id of ids) {
        const entry = normalizeOverrideEntry(overrides[id]);
        assert.deepEqual(entry.errors, [], id);
        assert.ok(Array.isArray(entry.powers), `${id} has hand-written powers`);
        assert.ok(entry.powers.length >= 3 && entry.powers.length <= MAX_POWERS, `${id} has 3-${MAX_POWERS} powers`);
        for (const power of entry.powers) {
            assert.ok(normalizePower(power).ok, `${id} ${power.name}`);
            assert.ok(power.name.length <= 48, `${id} ${power.name}: name length`);
            assert.ok(power.description.length <= 200, `${id} ${power.name}: description length`);
        }
        assert.ok(Array.isArray(entry.skills), `${id} has an explicit skills list`);
        const profile = profiles[id];
        assert.equal(profile.powersSource, 'override', id);
        assert.deepEqual(profile.powers, entry.powers, id);
    }
});

test('no shipped profile lists a skill that repeats one of its power names', () => {
    for (const [id, profile] of Object.entries(profiles)) {
        assert.deepEqual(
            dropPowerDuplicateSkills(profile.skills, profile.powers),
            profile.skills,
            `${id} skills overlap its powers`,
        );
    }
});

test('Vaiva keeps her resources as skills, not powers', () => {
    const vaiva = profiles['s1.vaiva.colorgarde'];
    assert.deepEqual(vaiva.powers.map((power) => power.name), [
        'Light cloak',
        'Hard-light constructs',
        'Light illusions',
        'Master combatant',
    ]);
    assert.ok(vaiva.skills.includes('PetraByte resources and gadgets'));
    assert.ok(!vaiva.powers.some((power) => /resources|gadgets/i.test(power.name)));
});
