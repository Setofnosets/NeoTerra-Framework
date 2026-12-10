import test from 'node:test';
import assert from 'node:assert/strict';

import { allMethods, methodsInPlay, normalizeMethods, seasonMainMethod } from '../src/data/methods.js';

const doc = {
    methods: [
        { id: 'bcp', name: 'Beast Conversion Program', ownerId: 'claire', how: 'Abduction and brainwashing.', becomes: { formKind: 'corrupted' } },
        { id: 'knighting', name: 'Knighting', ownerId: 'carol', how: 'A touch of the scepter.', becomes: { formKind: 'knighted' } },
        { id: 'bcp', name: 'Dup', ownerId: 'x', how: 'h', becomes: { formKind: 'corrupted' } },
        { name: 'Broken', ownerId: 'x' },
    ],
};

test('the methods document normalizes and reports bad entries', () => {
    const { methods, errors } = normalizeMethods(doc);
    assert.deepEqual(methods.map((method) => method.id), ['bcp', 'knighting']);
    assert.equal(errors.length, 2);
    assert.equal(normalizeMethods(null).errors.length, 1);
});

test('chat methods replace shipped ones; only owners in the story are in play', () => {
    const { methods } = normalizeMethods(doc);
    const state = {
        player: { identity: 'canon', characterId: 'carol' },
        characters: { claire: { alive: true }, carol: {} },
        flags: { methods: [{ id: 'knighting', name: 'Knighting (chat)', ownerId: 'carol', how: 'h', becomes: { formKind: 'knighted' } }] },
    };
    assert.equal(allMethods(state, methods).find((method) => method.id === 'knighting').origin, 'chat');
    assert.deepEqual(methodsInPlay(state, methods).map((method) => method.id), ['bcp', 'knighting']);
    assert.equal(seasonMainMethod(state, methods).id, 'bcp');
    const dead = { ...state, characters: { ...state.characters, claire: { alive: false } } };
    assert.deepEqual(methodsInPlay(dead, methods).map((method) => method.id), ['knighting']);
});
