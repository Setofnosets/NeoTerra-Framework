/**
 * Pure view model for the identity step's portrait grid.
 *
 * The season menu renders one compact tile per identity option. This module
 * owns the data side only (no DOM): tile building, the search/filter rules,
 * and the facet chips, so the rules are unit-testable in Node and the DOM code
 * can apply the same result either by repainting or by toggling `hidden`.
 */

export const IDENTITY_CUSTOM_KEY = 'custom';

const GROUP_LABELS = Object.freeze({
    roster: 'Roster',
    guests: 'Guests',
});

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

/** Lowercase, accent-free text for matching. */
export function normalizeSearchText(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .trim();
}

function capitalize(value) {
    const text = String(value ?? '');
    return text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text;
}

/**
 * Build the grid tiles from `buildIdentityChoices(...).options`.
 *
 * Order is preserved: the custom persona, then the season default and the
 * roster, then guests (the builder already sorts them that way).
 *
 * @param {object[]} options identity options
 * @param {object|null} [registry] optional registry, used for aliases/form
 */
export function buildIdentityTiles(options, registry = null) {
    const entryById = new Map(asArray(registry?.entries).map((entry) => [entry.id, entry]));
    return asArray(options).map((option) => {
        if (option.identity !== 'canon') {
            return {
                key: IDENTITY_CUSTOM_KEY,
                custom: true,
                characterId: null,
                name: 'Custom persona',
                group: 'custom',
                guest: false,
                nonCanon: false,
                isDefault: option.isDefault === true,
                side: '',
                formKind: '',
                homeSeasonId: null,
                detail: 'Write your own persona',
                searchText: normalizeSearchText('custom persona your own'),
            };
        }
        const entry = entryById.get(option.characterId) ?? null;
        const name = option.displayName ?? entry?.displayName ?? option.characterId;
        const side = option.side ?? entry?.side ?? 'neutral';
        const formKind = option.formKind ?? entry?.formKind ?? 'base';
        const guest = option.guest === true;
        const detailParts = [side];
        if (formKind && formKind !== 'base') {
            detailParts.push(formKind);
        }
        if (guest) {
            detailParts.push(`guest from ${option.homeSeasonId ?? 'another season'}`);
        } else if (option.nonCanon) {
            detailParts.push('non-canon character');
        }
        const searchBits = [
            name,
            entry?.dataName,
            ...asArray(entry?.aliases),
            side,
            formKind,
            option.homeSeasonId,
            guest ? 'guest' : 'roster',
        ];
        return {
            key: option.characterId,
            custom: false,
            characterId: option.characterId,
            name,
            group: guest ? 'guests' : 'roster',
            guest,
            nonCanon: option.nonCanon === true,
            isDefault: option.isDefault === true,
            side,
            formKind,
            homeSeasonId: option.homeSeasonId ?? null,
            detail: detailParts.filter(Boolean).join(' — '),
            searchText: searchBits.map(normalizeSearchText).filter(Boolean).join(' | '),
        };
    });
}

export function normalizeIdentityFilter(filter = {}) {
    const source = filter && typeof filter === 'object' ? filter : {};
    return {
        query: typeof source.query === 'string' ? source.query : '',
        group: source.group === 'roster' || source.group === 'guests' ? source.group : 'all',
        side: typeof source.side === 'string' && source.side.length > 0 ? source.side : 'all',
    };
}

/**
 * Apply search + chips. The custom persona tile is always visible and is not
 * counted. Every whitespace-separated query token must match somewhere in the
 * tile's name, aliases, side, form, or home season.
 *
 * @returns {{ visibleKeys: Set<string>, shown: number, total: number, active: boolean }}
 */
export function filterIdentityTiles(tiles, filter = {}) {
    const { query, group, side } = normalizeIdentityFilter(filter);
    const tokens = normalizeSearchText(query).split(/\s+/).filter(Boolean);
    const visibleKeys = new Set();
    let shown = 0;
    let total = 0;
    for (const tile of asArray(tiles)) {
        if (tile.custom) {
            visibleKeys.add(tile.key);
            continue;
        }
        total += 1;
        if (group !== 'all' && tile.group !== group) {
            continue;
        }
        if (side !== 'all' && tile.side !== side) {
            continue;
        }
        if (!tokens.every((token) => tile.searchText.includes(token))) {
            continue;
        }
        visibleKeys.add(tile.key);
        shown += 1;
    }
    return {
        visibleKeys,
        shown,
        total,
        active: tokens.length > 0 || group !== 'all' || side !== 'all',
    };
}

/**
 * Chip facets. The Roster/Guests chips only exist when both groups have
 * members; the side chips only when more than one side is present.
 *
 * @returns {{ groups: {id:string,label:string,count:number}[], sides: {id:string,label:string,count:number}[] }}
 */
export function buildIdentityFacets(tiles) {
    const canon = asArray(tiles).filter((tile) => !tile.custom);
    const groups = [];
    for (const id of ['roster', 'guests']) {
        groups.push({ id, label: GROUP_LABELS[id], count: canon.filter((tile) => tile.group === id).length });
    }
    const showGroups = groups.every((group) => group.count > 0);
    const sideCounts = new Map();
    for (const tile of canon) {
        sideCounts.set(tile.side, (sideCounts.get(tile.side) ?? 0) + 1);
    }
    const sides = [...sideCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([id, count]) => ({ id, label: capitalize(id), count }));
    return {
        groups: showGroups ? groups : [],
        sides: sides.length > 1 ? sides : [],
    };
}

/** Text for the result counter under the chips. */
export function describeIdentityCount(result) {
    if (!result || result.total === 0) {
        return '';
    }
    if (!result.active) {
        return `${result.total} characters`;
    }
    return `${result.shown} of ${result.total} characters`;
}
