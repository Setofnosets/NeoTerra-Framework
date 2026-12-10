/**
 * Deterministic downtime and civilian-life actions.
 *
 * Rest, Train, Patrol, Investigate, Socialize, and Work advance the clock by
 * one slot, apply a small bounded change to the player sheet, and append one
 * Journal event. Phase 5 ties them to the story: Investigate works a lead,
 * Socialize warms a relationship, Patrol cools a place (Prowl turns up a
 * possible convert in villain seasons), Work moves a civilian side beat (Keep
 * up appearances for villains). Each returns a hidden `directive` in words. No model call is ever made, so downtime works with every
 * agent disabled. The event table can be authored in data/agendas.json; the
 * built-in fallback keeps the flow usable without a fetch.
 */

import { buildClockTick } from '../core/world-clock.js';
import { applyContentGate } from '../core/content-gate.js';
import { applyEventBatch } from './initiative.js';
import { addTrainingSession, readTraining } from './training.js';
import { INVESTIGATE_SESSIONS, appendLead, normalizeLead } from '../core/phase5-contract.js';
import { locationNameOf, resolveLeadReward, rewardWords } from './leads.js';
import { getBeatStatus, isBeatEligible, isTerminalBeatStatus } from '../data/beats.js';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clamp(value, min, max) {
    if (!Number.isFinite(value)) {
        return min;
    }
    return Math.min(Math.max(value, min), max);
}

function logWarning(log, message, error) {
    try {
        if (typeof log === 'function') {
            log(message, error);
        } else if (log && typeof log.warn === 'function') {
            log.warn(message, error);
        }
    } catch {
        // Logging must never block downtime.
    }
}

/**
 * The six deterministic downtime actions. `cost` and `recovery` are bounded
 * fractions of the player's maxima, never absolute points.
 */
export const DOWNTIME_ACTIONS = Object.freeze([
    {
        id: 'rest',
        label: 'Rest',
        icon: 'fa-bed',
        description: 'Recover stamina and willpower at a safe place.',
        stamina: 0.2,
        willpower: 0.15,
        tags: ['rest', 'recovery'],
    },
    {
        id: 'train',
        label: 'Train',
        icon: 'fa-dumbbell',
        description: 'Push the body and sharpen the will.',
        stamina: -0.08,
        willpower: 0.05,
        tags: ['train', 'practice'],
    },
    {
        id: 'patrol',
        label: 'Patrol',
        icon: 'fa-shield-halved',
        description: 'Walk the district and show the flag.',
        stamina: -0.06,
        willpower: -0.03,
        tags: ['patrol', 'watch'],
    },
    {
        id: 'investigate',
        label: 'Investigate',
        icon: 'fa-magnifying-glass',
        description: 'Follow a lead and read the city for clues.',
        stamina: -0.02,
        willpower: -0.05,
        tags: ['investigate', 'lead'],
    },
    {
        id: 'socialize',
        label: 'Socialize',
        icon: 'fa-mug-hot',
        description: 'Spend time with the people around you.',
        stamina: 0.02,
        willpower: 0.06,
        tags: ['socialize', 'civilian'],
    },
    {
        id: 'work',
        label: 'Work',
        icon: 'fa-briefcase',
        description: 'Take a shift and keep a roof overhead.',
        stamina: -0.08,
        willpower: 0.04,
        tags: ['work', 'civilian'],
    },
]);

export const DOWNTIME_ACTION_IDS = Object.freeze(DOWNTIME_ACTIONS.map((action) => action.id));

const ACTION_BY_ID = new Map(DOWNTIME_ACTIONS.map((action) => [action.id, action]));

/** Villain seasons rename Patrol and Work (the ids stay the same). */
const VILLAIN_VARIANTS = Object.freeze({
    patrol: Object.freeze({
        label: 'Prowl',
        icon: 'fa-user-secret',
        description: 'Slip through the dark and look for someone who could be yours.',
    }),
    work: Object.freeze({
        label: 'Keep up appearances',
        icon: 'fa-masks-theater',
        description: 'Keep the cover story believable.',
    }),
});

/** Work sessions on one side beat before it counts as done. */
export const SIDE_BEAT_SESSIONS = 2;
/** Relationship change one Socialize gives (affinity and affection up, tension down). */
export const SOCIALIZE_DELTA = 5;
/** The heat ladder Patrol walks down, hottest first. */
export const HEAT_LADDER = Object.freeze(['hostile', 'contested', 'patrolled', 'peaceful']);

/** Is the player on the villain side of this season? */
export function isVillainSeason(state) {
    return state?.playerRole === 'villain';
}

/** One action as the season names it: `{ id, label, icon, description, ... }`. */
export function downtimeActionFor(actionId, state = null) {
    const action = ACTION_BY_ID.get(actionId);
    if (!action) {
        return null;
    }
    const variant = isVillainSeason(state) ? VILLAIN_VARIANTS[action.id] : null;
    return variant ? { ...action, ...variant } : { ...action };
}

/** All six actions with this season's labels (HUD, palette, help). */
export function downtimeActionsFor(state = null) {
    return DOWNTIME_ACTIONS.map((action) => downtimeActionFor(action.id, state));
}

/** An action id from typed words: "prowl" and "keep up appearances" included. */
export function resolveDowntimeAlias(text) {
    const word = String(text ?? '').trim().toLowerCase();
    if (ACTION_BY_ID.has(word)) {
        return word;
    }
    if (word === 'prowl') {
        return 'patrol';
    }
    if (word === 'appearances' || word === 'keep up appearances' || word === 'keep-up-appearances') {
        return 'work';
    }
    return null;
}

function playerCharacterId(state) {
    return state?.player?.identity === 'canon' && typeof state.player.characterId === 'string'
        ? state.player.characterId
        : null;
}

function nameOf(state, characterId) {
    return String(state?.characters?.[characterId]?.displayName ?? characterId ?? 'someone');
}

/** Open leads the player can work, as `{ id, title, sessions }`. */
export function investigateOptions(state) {
    return asArray(state?.flags?.leads)
        .map(normalizeLead)
        .filter((lead) => lead && lead.status === 'open')
        .map((lead) => ({
            id: lead.id,
            title: lead.title,
            place: lead.destinationId && state?.locations?.[lead.destinationId]
                ? locationNameOf(state, lead.destinationId)
                : '',
            progress: lead.sessions > 0 ? 'Already worked once' : 'Not started',
        }));
}

/** Characters present with the player: `{ id, name }`. */
export function socializeOptions(state) {
    const playerId = playerCharacterId(state);
    return asArray(state?.scene?.present)
        .filter((id) => typeof id === 'string' && id !== playerId && state?.characters?.[id]
            && state.characters[id].alive !== false)
        .map((id) => ({ id, name: nameOf(state, id) }));
}

/**
 * What an action needs from the player before it can run:
 * `{ pick: 'lead'|'character'|null, options, unavailable }`.
 */
export function downtimeNeeds(state, actionId) {
    if (actionId === 'investigate') {
        const options = investigateOptions(state);
        return { pick: options.length > 0 ? 'lead' : null, options, unavailable: null };
    }
    if (actionId === 'socialize') {
        const options = socializeOptions(state);
        return {
            pick: options.length > 0 ? 'character' : null,
            options,
            unavailable: options.length > 0 ? null : 'Nobody is here to spend time with.',
        };
    }
    return { pick: null, options: [], unavailable: null };
}

function dangerWord(character) {
    const powers = asArray(character?.powers);
    const hard = powers.filter((power) => ['attack', 'control', 'transformation'].includes(power?.type)).length;
    if (hard >= 2 || powers.length >= 4) {
        return 'grave';
    }
    return powers.length >= 2 || hard >= 1 ? 'real' : 'low';
}

function hashOf(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
}

/**
 * Who Prowl could turn up: living, not the player, not on the player's side,
 * not already converted, with a place the map knows. Sorted by id.
 */
export function prowlCandidates(state) {
    const playerId = playerCharacterId(state);
    const mySide = (playerId && state?.characters?.[playerId]?.side) || 'villain';
    const taken = new Set(asArray(state?.flags?.leads)
        .map(normalizeLead)
        .filter((lead) => lead && lead.status === 'open')
        .map((lead) => lead.id));
    return Object.entries(isObject(state?.characters) ? state.characters : {})
        .filter(([id, character]) => id !== playerId
            && isObject(character)
            && character.alive !== false
            && character.status !== 'dead'
            && character.controlledBy !== 'player'
            && character.side !== mySide
            && !character.conversion
            && typeof character.locationId === 'string'
            && state?.locations?.[character.locationId]
            && !taken.has(`prowl-${id}`))
        .map(([id]) => id)
        .sort();
}

const clip = (text, max = 240) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const DEFAULT_EVENTS = Object.freeze([
    'A quiet shift passes in {location}; the city keeps its small routines.',
    'Someone in {location} shares a rumor and asks for nothing in return.',
    'The district settles into its evening rhythm around {location}.',
]);

/** Pick the authored downtime event table, falling back to the built-ins. */
export function resolveDowntimeEvents(document, seasonId = null) {
    const downtime = isObject(document?.downtime) ? document.downtime : null;
    if (!downtime) {
        return [...DEFAULT_EVENTS];
    }
    const season = typeof seasonId === 'string' && isObject(downtime.seasons?.[seasonId])
        ? downtime.seasons[seasonId]
        : {};
    const list = Array.isArray(season.events) && season.events.length > 0
        ? season.events
        : (Array.isArray(downtime.events) && downtime.events.length > 0
            ? downtime.events
            : DEFAULT_EVENTS);
    return list.filter((entry) => typeof entry === 'string' && entry.trim().length > 0);
}

/** Deterministic index for the civilian-life table. */
function pickEvent(events, seed) {
    const list = asArray(events).filter((entry) => typeof entry === 'string' && entry.trim().length > 0);
    if (list.length === 0) {
        return DEFAULT_EVENTS[0];
    }
    let hash = 0x811c9dc5;
    const text = String(seed ?? '');
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return list[hash % list.length];
}

function statDelta(current, max, fraction) {
    const maximum = Number.isFinite(max) && max > 0 ? max : 10;
    const amount = Math.round(maximum * Math.abs(fraction));
    if (amount <= 0) {
        return null;
    }
    return Math.round(clamp(current + (fraction >= 0 ? amount : -amount), 0, maximum));
}

/** Find the optional civilian-life beat Work should move forward, or null. */
function pickSideBeat(state, season) {
    const turn = state?.meta?.turn ?? 0;
    // Work happens wherever the player is: the place condition is not applied.
    const loose = { ...state, scene: { ...(state?.scene ?? {}), locationId: null } };
    return asArray(season?.canonBeats)
        .filter((beat) => isObject(beat) && beat.flexibility === 'optional' && /\.side\./.test(String(beat.id)))
        .filter((beat) => !isTerminalBeatStatus(getBeatStatus(state, beat.id)))
        .filter((beat) => isBeatEligible(beat, {
            turn,
            date: state?.meta?.inGameDate,
            state: loose,
            statuses: state?.beats ?? {},
        }))
        .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))[0] ?? null;
}

const withFlagsPatch = (state, flags) => ({ ...state, flags: { ...(isObject(state.flags) ? state.flags : {}), ...flags } });

/**
 * The story side of one action: extra reducer events, flag changes, tags, a
 * Journal line, the action line detail and the hidden directive. Words only:
 * the narrator never sees a number.
 */
function storyEffects({ action, state, season, options, locationId, locationName, turn }) {
    const out = { events: [], flags: {}, tags: [], summary: null, detail: '', directive: '', error: null, lead: null };
    const villain = isVillainSeason(state);
    const here = locationName ? ` at ${locationName}` : '';
    switch (action.id) {
        case 'rest':
            out.directive = `The player takes time to rest${here}: sleep, food, quiet. Show them recovering; nothing urgent breaks in.`;
            break;
        case 'train': {
            const goal = readTraining(state);
            out.directive = goal?.status === 'active'
                ? `The player spends time training${here}, working toward: ${goal.goal}. Show effort and a little progress; it is not mastered yet.`
                : `The player spends time training${here}: drills, sparring, pushing the body and the will.`;
            if (goal?.status === 'active') {
                out.detail = goal.goal;
            }
            break;
        }
        case 'investigate': {
            const leads = asArray(state?.flags?.leads).map(normalizeLead).filter((lead) => lead?.status === 'open');
            if (leads.length === 0) {
                out.directive = `The player spends time asking around${here} and reading the city for clues. Give them something small and true to notice.`;
                break;
            }
            if (!options.leadId) {
                out.error = 'needs-lead';
                break;
            }
            const lead = leads.find((entry) => entry.id === options.leadId);
            if (!lead) {
                out.error = 'unknown-lead';
                break;
            }
            const sessions = Math.min(lead.sessions + 1, INVESTIGATE_SESSIONS);
            const done = sessions >= INVESTIGATE_SESSIONS;
            const working = asArray(state.flags.leads).map((entry) => ({ ...entry }));
            const mine = working.find((entry) => entry.id === lead.id);
            mine.sessions = sessions;
            out.detail = lead.title;
            out.lead = { id: lead.id, title: lead.title, resolved: done };
            out.flags.leads = working;
            const setup = lead.setup || lead.detail;
            out.tags.push('lead');
            if (!done) {
                out.summary = `worked the lead "${lead.title}" and learned a little more.`;
                out.directive = `The player works the lead "${lead.title}"${setup ? ` (${setup})` : ''}: asking questions, following small clues. They learn something real, but the matter is not settled. Hint that more remains.`;
                break;
            }
            mine.status = 'resolved';
            mine.resolvedTurn = turn;
            mine.resolution = clip(`Pieced together over long days of work: ${lead.title}.`);
            const paid = resolveLeadReward(state, mine, { reward: lead.reward }, { leads: working, turn });
            out.events.push({ type: 'ADD_EVENT', summary: `Lead resolved: ${lead.title}.`, tags: ['lead'] }, ...paid.events);
            Object.assign(out.flags, paid.flags);
            const stake = rewardWords(lead.reward);
            out.summary = `finished working the lead "${lead.title}".`;
            out.directive = `The player works the lead "${lead.title}"${setup ? ` (${setup})` : ''} to its end: a second long session pays off and the matter is settled.`
                + `${paid.applied && stake ? ` What they gain: ${stake}.` : ''} Let the answer come out in the scene.`;
            break;
        }
        case 'socialize': {
            const present = socializeOptions(state);
            if (present.length === 0) {
                out.error = 'nobody-present';
                break;
            }
            if (!options.characterId) {
                out.error = 'needs-target';
                break;
            }
            const target = present.find((entry) => entry.id === options.characterId);
            if (!target) {
                out.error = 'unknown-target';
                break;
            }
            const playerId = playerCharacterId(state);
            const delta = { affinityDelta: SOCIALIZE_DELTA, tensionDelta: -SOCIALIZE_DELTA, affectionDelta: SOCIALIZE_DELTA };
            out.events.push(playerId
                ? { type: 'RELATIONSHIP_DELTA', a: playerId, b: target.id, ...delta }
                : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: target.id, ...delta });
            out.detail = target.name;
            out.summary = `spent time with ${target.name}.`;
            out.directive = `The player spends unhurried time with ${target.name}${here}: talk, a shared meal, small kindnesses. Warm the bond a little; show it in gesture and dialogue, and do not rush it into more than the moment holds.`;
            break;
        }
        case 'patrol': {
            if (villain) {
                const pool = prowlCandidates(state);
                if (pool.length === 0) {
                    out.summary = 'prowled the dark streets and found no one worth the trouble.';
                    out.directive = `The player prowls${here} looking for someone who could become theirs, and finds no one worth the risk tonight. Keep it short and atmospheric.`;
                    out.detail = 'nobody found';
                    break;
                }
                const chosenId = pool[hashOf(`${state.seasonId ?? ''}:${turn}:prowl`) % pool.length];
                const who = state.characters[chosenId];
                const place = locationNameOf(state, who.locationId);
                const risk = dangerWord(who);
                const name = nameOf(state, chosenId);
                const setup = `${name} is often alone near ${place} after dark.`;
                const added = appendLead(state?.flags?.leads, {
                    id: `prowl-${chosenId}`,
                    title: `A possible convert: ${name}`,
                    detail: '',
                    locationId,
                    destinationId: who.locationId,
                    setup,
                    risk,
                    reward: { kind: 'none', text: '' },
                    source: 'prowl',
                }, turn);
                if (added.added) {
                    out.flags.leads = added.leads;
                    out.events.push({ type: 'ADD_EVENT', summary: `New lead: ${added.lead.title}.`, tags: ['lead', 'prowl'] });
                }
                out.detail = name;
                out.summary = `prowled and picked out ${name}.`;
                out.tags.push('prowl');
                const look = risk === 'grave' ? 'They look dangerous.' : (risk === 'low' ? 'They look easy to approach.' : 'They look like they could fight back.');
                out.directive = `The player prowls${here}, watching for a possible convert, and learns of ${name}. ${setup} ${look} Show only the watching and the sighting; the approach is left for later.`;
                break;
            }
            const location = state?.locations?.[locationId];
            const at = HEAT_LADDER.indexOf(location?.status);
            if (location && at >= 0 && at < HEAT_LADDER.length - 1) {
                out.events.push({ type: 'SET_LOCATION_STATUS', locationId, status: HEAT_LADDER[at + 1] });
                out.summary = 'walked the streets and the tension eased.';
                out.tags.push('patrol');
                out.detail = locationName ?? '';
                out.directive = `The player patrols${here}, a visible, steady presence. The place grows calmer for it: people breathe easier and the trouble backs off. Show the change in the street.`;
            } else {
                out.summary = 'walked the streets; all was quiet.';
                out.directive = `The player patrols${here}. Nothing is wrong here; it is already calm. Keep it quiet and observant.`;
            }
            break;
        }
        case 'work': {
            const beat = pickSideBeat(state, season);
            const cover = villain ? 'keeps up appearances, playing the ordinary role the world expects' : 'takes an ordinary shift of civilian life';
            if (!beat) {
                out.directive = `The player ${cover}${here}. Small human details; nothing that changes the plot.`;
                out.detail = villain ? 'cover held' : '';
                break;
            }
            const progress = isObject(state?.flags?.sideBeatProgress) ? state.flags.sideBeatProgress : {};
            const count = Math.min(Number(progress[beat.id] ?? 0) + 1, SIDE_BEAT_SESSIONS);
            const done = count >= SIDE_BEAT_SESSIONS;
            out.flags.sideBeatProgress = { ...progress, [beat.id]: count };
            out.detail = beat.title;
            out.summary = done
                ? `finished what "${beat.title}" asked of them.`
                : `made headway on "${beat.title}".`;
            if (done) {
                for (const predicate of asArray(beat.completion?.predicates)) {
                    if (predicate?.kind === 'event-tag' && typeof predicate.tag === 'string') {
                        out.tags.push(predicate.tag);
                    }
                }
            }
            out.directive = `The player ${cover}${here}, and it ties to a small thread of everyday life: "${beat.title}". ${beat.description ?? ''} `
                + (done ? 'This session brings it to a close; let it land.' : 'They make real headway but it is not finished.');
            break;
        }
        default:
            break;
    }
    return out;
}

/**
 * Build one downtime turn without mutating anything. Returns the reducer
 * events, the Journal summary, flag changes, the action line `label` and the
 * hidden `directive` (words only). The player's pick comes as `leadId`
 * (Investigate) or `characterId` (Socialize).
 */
export function buildDowntimePlan({
    actionId,
    state,
    season = null,
    settings = {},
    events = DEFAULT_EVENTS,
    leadId = null,
    characterId = null,
} = {}) {
    const action = downtimeActionFor(actionId, state);
    if (!action) {
        return { ok: false, reason: 'unknown-action', actionId };
    }
    if (!isObject(state) || !isObject(state.player)) {
        return { ok: false, reason: 'no-state', action };
    }
    const player = state.player;
    const turn = state.meta?.turn ?? 0;
    const locationId = state.scene?.locationId ?? null;
    const locationName = state.locations?.[locationId]?.name ?? locationId ?? 'the district';
    const level = settings?.contentGate ?? 'full';
    const limits = isObject(settings?.contentLimits) ? settings.contentLimits : {};

    const story = storyEffects({
        action, state, season, options: { leadId, characterId }, locationId, locationName, turn,
    });
    if (story.error) {
        return { ok: false, reason: story.error, action };
    }

    const reducerEvents = [];
    const clock = buildClockTick({ state, settings, turns: 1 });
    if (clock) {
        reducerEvents.push(clock);
    }

    for (const [field, fraction] of [['stamina', action.stamina], ['willpower', action.willpower]]) {
        const bucket = player[field];
        if (!isObject(bucket)) {
            continue;
        }
        const next = statDelta(Number(bucket.current ?? 0), Number(bucket.max ?? 0), fraction);
        if (Number.isFinite(next) && next !== Number(bucket.current ?? 0)) {
            reducerEvents.push({
                type: 'SET_PLAYER_STAT',
                path: `${field}.current`,
                value: next,
            });
        }
    }

    const eventText = pickEvent(events, `${state.seasonId ?? ''}:${turn}:${action.id}`)
        .replaceAll('{location}', String(locationName));
    const gatedEvent = applyContentGate(eventText, level, limits, {});
    const safeEvent = gatedEvent.trim().length > 0
        ? gatedEvent
        : `A quiet ${action.label.toLowerCase()} passes without incident.`;
    const summary = applyContentGate(
        `${action.label} in ${locationName}: ${story.summary ? clip(story.summary, 200) : safeEvent}`,
        level,
        limits,
        {},
    );
    const baseSummary = summary.trim().length > 0
        ? summary
        : `${action.label} in ${locationName}.`;
    // A Train session toward a goal says so in the Journal line.
    const goal = action.id === 'train' ? readTraining(state) : null;
    const training = goal?.status === 'active' ? goal : null;
    const resolvedSummary = training
        ? `${baseSummary} Training toward: ${training.goal}`
        : baseSummary;
    reducerEvents.push({
        type: 'ADD_EVENT',
        summary: resolvedSummary,
        headline: action.label,
        actors: player.identity === 'canon' && typeof player.characterId === 'string'
            ? [player.characterId]
            : [],
        locationId,
        tags: ['downtime', action.id, ...action.tags, ...story.tags],
        turn,
    });
    reducerEvents.push(...story.events);

    return {
        ok: true,
        action,
        turn,
        events: reducerEvents,
        flags: story.flags,
        lead: story.lead,
        training,
        summary: resolvedSummary,
        label: `Downtime: ${action.label}${story.detail ? ` — ${clip(story.detail, 80)}` : ''}`,
        directive: story.directive,
        prompt: applyContentGate(
            `${action.label}: ${safeEvent}`,
            level,
            limits,
            {},
        ) || `${action.label} in ${locationName}.`,
    };
}

/**
 * Apply a downtime action atomically. `loadEvents` may return an authored
 * table from data/agendas.json; a failure falls back to the built-in table.
 */
export function createDowntimeFlow({
    store,
    season = null,
    getSeason = null,
    getSettings = null,
    loadEvents = null,
    now = Date.now,
    log = null,
} = {}) {
    if (!store || typeof store.get !== 'function') {
        throw new TypeError('createDowntimeFlow requires a WorldState store');
    }
    let cachedEvents = null;

    function currentSeason() {
        if (season) {
            return season;
        }
        return typeof getSeason === 'function' ? getSeason() : null;
    }

    function currentSettings() {
        return (typeof getSettings === 'function' ? getSettings() : null) ?? {};
    }

    async function resolveEvents() {
        if (cachedEvents) {
            return cachedEvents;
        }
        if (typeof loadEvents === 'function') {
            try {
                const loaded = await loadEvents();
                if (Array.isArray(loaded) && loaded.length > 0) {
                    cachedEvents = loaded;
                    return cachedEvents;
                }
            } catch (error) {
                logWarning(log, 'Could not load the downtime event table; using built-ins', error);
            }
        }
        cachedEvents = [...DEFAULT_EVENTS];
        return cachedEvents;
    }

    /** `options`: `{ leadId }` (Investigate) or `{ characterId }` (Socialize). */
    async function perform(actionId, options = {}) {
        const state = store.get();
        if (!isObject(state)) {
            return { ok: false, reason: 'no-world' };
        }
        const events = await resolveEvents();
        const plan = buildDowntimePlan({
            actionId,
            state,
            season: currentSeason(),
            settings: currentSettings(),
            events,
            leadId: options?.leadId ?? null,
            characterId: options?.characterId ?? null,
        });
        if (!plan.ok) {
            return plan;
        }
        // A Train session counts toward the active goal in the same atomic write.
        let advanced = null;
        const hasFlags = Object.keys(plan.flags ?? {}).length > 0;
        const applied = applyEventBatch(store, plan.events, {
            context: {},
            log,
            patch: plan.training || hasFlags
                ? (next) => {
                    let result = hasFlags ? withFlagsPatch(next, plan.flags) : next;
                    if (plan.training) {
                        const trained = addTrainingSession(result);
                        advanced = trained.ok ? trained : null;
                        result = trained.state;
                    }
                    return result;
                }
                : null,
        });
        return {
            ...plan,
            ok: applied.ok,
            ran: applied.ok,
            state: applied.state,
            error: applied.error,
            training: applied.ok && advanced ? advanced.training : null,
            trainingComplete: applied.ok && advanced ? advanced.complete : false,
        };
    }

    return {
        actions: DOWNTIME_ACTIONS,
        perform,
        needs: (actionId) => downtimeNeeds(store.get(), actionId),
        buildView: (actionId, options = {}) => buildDowntimePlan({
            actionId,
            state: store.get(),
            season: currentSeason(),
            settings: currentSettings(),
            events: cachedEvents ?? DEFAULT_EVENTS,
            leadId: options?.leadId ?? null,
            characterId: options?.characterId ?? null,
        }),
        now,
    };
}
