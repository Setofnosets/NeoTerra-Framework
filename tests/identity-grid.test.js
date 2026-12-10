import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    buildIdentityChoices,
    buildSeasonMenuEntries,
    filterSeasonEntriesByCharacter,
    resolveCharacterQuery,
} from '../src/flows/season-start.js';
import {
    buildIdentityFacets,
    buildIdentityTiles,
    describeIdentityCount,
    filterIdentityTiles,
} from '../src/ui/identity-grid.js';
import { initialsFor } from '../src/ui/avatar.js';
import {
    renderIdentityFooter,
    renderIdentityStep,
    renderSeasonMenuMarkup,
} from '../src/ui/season-menu.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

const registry = readJson('data/characters/index.json');
const locations = readJson('data/locations.json');
const s1dark = readJson('data/seasons/s1dark.json');
const seasonDocuments = {
    s1: readJson('data/seasons/s1.json'),
    s1dark,
    s2: readJson('data/seasons/s2.json'),
    sandbox: readJson('data/seasons/sandbox.json'),
};

function darkTiles() {
    const choices = buildIdentityChoices(s1dark, { registry, allowGuests: true });
    return { choices, tiles: buildIdentityTiles(choices.options, registry) };
}

test('initials take letters only', () => {
    assert.equal(initialsFor('Aurelia (Dark)'), 'AD');
    assert.equal(initialsFor('Carol Fate — Bleeding Heart'), 'CF');
    assert.equal(initialsFor('(...)'), '?');
    assert.equal(initialsFor('Vaiva'), 'V');
    assert.equal(initialsFor(''), '?');
    assert.equal(initialsFor(null), '?');
});

test('tiles keep the default and roster ahead of guests', () => {
    const { choices, tiles } = darkTiles();
    assert.equal(tiles.length, choices.options.length);
    assert.equal(tiles[0].custom, true);
    assert.equal(tiles[1].characterId, s1dark.defaultPlayerCharacterId);
    assert.equal(tiles[1].isDefault, true);
    const firstGuest = tiles.findIndex((tile) => tile.guest);
    assert.ok(firstGuest > 1);
    assert.ok(tiles.slice(1, firstGuest).every((tile) => tile.group === 'roster'));
    assert.ok(tiles.slice(firstGuest).every((tile) => tile.group === 'guests'));
});

test('search matches names, aliases and forms, accent- and case-insensitively', () => {
    const { tiles } = darkTiles();
    const all = filterIdentityTiles(tiles, {});
    assert.equal(all.shown, all.total);
    assert.equal(all.active, false);

    const byName = filterIdentityTiles(tiles, { query: 'CAROL' });
    assert.ok(byName.shown >= 1 && byName.shown < all.total);
    assert.ok(byName.visibleKeys.has(s1dark.defaultPlayerCharacterId));

    // Every token must match.
    const narrowed = filterIdentityTiles(tiles, { query: 'carol zzzz' });
    assert.equal(narrowed.shown, 0);

    // An alias that is not part of the display name still finds the entry.
    const aliased = registry.entries.find((entry) => (
        entry.bundle !== true
        && tiles.some((tile) => tile.characterId === entry.id)
        && (entry.aliases ?? []).some((alias) => !entry.displayName.toLowerCase().includes(alias.toLowerCase()))
    ));
    assert.ok(aliased, 'fixture needs an entry with a distinct alias');
    const alias = aliased.aliases.find((value) => !aliased.displayName.toLowerCase().includes(value.toLowerCase()));
    assert.ok(filterIdentityTiles(tiles, { query: alias }).visibleKeys.has(aliased.id));
});

test('the custom persona is always visible and never counted', () => {
    const { tiles } = darkTiles();
    const none = filterIdentityTiles(tiles, { query: 'no such character' });
    assert.equal(none.shown, 0);
    assert.ok(none.visibleKeys.has('custom'));
    assert.equal(none.total, tiles.length - 1);
});

test('group and side chips narrow the grid', () => {
    const { tiles } = darkTiles();
    const roster = filterIdentityTiles(tiles, { group: 'roster' });
    const guests = filterIdentityTiles(tiles, { group: 'guests' });
    assert.equal(roster.shown + guests.shown, roster.total);
    assert.ok(roster.shown > 0 && guests.shown > 0);

    const facets = buildIdentityFacets(tiles);
    assert.deepEqual(facets.groups.map((group) => group.id), ['roster', 'guests']);
    assert.ok(facets.sides.length > 1);
    const side = facets.sides[0];
    const bySide = filterIdentityTiles(tiles, { side: side.id });
    assert.equal(bySide.shown, side.count);
    assert.equal(
        filterIdentityTiles(tiles, { group: 'guests', side: side.id }).shown
            + filterIdentityTiles(tiles, { group: 'roster', side: side.id }).shown,
        side.count,
    );
    assert.equal(describeIdentityCount(bySide), `${side.count} of ${bySide.total} characters`);
    assert.equal(describeIdentityCount(filterIdentityTiles(tiles, {})), `${bySide.total} characters`);
});

test('roster/guest chips are omitted when only one group exists', () => {
    const choices = buildIdentityChoices(s1dark, { registry, allowGuests: false });
    const facets = buildIdentityFacets(buildIdentityTiles(choices.options, registry));
    assert.deepEqual(facets.groups, []);
});

test('the identity step is a tile grid with search, chips and a sticky Begin footer', () => {
    const { choices } = darkTiles();
    const entry = { id: 's1dark', title: 'S1 Dark', era: 'Era', playerRoleLabel: 'Villain POV' };
    const markup = renderIdentityStep({ entry, choices, error: null, registry });
    assert.match(markup, /data-neoterra-grid-search/);
    assert.match(markup, /data-neoterra-grid-group="guests"/);
    assert.match(markup, /data-neoterra-grid-side="villain"/);
    assert.match(markup, /data-neoterra-identity-footer/);
    assert.match(markup, /data-neoterra-identity-confirm/);
    assert.equal((markup.match(/data-identity-key=/g) ?? []).length, choices.options.length);
    // The search box is not a radio: only options carry the identity attribute.
    assert.equal(
        [...markup.matchAll(/<input[^>]*type="radio"[^>]*>/g)].length,
        choices.options.length,
    );
    // The footer names who you are playing.
    assert.match(markup, /Playing as[\s\S]*Carol Fate/);
    // The persona fields stay hidden until the custom persona is chosen.
    assert.match(markup, /data-neoterra-persona-fields hidden/);
    const custom = renderIdentityStep({ entry, choices, error: null, registry, selectedCharacterId: 'custom' });
    assert.doesNotMatch(custom, /data-neoterra-persona-fields hidden/);
});

test('an active filter renders non-matching tiles hidden and keeps the search text', () => {
    const { choices } = darkTiles();
    const entry = { id: 's1dark', title: 'S1 Dark', era: 'Era', playerRoleLabel: 'Villain POV' };
    const markup = renderIdentityStep({
        entry,
        choices,
        error: null,
        registry,
        filter: { query: 'carol', group: 'all', side: 'all' },
    });
    assert.match(markup, /data-neoterra-grid-search value="carol"/);
    const hidden = (markup.match(/data-identity-key="[^"]*"[^>]*\shidden>/g) ?? []).length
        + (markup.match(/title="[^"]*" hidden>/g) ?? []).length;
    assert.ok(hidden > 0);
    const nothing = renderIdentityStep({
        entry, choices, error: null, registry, filter: { query: 'qqqqq' },
    });
    assert.doesNotMatch(nothing, /data-neoterra-grid-empty hidden/);
    assert.match(nothing, /No character matches/);
});

test('the footer blocks Begin for an unacknowledged guest and keeps the warning', () => {
    const guest = { identity: 'canon', characterId: 'x', displayName: 'Xia', guest: true };
    const warning = {
        displayName: 'Xia',
        eraMismatch: 'Other era.',
        canonBeatPolicy: 'Beats adapt.',
        acknowledgment: 'I understand.',
    };
    const blocked = renderIdentityFooter({ selected: guest, guestWarning: warning, acknowledged: false });
    assert.match(blocked, /data-neoterra-identity-confirm[^>]*disabled/);
    assert.match(blocked, /data-neoterra-guest-ack/);
    const allowed = renderIdentityFooter({ selected: guest, guestWarning: warning, acknowledged: true });
    assert.doesNotMatch(allowed, /data-neoterra-identity-confirm[^>]*disabled/);
});

test('the season search resolves names and aliases, not ids', () => {
    const carol = registry.entries.find((entry) => entry.id === s1dark.defaultPlayerCharacterId);
    const resolved = resolveCharacterQuery(registry, carol.displayName.split(/\s+/)[0]);
    assert.ok(resolved.ids.has(carol.id));
    // An exact id still works and focuses that character.
    const exact = resolveCharacterQuery(registry, carol.id);
    assert.equal(exact.focusId, carol.id);
    assert.equal(resolveCharacterQuery(registry, '').ids.size, 0);
    // Unknown text keeps only Sandbox in the season list.
    const entries = buildSeasonMenuEntries(seasonDocuments, { registry, locations });
    const none = filterSeasonEntriesByCharacter(entries, 'zzzz nobody', { registry, seasons: seasonDocuments });
    assert.deepEqual(none.map((entry) => entry.id), ['sandbox']);
    const byName = filterSeasonEntriesByCharacter(entries, 'carol', { registry, seasons: seasonDocuments });
    assert.ok(byName.some((entry) => entry.id === 's1dark'));
});

test('the season screen labels its search and explains the play styles', () => {
    const markup = renderSeasonMenuMarkup([], { view: 'list' });
    assert.match(markup, /Find a season by character/);
    assert.doesNotMatch(markup, /character id/i);
    assert.match(markup, /Play style/);
    for (const label of ['Cinematic', 'Classic', 'Sandbox']) {
        assert.match(markup, new RegExp(`<strong>${label}</strong>`));
    }
    assert.match(markup, /aria-describedby="neoterra-preset-help"/);
});
