/**
 * Leads that point somewhere (phase 5, decision L1).
 *
 * Pure helpers shared by the tracker ops, the Journal, the map and Follow:
 *   - words for risk and reward (the narrator and the player see words only);
 *   - `leadMarkers`: open leads with a destination, grouped per place;
 *   - `planFollow` / `buildFollowDirective`: what Follow does and what the
 *     narrator is told;
 *   - `resolveLeadReward`: what settling a lead pays out, by kind, and only
 *     when it matches what the lead promised.
 *
 * No IO, no store: callers apply the returned events and flags.
 */

import {
    discoveredWeaknessIds,
    normalizeItem,
    normalizeWeakness,
    withDiscoveredWeakness,
} from '../core/attempt-contract.js';
import {
    appendLead,
    mappableLeads,
    normalizeLead,
    normalizeLeadReward,
} from '../core/phase5-contract.js';

/** Affinity an ally reward grants. */
export const ALLY_REWARD_AFFINITY = 10;
const MAX_ITEMS = 24;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function clean(value, max = 240) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

export const RISK_WORDS = Object.freeze({
    low: 'Low risk',
    real: 'Real risk',
    grave: 'Grave risk',
});

export function riskWord(risk) {
    return RISK_WORDS[risk] ?? RISK_WORDS.real;
}

const REWARD_KIND_WORDS = Object.freeze({
    intel: 'Something to learn',
    item: 'Something to find',
    ally: 'Someone who may stand with you',
    lead: 'Another trail',
    none: '',
});

/** A reward in words ("Something to learn: ..."), or '' for none. */
export function rewardWords(reward) {
    const normal = normalizeLeadReward(reward);
    const base = REWARD_KIND_WORDS[normal.kind] ?? '';
    if (!base) return '';
    return normal.text ? `${base}: ${normal.text}` : base;
}

export function locationNameOf(state, locationId) {
    if (!locationId) return '';
    return clean(state?.locations?.[locationId]?.name, 80) || String(locationId);
}

function characterNameOf(state, characterId) {
    return clean(state?.characters?.[characterId]?.displayName, 80) || String(characterId);
}

/** A lead as the UI shows it: normalized, with the destination named. */
export function describeLead(state, rawLead) {
    const lead = normalizeLead(rawLead);
    if (!lead) return null;
    const known = lead.destinationId && state?.locations?.[lead.destinationId] ? lead.destinationId : null;
    return {
        ...lead,
        destinationId: known,
        destinationName: known ? locationNameOf(state, known) : '',
        riskWord: riskWord(lead.risk),
        rewardWords: rewardWords(lead.reward),
    };
}

/* ------------------------------------------------------------------ */
/* Map markers                                                         */
/* ------------------------------------------------------------------ */

const RISK_ORDER = Object.freeze({ low: 0, real: 1, grave: 2 });

/**
 * One marker per destination: `[{ locationId, name, risk, leads: [...] }]`.
 * A destination that is not a known location is skipped (no marker).
 */
export function leadMarkers(state) {
    const byPlace = new Map();
    for (const lead of mappableLeads(state)) {
        if (!state?.locations?.[lead.destinationId]) continue;
        if (!byPlace.has(lead.destinationId)) {
            byPlace.set(lead.destinationId, {
                locationId: lead.destinationId,
                name: locationNameOf(state, lead.destinationId),
                risk: 'low',
                leads: [],
            });
        }
        const marker = byPlace.get(lead.destinationId);
        marker.leads.push({
            id: lead.id,
            title: lead.title,
            risk: lead.risk,
            riskWord: riskWord(lead.risk),
            setup: lead.setup,
        });
        if (RISK_ORDER[lead.risk] > RISK_ORDER[marker.risk]) marker.risk = lead.risk;
    }
    return [...byPlace.values()];
}

/* ------------------------------------------------------------------ */
/* Follow                                                              */
/* ------------------------------------------------------------------ */

/**
 * What Follow does for a lead: `{ action: 'travel', to }` when the player is
 * elsewhere, `{ action: 'scene' }` when already there, or `{ action: 'none',
 * reason }`.
 */
export function planFollow(state, rawLead) {
    const lead = normalizeLead(rawLead);
    if (!lead) return { action: 'none', reason: 'unknown-lead' };
    if (lead.status !== 'open') return { action: 'none', reason: 'not-open' };
    if (!lead.destinationId) return { action: 'none', reason: 'no-destination' };
    if (!state?.locations?.[lead.destinationId]) return { action: 'none', reason: 'unknown-destination' };
    if (state?.scene?.combat) return { action: 'none', reason: 'in-combat' };
    if (state?.scene?.locationId === lead.destinationId) return { action: 'scene', lead };
    return { action: 'travel', to: lead.destinationId, lead };
}

/** The action line Follow posts. */
export function followActionLabel(rawLead) {
    return `Follow: ${normalizeLead(rawLead)?.title ?? 'a lead'}`;
}

/**
 * The hidden directive for the narrator: the setup, the risk and what is at
 * stake, in words. Never a number, odds or stat.
 */
export function buildFollowDirective(state, rawLead) {
    const lead = normalizeLead(rawLead);
    if (!lead) return '';
    const place = locationNameOf(state, lead.destinationId ?? state?.scene?.locationId);
    const lines = [`The player follows a lead: "${lead.title}"${place ? `, at ${place}` : ''}.`];
    const setup = lead.setup || lead.detail;
    if (setup) lines.push(`What waits there: ${setup}`);
    lines.push(`${riskWord(lead.risk)}: ${lead.risk === 'grave'
        ? 'this could go badly wrong; let the danger be felt.'
        : lead.risk === 'low'
            ? 'a small matter; keep the stakes modest.'
            : 'there is something to lose; do not make it free.'}`);
    const stakes = rewardWords(lead.reward);
    if (stakes) lines.push(`At stake: ${stakes}.`);
    lines.push('Open the scene and let the player act. Do not settle the lead yet; the story does that.');
    return lines.join(' ');
}

/* ------------------------------------------------------------------ */
/* Rewards                                                             */
/* ------------------------------------------------------------------ */

/** An undiscovered weakness by id: `{ ok, weakness }` or `{ ok: false, reason }`. */
function checkWeakness(state, characterId, weaknessId) {
    const character = state?.characters?.[characterId];
    if (!character) return { ok: false, reason: `unknown-character:${characterId}` };
    const weakness = asArray(character.weaknesses).map(normalizeWeakness).find((entry) => entry?.id === weaknessId);
    if (!weakness) return { ok: false, reason: `unknown-weakness:${weaknessId}` };
    if (discoveredWeaknessIds(state, characterId).includes(weaknessId)) return { ok: false, reason: 'already-discovered' };
    return { ok: true, weakness };
}

function playerCharacterId(state) {
    return state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
}

const nothing = (dropped = null) => ({ events: [], flags: {}, applied: null, dropped });

/**
 * What resolving `lead` pays out. `op` is the tracker's resolve op:
 * `{ reward?: {kind, ...}, characterId?, weaknessId?, title?, detail?,
 *   setup?, destinationId?, risk? }`. The reward is applied only when its kind
 * matches what the lead promised (and its characterId / weaknessId where the
 * lead named them); otherwise it is dropped with a reason and the resolve
 * itself still stands. An old lead that promised nothing may still reveal a
 * weakness named in the resolve (the pre-phase-5 behaviour).
 *
 * @param {object} state  state before the reward
 * @param {object} lead   the lead being resolved
 * @param {object} op     the resolve op
 * @param {{ leads?: object[], turn?: number }} [options]  `leads`: the working list (with this lead already resolved)
 * @returns {{ events: object[], flags: object, applied: string|null, dropped: string|null }}
 */
export function resolveLeadReward(state, lead, op, { leads = null, turn = null } = {}) {
    const promised = normalizeLead(lead)?.reward ?? { kind: 'none', text: '' };
    const given = isObject(op?.reward) ? normalizeLeadReward(op.reward) : null;
    const kind = given?.kind ?? (op?.weaknessId ? 'intel' : 'none');
    if (kind === 'none') return nothing();
    const legacyIntel = kind === 'intel' && promised.kind === 'none';
    if (kind !== promised.kind && !legacyIntel) return nothing(`reward-kind-mismatch:${promised.kind}>${kind}`);
    const now = Number.isInteger(turn) ? turn : (state?.meta?.turn ?? 0);

    switch (kind) {
        case 'intel': {
            const characterId = given?.characterId ?? op?.characterId ?? promised.characterId ?? null;
            const weaknessId = given?.weaknessId ?? op?.weaknessId ?? promised.weaknessId ?? null;
            if (!characterId || !weaknessId) return nothing('intel-needs-weakness');
            if (promised.characterId && promised.characterId !== characterId) return nothing('reward-character-mismatch');
            if (promised.weaknessId && promised.weaknessId !== weaknessId) return nothing('reward-weakness-mismatch');
            const check = checkWeakness(state, characterId, weaknessId);
            if (!check.ok) return nothing(check.reason);
            return {
                events: [{
                    type: 'ADD_EVENT',
                    summary: `You learned something about ${characterNameOf(state, characterId)}: ${check.weakness.name ?? weaknessId}.`,
                    tags: ['intel'],
                }],
                flags: { intel: withDiscoveredWeakness(state, characterId, weaknessId) },
                applied: 'intel',
                dropped: null,
            };
        }
        case 'item': {
            const name = clean(given?.itemName ?? promised.itemName, 60);
            if (!name) return nothing('item-needs-name');
            const inventory = asArray(state?.flags?.inventory).map(normalizeItem).filter(Boolean);
            if (inventory.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) return nothing('item-already-carried');
            const added = normalizeItem({
                name,
                description: given?.text || promised.text || '',
                status: 'ok',
                gainedTurn: now,
            });
            if (!added) return nothing('item-invalid');
            return {
                events: [{ type: 'ADD_EVENT', summary: `Gained: ${added.name}.`, tags: ['lead', 'item'] }],
                flags: { inventory: [...inventory, added].slice(-MAX_ITEMS) },
                applied: 'item',
                dropped: null,
            };
        }
        case 'ally': {
            const characterId = given?.characterId ?? op?.characterId ?? promised.characterId ?? null;
            if (!characterId || !state?.characters?.[characterId]) return nothing(`unknown-character:${characterId}`);
            if (promised.characterId && promised.characterId !== characterId) return nothing('reward-character-mismatch');
            const playerId = playerCharacterId(state);
            if (characterId === playerId) return nothing('self-target');
            const notes = clean(given?.text || promised.text, 120);
            const event = playerId
                ? { type: 'RELATIONSHIP_DELTA', a: playerId, b: characterId, affinityDelta: ALLY_REWARD_AFFINITY, tensionDelta: 0 }
                : { type: 'PLAYER_RELATIONSHIP_DELTA', withCharacterId: characterId, affinityDelta: ALLY_REWARD_AFFINITY, tensionDelta: 0 };
            if (notes) event.notes = notes;
            return { events: [event], flags: {}, applied: 'ally', dropped: null };
        }
        case 'lead': {
            const title = clean(op?.title ?? given?.text ?? promised.text, 120);
            if (!title) return nothing('follow-up-needs-title');
            const destinationId = typeof op?.destinationId === 'string' && state?.locations?.[op.destinationId]
                ? op.destinationId
                : null;
            const base = Array.isArray(leads) ? leads : state?.flags?.leads;
            const result = appendLead(base, {
                title,
                detail: clean(op?.detail, 240),
                locationId: state?.scene?.locationId ?? null,
                destinationId,
                setup: op?.setup,
                risk: op?.risk,
                source: 'tracker',
            }, now);
            if (!result.added) return nothing('follow-up-duplicate');
            return {
                events: [{ type: 'ADD_EVENT', summary: `New lead: ${result.lead.title}.`, tags: ['lead'] }],
                flags: { leads: result.leads },
                applied: 'lead',
                dropped: null,
            };
        }
        default:
            return nothing();
    }
}
