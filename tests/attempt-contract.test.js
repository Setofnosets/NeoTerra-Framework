import test from 'node:test';
import assert from 'node:assert/strict';
import {
    effectivePowers, normalizeAdjudication, fallbackAdjudication, shiftOdds,
    normalizeItem, discoveredWeaknesses, withDiscoveredWeakness, normalizeAttempt,
} from '../src/core/attempt-contract.js';

const cloak = { name: 'Light cloak', description: 'Bends light.', type: 'defense', cost: 'stamina' };

test('effective powers merge learned techniques', () => {
    const powers = effectivePowers({
        powers: [cloak],
        learnedPowers: [
            { name: 'Shared cloak', description: 'Covers one person beside her.', extendsPower: 'light cloak' },
            { name: 'Flash', description: 'A blinding burst.', type: 'attack', cost: 'stamina' },
        ],
    });
    assert.equal(powers.length, 2);
    assert.match(powers[0].description, /Learned: Covers one person/);
    assert.equal(powers[1].name, 'Flash');
    assert.equal(cloak.description, 'Bends light.');
});

test('custom personas fall back to ability lines', () => {
    assert.equal(effectivePowers({ abilities: ['Pyrokinesis'] })[0].cost, 'none');
});

test('adjudication drops anything not allowed', () => {
    const result = normalizeAdjudication({
        odds: 'likely', kind: 'finisher', strain: 'mind', reason: 'x',
        powersUsed: ['LIGHT CLOAK', 'Made up'], itemUsed: 'Broken thing',
        weaknessId: 'water', edgesUsed: ['e1', 'e9'], edgeGained: 'nope',
    }, {
        inFight: true,
        powers: [cloak],
        items: [{ name: 'Broken thing', status: 'damaged' }],
        weaknesses: { 'villain.a': [{ id: 'water' }] },
        edges: [{ id: 'e1' }],
    });
    assert.deepEqual(result.powersUsed, ['Light cloak']);
    assert.equal(result.itemUsed, null);
    assert.equal(result.weaknessOf, 'villain.a');
    assert.deepEqual(result.edgesUsed, ['e1']);
    assert.equal(result.edgeGained, null);
});

test('scene kinds outside a fight; fallback is risky', () => {
    assert.equal(normalizeAdjudication({ kind: 'finisher' }).kind, 'other');
    const fb = fallbackAdjudication({ approach: 'talk' });
    assert.equal(fb.odds, 'risky');
    assert.equal(fb.kind, 'talk');
    assert.equal(fb.strain, 'mind');
    assert.equal(fb.fallback, true);
});

test('odds shift along the ladder and clamp', () => {
    assert.equal(shiftOdds('desperate', 1), 'risky');
    assert.equal(shiftOdds('likely', 2), 'likely');
    assert.equal(shiftOdds('risky', -3), 'desperate');
    assert.equal(shiftOdds('impossible', 2), 'impossible');
});

test('items, weaknesses and attempts normalize', () => {
    assert.deepEqual(normalizeItem({ name: 'Rope', gainedTurn: 3 }), { name: 'Rope', description: '', enables: '', status: 'ok', gainedTurn: 3 });
    const state = { characters: { v: { weaknesses: [{ id: 'water', name: 'Running water' }, { id: 'x', name: 'X' }] } }, flags: {} };
    const intel = withDiscoveredWeakness(state, 'v', 'water');
    assert.deepEqual(discoveredWeaknesses({ ...state, flags: { intel } }, 'v').map((w) => w.id), ['water']);
    assert.equal(normalizeAttempt({ text: '  ' }), null);
    assert.deepEqual(normalizeAttempt({ approach: 'avoid' }), { text: 'avoid', source: 'free', approach: 'avoid' });
});
