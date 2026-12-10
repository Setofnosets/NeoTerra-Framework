import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptEncounterFor, engageTargets } from '../src/ui/attempt-card.js';

function world(extra = {}) {
    return {
        player: { identity: 'canon', characterId: 'hero' },
        characters: {
            hero: { side: 'hero' },
            villain: { side: 'villain' },
            ally: { side: 'hero' },
            bystander: { side: 'neutral' },
        },
        scene: { locationId: 'docks', present: ['hero', 'villain', 'ally', 'bystander'], encounter: null, combat: null },
        flags: {},
        ...extra,
    };
}

test('an attack with no live encounter targets the other side present', () => {
    assert.deepEqual(engageTargets(world()), ['villain']);
    const encounter = attemptEncounterFor(world(), { kind: 'engage' });
    assert.deepEqual(encounter.characterIds, ['villain']);
    assert.equal(attemptEncounterFor(world(), { kind: 'avoid' }), null);
});

test('a recorded encounter wins over the present-cast fallback', () => {
    const state = world();
    state.scene.encounter = { locationId: 'docks', characterIds: ['bystander'], threatNames: [], source: 'scene' };
    state.flags.encounter = { avoidedKey: 'docks|bystander|' };
    assert.deepEqual(attemptEncounterFor(state, { kind: 'engage' }).characterIds, ['bystander']);
});

test('no one to fight, or already fighting: no encounter', () => {
    const state = world();
    state.scene.present = ['hero', 'ally'];
    assert.equal(attemptEncounterFor(state, { kind: 'engage' }), null);
    assert.equal(attemptEncounterFor(world({ }), { kind: 'engage' }) !== null, true);
    const fighting = world();
    fighting.scene.combat = { id: 'c1' };
    assert.equal(attemptEncounterFor(fighting, { kind: 'engage' }), null);
});
