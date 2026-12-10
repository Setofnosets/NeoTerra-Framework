import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractSpokenQuotes, parseCardProfile } from '../src/data/card-profile.js';
import { deriveAbilitySummary } from '../src/data/card-facets.js';
import {
    classifyPower,
    derivePowers,
    normalizePower,
    powerLines,
    resolvePowers,
} from '../src/data/powers.js';
import { renderContext } from '../src/context/renderer.js';
import { buildNarrationRules, NARRATION_RULES } from '../src/context/interceptor.js';
import {
    describeAffinity,
    describeCorruption,
    describeInfluence,
    describeProgress,
    describeResource,
    describeStagePhase,
} from '../src/context/descriptors.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profiles = JSON.parse(readFileSync(join(ROOT, 'data/characters/profiles.json'), 'utf8')).profiles;

test('spoken lines leave descriptive fields; scare-quoted words stay', () => {
    const { text, quotes } = extractSpokenQuotes(
        'She wears a red jacket with "dripping" hearts. "Done checking me out already? Good."',
    );
    assert.equal(text, 'She wears a red jacket with "dripping" hearts.');
    assert.deepEqual(quotes, ['Done checking me out already? Good.']);
    assert.deepEqual(extractSpokenQuotes('No quotes here.'), { text: 'No quotes here.', quotes: [] });
});

test('a parsed card keeps its retorts as quotes, out of appearance and attire', () => {
    const card = {
        data: {
            name: 'Test',
            description: 'Appearance: Tall and pale. "Stop staring at me, you creep!"\n\nAttire: A grey coat.\n\nAbilities: She can fly.',
        },
    };
    const profile = parseCardProfile(card);
    assert.equal(profile.appearance, 'Tall and pale.');
    assert.deepEqual(profile.quotes, ['Stop staring at me, you creep!']);
});

test('no shipped profile carries a spoken line in appearance or attire', () => {
    const spoken = /"[^"\n]{20,}"|“[^”\n]{20,}”/;
    for (const [id, profile] of Object.entries(profiles)) {
        assert.ok(!spoken.test(profile.appearance ?? ''), `${id} appearance`);
        assert.ok(!spoken.test(profile.attire ?? ''), `${id} attire`);
    }
});

test('ability leads are never the character name, an aside, or a dangling "even"', () => {
    const akui = deriveAbilitySummary(
        'Her suit fires blasts. The suit also allows Akui to fly. (Akui lacks the talent to create something like it herself.)',
        'Cyber Sakura',
    );
    const leads = akui.map((item) => item.lead);
    assert.ok(leads.includes('Fly'));
    assert.ok(!leads.includes('Akui'));
    assert.ok(!leads.some((lead) => /something like it/i.test(lead)));
    const carol = deriveAbilitySummary("In this form she can even 'knight' people to brainwash them.", 'Bleeding Heart');
    assert.ok(!carol.some((item) => /^even\b/i.test(item.lead)));
});

test('powers derive, classify, validate, and print as prompt lines', () => {
    assert.equal(classifyPower('Calls on magic to take her Bleeding Heart form'), 'transformation');
    assert.equal(classifyPower('Brainwashes people into obedient knights'), 'control');
    assert.equal(classifyPower('Fly'), 'movement');
    assert.equal(classifyPower('Hums a tune'), 'utility');

    const derived = derivePowers({ abilitySummary: [{ lead: 'Fire blasts', detail: 'from her palms' }, { lead: 'x', detail: '' }] });
    assert.deepEqual(derived, [{ name: 'Fire blasts', description: 'Fire blasts from her palms', type: 'attack', cost: 'stamina' }]);

    assert.equal(normalizePower({ name: 'A', description: 'B', type: 'nope' }).ok, false);
    const override = resolvePowers({}, [{ name: 'Knighting', description: 'Knights a person.', type: 'control', cost: 'willpower' }, { name: '' }]);
    assert.equal(override.source, 'override');
    assert.equal(override.powers.length, 1);
    assert.equal(override.errors.length, 1);

    assert.deepEqual(powerLines([{ name: 'Fly', description: 'Fly', type: 'movement', cost: 'none' }]), ['Fly (movement)']);
    assert.deepEqual(
        powerLines([{ name: 'Knighting', description: 'Knights a person.', type: 'control', cost: 'willpower' }]),
        ['Knighting (control, willpower) — Knights a person.'],
    );
});

test('Carol ships her hand-written powers; every profile has typed powers', () => {
    const carol = profiles['s1dark.carol.bleeding-heart'];
    assert.equal(carol.powersSource, 'override');
    assert.ok(carol.powers.some((power) => power.type === 'transformation'));
    for (const [id, profile] of Object.entries(profiles)) {
        assert.ok(Array.isArray(profile.powers), `${id} powers`);
    }
});

function playerState(overrides = {}) {
    return {
        chatId: 'c1',
        seasonId: 's1dark',
        player: {
            identity: 'custom',
            displayName: 'Carol',
            characterId: null,
            stamina: { current: 30, max: 100 },
            willpower: { current: 90, max: 100 },
            corruption: { stage: 2, progress: 40 },
            powers: [{ name: 'Knighting', description: 'Knights a person.', type: 'control', cost: 'willpower' }],
            ...overrides,
        },
        characters: {},
        locations: {},
        factions: { clarity: { id: 'clarity', name: 'Clarity', side: 'villain', influence: 85, status: 'active' } },
        threats: [{ id: 't1', name: 'The Underground', rank: 'major', stages: ['Scattered', 'Organized', 'Uprising'], stage: 0, progress: 30 }],
        beats: {},
        badEnds: {},
        relationships: [],
        recentEvents: [],
        scene: { locationId: null, present: [], combat: null },
        meta: { turn: 1, inGameDate: '2037-03-01', timeOfDay: 'evening', sceneId: 'opening', inCombat: false },
        flags: {},
        log: [],
    };
}

test('the narrator prompt reads numbers as words and lists the player powers', () => {
    const narrator = renderContext(playerState(), { descriptive: true }).text;
    assert.match(narrator, /Powers:\n- Knighting \(control, willpower\)/);
    assert.match(narrator, /Condition: body worn down; will steady/);
    assert.match(narrator, /Corruption: spreading/);
    assert.match(narrator, /dominant influence/);
    assert.match(narrator, /early phase: Scattered/);
    assert.doesNotMatch(narrator, /\d+%|influence \d|\d+\/\d+/);

    const raw = renderContext(playerState(), {}).text;
    assert.match(raw, /influence 85/);
    assert.match(raw, /Resources: stamina 30\/100/);
});

test('descriptor scales cover their ranges', () => {
    assert.equal(describeInfluence(100), 'dominant');
    assert.equal(describeInfluence(0), 'marginal');
    assert.equal(describeProgress(95), 'about to break');
    assert.equal(describeProgress(0), 'quiet');
    assert.equal(describeStagePhase(2, 3), 'final phase');
    assert.equal(describeResource({ current: 10, max: 100 }, 'willpower'), 'breaking');
    assert.equal(describeResource(null), '');
    assert.equal(describeCorruption(0), 'untouched');
    // Stages stop at 3; there is no stage-4 word.
    assert.equal(describeCorruption(9), 'deep');
    assert.equal(describeCorruption(2, { stageWords: ['marked', 'tamed', 'kept'] }), 'tamed');
    assert.equal(describeAffinity(-100), 'hostile');
    assert.equal(describeAffinity(80), 'devoted');
});

test('the narration rules fix the point of view; a season may pick third person', () => {
    assert.match(NARRATION_RULES, /second person \("you"\)/);
    assert.match(buildNarrationRules({ pov: 'third' }), /third person by name/);
    assert.equal(buildNarrationRules({ pov: 'bogus' }), NARRATION_RULES);
});
