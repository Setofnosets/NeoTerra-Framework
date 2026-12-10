import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshCanonPowers } from '../src/state/migrations.js';

const OLD = [{ name: 'Infinite resources', description: 'Gadgets.', type: 'utility', cost: 'none' }];
const NEW = [{ name: 'Light cloak', description: 'Bends light.', type: 'defense', cost: 'stamina' }];
const profiles = {
    'hero.base': { powersSource: 'override', powers: NEW, skills: ['Genius engineer'] },
    'hero.dark': { powersSource: 'override', powers: [{ ...NEW[0], name: 'Shade cloak' }], skills: [] },
    'other.npc': { powersSource: 'derived', powers: [{ ...NEW[0], name: 'Derived' }] },
};

function world(character) {
    return {
        characters: {
            hero: {
                formId: 'hero.base',
                powers: OLD,
                skills: ['Infinite resources'],
                formProfiles: {
                    'hero.base': { powers: OLD, skills: ['Infinite resources'] },
                    'hero.dark': { powers: OLD, skills: [] },
                },
                ...character,
            },
            npc: { formId: 'other.npc', powers: OLD, skills: ['x'] },
        },
    };
}

test('hand-written powers replace the stored copy and every form overlay', () => {
    const result = refreshCanonPowers(world(), profiles);
    const hero = result.state.characters.hero;
    assert.equal(result.changed, true);
    assert.deepEqual(result.updated, ['hero']);
    assert.deepEqual(hero.powers, NEW);
    assert.deepEqual(hero.skills, ['Genius engineer']);
    assert.deepEqual(hero.formProfiles['hero.base'].powers, NEW);
    assert.equal(hero.formProfiles['hero.dark'].powers[0].name, 'Shade cloak');
    // Derived profiles are never pushed into a chat.
    assert.deepEqual(result.state.characters.npc.powers, OLD);
});

test('the refresh is idempotent', () => {
    const once = refreshCanonPowers(world(), profiles);
    const twice = refreshCanonPowers(once.state, profiles);
    assert.equal(twice.changed, false);
    assert.equal(twice.state, once.state);
});

test('hand-edited powers and changed skills are kept', () => {
    const result = refreshCanonPowers(world({ manualFields: ['powers'], skills: ['Learned on the job'] }), profiles);
    const hero = result.state.characters.hero;
    assert.deepEqual(hero.powers, OLD);
    assert.deepEqual(hero.skills, ['Learned on the job']);
    // Overlays still follow the canon.
    assert.deepEqual(hero.formProfiles['hero.base'].powers, NEW);
});

test('no profiles or no characters: no change', () => {
    assert.equal(refreshCanonPowers(world(), null).changed, false);
    assert.equal(refreshCanonPowers({}, profiles).changed, false);
});
