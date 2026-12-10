/**
 * Phase 4 contract: the shapes the action check, the Adjudicator, training,
 * items and intel agree on. Every phase 4 module imports its vocabulary and
 * normalizers from here, so parallel work cannot drift apart.
 *
 * No stats: an attempt's odds come from what the character can actually do
 * (powers, learned techniques, gear, discovered weaknesses, edges) as judged
 * by the Adjudicator, shifted by a few fixed situational rules. The player
 * sees a label and reasons; the narrator sees only words.
 *
 * Pure and browser-safe: no IO, no DOM, no state writes.
 */

/** Odds labels, worst first. `impossible` never rolls: the player rethinks. */
export const ODDS_LABELS = Object.freeze(['impossible', 'desperate', 'risky', 'likely']);

/** The labels a roll can happen at, worst first (the step ladder). */
export const ODDS_STEPS = Object.freeze(['desperate', 'risky', 'likely']);

/**
 * What an attempt is for. Outside a fight: talk, avoid, engage (starts a
 * fight), other. Inside a fight: setup (gains an edge), finisher (ends the
 * fight on success), escape (leaves the fight on success).
 */
export const ATTEMPT_KINDS = Object.freeze(['talk', 'avoid', 'engage', 'other', 'setup', 'finisher', 'escape']);
export const FIGHT_KINDS = Object.freeze(['setup', 'finisher', 'escape']);
export const SCENE_KINDS = Object.freeze(['talk', 'avoid', 'engage', 'other']);

/** Which resource a failure or a cost drains: body = stamina, mind = willpower. */
export const STRAINS = Object.freeze(['body', 'mind']);
export const STRAIN_RESOURCE = Object.freeze({ body: 'stamina', mind: 'willpower' });

/** Where the attempt came from. `message` = a chat message sent during a fight. */
export const ATTEMPT_SOURCES = Object.freeze(['free', 'chip', 'message']);

/** Pushing: costs this much of the power's resource and improves the odds one step. */
export const PUSH_COST = 20;
/** Pushing a corruption-cost power adds this much corruption progress (0..100). */
export const PUSH_CORRUPTION = 10;

/** Resource drained by an outcome (from the strain's resource). */
export const DRAIN = Object.freeze({ success: 0, cost: 10, failure: 15 });

/** Fight end conditions (no hit points). */
export const DEFEAT_SERIOUS_INJURIES = 2;
export const DEFEAT_FAIL_STREAK = 3;

/** Inventory item status. Damaged gear cannot be used until repaired. */
export const ITEM_STATUSES = Object.freeze(['ok', 'damaged']);

const LIMITS = Object.freeze({
    text: 400,
    reason: 160,
    stakes: 160,
    edge: 80,
    itemName: 60,
    itemText: 200,
    weaknessName: 60,
    weaknessText: 240,
});

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function key(value) {
    return String(value ?? '').trim().toLowerCase();
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

/* ------------------------------------------------------------------ */
/* Attempts                                                            */
/* ------------------------------------------------------------------ */

/**
 * What the player tries.
 *
 *   { text, source: 'free'|'chip'|'message', approach: 'talk'|'avoid'|'engage'|null }
 *
 * `approach` is set only by the Talk / Avoid / Engage chips; free text leaves
 * it null and the Adjudicator picks the kind.
 */
export function normalizeAttempt(raw) {
    const source = ATTEMPT_SOURCES.includes(raw?.source) ? raw.source : 'free';
    const approach = ['talk', 'avoid', 'engage'].includes(raw?.approach) ? raw.approach : null;
    const text = clip(raw?.text, LIMITS.text);
    if (!text && !approach) {
        return null;
    }
    return { text: text || approach, source, approach };
}

/* ------------------------------------------------------------------ */
/* Powers (base + learned)                                             */
/* ------------------------------------------------------------------ */

/**
 * A character's usable powers: the stored typed powers (or, for a custom
 * persona, its plain ability lines) plus techniques learned through training.
 *
 * A learned technique either extends a base power (`extendsPower` names it;
 * its description is appended as "Learned: …") or stands as its own power.
 * Learned techniques live in `character.learnedPowers` so a canon refresh of
 * `powers` never erases them.
 */
export function effectivePowers(character) {
    if (!isObject(character)) {
        return [];
    }
    const base = asArray(character.powers).length > 0
        ? asArray(character.powers).filter(isObject).map((power) => ({ ...power }))
        : asArray(character.abilities)
            .filter((line) => typeof line === 'string' && line.trim())
            .map((line) => ({ name: clip(line, 48), description: clip(line, 200), type: 'utility', cost: 'none' }));
    for (const learned of asArray(character.learnedPowers)) {
        if (!isObject(learned) || typeof learned.name !== 'string') continue;
        const target = learned.extendsPower
            ? base.find((power) => key(power.name) === key(learned.extendsPower))
            : null;
        if (target) {
            target.description = `${target.description} Learned: ${learned.description}`.trim();
            target.learned = [...asArray(target.learned), learned.name];
        } else {
            base.push({
                name: learned.name,
                description: learned.description ?? '',
                type: learned.type ?? 'utility',
                cost: learned.cost ?? 'none',
                learnedTurn: learned.learnedTurn ?? null,
            });
        }
    }
    return base;
}

/** The played character's record: the canon character or the custom persona. */
export function playerRole(state) {
    const id = state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
    return (id && isObject(state?.characters?.[id])) ? state.characters[id] : (state?.player ?? {});
}

/** The played character's id, or null for a custom persona. */
export function playerCharacterId(state) {
    return state?.player?.identity === 'canon' ? state.player.characterId ?? null : null;
}

/* ------------------------------------------------------------------ */
/* Items                                                               */
/* ------------------------------------------------------------------ */

/**
 * One carried item (`flags.inventory[]`):
 *
 *   { name, description, enables, status: 'ok'|'damaged', gainedTurn }
 *
 * `enables` says what the item lets its carrier do ("cut through chain-link",
 * "breathe in smoke"); the Adjudicator reads it. Old entries are `{ name,
 * gainedTurn }` and normalize to empty text and status ok.
 */
export function normalizeItem(raw) {
    if (!isObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) {
        return null;
    }
    return {
        name: clip(raw.name, LIMITS.itemName),
        description: clip(raw.description, LIMITS.itemText),
        enables: clip(raw.enables, LIMITS.itemText),
        status: ITEM_STATUSES.includes(raw.status) ? raw.status : 'ok',
        gainedTurn: Number.isInteger(raw.gainedTurn) ? raw.gainedTurn : 0,
    };
}

export function readInventory(state) {
    return asArray(state?.flags?.inventory).map(normalizeItem).filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Weaknesses and intel                                                */
/* ------------------------------------------------------------------ */

/**
 * One hidden weakness (`character.weaknesses[]`, copied from
 * `data/characters/powers.json` like powers):
 *
 *   { id, name, description, hint }
 *
 * `hint` is what an investigation could turn up ("she never fights near
 * running water"); the tracker uses it to recognise a discovery. Only
 * discovered weaknesses ever reach the Adjudicator or the player.
 */
export function normalizeWeakness(raw) {
    if (!isObject(raw) || typeof raw.id !== 'string' || !/^[a-z0-9-]+$/.test(raw.id)) {
        return null;
    }
    const name = clip(raw.name, LIMITS.weaknessName);
    if (!name) {
        return null;
    }
    return {
        id: raw.id,
        name,
        description: clip(raw.description, LIMITS.weaknessText),
        hint: clip(raw.hint, LIMITS.weaknessText),
    };
}

/**
 * Discovered weakness ids: `flags.intel.weaknesses[characterId] = [weaknessId]`.
 */
export function discoveredWeaknessIds(state, characterId) {
    return asArray(state?.flags?.intel?.weaknesses?.[characterId]).filter((id) => typeof id === 'string');
}

/** The weakness objects the player has discovered for one character. */
export function discoveredWeaknesses(state, characterId) {
    const ids = new Set(discoveredWeaknessIds(state, characterId));
    if (ids.size === 0) {
        return [];
    }
    return asArray(state?.characters?.[characterId]?.weaknesses)
        .map(normalizeWeakness)
        .filter((weakness) => weakness && ids.has(weakness.id));
}

/** Flags patch value for `flags.intel` with one more discovered weakness. */
export function withDiscoveredWeakness(state, characterId, weaknessId) {
    const intel = isObject(state?.flags?.intel) ? state.flags.intel : {};
    const weaknesses = isObject(intel.weaknesses) ? intel.weaknesses : {};
    const known = discoveredWeaknessIds(state, characterId);
    return {
        ...intel,
        weaknesses: {
            ...weaknesses,
            [characterId]: known.includes(weaknessId) ? known : [...known, weaknessId],
        },
    };
}

/* ------------------------------------------------------------------ */
/* Adjudication                                                        */
/* ------------------------------------------------------------------ */

/**
 * The Adjudicator's judgement of one attempt, after normalization:
 *
 *   {
 *     odds: 'impossible'|'desperate'|'risky'|'likely',
 *     reason: string,              // one line the player sees
 *     kind: ATTEMPT_KINDS,
 *     strain: 'body'|'mind',
 *     powersUsed: [power name],    // exact names from effectivePowers(player)
 *     itemUsed: string|null,       // exact inventory name, status ok
 *     weaknessId: string|null,     // a discovered weakness of an opponent
 *     weaknessOf: string|null,     // that opponent's character id
 *     edgesUsed: [edge id],        // player edges in the active fight
 *     stakes: { success, failure },// what each outcome means, in words
 *     edgeGained: string|null,     // what a successful setup gives
 *     fallback: boolean,           // true when the engine judged without the agent
 *   }
 *
 * `allowed` lists what the attempt may reference; anything else is dropped,
 * so a model can never invent a power, an item, a weakness or an edge.
 */
export function normalizeAdjudication(raw, allowed = {}) {
    if (!isObject(raw)) {
        return null;
    }
    const inFight = allowed.inFight === true;
    const kinds = inFight ? FIGHT_KINDS : SCENE_KINDS;
    const odds = ODDS_LABELS.includes(raw.odds) ? raw.odds : 'risky';
    const kind = kinds.includes(raw.kind) ? raw.kind : (inFight ? 'setup' : 'other');
    const strain = STRAINS.includes(raw.strain) ? raw.strain : 'body';

    const powerNames = new Map(asArray(allowed.powers).map((power) => [key(power?.name ?? power), power?.name ?? power]));
    const powersUsed = [...new Set(asArray(raw.powersUsed).map((name) => powerNames.get(key(name))).filter(Boolean))];

    const items = new Map(asArray(allowed.items)
        .map(normalizeItem)
        .filter((item) => item && item.status === 'ok')
        .map((item) => [key(item.name), item.name]));
    const itemUsed = items.get(key(raw.itemUsed)) ?? null;

    let weaknessId = null;
    let weaknessOf = null;
    const weaknesses = isObject(allowed.weaknesses) ? allowed.weaknesses : {};
    if (typeof raw.weaknessId === 'string') {
        for (const [characterId, list] of Object.entries(weaknesses)) {
            if (asArray(list).some((weakness) => (weakness?.id ?? weakness) === raw.weaknessId)) {
                weaknessId = raw.weaknessId;
                weaknessOf = characterId;
                break;
            }
        }
    }

    const edgeIds = new Set(asArray(allowed.edges).map((edge) => edge?.id ?? edge));
    const edgesUsed = inFight
        ? [...new Set(asArray(raw.edgesUsed).filter((id) => edgeIds.has(id)))]
        : [];

    const stakes = isObject(raw.stakes) ? raw.stakes : {};
    return {
        odds,
        reason: clip(raw.reason, LIMITS.reason) || 'Hard to say how this goes.',
        kind,
        strain,
        powersUsed,
        itemUsed,
        weaknessId,
        weaknessOf,
        edgesUsed,
        stakes: {
            success: clip(stakes.success, LIMITS.stakes),
            failure: clip(stakes.failure, LIMITS.stakes),
        },
        edgeGained: kind === 'setup' ? (clip(raw.edgeGained, LIMITS.edge) || null) : null,
        fallback: raw.fallback === true,
    };
}

/**
 * The engine's own judgement when the Adjudicator is off or fails: risky,
 * with the kind taken from the chip (or a plain setup / other).
 */
export function fallbackAdjudication(attempt, { inFight = false } = {}) {
    const approach = attempt?.approach ?? null;
    const kind = inFight
        ? 'setup'
        : (approach ?? 'other');
    return normalizeAdjudication({
        odds: 'risky',
        reason: 'No one weighed this up; it could go either way.',
        kind,
        strain: approach === 'talk' ? 'mind' : 'body',
        stakes: { success: '', failure: '' },
        edgeGained: inFight ? 'a moment of advantage' : null,
        fallback: true,
    }, { inFight });
}

/** Move a label `steps` along the ladder; impossible stays impossible. */
export function shiftOdds(label, steps) {
    if (label === 'impossible') {
        return 'impossible';
    }
    const at = ODDS_STEPS.indexOf(label);
    const from = at === -1 ? 1 : at;
    return ODDS_STEPS[Math.max(0, Math.min(ODDS_STEPS.length - 1, from + steps))];
}
