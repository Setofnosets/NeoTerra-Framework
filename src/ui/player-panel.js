/**
 * Neo Terra player sheet.
 *
 * The panel is a thin DOM client over `buildPlayerSheet` and
 * `applyManualPlayerEdit`. It shows the modular sheet, a "Playing as" badge,
 * live stamina/willpower bars (number and condition word), status chips,
 * skills, traits, typed powers, injuries, carried items, allegiance,
 * corruption, relationships, and the active form. Villain-POV seasons reuse the
 * same sheet with villain-side labels.
 *
 * Manual edits are allowed: they are applied immediately, marked `manual`, and
 * protected from the next tracker pass.
 */

import { createLogger } from '../core/logger.js';
import { describeResource, relationshipStageLine } from '../context/descriptors.js';
import { storedStagesFor } from '../flows/thresholds.js';
import { avatarMarkup, initAvatars } from './avatar.js';
import { resourceLabels } from './resource-labels.js';
import { effectivePowers } from '../core/attempt-contract.js';
import { readTraining } from '../flows/training.js';
import { ascensionView, corruptionView } from '../flows/player-corruption.js';
import {
    applyManualPlayerEdit,
    getManualEditPaths,
} from '../agents/state-tracker.js';

const logger = createLogger('player-panel');

let mounted = null;

function hasDom() {
    return typeof document !== 'undefined' && typeof window !== 'undefined';
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function resourceBar(current, max) {
    const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
    const safeCurrent = Number.isFinite(current) ? clamp(current, 0, safeMax) : 0;
    return {
        current: safeCurrent,
        max: safeMax,
        percent: Math.round((safeCurrent / safeMax) * 100),
    };
}

function resourceWithWord(id, label, resource) {
    const bar = resourceBar(resource?.current, resource?.max);
    return {
        id,
        label,
        ...bar,
        word: describeResource(bar, id === 'willpower' ? 'willpower' : 'stamina'),
    };
}

function cleanText(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Skills to show on the Skills card: card-derived characters list their
 * powers as skills too, so a skill named like a power (case-insensitive) is
 * left out here. Display only; the stored skills are untouched.
 */
export function skillsWithoutPowers(skills, powers) {
    const powerNames = new Set(asArray(powers)
        .map((power) => cleanText(typeof power === 'string' ? power : power?.name).toLowerCase())
        .filter(Boolean));
    return asArray(skills).filter((skill) => !powerNames.has(cleanText(skill).toLowerCase()));
}

/**
 * Typed powers ({ name, description, type, cost }); bare strings become names.
 * Learned techniques are included (see `effectivePowers`): a technique of
 * its own is marked `learned`, and a power it extends lists the technique
 * names in `extendedBy` (its description already carries "Learned: ...").
 */
export function playerPowers(role) {
    const prepared = {
        ...(role ?? {}),
        powers: asArray(role?.powers).map((power) => (typeof power === 'string' ? { name: power } : power)),
    };
    return effectivePowers(prepared)
        .filter((power) => power && typeof power === 'object' && cleanText(power.name))
        .map((power) => {
            const extendedBy = asArray(power.learned).map(cleanText).filter(Boolean);
            return {
                name: cleanText(power.name),
                description: cleanText(power.description),
                type: cleanText(power.type),
                cost: cleanText(power.cost),
                ...(Object.hasOwn(power, 'learnedTurn') ? { learned: true } : {}),
                ...(extendedBy.length > 0 ? { extendedBy } : {}),
            };
        });
}

const TRAINING_STATUS_WORDS = Object.freeze({
    active: 'In training',
    writing: 'Working out the technique...',
    ready: 'A technique is waiting for you to keep it or set it aside',
    failed: 'The technique could not be worked out',
});

/**
 * The Training card: null without a goal. Counts are for the player's own
 * sheet; they never reach the narrator.
 */
export function buildTrainingCard(state) {
    const training = readTraining(state);
    if (!training) {
        return null;
    }
    const mentor = training.mentorId
        ? (state?.characters?.[training.mentorId]?.displayName ?? training.mentorId)
        : null;
    const done = Math.min(training.sessions, training.needed);
    return {
        goal: training.goal,
        status: training.status,
        statusLabel: TRAINING_STATUS_WORDS[training.status] ?? training.status,
        progress: `${done} of ${training.needed} sessions done`,
        sessions: done,
        needed: training.needed,
        mentor,
        facility: training.facility,
        help: [mentor ? `With ${mentor}` : '', training.facility ? 'At a training place' : ''].filter(Boolean).join(' · '),
        canAbandon: training.status === 'active' || training.status === 'failed',
        canRetry: training.status === 'failed',
    };
}

/** Carried items, newest first: by turn gained, later entries first on a tie. */
export function carriedItems(state) {
    return asArray(state?.flags?.inventory)
        .map((item, index) => ({
            name: cleanText(typeof item === 'string' ? item : item?.name),
            enables: cleanText(item?.enables),
            damaged: item?.status === 'damaged',
            gainedTurn: Number.isFinite(item?.gainedTurn) ? item.gainedTurn : null,
            index,
        }))
        .filter((item) => item.name)
        .sort((a, b) => {
            const turnA = a.gainedTurn ?? Number.NEGATIVE_INFINITY;
            const turnB = b.gainedTurn ?? Number.NEGATIVE_INFINITY;
            return turnA !== turnB ? turnB - turnA : b.index - a.index;
        })
        .map(({ name, enables, damaged, gainedTurn }) => ({ name, enables, damaged, gainedTurn }));
}

function relationshipName(state, relationship) {
    if (typeof relationship?.withCharacterId === 'string') {
        return state?.characters?.[relationship.withCharacterId]?.displayName
            ?? relationship.withCharacterId;
    }
    if (typeof relationship?.b === 'string') {
        return state?.characters?.[relationship.b]?.displayName ?? relationship.b;
    }
    return 'Unknown';
}

function relationshipsFor(state, characterId) {
    const me = state?.player?.identity === 'canon' && state.player.characterId ? state.player.characterId : 'player';
    const direct = asArray(state?.player?.relationships).map((relationship) => ({ ...relationship, a: me, b: relationship.withCharacterId }));
    const world = asArray(state?.relationships).filter(
        (relationship) => !characterId
            || relationship.a === characterId
            || relationship.b === characterId,
    );
    return [...direct, ...world].map((relationship) => ({
        name: relationshipName(state, relationship),
        type: relationship.type ?? 'neutral',
        affinity: Number.isFinite(relationship.affinity) ? relationship.affinity : 0,
        tension: Number.isFinite(relationship.tension) ? relationship.tension : 0,
        affection: Number.isFinite(relationship.affection) ? relationship.affection : 0,
        stages: relationshipStageLine(relationship, storedStagesFor(state, relationship.a, relationship.b)),
    }));
}

/**
 * Pure view model for the player panel.
 */
export function buildPlayerSheet({ state, season = null, registry = null } = {}) {
    const player = state?.player;
    if (!player || typeof player !== 'object') {
        return null;
    }
    const character = player.identity === 'canon' && player.characterId
        ? state?.characters?.[player.characterId] ?? null
        : null;
    const role = character ?? player;
    const villainPov = state?.playerRole === 'villain';
    const labels = resourceLabels(state);
    const registryEntry = character?.charId && registry
        ? (registry.entries ?? []).find((entry) => entry.id === character.charId) ?? null
        : null;

    const displayName = role.displayName ?? player.displayName ?? 'The Player';
    const initials = displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('');

    const statusChips = [];
    if (role.status) {
        statusChips.push({ label: String(role.status), tone: role.status === 'dead' ? 'danger' : 'default' });
    }
    if (role.badEndType) {
        statusChips.push({ label: String(role.badEndType), tone: 'danger' });
    }
    if (state?.meta?.inCombat === true) {
        statusChips.push({ label: 'In combat', tone: 'warning' });
    }
    if (state?.flags?.nonCanon === true) {
        statusChips.push({ label: 'Non-canon', tone: 'warning' });
    }
    if (villainPov) {
        statusChips.push({ label: 'Villain POV', tone: 'danger' });
    }

    const corruptionStage = Number(role.corruption?.stage ?? 0);
    const corruptionProgress = Number(role.corruption?.progress ?? 0);
    const corruption = corruptionView(state, null, role);
    const ascension = ascensionView(state, role);

    return {
        identity: player.identity ?? 'custom',
        characterId: player.characterId ?? null,
        displayName,
        initials,
        portrait: registryEntry?.avatar ?? registryEntry?.file ?? null,
        playingAs: player.identity === 'canon'
            ? `Playing as ${displayName}`
            : 'Playing as your custom persona',
        nonCanon: state?.flags?.nonCanon === true,
        villainPov,
        roleLabel: villainPov ? 'Villain' : (state?.playerRole === 'hero' ? 'Hero' : 'Neutral'),
        seasonTitle: season?.title ?? state?.seasonId ?? null,
        form: {
            id: role.formId ?? null,
            group: role.formGroup ?? null,
            label: role.formId
                ? (registryEntry?.displayName ?? role.formId)
                : 'Custom persona',
        },
        location: state?.scene?.locationId
            ? state?.locations?.[state.scene.locationId]?.name ?? state.scene.locationId
            : null,
        labels,
        resources: [
            resourceWithWord('stamina', labels.stamina, role.stamina),
            resourceWithWord('willpower', labels.willpower, role.willpower),
        ],
        statusChips,
        agenda: role.agenda ?? '',
        goals: asArray(role.goals),
        skills: asArray(role.skills),
        shownSkills: skillsWithoutPowers(role.skills, playerPowers(role)),
        traits: asArray(role.traits),
        injuries: asArray(role.injuries),
        powers: playerPowers(role),
        training: buildTrainingCard(state),
        carrying: carriedItems(state),
        outfit: role.outfit ?? '',
        mood: role.mood ?? '',
        notes: role.notes ?? '',
        allegiance: role.allegiance ?? 'neutral',
        corruption: {
            // The bar is named for the source method once there is one.
            label: corruption.sourceName ?? labels.corruption,
            stage: corruptionStage,
            progress: clamp(corruptionProgress, 0, 100),
            active: corruptionStage > 0 || corruptionProgress > 0,
            word: corruption.word,
            sourceName: corruption.sourceName,
        },
        // Villain seasons only: Ascension is a meter of its own.
        ascension: villainPov
            ? {
                label: labels.ascension,
                progress: ascension.progress,
                active: ascension.progress > 0,
                full: ascension.full,
            }
            : null,
        relationships: relationshipsFor(state, character?.charId ?? null),
        manualEditPaths: getManualEditPaths(state),
        editable: true,
    };
}

function resourceMarkup(resource) {
    return `
    <div class="neoterra-player-resource" data-neoterra-resource="${escapeHtml(resource.id)}">
        <div class="neoterra-player-resource-head">
            <span>${escapeHtml(resource.label)}</span>
            <span>${resource.current}/${resource.max}${resource.word ? ` · ${escapeHtml(resource.word)}` : ''}</span>
        </div>
        <div class="neoterra-player-meter" role="meter" aria-valuemin="0"
            aria-valuemax="${resource.max}" aria-valuenow="${resource.current}"
            aria-label="${escapeHtml(resource.label)}">
            <span class="neoterra-player-meter-fill" style="width:${resource.percent}%"></span>
        </div>
    </div>`;
}

function chipsMarkup(chips) {
    if (chips.length === 0) {
        return '<p class="neoterra-empty">No active status.</p>';
    }
    return `<div class="neoterra-chip-row">${chips.map((chip) => (
        `<span class="neoterra-chip neoterra-chip-${escapeHtml(chip.tone)}">${escapeHtml(chip.label)}</span>`
    )).join('')}</div>`;
}

function listMarkup(values, empty = 'None') {
    if (values.length === 0) {
        return `<p class="neoterra-empty">${escapeHtml(empty)}</p>`;
    }
    return `<ul class="neoterra-player-list">${values.map((value) => (
        `<li>${escapeHtml(value)}</li>`
    )).join('')}</ul>`;
}

function powersMarkup(powers) {
    if (powers.length === 0) {
        return '<p class="neoterra-empty">No powers recorded.</p>';
    }
    return `<ul class="neoterra-player-powers">${powers.map((power) => {
        const chips = [power.type, power.cost ? `cost: ${power.cost}` : '']
            .filter(Boolean)
            .map((label) => `<span class="neoterra-chip">${escapeHtml(label)}</span>`)
            .join('');
        const learnedChip = power.learned
            ? '<span class="neoterra-chip neoterra-chip-learned">learned</span>'
            : '';
        const extended = asArray(power.extendedBy).length > 0
            ? `<span class="neoterra-chip neoterra-chip-learned">extended: ${escapeHtml(power.extendedBy.join(', '))}</span>`
            : '';
        return `
        <li class="neoterra-player-power${power.learned ? ' neoterra-player-power-learned' : ''}" data-neoterra-power="${escapeHtml(power.name)}">
            <div class="neoterra-player-power-head">
                <span class="neoterra-player-power-name">${escapeHtml(power.name)}</span>
                ${chips}${learnedChip}${extended}
            </div>
            ${power.description ? `<p class="neoterra-player-power-text">${escapeHtml(power.description)}</p>` : ''}
        </li>`;
    }).join('')}</ul>`;
}

function trainingMarkup(card) {
    if (!card) {
        return '';
    }
    return `
        <section class="neoterra-player-card neoterra-training-card" data-neoterra-training data-training-status="${escapeHtml(card.status)}">
            <h5>Training</h5>
            <p class="neoterra-training-goal">${escapeHtml(card.goal)}</p>
            <p class="neoterra-training-progress">${escapeHtml(card.progress)}</p>
            ${card.help ? `<p class="neoterra-hint">${escapeHtml(card.help)}</p>` : ''}
            <p class="neoterra-training-status">${escapeHtml(card.statusLabel)}</p>
            ${card.canAbandon || card.canRetry ? `<div class="neoterra-training-actions">
                ${card.canRetry ? '<button type="button" class="menu_button" data-neoterra-training-action="retry">Retry</button>' : ''}
                ${card.canAbandon ? '<button type="button" class="menu_button" data-neoterra-training-action="abandon">Abandon</button>' : ''}
            </div>` : ''}
        </section>`;
}

function carryingMarkup(items) {
    if (items.length === 0) {
        return '<p class="neoterra-empty">Carrying nothing of note.</p>';
    }
    return `<ul class="neoterra-player-carrying">${items.map((item) => `
        <li>
            <span class="neoterra-player-item-name">${escapeHtml(item.name)}</span>
            ${item.damaged ? '<span class="neoterra-player-item-damaged">damaged</span>' : ''}
            ${item.enables ? `<span class="neoterra-player-item-enables">${escapeHtml(item.enables)}</span>` : ''}
            ${item.gainedTurn !== null ? `<span class="neoterra-player-item-turn">turn ${item.gainedTurn}</span>` : ''}
        </li>`).join('')}</ul>`;
}

function relationshipsMarkup(relationships) {
    if (relationships.length === 0) {
        return '<p class="neoterra-empty">No tracked relationships.</p>';
    }
    return `<ul class="neoterra-player-relationships">${relationships.map((relationship) => `
        <li>
            <span class="neoterra-relationship-name">${escapeHtml(relationship.name)}</span>
            <span class="neoterra-relationship-type">${escapeHtml(relationship.type)}</span>
            <span class="neoterra-relationship-meter">
                ${escapeHtml(relationship.stages ?? '')} (affinity ${relationship.affinity}; tension ${relationship.tension}; affection ${relationship.affection ?? 0})
            </span>
        </li>`).join('')}</ul>`;
}

/**
 * Pure markup for tests and the mounted panel.
 */
export function renderPlayerPanelMarkup(sheet, { editable = true } = {}) {
    if (!sheet) {
        return '<p class="neoterra-empty">No player world is active in this chat.</p>';
    }
    const statusOptions = [
        'active',
        'offscreen',
        'captured',
        'corrupted',
        'dead',
        'retired',
        'missing',
        'lost',
        'imprisoned',
    ].map((status) => (
        `<option value="${status}" ${status === sheet.statusChips[0]?.label ? 'selected' : ''}>${status}</option>`
    )).join('');

    return `
    <section class="neoterra-player-sheet" data-neoterra-player-sheet
        data-player-identity="${escapeHtml(sheet.identity)}"
        data-player-role="${escapeHtml(sheet.roleLabel.toLowerCase())}">
        <header class="neoterra-player-head">
            <div class="neoterra-player-portrait" aria-hidden="true">
                ${sheet.characterId ? avatarMarkup(sheet.form?.id ?? sheet.characterId, { size: 'lg', name: sheet.displayName, label: sheet.displayName }) : escapeHtml(sheet.initials || '?')}
            </div>
            <div class="neoterra-player-title">
                <h4>${escapeHtml(sheet.displayName)}</h4>
                <p class="neoterra-player-badge">${escapeHtml(sheet.playingAs)}</p>
                <p class="neoterra-player-meta">
                    ${escapeHtml(sheet.roleLabel)}${sheet.seasonTitle ? ` · ${escapeHtml(sheet.seasonTitle)}` : ''}
                    ${sheet.location ? ` · ${escapeHtml(sheet.location)}` : ''}
                </p>
            </div>
        </header>

        ${chipsMarkup(sheet.statusChips)}

        <div class="neoterra-player-resources">
            ${sheet.resources.map(resourceMarkup).join('')}
        </div>

        <div class="neoterra-player-grid">
            <section class="neoterra-player-card">
                <h5>Form</h5>
                <p>${escapeHtml(sheet.form.label)}</p>
                ${sheet.form.group ? `<p class="neoterra-hint">Group: ${escapeHtml(sheet.form.group)}</p>` : ''}
            </section>
            <section class="neoterra-player-card">
                <h5>${escapeHtml(sheet.labels.allegiance)}</h5>
                <p>${escapeHtml(sheet.allegiance)}</p>
            </section>
            <section class="neoterra-player-card">
                <h5>${escapeHtml(sheet.corruption.label)}</h5>
                <p>${escapeHtml(sheet.corruption.word)} — stage ${sheet.corruption.stage} — ${sheet.corruption.progress}%</p>
            </section>
            ${sheet.ascension ? `<section class="neoterra-player-card" data-neoterra-player-ascension>
                <h5>${escapeHtml(sheet.ascension.label)}</h5>
                <p>${sheet.ascension.progress}%${sheet.ascension.full ? ' — complete' : ''}</p>
            </section>` : ''}
            <section class="neoterra-player-card">
                <h5>Agenda</h5>
                <p>${escapeHtml(sheet.agenda || 'No agenda recorded.')}</p>
            </section>
        </div>

        <div class="neoterra-player-grid">
            <section class="neoterra-player-card">
                <h5>${escapeHtml(sheet.labels.skills)}</h5>
                ${listMarkup(sheet.shownSkills ?? sheet.skills)}
            </section>
            <section class="neoterra-player-card">
                <h5>Traits</h5>
                ${listMarkup(sheet.traits)}
            </section>
            <section class="neoterra-player-card">
                <h5>Goals</h5>
                ${listMarkup(sheet.goals)}
            </section>
        </div>

        ${trainingMarkup(sheet.training)}

        <section class="neoterra-player-card" data-neoterra-player-powers>
            <h5>Powers</h5>
            ${powersMarkup(sheet.powers)}
        </section>

        <div class="neoterra-player-grid">
            <section class="neoterra-player-card" data-neoterra-player-injuries>
                <h5>Injuries</h5>
                ${listMarkup(sheet.injuries, 'No injuries.')}
            </section>
            <section class="neoterra-player-card" data-neoterra-player-carrying>
                <h5>Carrying</h5>
                ${carryingMarkup(sheet.carrying)}
            </section>
        </div>

        <section class="neoterra-player-card">
            <h5>${escapeHtml(sheet.labels.relationships)}</h5>
            ${relationshipsMarkup(sheet.relationships)}
        </section>

        ${editable ? `
        <form class="neoterra-player-edit" data-neoterra-player-edit>
            <h5>Manual sheet edit</h5>
            <p class="neoterra-hint">Manual edits are marked and protected from the next tracker pass.</p>
            <div class="neoterra-settings-grid">
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.stamina)} current</span>
                    <input type="number" min="0" step="1" data-neoterra-player-input="stamina.current"
                        value="${sheet.resources[0].current}">
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.stamina)} max</span>
                    <input type="number" min="1" step="1" data-neoterra-player-input="stamina.max"
                        value="${sheet.resources[0].max}">
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.willpower)} current</span>
                    <input type="number" min="0" step="1" data-neoterra-player-input="willpower.current"
                        value="${sheet.resources[1].current}">
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.willpower)} max</span>
                    <input type="number" min="1" step="1" data-neoterra-player-input="willpower.max"
                        value="${sheet.resources[1].max}">
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.status)}</span>
                    <select data-neoterra-player-input="status">${statusOptions}</select>
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.corruption)} stage</span>
                    <input type="number" min="0" step="1" data-neoterra-player-input="corruption.stage"
                        value="${sheet.corruption.stage}">
                </label>
                <label class="neoterra-field">
                    <span>${escapeHtml(sheet.labels.corruption)} progress</span>
                    <input type="number" min="0" max="100" step="1" data-neoterra-player-input="corruption.progress"
                        value="${sheet.corruption.progress}">
                </label>
                <label class="neoterra-field">
                    <span>Outfit</span>
                    <input type="text" data-neoterra-player-input="outfit"
                        value="${escapeHtml(sheet.outfit)}">
                </label>
                <label class="neoterra-field neoterra-field-wide">
                    <span>Skills (comma separated)</span>
                    <input type="text" data-neoterra-player-input="skills"
                        value="${escapeHtml(sheet.skills.join(', '))}">
                </label>
                <label class="neoterra-field neoterra-field-wide">
                    <span>Injuries (comma separated)</span>
                    <input type="text" data-neoterra-player-input="injuries"
                        value="${escapeHtml(sheet.injuries.join(', '))}">
                </label>
                <label class="neoterra-field neoterra-field-wide">
                    <span>Notes</span>
                    <textarea rows="2" data-neoterra-player-input="notes">${escapeHtml(sheet.notes)}</textarea>
                </label>
            </div>
            ${sheet.manualEditPaths.length > 0
                ? `<p class="neoterra-hint">Manual-protected: ${escapeHtml(sheet.manualEditPaths.join(', '))}</p>`
                : ''}
            <div class="neoterra-settings-actions">
                <button type="submit" class="menu_button neoterra-primary">Save manual edit</button>
            </div>
        </form>` : ''}
    </section>`;
}

function parseManualValue(path, raw) {
    if (path === 'skills' || path === 'injuries' || path === 'traits' || path === 'goals') {
        return String(raw ?? '')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
    }
    if (path === 'stamina.current' || path === 'stamina.max'
        || path === 'willpower.current' || path === 'willpower.max'
        || path === 'corruption.stage' || path === 'corruption.progress') {
        const number = Number(raw);
        if (!Number.isFinite(number)) {
            throw new Error(`${path} requires a number`);
        }
        return number;
    }
    return String(raw ?? '');
}

function currentFieldValue(sheet, path) {
    if (path === 'stamina.current' || path === 'stamina.max') {
        return sheet.resources[0]?.[path === 'stamina.current' ? 'current' : 'max'];
    }
    if (path === 'willpower.current' || path === 'willpower.max') {
        return sheet.resources[1]?.[path === 'willpower.current' ? 'current' : 'max'];
    }
    if (path === 'status') {
        return sheet.statusChips[0]?.label ?? 'active';
    }
    if (path === 'corruption.stage') {
        return sheet.corruption.stage;
    }
    if (path === 'corruption.progress') {
        return sheet.corruption.progress;
    }
    if (path === 'skills') {
        return sheet.skills;
    }
    if (path === 'injuries') {
        return sheet.injuries;
    }
    if (path === 'traits') {
        return sheet.traits;
    }
    if (path === 'goals') {
        return sheet.goals;
    }
    if (path === 'outfit') {
        return sheet.outfit;
    }
    if (path === 'notes') {
        return sheet.notes;
    }
    return undefined;
}

function sameFieldValue(current, next) {
    if (Array.isArray(current) || Array.isArray(next)) {
        return JSON.stringify(asArray(current)) === JSON.stringify(asArray(next));
    }
    if (typeof current === 'number' || typeof next === 'number') {
        return Number(current) === Number(next);
    }
    return String(current ?? '') === String(next ?? '');
}

/**
 * Mount the sheet into a container (the Player tab panel). The caller owns the
 * store and may call `refresh()` after any state change.
 */
export function mountPlayerPanel({
    root,
    store,
    season = null,
    registry = null,
    ctx = null,
    onChange = null,
    onTrainingAction = null,
} = {}) {
    if (!hasDom()) {
        return null;
    }
    if (!root) {
        throw new TypeError('mountPlayerPanel requires a root element');
    }
    if (!store || typeof store.get !== 'function') {
        throw new TypeError('mountPlayerPanel requires a WorldState store');
    }
    disposePlayerPanel();
    const controller = new AbortController();
    const state = {
        root,
        store,
        season,
        registry,
        onChange,
        controller,
        error: null,
    };
    mounted = state;

    const paint = () => {
        if (mounted !== state || !root.isConnected) {
            return;
        }
        const snapshot = store.get();
        const sheet = buildPlayerSheet({ state: snapshot, season, registry });
        root.innerHTML = `
            ${state.error ? `<p class="neoterra-error" role="alert">${escapeHtml(state.error)}</p>` : ''}
            ${renderPlayerPanelMarkup(sheet, { editable: Boolean(sheet) })}`;
    };

    root.addEventListener('submit', (event) => {
        if (!event.target.matches?.('[data-neoterra-player-edit]')) {
            return;
        }
        event.preventDefault();
        state.error = null;
        try {
            const sheet = buildPlayerSheet({ state: store.get(), season, registry });
            const inputs = [...root.querySelectorAll('[data-neoterra-player-input]')];
            let edits = 0;
            for (const input of inputs) {
                const path = input.dataset.neoterraPlayerInput;
                const value = parseManualValue(path, input.value);
                if (sameFieldValue(currentFieldValue(sheet, path), value)) {
                    continue;
                }
                applyManualPlayerEdit(store, {
                    path,
                    value,
                    reason: 'manual sheet edit',
                });
                edits += 1;
            }
            paint();
            if (edits > 0) {
                onChange?.(store.get());
            }
        } catch (error) {
            state.error = error?.message ?? String(error);
            logger.warn('Manual player edit failed', error);
            paint();
        }
    }, { signal: controller.signal });

    root.addEventListener('click', (event) => {
        const training = event.target.closest?.('[data-neoterra-training-action]');
        if (training) {
            Promise.resolve(onTrainingAction?.(training.dataset.neoterraTrainingAction))
                .catch((error) => logger.warn('Training action failed', error))
                .finally(() => paint());
            return;
        }
        if (event.target.closest?.('[data-neoterra-player-refresh]')) {
            paint();
        }
    }, { signal: controller.signal });

    paint();
    void initAvatars({ registry, ctx }).then(() => paint()).catch(() => {});
    return {
        refresh: paint,
        getSheet: () => buildPlayerSheet({ state: store.get(), season, registry }),
    };
}

export function refreshPlayerPanel() {
    if (!mounted) {
        return null;
    }
    const snapshot = mounted.store.get();
    const sheet = buildPlayerSheet({
        state: snapshot,
        season: mounted.season,
        registry: mounted.registry,
    });
    mounted.root.innerHTML = renderPlayerPanelMarkup(sheet, { editable: Boolean(sheet) });
    return sheet;
}

export function disposePlayerPanel() {
    if (!mounted) {
        return;
    }
    mounted.controller?.abort();
    if (mounted.root?.isConnected) {
        mounted.root.innerHTML = '';
    }
    mounted = null;
}
