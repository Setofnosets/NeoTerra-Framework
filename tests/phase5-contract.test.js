import test from 'node:test';
import assert from 'node:assert/strict';

import {
    addCorruption,
    clearedCorruption,
    contentToneLine,
    corruptionStageWord,
    crossingKey,
    normalizeCrossing,
    normalizeLead,
    normalizeMethod,
    normalizeOrder,
    playerConverts,
    readContentTone,
    stageFor,
    stageWords,
    strategyActive,
} from '../src/core/phase5-contract.js';

test('content tone defaults to suggestive and gives one prompt line', () => {
    assert.equal(readContentTone({}), 'suggestive');
    assert.equal(readContentTone({ contentTone: 'mature' }), 'mature');
    assert.equal(readContentTone('nonsense'), 'suggestive');
    assert.match(contentToneLine('restrained'), /off-screen/);
    assert.match(contentToneLine(undefined), /PG-13/);
});

test('stages hold until the value is past the boundary by the margin', () => {
    assert.deepEqual(stageWords('affection'), ['indifferent', 'fond', 'close', 'smitten']);
    assert.equal(stageFor('affinity', 26), 'loyal');
    assert.equal(stageFor('affinity', 26, 'uncertain'), 'uncertain');
    assert.equal(stageFor('affinity', 30, 'uncertain'), 'loyal');
    assert.equal(stageFor('affinity', 22, 'loyal'), 'loyal');
    assert.equal(stageFor('affinity', 19, 'loyal'), 'uncertain');
    assert.equal(stageFor('tension', 70, 'calm'), 'volatile');
    assert.equal(stageFor('affection', 0), 'indifferent');
});

test('crossings normalize their pair and know their direction', () => {
    const crossing = normalizeCrossing({ a: 'z', b: 'a', scale: 'affection', from: 'fond', to: 'close' });
    assert.deepEqual(crossing, { a: 'a', b: 'z', scale: 'affection', from: 'fond', to: 'close', direction: 'up' });
    assert.equal(crossingKey(crossing), 'a|z|affection|fond>close');
    assert.equal(normalizeCrossing({ a: 'a', b: 'b', scale: 'affinity', from: 'loyal', to: 'loyal' }), null);
});

test('old leads normalize without a destination; new fields are bounded', () => {
    const old = normalizeLead({ id: 'collars', title: 'Collars in Rust Yard', status: 'open', createdTurn: 4, locationId: 'rust-yard' });
    assert.equal(old.destinationId, null);
    assert.equal(old.risk, 'real');
    assert.deepEqual(old.reward, { kind: 'none', text: '' });
    const lead = normalizeLead({ title: 'Ask Aurelia', destinationId: 'neon-docks', risk: 'grave', reward: { kind: 'ally', text: 'x', characterId: 'a', weaknessId: 'w' }, sessions: 9 });
    assert.equal(lead.id, 'ask-aurelia');
    assert.deepEqual(lead.reward, { kind: 'ally', text: 'x', characterId: 'a' });
    assert.equal(lead.sessions, 2);
});

test('methods need an owner, a victim kind and a how', () => {
    assert.equal(normalizeMethod({ name: 'X', ownerId: 'o', how: 'h', becomes: { formKind: 'base' } }), null);
    const method = normalizeMethod({ name: 'Living Curse', ownerId: 's2.leila', helperIds: ['s2.leila', 'h'], how: 'A slow curse.', becomes: { formKind: 'corrupted', text: 'Thralls.' }, cure: { byIds: ['v'], how: 'The antidote.' }, stageWords: ['marked', 'cursed', 'Renya-ized'] });
    assert.equal(method.id, 'living-curse');
    assert.deepEqual(method.helperIds, ['h']);
    assert.equal(corruptionStageWord(2, method), 'cursed');
    assert.equal(corruptionStageWord(0, method), 'untouched');
    const fallback = normalizeMethod({ name: 'Y', ownerId: 'o', how: 'h', becomes: { formKind: 'treated' }, stageWords: ['one'] });
    assert.equal(corruptionStageWord(3, fallback), 'deep');
    assert.equal(fallback.cure, null);
});

test('progress rolls into stages, the first source sticks, a cure clears it', () => {
    let corruption = { stage: 0, progress: 0, source: null };
    corruption = addCorruption(corruption, 50, 'bcp');
    assert.deepEqual(corruption, { stage: 0, progress: 50, source: 'bcp' });
    corruption = addCorruption(corruption, 60, 'curse');
    assert.deepEqual(corruption, { stage: 1, progress: 10, source: 'bcp' });
    corruption = addCorruption(corruption, 500);
    assert.deepEqual(corruption, { stage: 3, progress: 100, source: 'bcp' });
    assert.deepEqual(clearedCorruption(), { stage: 0, progress: 0, source: null });
});

test('orders need a target where their kind does; converts come from conversions', () => {
    assert.deepEqual(normalizeOrder({ kind: 'hunt' }), { kind: 'rest', targetId: null, setTurn: 0 });
    assert.deepEqual(normalizeOrder({ kind: 'scout', targetId: 'downtown', setTurn: 3 }), { kind: 'scout', targetId: 'downtown', setTurn: 3 });
    const state = {
        player: { identity: 'canon', characterId: 'carol' },
        characters: { carol: {}, akui: { conversion: { methodId: 'knighting', ownerId: 'carol' } }, x: { conversion: { methodId: 'bcp', ownerId: 'claire' } } },
    };
    assert.deepEqual(playerConverts(state), ['akui']);
    assert.equal(strategyActive(state, [{ ownerId: 'carol' }]), true);
    assert.equal(strategyActive(state, [{ ownerId: 'claire' }]), false);
});

test('appendLead dedupes open ids and stales the oldest past the cap', async () => {
    const { appendLead, MAX_OPEN_LEADS } = await import('../src/core/phase5-contract.js');
    let leads = [];
    for (let i = 0; i < MAX_OPEN_LEADS + 2; i += 1) {
        leads = appendLead(leads, { title: `Lead ${i}` }, i).leads;
    }
    assert.equal(leads.filter((lead) => lead.status === 'open').length, MAX_OPEN_LEADS);
    assert.equal(leads[0].status, 'stale');
    const again = appendLead(leads, { title: `Lead ${MAX_OPEN_LEADS + 1}` }, 99);
    assert.equal(again.added, false);
});
