import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeMissingSettingsHost, revealSettingsPanel } from '../src/ui/settings.js';
import {
    agentStatus,
    agentSummary,
    matchesFilter,
    SETTINGS_TABS,
    tabForSection,
} from '../src/ui/settings-window.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fakeWindowDoc({ present = true } = {}) {
    const classes = new Set(['neoterra-settings', 'neoterra-settings-window']);
    const dialog = {
        hidden: true,
        dataset: {},
        classList: { contains: (name) => classes.has(name) },
        querySelector: () => null,
        querySelectorAll: () => [],
    };
    const bodyClasses = new Set();
    return {
        dialog,
        bodyClasses,
        body: { classList: { add: (name) => bodyClasses.add(name), remove: (name) => bodyClasses.delete(name) } },
        getElementById: (id) => (present && id === 'neoterra-settings' ? dialog : null),
    };
}

test('every template section has a tab, and the seven tabs are the agreed ones', () => {
    assert.deepEqual(SETTINGS_TABS.map((tab) => tab.label), ['Story', 'World', 'Play', 'Connections', 'Map', 'Budgets', 'Data']);
    const html = readFileSync(join(ROOT, 'src/ui/settings.html'), 'utf8');
    const titles = [...html.matchAll(/<h4 class="neoterra-section-title">([^<]+)<\/h4>/g)].map((match) => match[1].trim());
    assert.ok(titles.length >= 20);
    const listed = SETTINGS_TABS.flatMap((tab) => tab.sections);
    for (const title of titles) {
        assert.ok(listed.includes(title.replace('&amp;', '&')), `section "${title}" has no tab`);
    }
    assert.equal(tabForSection('Agents: routing, prompts, and cadence'), 'connections');
    assert.equal(tabForSection('World clock'), 'world');
    assert.equal(tabForSection('Something new'), 'data');
});

test('the filter matches every word, in any order and case', () => {
    assert.equal(matchesFilter('Max tokens', 'tok'), true);
    assert.equal(matchesFilter('Connection profile', 'PROFILE conn'), true);
    assert.equal(matchesFilter('Connection profile', 'profile model'), false);
    assert.equal(matchesFilter('anything', '   '), true);
});

test('agent status: off, waiting for a profile, last test failed, ready', () => {
    const settings = {
        agentDefaults: { optionalNeedProfile: true, connectionProfileId: '' },
        agents: { lore: {}, stateTracker: {}, choices: { enabled: false } },
    };
    assert.equal(agentStatus(settings, 'choices').state, 'off');
    assert.equal(agentStatus(settings, 'lore').state, 'waiting');
    assert.equal(agentStatus(settings, 'stateTracker', { ok: false, error: 'timeout' }).state, 'failed');
    assert.match(agentStatus(settings, 'stateTracker', { ok: false, error: 'timeout' }).label, /timeout/);
    assert.equal(agentStatus(settings, 'stateTracker', { ok: false, aborted: true }).state, 'ready');
    assert.equal(agentStatus(settings, 'stateTracker').state, 'ready');
});

test('agent summary names the route and model', () => {
    const profiles = [{ id: 'p1', name: 'Fast JSON' }];
    assert.equal(agentSummary({ agents: { stateTracker: {} } }, 'stateTracker', profiles), 'Main connection');
    assert.equal(
        agentSummary({ agents: { stateTracker: { connectionProfileId: 'p1', model: 'm-small' } } }, 'stateTracker', profiles),
        'Fast JSON · m-small',
    );
    assert.equal(
        agentSummary({ agentDefaults: { connectionProfileId: 'p1' }, agents: { lore: {} } }, 'lore', profiles),
        'Fast JSON (shared)',
    );
});

test('reveal opens the window, optionally on a tab', () => {
    const doc = fakeWindowDoc();
    assert.deepEqual(revealSettingsPanel({ deps: { doc } }), { ok: true });
    assert.equal(doc.dialog.hidden, false);
    assert.equal(doc.bodyClasses.has('neoterra-settings-open'), true);
});

test('a missing window or document fails gracefully', () => {
    assert.deepEqual(revealSettingsPanel({ deps: { doc: fakeWindowDoc({ present: false }) } }), { ok: false, reason: 'missing-host' });
    assert.deepEqual(revealSettingsPanel({ deps: { doc: null } }), { ok: false, reason: 'no-dom' });
    assert.match(describeMissingSettingsHost(), /not mounted/);
});

test('the shell, drawer and palette all open the window', () => {
    const shell = readFileSync(join(ROOT, 'src/ui/shell.js'), 'utf8');
    assert.match(shell, /data-neoterra-open-settings/);
    assert.match(shell, /action\.id === 'settings'/);
    const handler = shell.slice(shell.indexOf('function openSettingsPanel('), shell.indexOf('function failSettingsReveal'));
    assert.ok(handler.indexOf('revealSettingsPanel(') < handler.indexOf('closeShell();'), 'the shell closes only once the window opened');
    const settings = readFileSync(join(ROOT, 'src/ui/settings.js'), 'utf8');
    assert.match(settings, /drawer\.addEventListener\('click'/);
});

test('the reveal helper never adds listeners or writes settings', () => {
    const source = readFileSync(join(ROOT, 'src/ui/settings.js'), 'utf8');
    const start = source.indexOf('export function revealSettingsPanel');
    const end = source.indexOf('async function ensureCardSeasonOptions');
    const body = source.slice(start, end);
    assert.ok(start > -1 && end > start);
    assert.doesNotMatch(body, /addEventListener/);
    assert.doesNotMatch(body, /saveSettings/);
    assert.doesNotMatch(body, /setByPath/);
});
