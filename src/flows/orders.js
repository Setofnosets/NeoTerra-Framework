/**
 * Villain orders (phase 5: decisions V1-V6).
 *
 * The player's converts take one standing order each (Hunt, Guard, Scout,
 * Intimidate or Rest). At every dawn the clock crosses, the non-Rest orders are
 * judged (the Adjudicator names the odds in words), the engine rolls each one
 * with the phase 4 bands, and the results land in a Dawn Report.
 *
 * Everything here is pure: callers hand in states, judgments and a random
 * source and get events plus a flags patch back. No IO, no store, no agent.
 * Every text in a report is words only: no numbers, odds or stats ever reach
 * the narrator.
 *
 * Seeding: `seedFor(chatId, day, convertId)` makes a roll reproducible, so a
 * swipe of the reply that crossed dawn gives the same results.
 */

import {
    DAWN_REPORT_KEEP,
    ORDER_KINDS,
    ORDER_TARGETS,
    appendLead,
    methodAgents,
    normalizeConversion,
    normalizeOrder,
    playerConverts,
    playerOwnerId,
    slugify,
    strategyActive,
} from '../core/phase5-contract.js';
import {
    discoveredWeaknessIds,
    normalizeWeakness,
    playerCharacterId,
    playerRole,
} from '../core/attempt-contract.js';
import {
    TIME_SLOTS,
    addDays,
    diffDays,
    effectiveStoryTurn,
    parseIsoDate,
} from '../core/world-clock.js';
import { CHANCE_BY_LABEL, outcomeFor } from './action-check.js';
import { cureEvents, isPlayerTarget } from './corruption.js';
import { addPendingOps, queueConversionOffer } from '../agents/tracker-ops.js';
import { methodById, methodsInPlay } from '../data/methods.js';

/* ------------------------------------------------------------------ */
/* Constants and small helpers                                         */
/* ------------------------------------------------------------------ */

export const ORDER_LABELS = Object.freeze({
    hunt: 'Hunt',
    guard: 'Guard',
    scout: 'Scout',
    intimidate: 'Intimidate',
    rest: 'Rest',
});

/** What each order is aimed at, as a word for the UI. */
export const ORDER_TARGET_LABELS = Object.freeze({
    hunt: 'Who to hunt',
    guard: 'Where to guard',
    scout: 'Which district',
    intimidate: 'Who to lean on',
    rest: '',
});

/** Tension an Intimidate success adds between the player and the target. */
export const INTIMIDATE_TENSION = 15;
/** Progress a successful Guard takes off a Resistance threat (engine only). */
export const GUARD_SLOW = 3;
/** A convert who is hurt sits out the next dawn; they act again on the one after. */
export const HURT_REST_DAWNS = 2;
/** Cap on the words of a report's text. */
const SUMMARY_MAX = 520;

const GONE_STATUSES = Object.freeze(['dead', 'missing', 'lost', 'retired']);
const HELD_STATUSES = Object.freeze(['captured', 'imprisoned']);

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function compareIds(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

function nameOf(state, id) {
    if (id === 'player') return state?.player?.displayName ?? 'you';
    return clip(state?.characters?.[id]?.displayName, 80) || String(id);
}

function placeName(state, locationId) {
    return clip(state?.locations?.[locationId]?.name, 80) || String(locationId ?? 'somewhere');
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

/** A count in words ("Three"), "Many" past twelve. Never a digit. */
export function countWord(count) {
    return Number.isInteger(count) && count >= 0 && count < NUMBER_WORDS.length ? NUMBER_WORDS[count] : 'Many';
}

/* ------------------------------------------------------------------ */
/* Seeding                                                              */
/* ------------------------------------------------------------------ */

/** The seed of one convert's roll on one day (a swipe reuses it). */
export function seedFor(chatId, day, convertId) {
    return `${chatId ?? 'chat'}:${day}:${convertId}`;
}

/** A small deterministic random source (values in [0, 1)) from a seed string. */
export function seededRandom(seed) {
    const text = String(seed ?? '');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    let a = hash || 0x9e3779b9;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/* ------------------------------------------------------------------ */
/* Days and dawns                                                       */
/* ------------------------------------------------------------------ */

/**
 * The day the world is on: the in-game date, or (with no valid date) the
 * whole number of days the story clock has run.
 */
export function dayKeyOf(state) {
    const date = state?.meta?.inGameDate;
    if (typeof date === 'string' && parseIsoDate(date)) return date;
    return Math.floor(effectiveStoryTurn(state) / TIME_SLOTS.length);
}

/** A day key `count` days later. */
export function dayPlus(day, count) {
    if (typeof day === 'string') return addDays(day, count) ?? day;
    return (Number.isFinite(day) ? day : 0) + count;
}

/** True when `day` has reached `until` (both ISO dates, or both numbers). */
export function dayReached(day, until) {
    if (until === undefined || until === null) return true;
    if (typeof day === 'string' && typeof until === 'string') return day >= until;
    if (typeof day === 'number' && typeof until === 'number') return day >= until;
    return true;
}

/**
 * How many dawns the clock crossed between two states: each time the slot
 * wraps from night to dawn. Reads the date (when both are valid dates) and the
 * story-turn count; a multi-day jump counts every day. Time held means none.
 */
export function dawnsCrossed(before, after) {
    if (!isObject(before) || !isObject(after)) return 0;
    const dateDays = diffDays(before.meta?.inGameDate, after.meta?.inGameDate);
    const steps = Math.max(0, effectiveStoryTurn(after) - effectiveStoryTurn(before));
    const slotIndex = TIME_SLOTS.indexOf(before.meta?.timeOfDay);
    const from = slotIndex === -1 ? TIME_SLOTS.indexOf('evening') : slotIndex;
    const bySlots = Math.floor((from + steps) / TIME_SLOTS.length);
    const byDate = Number.isFinite(dateDays) ? Math.max(0, dateDays) : 0;
    return Math.max(byDate, bySlots);
}

/** The day keys of the dawns crossed (the first dawn is the day after `before`). */
export function dawnDays(before, after) {
    const count = dawnsCrossed(before, after);
    const base = dayKeyOf(before);
    return Array.from({ length: count }, (_, index) => dayPlus(base, index + 1));
}

/** A clock mark: enough of `meta` to count dawns later (stored at `flags.dawnMark`). */
export function clockMark(state) {
    return {
        date: state?.meta?.inGameDate ?? null,
        storyTurn: effectiveStoryTurn(state),
        timeOfDay: state?.meta?.timeOfDay ?? 'evening',
    };
}

function markAsState(mark) {
    return { meta: { inGameDate: mark?.date ?? null, storyTurn: mark?.storyTurn ?? 0, timeOfDay: mark?.timeOfDay } };
}

/**
 * The state to count dawns from: the stored mark (written at the end of every
 * turn, so travel or downtime that crossed dawn between replies still counts),
 * else the state before this turn's tick. A mark from the future (a rolled
 * back world) is ignored.
 */
export function dawnBaseline(state, before) {
    const mark = state?.flags?.dawnMark;
    if (isObject(mark) && Number.isInteger(mark.storyTurn) && mark.storyTurn <= effectiveStoryTurn(state)) {
        return markAsState(mark);
    }
    return isObject(before) ? before : markAsState(clockMark(state));
}

/* ------------------------------------------------------------------ */
/* Orders: reading, validating, setting                                 */
/* ------------------------------------------------------------------ */

/** The player's standing orders, one per convert (default Rest). */
export function readOrders(state) {
    const stored = isObject(state?.flags?.orders) ? state.flags.orders : {};
    return Object.fromEntries(playerConverts(state).map((id) => [id, normalizeOrder(stored[id])]));
}

/** Districts as `{ id, name, locationIds }`, from the labels the world's locations carry. */
export function districtsOf(state) {
    const byId = new Map();
    for (const [locationId, location] of Object.entries(isObject(state?.locations) ? state.locations : {})) {
        const label = clip(location?.district, 80);
        if (!label) continue;
        const id = slugify(label);
        if (!byId.has(id)) byId.set(id, { id, name: label, locationIds: [] });
        byId.get(id).locationIds.push(locationId);
    }
    return [...byId.values()]
        .map((district) => ({ ...district, locationIds: district.locationIds.sort(compareIds) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function inPlayersScene(state, characterId) {
    const character = state?.characters?.[characterId];
    return asArray(state?.scene?.present).includes(characterId)
        || (Boolean(character?.locationId) && character.locationId === state?.scene?.locationId);
}

function aliveAndFree(character) {
    return isObject(character)
        && character.alive !== false
        && !GONE_STATUSES.includes(character.status)
        && !HELD_STATUSES.includes(character.status);
}

/** Converts who may act at `day`: alive, free, away from the player, not recovering. */
export function eligibleConverts(state, { day = dayKeyOf(state) } = {}) {
    const rest = isObject(state?.flags?.orderRest) ? state.flags.orderRest : {};
    return playerConverts(state)
        .filter((id) => aliveAndFree(state.characters[id])
            && !inPlayersScene(state, id)
            && dayReached(day, rest[id]))
        .sort(compareIds);
}

/**
 * Why an order cannot be set or carried out, or null when it can.
 * Targets: a character who is not the player or one of their converts and who
 * is away from the player's scene; a known location; a district.
 */
export function orderProblem(state, convertId, rawOrder) {
    const order = normalizeOrder(rawOrder);
    if (order.kind === 'rest') return null;
    const target = ORDER_TARGETS[order.kind];
    if (target === 'character') {
        const character = state?.characters?.[order.targetId];
        if (!isObject(character)) return 'unknown-target';
        if (isPlayerTarget(state, order.targetId) || order.targetId === convertId) return 'self-target';
        if (playerConverts(state).includes(order.targetId)) return 'own-convert';
        if (character.alive === false || GONE_STATUSES.includes(character.status)) return 'target-gone';
        if (order.kind === 'hunt' && HELD_STATUSES.includes(character.status)) return 'already-held';
        if (inPlayersScene(state, order.targetId)) return 'target-with-you';
        return null;
    }
    if (target === 'location') {
        return isObject(state?.locations?.[order.targetId]) ? null : 'unknown-location';
    }
    if (target === 'district') {
        return districtsOf(state).some((district) => district.id === order.targetId) ? null : 'unknown-district';
    }
    return null;
}

/**
 * Set a convert's standing order (pure). Returns `{ ok, state, order }` or
 * `{ ok: false, reason }`. An order with no valid target is refused; Rest is
 * always fine.
 */
export function setOrder(state, convertId, raw, { turn = null } = {}) {
    if (!isObject(state)) return { ok: false, reason: 'no-state' };
    if (!playerConverts(state).includes(convertId)) return { ok: false, reason: 'not-a-convert' };
    const setTurn = Number.isInteger(turn) ? turn : (state.meta?.turn ?? 0);
    const order = normalizeOrder({ ...(isObject(raw) ? raw : {}), setTurn });
    if (isObject(raw) && ORDER_KINDS.includes(raw.kind) && raw.kind !== 'rest' && order.kind === 'rest') {
        return { ok: false, reason: 'needs-target' };
    }
    const problem = orderProblem(state, convertId, order);
    if (problem) return { ok: false, reason: problem };
    const orders = isObject(state.flags?.orders) ? state.flags.orders : {};
    return {
        ok: true,
        order,
        state: { ...state, flags: { ...(state.flags ?? {}), orders: { ...orders, [convertId]: order } } },
    };
}

/** The orders that will actually run at `day`: eligible converts with a valid non-Rest order. */
export function activeOrders(state, { day = dayKeyOf(state) } = {}) {
    const orders = readOrders(state);
    return eligibleConverts(state, { day })
        .map((convertId) => ({ convertId, order: orders[convertId] }))
        .filter(({ convertId, order }) => order && order.kind !== 'rest' && !orderProblem(state, convertId, order));
}

/* ------------------------------------------------------------------ */
/* Words for the UI                                                     */
/* ------------------------------------------------------------------ */

/** The target of an order by name (or empty). */
export function orderTargetName(state, order) {
    if (!order?.targetId) return '';
    const kind = ORDER_TARGETS[order.kind];
    if (kind === 'character') return nameOf(state, order.targetId);
    if (kind === 'location') return placeName(state, order.targetId);
    if (kind === 'district') return districtsOf(state).find((district) => district.id === order.targetId)?.name ?? order.targetId;
    return '';
}

/** An order in words: "Hunting Claire", "Guarding Old Subway", "Resting". */
export function orderWords(state, order) {
    const target = orderTargetName(state, order);
    switch (order?.kind) {
        case 'hunt': return `Hunting ${target}`;
        case 'guard': return `Guarding ${target}`;
        case 'scout': return `Scouting ${target}`;
        case 'intimidate': return `Leaning on ${target}`;
        default: return 'Resting';
    }
}

/**
 * A convert's state in words for the Domain tab: `{ code, words, canOrder }`.
 * `code`: ready | with-you | recovering | captured | fallen.
 */
export function convertStatus(state, convertId, { day = dayKeyOf(state) } = {}) {
    const character = state?.characters?.[convertId];
    if (!isObject(character) || character.alive === false || GONE_STATUSES.includes(character.status)) {
        return { code: 'fallen', words: 'gone from the game', canOrder: false };
    }
    if (HELD_STATUSES.includes(character.status)) return { code: 'captured', words: 'held by the enemy', canOrder: false };
    if (inPlayersScene(state, convertId)) return { code: 'with-you', words: 'with you, not acting on orders', canOrder: true };
    const rest = isObject(state?.flags?.orderRest) ? state.flags.orderRest : {};
    if (!dayReached(day, rest[convertId])) return { code: 'recovering', words: 'recovering from a hurt', canOrder: true };
    return { code: 'ready', words: 'ready', canOrder: true };
}

/** Words for the narrator or the report: the player's side's factions (method factions first). */
function sideFactionIds(state, methods, season = null) {
    const me = playerOwnerId(state);
    const ids = asArray(methods)
        .filter((method) => methodAgents(method).includes(me))
        .map((method) => method.factionId)
        .filter(Boolean);
    if (typeof season?.domain?.factionId === 'string') ids.push(season.domain.factionId);
    return [...new Set(ids)];
}

/** The Resistance's threats (those the season's domain names, or any not on the villain side). */
export function resistanceThreats(state, season = null) {
    const domain = isObject(season?.domain) ? season.domain : {};
    const ids = new Set(asArray(domain.resistanceFactionIds));
    const factions = isObject(state?.factions) ? state.factions : {};
    return asArray(state?.threats).filter((threat) => {
        if (!isObject(threat) || threat.status === 'defeated' || threat.status === 'contained') return false;
        if (ids.has(threat.sourceFactionId)) return true;
        const source = factions[threat.sourceFactionId] ?? null;
        return Boolean(source && source.side !== 'villain');
    });
}

/**
 * Everything the Domain tab needs for the strategy layer. `active` is false
 * (and nothing else is useful) until the player owns a method and has a convert.
 */
export function buildStrategyView(state, { methods = null, season = null } = {}) {
    const list = Array.isArray(methods) ? methods : methodsInPlay(state);
    if (!isObject(state) || !strategyActive(state, list)) {
        return { active: false, converts: [], targets: { characters: [], locations: [], districts: [] }, kinds: [], report: null, reports: [] };
    }
    const orders = readOrders(state);
    const day = dayKeyOf(state);
    const converts = playerConverts(state).sort(compareIds).map((id) => {
        const character = state.characters[id];
        const method = methodById(list, normalizeConversion(character?.conversion)?.methodId)
            ?? methodById(methodsInPlay(state), normalizeConversion(character?.conversion)?.methodId);
        const status = convertStatus(state, id, { day });
        const order = status.canOrder ? orders[id] : normalizeOrder(null);
        return {
            id,
            name: nameOf(state, id),
            methodId: method?.id ?? normalizeConversion(character?.conversion)?.methodId ?? null,
            methodName: method?.name ?? 'a method',
            status: status.code,
            statusWords: status.words,
            canOrder: status.canOrder,
            locationName: character?.locationId ? placeName(state, character.locationId) : null,
            order: { ...order, targetName: orderTargetName(state, order), words: orderWords(state, order) },
        };
    });
    const converted = new Set(playerConverts(state));
    const characters = Object.values(isObject(state.characters) ? state.characters : {})
        .filter((character) => isObject(character) && typeof character.charId === 'string'
            && !isPlayerTarget(state, character.charId)
            && !converted.has(character.charId)
            && character.controlledBy !== 'player'
            && character.alive !== false && !GONE_STATUSES.includes(character.status))
        .map((character) => ({ id: character.charId, name: nameOf(state, character.charId) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const locations = Object.entries(isObject(state.locations) ? state.locations : {})
        .map(([id, location]) => ({ id, name: placeName(state, id), visited: location?.visited === true }))
        .sort((a, b) => Number(b.visited) - Number(a.visited) || a.name.localeCompare(b.name))
        .map(({ id, name }) => ({ id, name }));
    const districts = districtsOf(state).map(({ id, name }) => ({ id, name }));
    const reports = readDawnReports(state);
    return {
        active: true,
        converts,
        targets: { characters, locations, districts },
        kinds: ORDER_KINDS.map((id) => ({ id, label: ORDER_LABELS[id], target: ORDER_TARGETS[id], targetLabel: ORDER_TARGET_LABELS[id] })),
        report: reports.length > 0 ? reports[reports.length - 1] : null,
        reports: reports.slice(-3).reverse(),
        season: season?.id ?? null,
    };
}

/* ------------------------------------------------------------------ */
/* Dawn reports                                                         */
/* ------------------------------------------------------------------ */

/** The kept reports, oldest first. */
export function readDawnReports(state) {
    return asArray(state?.flags?.dawnReports)
        .filter((report) => isObject(report) && typeof report.summary === 'string')
        .map((report) => ({
            day: report.day ?? null,
            turn: Number.isInteger(report.turn) ? report.turn : 0,
            entries: asArray(report.entries).filter(isObject).map((entry) => ({
                convertId: String(entry.convertId ?? ''),
                order: ORDER_KINDS.includes(entry.order) ? entry.order : 'rest',
                targetId: entry.targetId ?? null,
                outcome: String(entry.outcome ?? ''),
                text: String(entry.text ?? ''),
            })),
            summary: report.summary,
            told: report.told === true,
            ...(Number.isInteger(report.skippedDawns) && report.skippedDawns > 0 ? { skippedDawns: report.skippedDawns } : {}),
        }));
}

/** One line for the narrator's next reply only; words only. Null when nothing is waiting. */
export function dawnNarratorLine(state) {
    const reports = readDawnReports(state);
    const report = reports[reports.length - 1];
    if (!report || report.told || report.entries.length === 0) return null;
    return clip(`Last night your people were at work: ${report.summary} Weave this in only if it fits the moment; do not replay it as if it were happening now.`, SUMMARY_MAX + 120);
}

/**
 * Mark the waiting report(s) as heard. Call once per new reply: the reply that
 * follows a report has seen the line. A report made this very turn stays
 * waiting for the next reply.
 */
export function markReportsTold(state) {
    const turn = state?.meta?.turn ?? 0;
    const reports = asArray(state?.flags?.dawnReports);
    if (!reports.some((report) => isObject(report) && report.told !== true && Number.isInteger(report.turn) && report.turn < turn)) {
        return null;
    }
    return reports.map((report) => (isObject(report) && report.told !== true && Number.isInteger(report.turn) && report.turn < turn
        ? { ...report, told: true }
        : report));
}

/** The "more nights" line, in words. */
export function skippedLine(count) {
    return `${countWord(count)} more night${count === 1 ? '' : 's'} passed while your people carried on without anyone watching.`;
}

/** Append the skipped-dawns line to the newest report. Returns the new reports list, or null. */
export function noteSkippedDawns(state, count) {
    const reports = asArray(state?.flags?.dawnReports);
    if (reports.length === 0 || !(count > 0)) return null;
    const last = reports[reports.length - 1];
    if (!isObject(last)) return null;
    const line = skippedLine(count);
    return [...reports.slice(0, -1), {
        ...last,
        summary: clip(`${last.summary} ${line}`, SUMMARY_MAX),
        skippedDawns: count,
    }];
}

/* ------------------------------------------------------------------ */
/* Where captives are held                                              */
/* ------------------------------------------------------------------ */

/**
 * Where a captured target is held: a place the player's side holds (the
 * player's own location first, then the convert's, then a faction seat or any
 * held place), else the player's location. `{ locationId, held }`.
 */
export function holdPlaceFor(state, methods, { season = null, convertId = null } = {}) {
    const factions = sideFactionIds(state, methods, season);
    const locations = isObject(state?.locations) ? state.locations : {};
    const heldBy = (locationId) => isObject(locations[locationId]) && factions.includes(locations[locationId].factionId);
    const here = state?.scene?.locationId ?? null;
    if (here && heldBy(here)) return { locationId: here, held: true };
    const convertAt = convertId ? state?.characters?.[convertId]?.locationId : null;
    if (convertAt && heldBy(convertAt)) return { locationId: convertAt, held: true };
    for (const factionId of factions) {
        const seat = state?.factions?.[factionId]?.headquartersLocationId;
        if (seat && isObject(locations[seat])) return { locationId: seat, held: true };
    }
    const anyHeld = Object.keys(locations).sort(compareIds).find(heldBy);
    if (anyHeld) return { locationId: anyHeld, held: true };
    return { locationId: here && isObject(locations[here]) ? here : (Object.keys(locations).sort(compareIds)[0] ?? null), held: false };
}

/* ------------------------------------------------------------------ */
/* Resolving one dawn                                                   */
/* ------------------------------------------------------------------ */

function playerRelationshipEvent(state, targetId, tensionDelta) {
    const playerId = playerCharacterId(state);
    return playerId
        ? { type: 'RELATIONSHIP_DELTA', a: playerId, b: targetId, tensionDelta }
        : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: targetId, tensionDelta };
}

/** A curer of the method is in the story (or the method names none). */
function curerInPlay(state, method) {
    const byIds = asArray(method?.cure?.byIds);
    if (byIds.length === 0) return true;
    const me = playerOwnerId(state);
    return byIds.some((id) => id !== me && isObject(state?.characters?.[id])
        && state.characters[id].alive !== false && state.characters[id].status !== 'dead');
}

/** Opposing characters with a weakness the player has not discovered yet. */
function undiscoveredTargets(state, convertId) {
    const mySide = playerRole(state)?.side ?? null;
    const converted = new Set(playerConverts(state));
    return Object.values(isObject(state?.characters) ? state.characters : {})
        .filter((character) => isObject(character) && typeof character.charId === 'string'
            && character.charId !== convertId
            && !converted.has(character.charId)
            && !isPlayerTarget(state, character.charId)
            && character.controlledBy !== 'player'
            && character.alive !== false && !GONE_STATUSES.includes(character.status)
            && character.side && character.side !== 'neutral' && character.side !== 'civilian' && character.side !== mySide)
        .map((character) => {
            const known = new Set(discoveredWeaknessIds(state, character.charId));
            const weaknesses = asArray(character.weaknesses).map(normalizeWeakness).filter((weakness) => weakness && !known.has(weakness.id));
            return { character, weaknesses };
        })
        .filter((entry) => entry.weaknesses.length > 0)
        .sort((a, b) => compareIds(a.character.charId, b.character.charId));
}

const TEXT = {
    hunt: {
        success: (c, t, place) => `${c} ran ${t} down. ${t} is held at ${place}, waiting for you.`,
        hurt: (c, t) => `${c} went after ${t} and was beaten back, hurt and out of action for a night.`,
        captured: (c, t) => `${c} went after ${t} and was taken instead.`,
        cured: (c, t, method) => `${c} went after ${t}, and somewhere in the chase ${method} was undone. ${c} is no longer yours.`,
        declined: (c, t) => `${c} judged ${t} beyond reach for now and held back.`,
        taken: (c, t) => `${t} was already taken by the time ${c} arrived.`,
    },
    guard: {
        success: (c, place, slowed) => (slowed
            ? `${c} stood watch over ${place}, and the Resistance lost ground in the night.`
            : `${c} stood watch over ${place}; the night passed quietly.`),
        hurt: (c, place) => `${c} stood watch over ${place} and was ambushed, hurt and out of action for a night.`,
        captured: (c, place) => `${c} stood watch over ${place} and was taken.`,
        cured: (c, place, method) => `${c} stood watch over ${place}, and ${method} was undone in the night. ${c} is no longer yours.`,
        declined: (c, place) => `${c} judged ${place} could not be held and stayed put.`,
    },
    scout: {
        success: (c, district) => `${c} scouted ${district} and came back with something worth following.`,
        hurt: (c, district) => `${c} scouted ${district} and was spotted, hurt and out of action for a night.`,
        captured: (c, district) => `${c} scouted ${district} and was taken.`,
        cured: (c, district, method) => `${c} scouted ${district}, and ${method} was undone there. ${c} is no longer yours.`,
        declined: (c, district) => `${c} judged ${district} too dangerous to scout and held back.`,
    },
    intimidate: {
        success: (c, t) => `${c} leaned on ${t}, who is shaken and more hostile toward you.`,
        turned: (c, t) => `${c} leaned on ${t} hard enough that ${t} wavers and may turn to your side.`,
        hurt: (c, t) => `${c} leaned on ${t} and got the worst of it, hurt and out of action for a night.`,
        captured: (c, t) => `${c} leaned on ${t} and was taken.`,
        cured: (c, t, method) => `${c} leaned on ${t}, and ${method} was undone in the struggle. ${c} is no longer yours.`,
        declined: (c, t) => `${c} judged ${t} could not be frightened and held back.`,
    },
};

function costNote(name) {
    return ` ${name} came away hurt and will sit out the next night.`;
}

/**
 * Resolve one dawn for the player's converts (pure).
 *
 *   resolveDawn(state, { day, judgments, random, methods, season, turn, chatId, context, skipped })
 *     -> { events, flagsPatch, report, entries }
 *
 * `judgments[convertId]` is `{ odds, reason?, stakes? }` from the Adjudicator
 * (missing means "risky"). `random(convertId)` gives that convert's random
 * source (default: seeded by chat id, day and convert id). `methods` are the
 * methods in play (default: `methodsInPlay(state)`). Events are reducer events
 * to apply as one batch; `flagsPatch` is merged into `flags`. `report` is null
 * when no order ran.
 *
 * Each order rolls with the phase 4 bands: a clean success, a success at a
 * cost (the convert is hurt and sits out the next night), or a failure
 * (hurt, captured with a rescue lead, or cured when their method has a cure
 * and a curer is in the story, chosen by the seed). "Impossible" orders are
 * not attempted.
 */
export function resolveDawn(state, {
    day = dayKeyOf(state),
    judgments = {},
    random = null,
    methods = null,
    season = null,
    turn = null,
    chatId = null,
    context = {},
    skipped = 0,
} = {}) {
    const empty = { events: [], flagsPatch: {}, report: null, entries: [] };
    if (!isObject(state)) return empty;
    const now = Number.isInteger(turn) ? turn : (state.meta?.turn ?? 0);
    const list = Array.isArray(methods) ? methods : methodsInPlay(state);
    const rngFor = typeof random === 'function'
        ? random
        : (convertId) => seededRandom(seedFor(chatId ?? state.chatId, day, convertId));
    const active = activeOrders(state, { day });
    if (active.length === 0) return empty;

    const events = [];
    const entries = [];
    let leads = asArray(state.flags?.leads);
    let pendingState = state;
    const orderRest = { ...(isObject(state.flags?.orderRest) ? state.flags.orderRest : {}) };
    // Only tonight's guards matter: the record is rebuilt each dawn.
    const guarded = {};
    const heldPrisoners = { ...(isObject(state.flags?.heldPrisoners) ? state.flags.heldPrisoners : {}) };
    const taken = new Set();
    const slowed = new Set();
    const guardedNow = new Set();
    const mySide = playerRole(state)?.side ?? null;
    const factionIds = sideFactionIds(state, list, season);

    // Roll every order first, so a Guard anywhere in the batch protects others.
    const rolled = active.map(({ convertId, order }) => {
        const rng = rngFor(convertId);
        const judgment = isObject(judgments?.[convertId]) ? judgments[convertId] : {};
        const odds = Object.hasOwn(CHANCE_BY_LABEL, judgment.odds) ? judgment.odds : 'risky';
        if (odds === 'impossible') return { convertId, order, odds, rng, outcome: 'declined' };
        const roll = 1 + Math.floor(rng() * 100);
        return { convertId, order, odds, rng, outcome: outcomeFor(CHANCE_BY_LABEL[odds], roll) };
    });
    for (const item of rolled) {
        if (item.order.kind === 'guard' && (item.outcome === 'success' || item.outcome === 'cost')) {
            guardedNow.add(item.order.targetId);
        }
    }

    function addLead(raw, convertId) {
        const result = appendLead(leads, { source: 'order', locationId: state.characters?.[convertId]?.locationId ?? null, ...raw }, now);
        if (!result.added) return null;
        leads = result.leads;
        events.push({ type: 'ADD_EVENT', summary: `New lead: ${result.lead.title}.`, tags: ['lead', 'order'] });
        return result.lead;
    }

    for (const item of rolled) {
        const { convertId, order, rng } = item;
        const c = nameOf(state, convertId);
        const kind = order.kind;
        const text = TEXT[kind];
        const target = orderTargetName(state, order);
        const entry = { convertId, order: kind, targetId: order.targetId ?? null, outcome: item.outcome, text: '' };
        const success = item.outcome === 'success' || item.outcome === 'cost';
        const hurtAnyway = item.outcome === 'cost';
        let line = '';

        if (item.outcome === 'declined') {
            line = text.declined(c, target);
        } else if (kind === 'hunt' && taken.has(order.targetId)) {
            entry.outcome = 'declined';
            line = text.taken(c, target);
        } else if (success) {
            switch (kind) {
                case 'hunt': {
                    const place = holdPlaceFor(state, list, { season, convertId });
                    taken.add(order.targetId);
                    if (place.locationId) {
                        events.push({ type: 'SET_STATUS', characterId: order.targetId, status: 'captured' });
                        events.push({ type: 'MOVE_CHARACTER', characterId: order.targetId, locationId: place.locationId });
                        heldPrisoners[order.targetId] = { locationId: place.locationId, day, hunterId: convertId };
                        const where = placeName(state, place.locationId);
                        addLead({
                            id: slugify(`order-held-${order.targetId}`),
                            title: `${target} is held at ${where}`,
                            detail: `${c} brought ${target} in.`,
                            destinationId: place.locationId,
                            setup: `${target} is held at ${where}, waiting for you.`,
                            risk: 'low',
                            reward: { kind: 'none', text: '' },
                        }, convertId);
                        line = text.success(c, target, where);
                    } else {
                        line = text.declined(c, target);
                        entry.outcome = 'declined';
                    }
                    break;
                }
                case 'guard': {
                    const resistance = resistanceThreats(state, season).filter((threat) => threat.status === 'active');
                    const best = resistance.find((threat) => threat.locationId === order.targetId)
                        ?? resistance.slice().sort((a, b) => (b.progress ?? 0) - (a.progress ?? 0))[0]
                        ?? null;
                    let slowedHere = false;
                    if (best && !slowed.has(best.id) && (best.progress ?? 0) > 0) {
                        events.push({ type: 'ADVANCE_THREAT', threatId: best.id, amount: -GUARD_SLOW });
                        slowed.add(best.id);
                        slowedHere = true;
                    }
                    guarded[order.targetId] = day;
                    line = text.success(c, target, slowedHere);
                    break;
                }
                case 'scout': {
                    const district = districtsOf(state).find((entryDistrict) => entryDistrict.id === order.targetId);
                    const places = (district?.locationIds ?? []).filter((id) => id !== state.scene?.locationId);
                    const pool = places.length > 0 ? places : (district?.locationIds ?? []);
                    const destinationId = pool.length > 0 ? pool[Math.floor(rng() * pool.length)] : null;
                    const candidates = undiscoveredTargets(state, convertId);
                    const near = candidates.filter((entryTarget) => district?.locationIds.includes(entryTarget.character.locationId));
                    const choices = near.length > 0 ? near : candidates;
                    const picked = choices.length > 0 ? choices[Math.floor(rng() * choices.length)] : null;
                    if (picked) {
                        const weakness = picked.weaknesses[Math.floor(rng() * picked.weaknesses.length)];
                        const who = nameOf(state, picked.character.charId);
                        addLead({
                            id: slugify(`order-scout-${order.targetId}-${picked.character.charId}`),
                            title: `Word on ${who} in ${target}`,
                            detail: `${c} picked up a thread about ${who}.`,
                            destinationId,
                            setup: `${c} found a thread in ${target}: ${who} can be learned about there.`,
                            risk: 'real',
                            reward: {
                                kind: 'intel',
                                text: `Something about ${who}`,
                                characterId: picked.character.charId,
                                weaknessId: weakness.id,
                            },
                        }, convertId);
                    } else {
                        addLead({
                            id: slugify(`order-scout-${order.targetId}-${now}`),
                            title: `A thread in ${target}`,
                            detail: `${c} came back from ${target} with something to follow.`,
                            destinationId,
                            setup: `${c} found something in ${target} that is worth a look.`,
                            risk: 'real',
                            reward: { kind: 'lead', text: `Where it leads in ${target}` },
                        }, convertId);
                    }
                    line = text.success(c, target);
                    break;
                }
                case 'intimidate': {
                    events.push({ ...playerRelationshipEvent(state, order.targetId, INTIMIDATE_TENSION), notes: 'Leaned on by your people.' });
                    let turned = false;
                    const factionId = factionIds[0] ?? null;
                    const targetRecord = state.characters?.[order.targetId];
                    if (item.outcome === 'success' && factionId && targetRecord && targetRecord.allegiance !== factionId) {
                        const op = {
                            kind: 'faction',
                            confidence: 1,
                            evidence: `${c} leaned on ${target}.`,
                            factionId,
                            influenceDelta: 0,
                            allegiance: factionId,
                            characterId: order.targetId,
                            ...(mySide ? { side: mySide } : {}),
                        };
                        const waiting = asArray(pendingState.flags?.pendingOps)
                            .some((pending) => pending?.op?.kind === 'faction' && pending.op.characterId === order.targetId);
                        if (!waiting) {
                            pendingState = addPendingOps(pendingState, [op]);
                            turned = true;
                        }
                    }
                    line = turned ? text.turned(c, target) : text.success(c, target);
                    break;
                }
                default:
                    break;
            }
            if (hurtAnyway) {
                orderRest[convertId] = dayPlus(day, HURT_REST_DAWNS);
                line += costNote(c);
            }
        } else {
            // A failure: hurt, captured or cured, by seed.
            const convert = state.characters?.[convertId];
            const method = methodById(list, normalizeConversion(convert?.conversion)?.methodId);
            const safeFromCapture = guardedNow.has(convert?.locationId)
                || (kind === 'guard' && guardedNow.has(order.targetId));
            const options = ['hurt'];
            if (!safeFromCapture) options.push('captured');
            if (method?.cure && curerInPlay(state, method)) options.push('cured');
            const pick = options[Math.floor(rng() * options.length)];
            entry.outcome = pick;
            if (pick === 'hurt') {
                orderRest[convertId] = dayPlus(day, HURT_REST_DAWNS);
                line = text.hurt(c, target);
            } else if (pick === 'captured') {
                const placeId = kind === 'hunt' || kind === 'intimidate'
                    ? (state.characters?.[order.targetId]?.locationId ?? convert?.locationId)
                    : (kind === 'guard' ? order.targetId : (convert?.locationId ?? null));
                const where = isObject(state.locations?.[placeId]) ? placeId : (convert?.locationId ?? null);
                events.push({ type: 'SET_STATUS', characterId: convertId, status: 'captured' });
                if (where && convert?.locationId !== where) events.push({ type: 'MOVE_CHARACTER', characterId: convertId, locationId: where });
                const whereName = where ? placeName(state, where) : 'enemy hands';
                addLead({
                    id: slugify(`order-rescue-${convertId}`),
                    title: `Rescue ${c}`,
                    detail: `${c} was taken while carrying out your orders.`,
                    destinationId: where,
                    setup: `${c} was taken and is held at ${whereName}.`,
                    risk: 'real',
                    reward: { kind: 'ally', text: `${c} back at your side`, characterId: convertId },
                }, convertId);
                line = text.captured(c, target);
            } else {
                const result = cureEvents(state, { characterId: convertId, method }, context);
                events.push(...result.events);
                line = text.cured(c, target, method.name);
            }
        }

        entry.text = line;
        entries.push(entry);
    }

    const base = { ...(pendingState.flags ?? {}) };
    const flagsPatch = {
        leads,
        orderRest,
        guarded,
        heldPrisoners,
        ...(asArray(base.pendingOps).length !== asArray(state.flags?.pendingOps).length ? { pendingOps: base.pendingOps } : {}),
    };
    const skippedNote = skipped > 0 ? ` ${skippedLine(skipped)}` : '';
    const summary = clip(`${entries.map((entry) => entry.text).join(' ')}${skippedNote}`, SUMMARY_MAX);
    const report = {
        day,
        turn: now,
        entries,
        summary,
        told: false,
        ...(skipped > 0 ? { skippedDawns: skipped } : {}),
    };
    flagsPatch.dawnReports = [...asArray(state.flags?.dawnReports), report].slice(-DAWN_REPORT_KEEP);
    events.push({
        type: 'ADD_EVENT',
        summary,
        headline: 'At dawn',
        actors: [],
        tags: ['dawn', 'order'],
    });
    return { events, flagsPatch, report, entries };
}

/* ------------------------------------------------------------------ */
/* Captives: the conversion offer                                       */
/* ------------------------------------------------------------------ */

/**
 * Queue the conversion offer for a captive held by the player's side once the
 * player is in the same place. Offered once per captive (a set-aside offer is
 * not repeated). Returns `{ state, queued: [characterId], flagsPatch }`; the
 * state is unchanged when there is nothing to offer.
 */
export function queueHeldOffers(state, { methods = null } = {}) {
    const held = isObject(state?.flags?.heldPrisoners) ? state.flags.heldPrisoners : {};
    const ids = Object.keys(held);
    if (ids.length === 0) return { state, queued: [], flagsPatch: {} };
    const me = playerOwnerId(state);
    const list = (Array.isArray(methods) ? methods : methodsInPlay(state))
        .filter((method) => methodAgents(method).includes(me))
        .sort((a, b) => Number(b.ownerId === me) - Number(a.ownerId === me));
    let working = state;
    const next = {};
    const queued = [];
    for (const id of ids.sort(compareIds)) {
        const record = held[id];
        const character = state.characters?.[id];
        if (!isObject(character) || character.status !== 'captured') continue;
        let kept = isObject(record) ? { ...record } : {};
        if (!kept.offered && character.locationId && character.locationId === state.scene?.locationId) {
            for (const method of list) {
                const result = queueConversionOffer(working, {
                    characterId: id,
                    methodId: method.id,
                    evidence: `${nameOf(state, id)} is held by your people.`,
                });
                if (result.ok) {
                    working = result.state;
                    kept = { ...kept, offered: true };
                    queued.push(id);
                    break;
                }
            }
        }
        next[id] = kept;
    }
    const changed = queued.length > 0 || Object.keys(next).length !== ids.length;
    if (!changed) return { state, queued, flagsPatch: {} };
    working = { ...working, flags: { ...(working.flags ?? {}), heldPrisoners: next } };
    return { state: working, queued, flagsPatch: { heldPrisoners: next, ...(queued.length > 0 ? { pendingOps: working.flags.pendingOps } : {}) } };
}

/* ------------------------------------------------------------------ */
/* Resistance stages (V6)                                               */
/* ------------------------------------------------------------------ */

function threatStageIndex(threat) {
    const count = asArray(threat?.stages).length;
    if (count === 0) return 0;
    if (Number.isInteger(threat.stage)) return Math.max(0, Math.min(count - 1, threat.stage));
    return Math.max(0, Math.min(count - 1, Math.floor((Number(threat.progress) || 0) / (100 / count))));
}

/**
 * A lead once per new Resistance stage, aimed at one of the season's watch
 * districts. The first time a threat is seen only its stage is recorded; a
 * lead follows each later rise. Returns `{ events, flagsPatch }` (empty when
 * nothing changed or the season has no domain).
 */
export function resistanceStageLeads(state, season, { turn = null } = {}) {
    const none = { events: [], flagsPatch: {} };
    if (!isObject(state) || !isObject(season?.domain) || season.playerRole !== 'villain') return none;
    const now = Number.isInteger(turn) ? turn : (state.meta?.turn ?? 0);
    const seen = isObject(state.flags?.resistanceStages) ? { ...state.flags.resistanceStages } : {};
    const events = [];
    let leads = asArray(state.flags?.leads);
    let changed = false;
    const watch = asArray(season.domain.watchDistricts).filter((id) => typeof id === 'string');
    const districts = districtsOf(state);
    for (const threat of resistanceThreats(state, season).sort((a, b) => compareIds(String(a.id), String(b.id)))) {
        const stage = threatStageIndex(threat);
        const recorded = Number.isInteger(seen[threat.id]) ? seen[threat.id] : null;
        if (recorded === null) {
            seen[threat.id] = stage;
            changed = true;
            continue;
        }
        if (stage <= recorded) continue;
        seen[threat.id] = stage;
        changed = true;
        const candidates = districts.filter((district) => watch.includes(district.id));
        const own = districts.find((district) => district.locationIds.includes(threat.locationId));
        const district = (own && watch.includes(own.id) ? own : null)
            ?? (candidates.length > 0 ? candidates[(stage + String(threat.id).length) % candidates.length] : null)
            ?? own
            ?? null;
        const places = district ? district.locationIds : [];
        const destinationId = places.length > 0
            ? places[(stage * 7 + String(threat.id).length) % places.length]
            : (isObject(state.locations?.[threat.locationId]) ? threat.locationId : null);
        const where = district?.name ?? (destinationId ? placeName(state, destinationId) : 'the city');
        const label = clip(asArray(threat.stages)[stage], 120);
        const last = stage >= asArray(threat.stages).length - 1;
        const result = appendLead(leads, {
            id: slugify(`resistance-${threat.id}-stage-${stage}`),
            title: `The Resistance is moving on ${where}`,
            detail: `${clip(threat.name, 60)}: ${label || 'it is growing'}.`,
            destinationId,
            setup: `${clip(threat.name, 60)} is growing bolder${label ? `: ${label}` : ''}. Something is happening in ${where}.`,
            risk: last ? 'grave' : 'real',
            reward: { kind: 'none', text: '' },
            source: 'resistance',
        }, now);
        if (result.added) {
            leads = result.leads;
            events.push({ type: 'ADD_EVENT', summary: `New lead: ${result.lead.title}.`, tags: ['lead', 'resistance'] });
        }
    }
    if (!changed) return none;
    return { events, flagsPatch: { resistanceStages: seen, ...(events.length > 0 ? { leads } : {}) } };
}
