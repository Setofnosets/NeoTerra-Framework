/**
 * Phase 5 contract: the shapes corruption methods, conversions, relationship
 * stages, leads, villain orders and the content tone agree on. Every phase 5
 * module imports its vocabulary and normalizers from here, so parallel work
 * cannot drift apart. See docs/phase-5-plan.md for the decisions.
 *
 * Same rules as phase 4: no stats, and the narrator sees only words. Numbers
 * (affinity, tension, affection, corruption progress) stay in state and the
 * UI; prompts get the stage words.
 *
 * Pure and browser-safe: no IO, no DOM, no state writes.
 */

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function id(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    return text.length > 0 && text.length <= 120 ? text : null;
}

/** A lowercase slug: letters, digits and dashes. */
export function slugify(value, max = 60) {
    return String(value ?? '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, max)
        .replace(/-+$/g, '');
}

/* ------------------------------------------------------------------ */
/* Content tone                                                        */
/* ------------------------------------------------------------------ */

/**
 * The "Content tone" setting (`settings.contentTone`). Every agent that writes
 * content (Form Architect, method drafter, scene offers, Technique Writer)
 * appends `contentToneLine(tone)` to its system prompt; the narrator gets
 * `narratorToneNote(tone)` as context.
 */
export const CONTENT_TONES = Object.freeze(['restrained', 'suggestive', 'mature']);
export const DEFAULT_CONTENT_TONE = 'suggestive';

const TONE_LINES = Object.freeze({
    restrained: 'Content tone: restrained. Keep romance, seduction and intimacy off-screen and implied; describe transformations and control without sensual detail.',
    suggestive: 'Content tone: suggestive (PG-13). Romance, seduction and mind control may be suggestive and charged, never explicit; no graphic sexual content.',
    mature: 'Content tone: mature. Darker themes, menace and charged intimacy may be direct and unsoftened, but never graphic sexual content.',
});

/** The tone from settings (any shape), defaulting to suggestive. */
export function readContentTone(settings) {
    const value = isObject(settings) ? settings.contentTone : settings;
    return CONTENT_TONES.includes(value) ? value : DEFAULT_CONTENT_TONE;
}

/** One instruction line for an agent's system prompt. */
export function contentToneLine(tone) {
    return TONE_LINES[readContentTone(tone)];
}

/** A short note for the narrator's context. */
export function narratorToneNote(tone) {
    const value = readContentTone(tone);
    if (value === 'restrained') return 'Tone: keep romance and seduction off-screen.';
    if (value === 'mature') return 'Tone: mature; direct and dark, never graphic sexual content.';
    return 'Tone: suggestive at most, never explicit.';
}

/* ------------------------------------------------------------------ */
/* Relationship stages                                                 */
/* ------------------------------------------------------------------ */

/**
 * Three scales per relationship, each shown as words. Affinity is trust and
 * loyalty (−100..100), tension is friction (−100..100), affection is personal
 * warmth and attraction (0..100, new in phase 5; old relationships read 0).
 *
 * Bands are `[minimum, word]`, highest first. A stage changes only once the
 * value is HYSTERESIS past the boundary it crosses (see `stageFor`).
 */
export const RELATIONSHIP_SCALES = Object.freeze(['affinity', 'tension', 'affection']);
export const HYSTERESIS = 5;

export const STAGE_BANDS = Object.freeze({
    affinity: Object.freeze([[60, 'devoted'], [25, 'loyal'], [-10, 'uncertain'], [-50, 'resentful'], [-100, 'hostile']]),
    tension: Object.freeze([[65, 'volatile'], [30, 'strained'], [-100, 'calm']]),
    affection: Object.freeze([[75, 'smitten'], [50, 'close'], [25, 'fond'], [0, 'indifferent']]),
});

export const SCALE_RANGES = Object.freeze({
    affinity: Object.freeze([-100, 100]),
    tension: Object.freeze([-100, 100]),
    affection: Object.freeze([0, 100]),
});

/** Stage words lowest first, e.g. ['hostile', …, 'devoted']. */
export function stageWords(scale) {
    return (STAGE_BANDS[scale] ?? []).map(([, word]) => word).reverse();
}

function rawStage(scale, value) {
    const bands = STAGE_BANDS[scale];
    if (!bands) return null;
    const number = Number.isFinite(value) ? value : 0;
    for (const [min, word] of bands) {
        if (number >= min) return word;
    }
    return bands[bands.length - 1][1];
}

/**
 * The stage word for a value. With `previous` (the stage last seen), the
 * stage holds until the value is HYSTERESIS past the boundary it would cross,
 * so a value hovering on a boundary does not flicker between two stages.
 */
export function stageFor(scale, value, previous = null) {
    const plain = rawStage(scale, value);
    const words = stageWords(scale);
    if (!previous || !words.includes(previous) || plain === previous) {
        return plain;
    }
    const bands = STAGE_BANDS[scale];
    const number = Number.isFinite(value) ? value : 0;
    const from = words.indexOf(previous);
    const to = words.indexOf(plain);
    if (to > from) {
        // Rising: the next band up must be cleared by the margin.
        const nextMin = bands.find(([, word]) => word === words[from + 1])[0];
        return number >= nextMin + HYSTERESIS ? plain : previous;
    }
    // Falling: drop below this band's floor by the margin.
    const floor = bands.find(([, word]) => word === previous)[0];
    return number < floor - HYSTERESIS ? plain : previous;
}

/** Stages of one relationship record ({affinity, tension, affection}). */
export function relationshipStages(record, previous = {}) {
    const out = {};
    for (const scale of RELATIONSHIP_SCALES) {
        out[scale] = stageFor(scale, record?.[scale] ?? 0, previous?.[scale] ?? null);
    }
    return out;
}

/**
 * A threshold crossing, found once per turn by comparing the stages at the
 * end of the turn with those at its start.
 *
 *   { a, b, scale, from, to, direction: 'up'|'down' }
 *
 * `a`/`b` are character ids, unordered (normalized so a < b). A crossing
 * offers a scene once per `crossingKey`; a set-aside offer is not repeated
 * until the stage changes again.
 */
export function normalizeCrossing(raw) {
    if (!isObject(raw)) return null;
    const one = id(raw.a);
    const two = id(raw.b);
    const scale = RELATIONSHIP_SCALES.includes(raw.scale) ? raw.scale : null;
    const words = scale ? stageWords(scale) : [];
    if (!one || !two || one === two || !scale || !words.includes(raw.from) || !words.includes(raw.to) || raw.from === raw.to) {
        return null;
    }
    const [a, b] = one < two ? [one, two] : [two, one];
    return { a, b, scale, from: raw.from, to: raw.to, direction: words.indexOf(raw.to) > words.indexOf(raw.from) ? 'up' : 'down' };
}

export function crossingKey(crossing) {
    return `${crossing.a}|${crossing.b}|${crossing.scale}|${crossing.from}>${crossing.to}`;
}

/* ------------------------------------------------------------------ */
/* Leads                                                               */
/* ------------------------------------------------------------------ */

/**
 * A lead in `flags.leads`. Phase 5 adds where it points and what it holds.
 *
 *   {
 *     id, title, detail, status: 'open'|'resolved'|'stale', createdTurn,
 *     locationId,            // where it was FOUND (unchanged meaning)
 *     destinationId,         // where it POINTS (a known location id) or null
 *     setup,                 // the scene waiting there, in words
 *     risk: 'low'|'real'|'grave',
 *     reward: { kind, text, characterId?, weaknessId?, itemName? },
 *     source: 'tracker'|'threshold'|'order'|'resistance'|'prowl'|'ascension',
 *     sessions,              // downtime Investigate sessions spent (0..INVESTIGATE_SESSIONS)
 *     resolvedTurn?, resolution?, staleTurn?
 *   }
 *
 * Old leads normalize with destinationId null (no map marker).
 */
export const LEAD_STATUSES = Object.freeze(['open', 'resolved', 'stale']);
export const LEAD_RISKS = Object.freeze(['low', 'real', 'grave']);
export const LEAD_REWARD_KINDS = Object.freeze(['intel', 'item', 'ally', 'lead', 'none']);
export const LEAD_SOURCES = Object.freeze(['tracker', 'threshold', 'order', 'resistance', 'prowl', 'ascension']);
export const INVESTIGATE_SESSIONS = 2;

const LEAD_LIMITS = Object.freeze({ title: 90, detail: 240, setup: 280, reward: 160, resolution: 240 });

export function normalizeLeadReward(raw) {
    if (!isObject(raw)) return { kind: 'none', text: '' };
    const kind = LEAD_REWARD_KINDS.includes(raw.kind) ? raw.kind : 'none';
    const reward = { kind, text: clip(raw.text, LEAD_LIMITS.reward) };
    const characterId = id(raw.characterId);
    if (characterId && (kind === 'intel' || kind === 'ally')) reward.characterId = characterId;
    const weaknessId = id(raw.weaknessId);
    if (weaknessId && kind === 'intel') reward.weaknessId = weaknessId;
    const itemName = clip(raw.itemName, 60);
    if (itemName && kind === 'item') reward.itemName = itemName;
    return reward;
}

export function normalizeLead(raw) {
    if (!isObject(raw)) return null;
    const title = clip(raw.title, LEAD_LIMITS.title);
    const leadId = id(raw.id) ?? (title ? slugify(title) : null);
    if (!leadId || !title) return null;
    const lead = {
        id: leadId,
        title,
        detail: clip(raw.detail, LEAD_LIMITS.detail),
        status: LEAD_STATUSES.includes(raw.status) ? raw.status : 'open',
        createdTurn: Number.isInteger(raw.createdTurn) ? raw.createdTurn : 0,
        locationId: id(raw.locationId),
        destinationId: id(raw.destinationId),
        setup: clip(raw.setup, LEAD_LIMITS.setup),
        risk: LEAD_RISKS.includes(raw.risk) ? raw.risk : 'real',
        reward: normalizeLeadReward(raw.reward),
        source: LEAD_SOURCES.includes(raw.source) ? raw.source : 'tracker',
        sessions: Number.isInteger(raw.sessions) ? Math.min(Math.max(raw.sessions, 0), INVESTIGATE_SESSIONS) : 0,
    };
    for (const key of ['resolvedTurn', 'staleTurn']) {
        if (Number.isInteger(raw[key])) lead[key] = raw[key];
    }
    const resolution = clip(raw.resolution, LEAD_LIMITS.resolution);
    if (resolution) lead.resolution = resolution;
    return lead;
}

export const MAX_OPEN_LEADS = 8;
export const MAX_KEPT_LEADS = 24;

/**
 * Add a lead to a leads list (pure): normalizes it, stamps `createdTurn`,
 * ignores a lead whose id is already open, stales the oldest open leads past
 * MAX_OPEN_LEADS, and keeps the newest MAX_KEPT_LEADS. Every writer of leads
 * (tracker, thresholds, orders, downtime) goes through this.
 *
 *   appendLead(leads, raw, turn) -> { leads, lead, added }
 */
export function appendLead(leads, raw, turn = 0) {
    const list = asArray(leads).map(normalizeLead).filter(Boolean);
    const lead = normalizeLead({ ...(isObject(raw) ? raw : {}), status: 'open', createdTurn: turn });
    if (!lead) return { leads: list, lead: null, added: false };
    const existing = list.find((entry) => entry.id === lead.id && entry.status === 'open');
    if (existing) return { leads: list, lead: existing, added: false };
    const next = [...list.filter((entry) => entry.id !== lead.id), lead];
    const open = next.filter((entry) => entry.status === 'open');
    for (const stale of open.slice(0, Math.max(0, open.length - MAX_OPEN_LEADS))) {
        stale.status = 'stale';
        stale.staleTurn = turn;
    }
    return { leads: next.slice(-MAX_KEPT_LEADS), lead, added: true };
}

/** Open leads with a destination: the map markers. */
export function mappableLeads(state) {
    return asArray(state?.flags?.leads)
        .map(normalizeLead)
        .filter((lead) => lead && lead.status === 'open' && lead.destinationId);
}

/* ------------------------------------------------------------------ */
/* Corruption methods                                                  */
/* ------------------------------------------------------------------ */

/**
 * A corruption method: who converts, how, what victims become, and the cure.
 * Shipped methods live in data/corruption/methods.json (origin 'data'); ones
 * added during play live in the chat at `flags.methods` (origin 'chat').
 * A method is active whenever its owner is in the story.
 *
 *   {
 *     id,                    // slug, unique
 *     name,                  // "Beast Conversion Program"
 *     ownerId,               // the character who uses it (registry/state id)
 *     helperIds: [],         // characters who can also apply it
 *     factionId,             // the owner's faction, or null
 *     how,                   // in words, including requirements
 *     requirements,          // in words; the narrator and Adjudicator respect them
 *     becomes: { formKind, text },  // what victims become
 *     cure: { byIds: [], how } | null,  // null = no cure
 *     stageWords: [stage1, stage2, stage3],  // the player's bar while this is their source
 *     origin: 'data'|'chat',
 *   }
 */
export const CONVERSION_FORM_KINDS = Object.freeze(['corrupted', 'treated', 'infected', 'coldhearted', 'knighted', 'poisoned', 'cleansed']);
export const METHOD_ORIGINS = Object.freeze(['data', 'chat']);

/** The player's corruption: stages 0..3; 100 progress makes a stage. */
export const PLAYER_MAX_STAGE = 3;
export const PROGRESS_PER_STAGE = 100;
/** Losing a fight to a converter's side adds this much progress toward that method. */
export const DEFEAT_CORRUPTION = 50;
/** Stage words when the source method has none (stage 1..3); stage 0 is 'untouched'. */
export const GENERIC_STAGE_WORDS = Object.freeze(['touched', 'spreading', 'deep']);

const METHOD_LIMITS = Object.freeze({ name: 60, how: 400, requirements: 240, becomes: 280, cure: 240, stageWord: 24 });

export function normalizeMethod(raw) {
    if (!isObject(raw)) return null;
    const name = clip(raw.name, METHOD_LIMITS.name);
    const methodId = id(raw.id) ?? (name ? slugify(name) : null);
    const ownerId = id(raw.ownerId);
    const becomes = isObject(raw.becomes) ? raw.becomes : {};
    const formKind = CONVERSION_FORM_KINDS.includes(becomes.formKind) ? becomes.formKind : null;
    const how = clip(raw.how, METHOD_LIMITS.how);
    if (!methodId || !name || !ownerId || !formKind || !how) return null;
    const cure = isObject(raw.cure) && clip(raw.cure.how, METHOD_LIMITS.cure)
        ? {
            byIds: asArray(raw.cure.byIds).map(id).filter(Boolean).slice(0, 6),
            how: clip(raw.cure.how, METHOD_LIMITS.cure),
            // A bond cures it: a victim reaching close affection with the
            // player is offered the cure (S4's Winter Rebirth thaw).
            ...(raw.cure.byAffection === true ? { byAffection: true } : {}),
        }
        : null;
    const words = asArray(raw.stageWords).map((word) => clip(word, METHOD_LIMITS.stageWord)).filter(Boolean);
    return {
        id: methodId,
        name,
        ownerId,
        helperIds: [...new Set(asArray(raw.helperIds).map(id).filter((value) => value && value !== ownerId))].slice(0, 8),
        factionId: id(raw.factionId),
        how,
        requirements: clip(raw.requirements, METHOD_LIMITS.requirements),
        becomes: { formKind, text: clip(becomes.text, METHOD_LIMITS.becomes) },
        cure,
        stageWords: words.length === PLAYER_MAX_STAGE ? words : [...GENERIC_STAGE_WORDS],
        origin: METHOD_ORIGINS.includes(raw.origin) ? raw.origin : 'data',
    };
}

/** Everyone who can apply a method. */
export function methodAgents(method) {
    return method ? [method.ownerId, ...method.helperIds] : [];
}

/** The word for a corruption stage under a method (or the generic words). */
export function corruptionStageWord(stage, method = null) {
    const value = Number.isInteger(stage) ? stage : 0;
    if (value <= 0) return 'untouched';
    const words = method?.stageWords?.length === PLAYER_MAX_STAGE ? method.stageWords : GENERIC_STAGE_WORDS;
    return words[Math.min(value, PLAYER_MAX_STAGE) - 1];
}

/**
 * Add corruption progress; every PROGRESS_PER_STAGE rolls into a stage,
 * capped at PLAYER_MAX_STAGE (progress then stays at 100).
 *
 *   addCorruption({stage, progress, source}, amount, methodId?) -> {stage, progress, source}
 *
 * The source is set only when none is held (the first method that reached
 * the player sticks until a cure clears it).
 */
export function addCorruption(corruption, amount, methodId = null) {
    let stage = Number.isInteger(corruption?.stage) ? Math.max(0, corruption.stage) : 0;
    let progress = Number.isFinite(corruption?.progress) ? corruption.progress : 0;
    const source = corruption?.source ?? (methodId && amount > 0 ? methodId : null);
    progress += Number.isFinite(amount) ? amount : 0;
    while (progress >= PROGRESS_PER_STAGE && stage < PLAYER_MAX_STAGE) {
        progress -= PROGRESS_PER_STAGE;
        stage += 1;
    }
    if (stage >= PLAYER_MAX_STAGE) progress = Math.min(progress, PROGRESS_PER_STAGE);
    progress = Math.max(0, Math.min(progress, PROGRESS_PER_STAGE));
    return { stage: Math.min(stage, PLAYER_MAX_STAGE), progress, source: source ?? null };
}

/** A cure: back to nothing. */
export function clearedCorruption() {
    return { stage: 0, progress: 0, source: null };
}

/**
 * A converted NPC carries `character.conversion`:
 *   { methodId, ownerId, turn }
 * Converted characters join the converter's side and keep acting off-screen.
 * NPC corruption is binary: converted or not.
 */
export function normalizeConversion(raw) {
    if (!isObject(raw)) return null;
    const methodId = id(raw.methodId);
    const ownerId = id(raw.ownerId);
    if (!methodId || !ownerId) return null;
    return { methodId, ownerId, turn: Number.isInteger(raw.turn) ? raw.turn : 0 };
}

/** The player's character id: the canon card, or null for a custom persona. */
function playerId(state) {
    return state?.player?.identity === 'canon' ? (state.player.characterId ?? null) : null;
}

/** The player's own owner id for methods ('player' for a custom persona). */
export function playerOwnerId(state) {
    return playerId(state) ?? 'player';
}

/** Characters converted by a method the player owns: the player's converts. */
export function playerConverts(state) {
    const owner = playerOwnerId(state);
    return Object.entries(isObject(state?.characters) ? state.characters : {})
        .filter(([, character]) => normalizeConversion(character?.conversion)?.ownerId === owner)
        .map(([characterId]) => characterId);
}

/* ------------------------------------------------------------------ */
/* Engine ops (Keep / Set aside)                                       */
/* ------------------------------------------------------------------ */

/**
 * Phase 5 engine ops, queued as pending ops for Keep / Set aside (they never
 * come from the tracker model):
 *
 *   { kind: 'scene-offer', crossing, lead }          threshold crossing -> Keep adds the lead
 *   { kind: 'conversion', characterId, methodId }    Keep converts (moves to the victim card)
 *   { kind: 'cure', characterId, methodId }          Keep cures (back to base / cleansed card)
 *   { kind: 'method', method }                       Keep adds a drafted method to flags.methods
 *
 * The tracker's `fate` op gains outcomes 'converted' and 'cured', each with a
 * `methodId`; 'knighted' stays as an alias of 'converted' with the owner's
 * knighting method.
 */
export const PHASE5_ENGINE_OP_KINDS = Object.freeze(['scene-offer', 'conversion', 'cure', 'method']);
export const SCENE_OFFER_PENDING_TURNS = 6;

/* ------------------------------------------------------------------ */
/* Villain orders                                                      */
/* ------------------------------------------------------------------ */

/**
 * Standing orders for the player's converts, at `flags.orders[convertId]`:
 *   { kind, targetId, setTurn }
 * They resolve at each dawn crossed (at most MAX_DAWNS_RESOLVED per turn;
 * beyond that, one summary line and no rolls). The strategy layer is on
 * whenever the player owns a method and has at least one convert.
 */
export const ORDER_KINDS = Object.freeze(['hunt', 'guard', 'scout', 'intimidate', 'rest']);
export const ORDER_TARGETS = Object.freeze({ hunt: 'character', intimidate: 'character', guard: 'location', scout: 'district', rest: null });
export const ORDER_FAILURES = Object.freeze(['hurt', 'captured', 'cured']);
export const MAX_DAWNS_RESOLVED = 3;
export const DAWN_REPORT_KEEP = 10;

export function normalizeOrder(raw) {
    if (!isObject(raw)) return { kind: 'rest', targetId: null, setTurn: 0 };
    const kind = ORDER_KINDS.includes(raw.kind) ? raw.kind : 'rest';
    const targetId = ORDER_TARGETS[kind] ? id(raw.targetId) : null;
    if (ORDER_TARGETS[kind] && !targetId) return { kind: 'rest', targetId: null, setTurn: Number.isInteger(raw.setTurn) ? raw.setTurn : 0 };
    return { kind, targetId, setTurn: Number.isInteger(raw.setTurn) ? raw.setTurn : 0 };
}

/** Is the strategy layer on? */
export function strategyActive(state, methods = []) {
    const owner = playerOwnerId(state);
    return asArray(methods).some((method) => method?.ownerId === owner) && playerConverts(state).length > 0;
}
