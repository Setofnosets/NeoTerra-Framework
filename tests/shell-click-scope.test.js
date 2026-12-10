import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../src/ui/shell.js', import.meta.url), 'utf8');
const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');

test('the shell tab click handler only matches tab buttons, not <body data-neoterra-tab>', () => {
    // <body> carries data-neoterra-tab; an unscoped closest() re-mounted the
    // active tab on every click inside the panel (and closed map popups).
    assert.match(shell, /closest\?\.\('\.neoterra-tab\[data-neoterra-tab\]'\)/);
    assert.doesNotMatch(shell, /closest\?\.\('\[data-neoterra-tab\]'\)/);
});

test('the HUD reads the live world state before the debounced saved copy', () => {
    assert.match(hud, /state: liveState\(live\) \?\? neoterra\?\.worldState/);
    assert.match(shell, /getState: \(\) => liveWorldState\(\),\r?\n/);
});
