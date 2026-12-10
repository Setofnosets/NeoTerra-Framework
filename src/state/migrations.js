/**
 * WorldState document migrations.
 *
 * Migrations are pure: they clone the incoming document, preserve unknown
 * keys, and never downgrade a newer document. The reducer and store only ever
 * consume the current version.
 */

export const CURRENT_WORLD_STATE_VERSION = 2;

import { abilitySummaryLines } from '../data/card-facets.js';
import { isUsableGoal } from '../data/goals.js';
import { isPlayerCharacter } from './selectors.js';
import { applyWorldEvents } from './reducer.js';
import { methodsInPlay, seasonMainMethod, shippedMethods } from '../data/methods.js';
const STATUSES = Object.freeze([
    'active',
    'offscreen',
    'captured',
    'corrupted',
    'dead',
    'retired',
    'missing',
    'lost',
    'imprisoned',
]);

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function asObject(value) {
    return isObject(value) ? value : {};
}

function asString(value, fallback = '') {
    return typeof value === 'string' ? value : fallback;
}

function asNullableString(value) {
    return typeof value === 'string' ? value : null;
}

function asBoolean(value, fallback = false) {
    return typeof value === 'boolean' ? value : fallback;
}

function asInteger(value, fallback = 0) {
    return Number.isInteger(value) ? value : fallback;
}

function asNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

/**
 * Normalize an unversioned (v0) or partially authored document into the v1
 * shape. Unknown keys survive this migration: the spread comes first.
 */
function migrateV0ToV1(raw) {
    const meta = asObject(raw.meta);
    const scene = asObject(raw.scene);
    const ending = asObject(raw.ending);
    const player = asObject(raw.player);
    const stamina = asObject(player.stamina);
    const willpower = asObject(player.willpower);
    const corruption = asObject(player.corruption);
    const playerIdentity = player.identity === 'canon' && typeof player.characterId === 'string'
        ? 'canon'
        : 'custom';

    return {
        ...raw,
        schemaVersion: 1,
        chatId: asString(raw.chatId, ''),
        seasonId: asString(raw.seasonId, 'sandbox'),
        mode: ['director', 'group', 'solo'].includes(raw.mode) ? raw.mode : 'director',
        meta: {
            ...meta,
            turn: Number.isInteger(meta.turn) ? meta.turn : Number(meta.turn) || 0,
            inGameDate: asNullableString(meta.inGameDate),
            timeOfDay: asString(meta.timeOfDay, 'evening'),
            sceneId: asString(meta.sceneId, 'opening'),
            inCombat: asBoolean(meta.inCombat),
            startedAt: Number.isFinite(meta.startedAt) ? meta.startedAt : 0,
        },
        arc: raw.arc === 'post-victory' ? 'post-victory' : 'season',
        ending: {
            ...ending,
            status: ['none', 'epilogue', 'continued', 'ended'].includes(ending.status)
                ? ending.status
                : 'none',
        },
        playerRole: ['hero', 'villain', 'neutral'].includes(raw.playerRole)
            ? raw.playerRole
            : 'neutral',
        player: {
            ...player,
            identity: playerIdentity,
            characterId: playerIdentity === 'canon' ? player.characterId : null,
            personaNotes: asString(player.personaNotes, ''),
            stamina: {
                current: asNumber(stamina.current, 100),
                max: asNumber(stamina.max, 100),
            },
            willpower: {
                current: asNumber(willpower.current, 100),
                max: asNumber(willpower.max, 100),
            },
            corruption: {
                ...corruption,
                stage: Number.isInteger(corruption.stage) ? corruption.stage : 0,
                source: asNullableString(corruption.source),
                progress: Number(corruption.progress) || 0,
            },
        },
        characters: asObject(raw.characters),
        locations: asObject(raw.locations),
        factions: asObject(raw.factions),
        threats: asArray(raw.threats),
        beats: asObject(raw.beats),
        badEnds: asObject(raw.badEnds),
        relationships: asArray(raw.relationships),
        recentEvents: asArray(raw.recentEvents),
        scene: {
            ...scene,
            locationId: asNullableString(scene.locationId),
            present: asArray(scene.present),
            combat: isObject(scene.combat) ? scene.combat : null,
            framing: asString(scene.framing, ''),
        },
        flags: asObject(raw.flags),
        log: asArray(raw.log),
    };
}

/**
 * v1 -> v2: fiction time and the clock hold. A v1 document only knew
 * `meta.turn`, so `storyTurn` starts equal to it. An existing clock block (a
 * document authored after the field was introduced) is preserved, including an
 * active hold.
 */
function migrateV1ToV2(raw) {
    const meta = asObject(raw.meta);
    const flags = asObject(raw.flags);
    const clock = asObject(flags.clock);
    const hold = asObject(clock.hold);
    const turn = Number.isInteger(meta.turn) ? meta.turn : (Number(meta.turn) || 0);
    const inGameDate = asNullableString(meta.inGameDate);
    return {
        ...raw,
        schemaVersion: 2,
        meta: {
            ...meta,
            storyTurn: Number.isInteger(meta.storyTurn) ? meta.storyTurn : turn,
        },
        flags: {
            ...flags,
            clock: {
                ...clock,
                hold: {
                    ...hold,
                    active: asBoolean(hold.active),
                    reason: typeof hold.reason === 'string' ? hold.reason : null,
                    sinceTurn: Number.isInteger(hold.sinceTurn) ? hold.sinceTurn : turn,
                    sinceDate: typeof hold.sinceDate === 'string' || hold.sinceDate === null
                        ? hold.sinceDate
                        : inGameDate,
                },
            },
        },
    };
}

/**
 * Versioned migration table. Keys are the *source* version; each function
 * returns the next version's document.
 */
export const WORLD_STATE_MIGRATIONS = Object.freeze({
    0: migrateV0ToV1,
    1: migrateV1ToV2,
});

function normalizeCharacterFacets(document) {
    if (!isObject(document?.characters)) {
        return document;
    }
    for (const character of Object.values(document.characters)) {
        if (!isObject(character)) {
            continue;
        }
        for (const field of ['abilities', 'skills', 'traits', 'goals', 'aliases', 'tags']) {
            if (!Array.isArray(character[field])) {
                character[field] = [];
            }
        }
        // `goalsSource` is optional. An old document with a non-empty goal list
        // may have been written by a tracker or the player, so it is treated as
        // live and protected from a card swap; only an empty list is certainly
        // card-sourced.
        if (character.goalsSource !== 'live' && character.goalsSource !== 'card') {
            character.goalsSource = Array.isArray(character.goals) && character.goals.length > 0
                ? 'live'
                : 'card';
        }
    }
    return document;
}

/**
 * Phase 5 (player part): every character and the player carry an Ascension
 * meter (`{ progress }`, 0..100); older documents start at 0. Fill-only and
 * idempotent: an existing value is only clamped into range.
 */
function normalizeAscension(document) {
    const fix = (holder) => {
        if (!isObject(holder)) {
            return;
        }
        const progress = Number(holder.ascension?.progress);
        holder.ascension = {
            ...(isObject(holder.ascension) ? holder.ascension : {}),
            progress: Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0,
        };
    };
    fix(document?.player);
    if (isObject(document?.characters)) {
        for (const character of Object.values(document.characters)) {
            fix(character);
        }
    }
    return document;
}

/**
 * Phase 5 (O1, player part): a player already past corruption stage 0 whose
 * chat has no source gets the season's main method as its source. Needs the
 * shipped methods, so it is not part of `migrateWorldState`: run it after
 * `loadShippedMethods()` resolves (the shell does, once per chat load).
 * Idempotent and harmless with no methods loaded: it changes nothing until a
 * method is in play, and never touches a player that already has a source.
 *
 * @param {object} raw
 * @param {object[]} [shipped] shipped methods (default: the loaded ones)
 * @returns {{ state: object, changed: boolean }}
 */
export function backfillPlayerCorruptionSource(raw, shipped = shippedMethods()) {
    const corruption = raw?.player?.corruption;
    if (!isObject(corruption) || !(Number(corruption.stage) > 0) || typeof corruption.source === 'string') {
        return { state: raw, changed: false };
    }
    const method = seasonMainMethod(raw, shipped);
    if (!method) {
        return { state: raw, changed: false };
    }
    const next = clone(raw);
    next.player.corruption = { ...next.player.corruption, source: method.id };
    const character = next.player.identity === 'canon' ? next.characters?.[next.player.characterId] : null;
    if (isObject(character) && isObject(character.corruption) && !(typeof character.corruption.source === 'string')) {
        character.corruption = { ...character.corruption, source: method.id };
    }
    return { state: next, changed: true };
}

/**
 * Fill missing card-derived facets (skills, traits, abilities, goals, aliases,
 * tags) on a stored world from `profiles.json`. Fill-empty only and idempotent:
 * a live/tracker goal is never touched.
 *
 * @param {object} raw
 * @param {Record<string, object>|null} profiles
 * @returns {{ state: object, changed: boolean }}
 */
export function backfillCharacterFacets(raw, profiles) {
    if (!isObject(raw) || !isObject(raw.characters) || !isObject(profiles)) {
        return { state: raw, changed: false };
    }
    let changed = false;
    const characters = { ...raw.characters };
    for (const [id, character] of Object.entries(characters)) {
        if (!isObject(character)) {
            continue;
        }
        const profile = profiles[character.formId] ?? profiles[id] ?? null;
        if (!profile) {
            continue;
        }
        const next = { ...character };
        const fillList = (field, values) => {
            if (!Array.isArray(values) || values.length === 0) {
                return;
            }
            if (!Array.isArray(next[field]) || next[field].length === 0) {
                next[field] = values.slice();
                changed = true;
            }
        };
        fillList('skills', profile.skills);
        fillList('traits', profile.traits);
        fillList('abilities', abilitySummaryLines(profile.abilitySummary));
        fillList('aliases', profile.aliases);
        if (next.goalsSource !== 'live') {
            // A stored card can carry a truncated goal fragment. Only usable
            // goals are backfilled, so the Codex never presents a broken
            // sentence as a legitimate card goal.
            fillList('goals', asArray(profile.goals).filter((goal) => isUsableGoal(goal)));
        }
        // An old world has no source marker. A non-empty goal list may be
        // tracker- or player-authored, so it is treated as live and protected;
        // only an empty list is safely card-sourced.
        if (next.goalsSource !== 'card' && next.goalsSource !== 'live') {
            next.goalsSource = Array.isArray(next.goals) && next.goals.length > 0 ? 'live' : 'card';
            changed = true;
        }
        characters[id] = next;
    }
    return {
        state: changed ? { ...raw, characters } : raw,
        changed,
    };
}

function sameJsonValue(a, b) {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Bring stored powers up to the shipped canon. `data/characters/powers.json`
 * is the canon for the playable cast, but a chat copies a character's powers
 * (and every form overlay's) when the season starts, so an older chat would
 * keep the card-derived list forever. For each profile whose powers are
 * hand-written (`powersSource: 'override'`):
 * - the character's powers (for its active form) and the matching form
 *   overlays are replaced, unless `manualFields` lists `powers`;
 * - skills are replaced only while they still equal the overlay's stored card
 *   skills (never a list the player or a tracker changed).
 * Idempotent: a second run reports no change.
 *
 * @param {object} raw
 * @param {Record<string, object>|null} profiles
 * @returns {{ state: object, changed: boolean, updated: string[] }}
 */
export function refreshCanonPowers(raw, profiles) {
    if (!isObject(raw) || !isObject(raw.characters) || !isObject(profiles)) {
        return { state: raw, changed: false, updated: [] };
    }
    const canon = (id) => {
        const profile = profiles[id];
        return profile?.powersSource === 'override' && Array.isArray(profile.powers) ? profile : null;
    };
    const characters = { ...raw.characters };
    const updated = [];
    for (const [id, character] of Object.entries(characters)) {
        if (!isObject(character)) {
            continue;
        }
        const manual = new Set(asArray(character.manualFields));
        const next = { ...character };
        let changed = false;
        if (isObject(character.formProfiles)) {
            const overlays = { ...character.formProfiles };
            for (const [formId, overlay] of Object.entries(overlays)) {
                const profile = canon(formId);
                if (!profile || !isObject(overlay)) {
                    continue;
                }
                const fresh = { ...overlay };
                if (!sameJsonValue(overlay.powers, profile.powers)) {
                    fresh.powers = profile.powers.map((power) => ({ ...power }));
                }
                if (Array.isArray(profile.skills) && !sameJsonValue(overlay.skills, profile.skills)) {
                    fresh.skills = profile.skills.slice();
                }
                if (Array.isArray(profile.weaknesses) && !sameJsonValue(overlay.weaknesses, profile.weaknesses)) {
                    fresh.weaknesses = profile.weaknesses.map((weakness) => ({ ...weakness }));
                }
                if (!sameJsonValue(fresh, overlay)) {
                    overlays[formId] = fresh;
                    changed = true;
                }
            }
            if (changed) {
                next.formProfiles = overlays;
            }
        }
        const activeId = character.formId ?? id;
        const profile = canon(activeId);
        if (profile) {
            if (!manual.has('powers') && !sameJsonValue(character.powers, profile.powers)) {
                next.powers = profile.powers.map((power) => ({ ...power }));
                changed = true;
            }
            // Weaknesses are canon, never hand-edited: always refresh.
            if (Array.isArray(profile.weaknesses) && !sameJsonValue(character.weaknesses, profile.weaknesses)) {
                next.weaknesses = profile.weaknesses.map((weakness) => ({ ...weakness }));
                changed = true;
            }
            const oldCardSkills = character.formProfiles?.[activeId]?.skills;
            if (!manual.has('skills') && Array.isArray(profile.skills)
                && Array.isArray(oldCardSkills) && sameJsonValue(character.skills, oldCardSkills)
                && !sameJsonValue(character.skills, profile.skills)) {
                next.skills = profile.skills.slice();
                changed = true;
            }
        }
        if (changed) {
            characters[id] = next;
            updated.push(id);
        }
    }
    return updated.length > 0
        ? { state: { ...raw, characters }, changed: true, updated }
        : { state: raw, changed: false, updated };
}

/**
 * Older chats marked a converted character `status: 'corrupted'` and nothing
 * else (and the world tick froze them). Phase 5 records the conversion on the
 * character instead (decision O1). Each such character is given the
 * conversion of the method in play whose victims become their current card's
 * kind (`registry` supplies the card kind), else the season's main method.
 *
 * Their status goes back to 'active': the conversion now carries the meaning,
 * and 'corrupted' alone is terminal for the world tick (they would stay
 * frozen off-screen). Side, card and everything else are left as they are.
 *
 * Needs the methods: with none in play nothing changes and `pending` is true,
 * so the caller runs it again once the shipped methods have loaded. A run on
 * a migrated chat changes nothing (idempotent).
 *
 * `methods` defaults to the registry (`methodsInPlay`); tests pass fixtures.
 *
 * @returns {{ state: object, changed: boolean, adopted: string[], pending: boolean }}
 */
export function adoptCorruptedConversions(raw, { registry = null, methods = null } = {}) {
    if (!isObject(raw) || !isObject(raw.characters)) {
        return { state: raw, changed: false, adopted: [], pending: false };
    }
    const stuck = Object.values(raw.characters).filter((character) => isObject(character)
        && character.status === 'corrupted'
        && !isObject(character.conversion)
        && !isPlayerCharacter(raw, character.charId));
    if (stuck.length === 0) {
        return { state: raw, changed: false, adopted: [], pending: false };
    }
    const inPlay = Array.isArray(methods) ? methods : methodsInPlay(raw);
    if (inPlay.length === 0) {
        return { state: raw, changed: false, adopted: [], pending: true };
    }
    const fallback = Array.isArray(methods)
        ? (inPlay.find((method) => method.ownerId !== 'player') ?? null)
        : seasonMainMethod(raw);
    const kindOf = (character) => {
        const entry = asArray(registry?.entries).find((candidate) => candidate?.id === character.formId);
        return entry?.formKind ?? character.formKind ?? null;
    };
    const next = clone(raw);
    const turn = asInteger(next.meta?.turn, 0);
    const adopted = [];
    for (const character of stuck) {
        const kind = kindOf(character);
        const method = (kind && inPlay.find((candidate) => candidate.becomes.formKind === kind)) || fallback;
        if (!method) {
            continue;
        }
        const target = next.characters[character.charId];
        target.conversion = { methodId: method.id, ownerId: method.ownerId, turn };
        target.status = 'active';
        adopted.push(character.charId);
    }
    return { state: adopted.length > 0 ? next : raw, changed: adopted.length > 0, adopted, pending: false };
}

/** Journal note left when an old-format fight is closed on load. */
export const LEGACY_FIGHT_NOTE = 'An unfinished fight from an older version was closed.';

/**
 * Close a fight left open by an older version. Fights now carry `edges`
 * (the action check's advantages); one without them was running on the retired
 * d20 resolver and cannot continue, so it is closed on load with a Journal
 * note. Idempotent: a state with no fight, or a new-format fight, is returned
 * untouched.
 *
 * @param {object} raw
 * @returns {{ state: object, changed: boolean }}
 */
export function closeLegacyFight(raw) {
    const combat = raw?.scene?.combat;
    if (!isObject(combat) || isObject(combat.edges)) {
        return { state: raw, changed: false };
    }
    const locationId = typeof combat.locationId === 'string' && raw.locations?.[combat.locationId]
        ? combat.locationId
        : null;
    try {
        const state = applyWorldEvents(raw, [
            { type: 'COMBAT_END' },
            {
                type: 'ADD_EVENT',
                summary: LEGACY_FIGHT_NOTE,
                ...(locationId ? { locationId } : {}),
                tags: ['combat'],
            },
        ]);
        return { state, changed: true };
    } catch {
        const state = clone(raw);
        state.scene.combat = null;
        if (isObject(state.meta)) {
            state.meta.inCombat = false;
        }
        return { state, changed: true };
    }
}

/**
 * Remove the played character from every presence array.
 *
 * Presence is NPC-only by construction, so a stored chat authored before that
 * rule may still list the player in `locations[].present` or `scene.present`.
 * This is a fill-only semantic cleanup: it is not a `schemaVersion` bump (the
 * document is already v2), it preserves the order of everything else, and a
 * clean document is returned untouched so a second run is a no-op.
 *
 * @param {object} document
 * @returns {object} the same document when clean, a clone when something changed
 */
export function stripPlayerFromPresence(document) {
    if (!isObject(document)) {
        return document;
    }
    const hasLocations = isObject(document.locations);
    const hasScenePresent = Array.isArray(document.scene?.present);
    if (!hasLocations && !hasScenePresent) {
        return document;
    }
    const changed = (list) => Array.isArray(list)
        && list.length !== list.filter((id) => !isPlayerCharacter(document, id)).length;

    const needsCleanup = (hasLocations
        && Object.values(document.locations).some((location) => changed(location?.present ?? null)))
        || (hasScenePresent && changed(document.scene.present));
    if (!needsCleanup) {
        return document;
    }

    const next = clone(document);
    if (isObject(next.locations)) {
        for (const location of Object.values(next.locations)) {
            if (isObject(location) && Array.isArray(location.present)) {
                location.present = location.present.filter((id) => !isPlayerCharacter(next, id));
            }
        }
    }
    if (isObject(next.scene) && Array.isArray(next.scene.present)) {
        next.scene.present = next.scene.present.filter((id) => !isPlayerCharacter(next, id));
    }
    return next;
}

/**
 * Migrate an arbitrary stored document to the current WorldState version.
 *
 * @param {unknown} raw
 * @returns {object|null}
 */
export function migrateWorldState(raw) {
    if (raw === null || raw === undefined) {
        return null;
    }
    if (!isObject(raw)) {
        throw new Error('Invalid WorldState document');
    }

    const version = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 0;
    if (version > CURRENT_WORLD_STATE_VERSION) {
        // Same policy as settings: keep a newer document intact. Validation may
        // flag it, but a migration must never destroy user data.
        return clone(raw);
    }

    let document = clone(raw);
    let current = version;
    while (current < CURRENT_WORLD_STATE_VERSION) {
        const migration = WORLD_STATE_MIGRATIONS[current];
        if (typeof migration !== 'function') {
            break;
        }
        document = migration(document);
        current += 1;
        document.schemaVersion = current;
    }

    document.schemaVersion = CURRENT_WORLD_STATE_VERSION;
    document = stripPlayerFromPresence(document);
    document = normalizeRelationshipAffection(document);
    return normalizeAscension(normalizeCharacterFacets(document));
}

/**
 * Phase 5: every relationship record carries `affection` (0..100). Older
 * chats read 0 (indifferent). Covers the world pairs, the player's own list
 * and each character's mirror. Idempotent; leaves a valid value alone.
 */
export function normalizeRelationshipAffection(document) {
    if (!isObject(document)) {
        return document;
    }
    const fix = (list) => {
        if (!Array.isArray(list)) {
            return;
        }
        for (const record of list) {
            if (!isObject(record)) {
                continue;
            }
            const value = Number(record.affection);
            record.affection = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
        }
    };
    fix(document.relationships);
    if (isObject(document.player)) {
        fix(document.player.relationships);
    }
    if (isObject(document.characters)) {
        for (const character of Object.values(document.characters)) {
            if (isObject(character)) {
                fix(character.relationships);
            }
        }
    }
    return document;
}

/** True when a stored document needs migration. */
export function needsWorldStateMigration(raw) {
    if (!isObject(raw)) {
        return false;
    }
    const version = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 0;
    return version < CURRENT_WORLD_STATE_VERSION;
}

/** Exposed for tests and future migration helpers. */
export const WORLD_STATE_STATUSES = STATUSES;
