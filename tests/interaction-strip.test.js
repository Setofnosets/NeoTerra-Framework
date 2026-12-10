import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STRIP_SECTIONS,
    buildStripModel,
    choicesToggleLabel,
    nextChoicesToggle,
    toggleChoices,
} from '../src/ui/interaction-strip.js';
import { choicesSetKey, renderChoicesMarkup } from '../src/ui/choices.js';
import { buildConfirmBarModel, confirmHeading, renderConfirmBarMarkup } from '../src/ui/confirm-bar.js';
import { buildPlayerSheet, renderPlayerPanelMarkup, skillsWithoutPowers } from '../src/ui/player-panel.js';
import { resolveJournalOpenView } from '../src/ui/journal.js';

/* ---------- strip model ---------- */

test('the strip sections are in the fixed order: waiting changes, attempt, choices', () => {
    assert.deepEqual(STRIP_SECTIONS.map((entry) => entry.id), ['confirm', 'attempt', 'choices']);
    assert.deepEqual(STRIP_SECTIONS.map((entry) => entry.hostId), [
        'neoterra-confirm-host',
        'neoterra-attempt-host',
        'neoterra-choices-host',
    ]);
    const model = buildStripModel({ sections: { choices: { visible: true, count: 2 }, confirm: true, attempt: true } });
    assert.deepEqual(model.sections.map((entry) => entry.id), ['confirm', 'attempt', 'choices']);
});

test('an empty strip and its empty sections collapse', () => {
    const empty = buildStripModel({ sections: {} });
    assert.equal(empty.visible, false);
    assert.ok(empty.sections.every((entry) => entry.visible === false));
    const onlyAttempt = buildStripModel({ sections: { attempt: true, choices: { visible: false, count: 0 } } });
    assert.equal(onlyAttempt.visible, true);
    assert.deepEqual(onlyAttempt.sections.map((entry) => entry.visible), [false, true, false]);
    assert.equal(onlyAttempt.choicesToggle.shown, false);
});

test('on phones the choices fold behind a "Choices (N)" toggle; on desktop they are always open', () => {
    const desktop = buildStripModel({ sections: { choices: { visible: true, count: 4 } }, narrow: false, choicesOpen: false });
    assert.equal(desktop.choicesToggle.shown, false);
    assert.equal(desktop.choicesToggle.open, true);
    const phone = buildStripModel({ sections: { choices: { visible: true, count: 4 } }, narrow: true, choicesOpen: false });
    assert.equal(phone.choicesToggle.shown, true);
    assert.equal(phone.choicesToggle.open, false);
    assert.equal(phone.choicesToggle.label, 'Choices (4)');
    assert.equal(choicesToggleLabel(0), 'Choices');
});

test('new choices open the phone toggle; the same set keeps the player\'s choice', () => {
    let state = nextChoicesToggle(null, { key: 'a#0' });
    assert.deepEqual(state, { open: true, key: 'a#0' });
    state = toggleChoices(state);
    assert.equal(state.open, false);
    state = nextChoicesToggle(state, { key: 'a#0' });
    assert.equal(state.open, false, 'a repaint of the same choices stays closed');
    state = nextChoicesToggle(state, { key: 'b#0' });
    assert.equal(state.open, true, 'a new reply brings new choices and opens them');
    assert.equal(toggleChoices(toggleChoices(state)).open, true);
});

/* ---------- choices markup ---------- */

test('choice labels are never cut: the full label is in the text and the tooltip, no ellipsis', () => {
    const label = 'Slip through the service corridor behind the noodle stall and wait for the patrol to pass before moving on';
    const markup = renderChoicesMarkup({
        visible: true,
        mode: 'exploration',
        messageKey: 'chat:5:0',
        regenerate: 1,
        choices: [{ label, risk: 'high' }, { label: 'Go to the docks', kind: 'travel', target: 'loc.b', targetName: 'Docks' }],
    });
    assert.ok(markup.includes(`<span class="neoterra-choice-label">${label}</span>`));
    assert.ok(markup.includes(`title="${label}"`));
    assert.ok(!markup.includes('…'));
    assert.ok(!markup.includes('...'));
    assert.match(markup, /title="Go to the docks — Travel to Docks"/);
    assert.match(markup, /data-neoterra-choices-key="chat:5:0#1"/);
});

test('choicesSetKey changes with the message and with a regenerate', () => {
    assert.notEqual(choicesSetKey({ messageKey: 'm1', regenerate: 0 }), choicesSetKey({ messageKey: 'm2', regenerate: 0 }));
    assert.notEqual(choicesSetKey({ messageKey: 'm1', regenerate: 0 }), choicesSetKey({ messageKey: 'm1', regenerate: 1 }));
    assert.equal(choicesSetKey({ choices: [{ label: 'A' }, { label: 'B' }] }), 'A|B#0');
});

/* ---------- waiting changes ---------- */

test('waiting changes render prominently with a heading; none renders nothing', () => {
    const state = {
        meta: { turn: 3 },
        flags: { pendingOps: [{ id: 'op1', summary: 'Mara joins the Syndicate', expiresTurn: 5, op: { evidence: 'She signs.' } }] },
    };
    const model = buildConfirmBarModel(state);
    const markup = renderConfirmBarMarkup(model);
    assert.match(markup, /class="neoterra-confirm-head">Waiting for you</);
    assert.match(markup, /data-neoterra-confirm="op1" data-accept="1">Keep</);
    assert.match(markup, /data-accept="0">Set aside</);
    assert.equal(renderConfirmBarMarkup(buildConfirmBarModel({ flags: {} })), '');
    assert.equal(confirmHeading({ rows: [{}, {}] }), 'Waiting for you (2)');
});

/* ---------- Skills vs Powers ---------- */

test('skills that name a power are left off the Skills card (case-insensitive), not from the data', () => {
    assert.deepEqual(
        skillsWithoutPowers(['Parkour', 'Shadow Step', 'Hacking'], [{ name: 'shadow step' }, 'HACKING']),
        ['Parkour'],
    );
    assert.deepEqual(skillsWithoutPowers(['Parkour'], []), ['Parkour']);
    const state = {
        schemaVersion: 2,
        seasonId: 's1',
        playerRole: 'hero',
        meta: { turn: 1 },
        scene: { locationId: null },
        locations: {},
        characters: {},
        relationships: [],
        flags: {},
        player: {
            identity: 'custom',
            displayName: 'Alex',
            stamina: { current: 80, max: 100 },
            willpower: { current: 4, max: 6 },
            status: 'active',
            skills: ['Parkour', 'Shadow Step'],
            powers: [{ name: 'Shadow Step', description: 'Blink through darkness.' }],
            traits: [],
            goals: [],
            corruption: { stage: 0, progress: 0 },
        },
    };
    const sheet = buildPlayerSheet({ state, registry: { entries: [] } });
    assert.deepEqual(sheet.skills, ['Parkour', 'Shadow Step'], 'stored skills are unchanged');
    assert.deepEqual(sheet.shownSkills, ['Parkour']);
    const markup = renderPlayerPanelMarkup(sheet);
    const skillsCard = markup.slice(markup.indexOf(sheet.labels.skills), markup.indexOf('Traits'));
    assert.ok(skillsCard.includes('Parkour'));
    assert.ok(!skillsCard.includes('Shadow Step'));
    // The edit form still carries the stored list.
    assert.match(markup, /value="Parkour, Shadow Step"/);
});

/* ---------- Journal view ---------- */

test('the plain Journal tab opens on the Timeline; only the leads link lands on Leads', () => {
    assert.equal(resolveJournalOpenView({ requested: 'leads', opening: true }), 'leads');
    assert.equal(resolveJournalOpenView({ requested: null, current: 'leads', opening: true }), 'timeline');
    assert.equal(resolveJournalOpenView({ requested: null, current: 'leads', opening: false }), 'leads');
    assert.equal(resolveJournalOpenView({}), 'timeline');
    assert.equal(resolveJournalOpenView({ requested: 'bogus' }), 'timeline');
});
