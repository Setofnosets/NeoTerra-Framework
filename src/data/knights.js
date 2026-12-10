/**
 * Knight forms (villain seasons).
 *
 * A villain season names a form kind for its knights (`domain.knightFormKind`,
 * "knighted" in S1Dark). When a character is knighted the engine looks for a
 * form of that kind: a registry card in the character's form group, or a form
 * the Form Architect generated earlier in this chat. Pure: no IO, no store.
 */

import { buildFormIndex, isLegalTransform } from './forms.js';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

/** The season's knight form kind, or null (hero seasons have none). */
export function knightKindOf(season) {
    const kind = season?.domain?.knightFormKind;
    return typeof kind === 'string' && kind.trim().length > 0 ? kind.trim() : null;
}

/** A form the Form Architect wrote for this character in this chat, by kind. */
export function findGeneratedKnightForm(state, characterId, formKind) {
    const forms = state?.flags?.generatedForms?.[characterId];
    if (!isObject(forms) || !formKind) {
        return null;
    }
    for (const [formId, record] of Object.entries(forms)) {
        if (isObject(record) && (record.formKind === formKind || record.overlay?.formKind === formKind)) {
            return { formId, record };
        }
    }
    return null;
}

/**
 * Find the knight form for a character.
 *
 * Returns one of:
 *   { source: 'active',    formId }          the character is already a knight
 *   { source: 'registry',  formId, entry, legal }  an authored card in the form group
 *                                             (`legal` is whether a declared rule
 *                                             reaches it from the current form;
 *                                             null when no rules were supplied)
 *   { source: 'generated', formId, record }  a form generated earlier in this chat
 *   null                                     no knight form exists yet
 *
 * `registry` must be the full registry: a chat's roster slice leaves the
 * alternate forms out.
 */
export function findKnightForm(options = {}) {
    return findFormOfKind(options);
}

/**
 * Find a character's card of any conversion kind (knighted, corrupted,
 * infected, ...). `findKnightForm` is this with the season's knight kind;
 * corruption methods use it with their own `becomes.formKind`. Same result
 * shapes as `findKnightForm`.
 */
export function findFormOfKind({
    state = null,
    characterId = null,
    registry = null,
    formGroups = null,
    formRules = null,
    formKind = null,
} = {}) {
    const character = state?.characters?.[characterId] ?? null;
    if (!character || typeof formKind !== 'string' || formKind.length === 0) {
        return null;
    }
    const entries = asArray(registry?.entries);
    const current = entries.find((entry) => entry?.id === character.formId) ?? null;
    if (current?.formKind === formKind || character.formKind === formKind) {
        return { source: 'active', formId: character.formId };
    }
    const generated = findGeneratedKnightForm(state, characterId, formKind);
    if (generated && generated.formId === character.formId) {
        return { source: 'active', formId: character.formId };
    }

    const groupId = character.formGroup ?? current?.formGroup ?? null;
    const ownIds = new Set([character.charId, character.formId, current?.altOf].filter(Boolean));
    const found = new Map();
    for (const entry of entries) {
        if (!isObject(entry) || entry.formKind !== formKind || entry.id === character.formId) {
            continue;
        }
        const inGroup = groupId && entry.formGroup === groupId;
        const alternateOfOwn = entry.altOf && ownIds.has(entry.altOf);
        if (inGroup || alternateOfOwn) {
            found.set(entry.id, entry);
        }
    }
    if (groupId && formGroups) {
        const view = buildFormIndex(registry, formGroups).byGroup?.[groupId] ?? null;
        for (const member of asArray(view?.members)) {
            if (member?.formKind === formKind && member.id !== character.formId) {
                found.set(member.id, member);
            }
        }
    }
    if (found.size > 0) {
        const candidates = [...found.values()].map((entry) => ({
            entry,
            legal: formRules ? isLegalTransform(formRules, character.formId, entry.id) : null,
        }));
        // A card the declared rules reach comes first.
        candidates.sort((a, b) => Number(b.legal === true) - Number(a.legal === true)
            || String(a.entry.id).localeCompare(String(b.entry.id)));
        const best = candidates[0];
        return { source: 'registry', formId: best.entry.id, entry: best.entry, legal: best.legal };
    }
    if (generated) {
        return { source: 'generated', formId: generated.formId, record: generated.record };
    }
    return null;
}

/**
 * Knight form ids for the characters in the scene, for the tracker prompt, so
 * a `knighted` fate op can name the card to use. Only authored cards the
 * character can reach appear; characters with none are left out (the engine
 * generates a form for them).
 */
export function knightFormsFor({
    state = null,
    registry = null,
    formGroups = null,
    formRules = null,
    formKind = null,
    characterIds = null,
} = {}) {
    const ids = Array.isArray(characterIds)
        ? characterIds
        : asArray(state?.scene?.present);
    const result = {};
    for (const characterId of ids) {
        const found = findKnightForm({ state, characterId, registry, formGroups, formRules, formKind });
        if (found?.source === 'registry' && found.legal !== false) {
            result[characterId] = found.formId;
        }
    }
    return result;
}
