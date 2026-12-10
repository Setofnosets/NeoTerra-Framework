import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildProfiles } from '../tools/build-data.mjs';
import { normalizeOverrideEntry, resolveWeaknesses } from '../src/data/powers.js';
import { normalizeWeakness } from '../src/core/attempt-contract.js';
import { PLAYABLE_SEASON_IDS } from '../src/data/seasons.js';
import { cloneDefaults } from '../src/core/defaults.js';
import { createWorldState } from '../src/state/world-state.js';
import { refreshCanonPowers } from '../src/state/migrations.js';
import { renderContext } from '../src/context/renderer.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

const registry = readJson('data/characters/index.json');
const profiles = readJson('data/characters/profiles.json').profiles;
const overrides = readJson('data/characters/powers.json').powers;
const seasons = Object.fromEntries(PLAYABLE_SEASON_IDS.map((id) => [id, readJson(`data/seasons/${id}.json`)]));

const GOOD = { id: 'sunlight', name: 'Sunlight', description: 'Burns in daylight.', hint: 'Only ever seen at night.' };

/* ---- build ---- */

test('every hand-written entry ships 1-3 valid weaknesses with unique ids', () => {
    for (const [id, entry] of Object.entries(overrides)) {
        assert.ok(Array.isArray(entry.weaknesses), `${id} has weaknesses`);
        assert.ok(entry.weaknesses.length >= 1 && entry.weaknesses.length <= 3, `${id}: ${entry.weaknesses.length}`);
        const ids = new Set();
        for (const raw of entry.weaknesses) {
            const weakness = normalizeWeakness(raw);
            assert.deepEqual(weakness, raw, `${id}/${raw.id} is already normalized (nothing was clipped)`);
            assert.ok(weakness.description.length > 0 && weakness.hint.length > 0, `${id}/${raw.id}`);
            assert.ok(!ids.has(raw.id), `${id}: duplicate weakness id ${raw.id}`);
            ids.add(raw.id);
        }
        assert.deepEqual(profiles[id].weaknesses, entry.weaknesses, `${id} profile carries the weaknesses`);
    }
});

test('override entries carry weaknesses; resolveWeaknesses drops the invalid ones', () => {
    assert.deepEqual(normalizeOverrideEntry({ weaknesses: [GOOD] }).weaknesses, [GOOD]);
    assert.match(normalizeOverrideEntry({ weaknesses: 'no' }).errors[0], /weaknesses must be an array/);

    const { weaknesses, errors } = resolveWeaknesses([
        GOOD,
        { ...GOOD },                                  // duplicate id
        { id: 'Bad Id', name: 'x', description: 'd', hint: 'h' },
        { id: 'no-hint', name: 'No hint', description: 'd' },
        { id: 'a', name: 'A', description: 'd', hint: 'h' },
        { id: 'b', name: 'B', description: 'd', hint: 'h' },
        { id: 'c', name: 'C', description: 'd', hint: 'h' },
    ]);
    assert.deepEqual(weaknesses.map((weakness) => weakness.id), ['sunlight', 'a', 'b']);
    assert.equal(errors.length, 4);
    assert.deepEqual(resolveWeaknesses(undefined), { weaknesses: [], errors: [] });
});

test('buildProfiles puts valid weaknesses on the profile and reports invalid ones', () => {
    const cards = [{ file: 'S1/Test Hero.json', raw: { data: { name: 'Test Hero', description: '[{{char}} is Test Hero.]' } } }];
    const reg = { entries: [{ id: 's1.test.hero', file: 'S1/Test Hero.json', cardPath: 'Chars/S1/Test Hero.json' }] };
    const power = { name: 'Fly', description: 'Flies.', type: 'movement', cost: 'stamina' };
    const build = (entry) => buildProfiles({ cards, registry: reg, powerOverrides: { powers: { 's1.test.hero': entry } } });

    const ok = build({ powers: [power], weaknesses: [GOOD] });
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.artifact.profiles['s1.test.hero'].weaknesses, [GOOD]);

    const none = build({ powers: [power] });
    assert.deepEqual(none.artifact.profiles['s1.test.hero'].weaknesses, []);

    const bad = build({ powers: [power], weaknesses: [GOOD, { id: 'x' }] });
    assert.match(bad.errors.join('|'), /s1\.test\.hero.*weakness 2/);
    assert.deepEqual(bad.artifact.profiles['s1.test.hero'].weaknesses, [GOOD]);
});

/* ---- state ---- */

function seed(seasonId) {
    return createWorldState({
        season: seasons[seasonId],
        registry,
        factions: readJson('data/factions.json'),
        locations: readJson('data/locations.json'),
        formGroups: readJson('data/form-groups.json'),
        formRules: readJson('data/form-rules.json'),
        chatId: `chat-${seasonId}`,
        now: 1_700_000_000_000,
        profiles,
    });
}

test('season start copies the weaknesses into the character and the form overlay', () => {
    const state = seed('s1');
    const vaiva = state.characters['s1.vaiva.colorgarde'];
    assert.deepEqual(vaiva.weaknesses, profiles['s1.vaiva.colorgarde'].weaknesses);
    assert.ok(vaiva.weaknesses.length > 0);
    assert.deepEqual(vaiva.formProfiles['s1.vaiva.colorgarde'].weaknesses, vaiva.weaknesses);
    // A copy, not a shared reference into the profile data.
    assert.notEqual(vaiva.weaknesses[0], profiles['s1.vaiva.colorgarde'].weaknesses[0]);
});

const NEW = [{ id: 'sunlight', name: 'Sunlight', description: 'd', hint: 'h' }];
const canon = {
    'hero.base': { powersSource: 'override', powers: [{ name: 'Fly', description: 'f', type: 'movement', cost: 'none' }], weaknesses: NEW },
};

function oldChat() {
    return {
        characters: {
            hero: {
                formId: 'hero.base',
                powers: canon['hero.base'].powers,
                formProfiles: { 'hero.base': { powers: canon['hero.base'].powers } },
            },
        },
    };
}

test('refreshCanonPowers gives an old chat the weaknesses and is idempotent', () => {
    const first = refreshCanonPowers(oldChat(), canon);
    assert.equal(first.changed, true);
    const hero = first.state.characters.hero;
    assert.deepEqual(hero.weaknesses, NEW);
    assert.deepEqual(hero.formProfiles['hero.base'].weaknesses, NEW);

    const second = refreshCanonPowers(first.state, canon);
    assert.equal(second.changed, false);
    assert.equal(second.state, first.state);
});

test('weaknesses are canon: a changed or hand-edited copy is overwritten', () => {
    const chat = oldChat();
    chat.characters.hero.weaknesses = [{ id: 'stale', name: 'Stale', description: 'x', hint: 'y' }];
    chat.characters.hero.manualFields = ['powers'];
    const result = refreshCanonPowers(chat, canon);
    assert.deepEqual(result.state.characters.hero.weaknesses, NEW);
});

/* ---- hidden from the narrator ---- */

test('an undiscovered weakness never appears in the narrator prompt', () => {
    const state = seed('s1');
    state.player.identity = 'custom';
    const present = Object.values(state.characters).filter((c) => c.weaknesses?.length > 0);
    assert.ok(present.length > 0);
    const texts = present.flatMap((c) => c.weaknesses.flatMap((w) => [w.name, w.description, w.hint]));

    const rendered = renderContext(state, { settings: cloneDefaults(), season: seasons.s1 });
    assert.ok(rendered.text.length > 0);
    for (const text of texts) {
        assert.ok(!rendered.text.includes(text), `leaked: ${text}`);
    }
    // Discovered or not, the state field itself is not a prompt input.
    state.flags = { ...(state.flags ?? {}), intel: { weaknesses: {} } };
    const again = renderContext(state, { settings: cloneDefaults(), season: seasons.s1 });
    for (const text of texts) {
        assert.ok(!again.text.includes(text), `leaked: ${text}`);
    }
});
