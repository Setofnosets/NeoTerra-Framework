/**
 * Codex: the "Corruption methods" section (phase 5, step 8). Pure view
 * helpers: the panel a character's page shows, its markup and the form
 * fields. The wiring (clicks, store writes) lives in `codex.js`.
 *
 * Shipped methods (`data/corruption/methods.json`) are read-only; methods
 * added in play (`flags.methods`) can be edited, deleted and exported. Both
 * export through "Copy as JSON" in the shipped file's shape (no `origin`).
 */

import { CONVERSION_FORM_KINDS } from '../core/phase5-contract.js';
import { allMethods, methodsOwnedBy } from '../data/methods.js';
import { methodExportJson, methodToFormFields } from '../flows/methods.js';

function esc(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function characterName(state, id) {
    return state?.characters?.[id]?.displayName ?? id;
}

/** Known characters a cure can come from: `{ id, name }`, owner excluded. */
export function methodCureChoices(state, ownerId = null) {
    return Object.entries(state?.characters ?? {})
        .filter(([id]) => id !== ownerId)
        .map(([id, character]) => ({ id, name: character?.displayName ?? id }));
}

/** The panel for one owner: their methods, each marked read-only when shipped. */
export function buildMethodsPanel(state, ownerId, ownerName = null, shipped) {
    const all = shipped === undefined ? allMethods(state) : allMethods(state, shipped);
    const chatIds = new Set((Array.isArray(state?.flags?.methods) ? state.flags.methods : [])
        .map((entry) => entry?.id).filter(Boolean));
    return {
        ownerId,
        ownerName: ownerName ?? characterName(state, ownerId),
        methods: methodsOwnedBy(all, ownerId).map((method) => ({
            ...method,
            readOnly: method.origin !== 'chat' && !chatIds.has(method.id),
            cureNames: (method.cure?.byIds ?? []).map((id) => characterName(state, id)),
        })),
    };
}

/** The text "Copy as JSON" puts on the clipboard: the shipped file's shape. */
export function methodCopyText(state, methodId, shipped) {
    const all = shipped === undefined ? allMethods(state) : allMethods(state, shipped);
    const method = all.find((entry) => entry.id === methodId);
    return method ? methodExportJson(method) : null;
}

/** Starting form for "Add a method". */
export function emptyMethodFormState(ownerId) {
    return { ownerId, editingId: null, fields: methodToFormFields(null), errors: [] };
}

export function editMethodFormState(ownerId, method) {
    return { ownerId, editingId: method.id, fields: methodToFormFields(method), errors: [] };
}

function renderMethodItem(method) {
    const stages = method.stageWords.join(' > ');
    const cure = method.cure
        ? `${esc(method.cure.how)}${method.cureNames.length > 0 ? ` (${esc(method.cureNames.join(', '))})` : ''}`
        : 'No cure.';
    return `<li class="neoterra-method" data-neoterra-method="${esc(method.id)}">
        <div class="neoterra-method-head">
            <strong>${esc(method.name)}</strong>
            <span class="neoterra-badge ${method.readOnly ? '' : 'neoterra-badge-warning'}">${method.readOnly ? 'Shipped' : 'Added in play'}</span>
        </div>
        <p>${esc(method.how)}</p>
        ${method.requirements ? `<p class="neoterra-hint">Needs: ${esc(method.requirements)}</p>` : ''}
        <p class="neoterra-hint">Victims become (${esc(method.becomes.formKind)}): ${esc(method.becomes.text) || 'unspecified'}</p>
        <p class="neoterra-hint">Cure: ${cure}</p>
        <p class="neoterra-hint">Stages: ${esc(stages)}</p>
        <div class="neoterra-method-actions">
            <button type="button" class="menu_button" data-neoterra-method-copy="${esc(method.id)}">Copy as JSON</button>
            ${method.readOnly ? '' : `<button type="button" class="menu_button" data-neoterra-method-edit="${esc(method.id)}" data-neoterra-method-owner="${esc(method.ownerId)}">Edit</button>
            <button type="button" class="menu_button" data-neoterra-method-delete="${esc(method.id)}">Delete</button>`}
        </div>
    </li>`;
}

function renderMethodForm(form, choices) {
    const f = form.fields;
    const words = Array.isArray(f.stageWords) ? f.stageWords : ['', '', ''];
    const cureBy = new Set(f.cureBy ?? []);
    return `<form class="neoterra-method-form" data-neoterra-method-form data-neoterra-method-form-owner="${esc(form.ownerId)}" novalidate>
        <h6>${form.editingId ? 'Edit method' : 'Add a method'}</h6>
        ${form.errors.length > 0 ? `<ul class="neoterra-error" role="alert">${form.errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>` : ''}
        <label class="neoterra-field"><span>Name</span>
            <input type="text" maxlength="60" data-neoterra-method-field="name" value="${esc(f.name)}"></label>
        <label class="neoterra-field"><span>How it works</span>
            <textarea rows="3" maxlength="400" data-neoterra-method-field="how">${esc(f.how)}</textarea></label>
        <label class="neoterra-field"><span>Requirements</span>
            <textarea rows="2" maxlength="240" data-neoterra-method-field="requirements">${esc(f.requirements)}</textarea></label>
        <label class="neoterra-field"><span>Victims become</span>
            <select data-neoterra-method-field="formKind">${CONVERSION_FORM_KINDS.map((kind) => `<option value="${esc(kind)}"${kind === f.formKind ? ' selected' : ''}>${esc(kind)}</option>`).join('')}</select></label>
        <label class="neoterra-field"><span>What they become, in words</span>
            <textarea rows="2" maxlength="280" data-neoterra-method-field="becomesText">${esc(f.becomesText)}</textarea></label>
        <label class="neoterra-field"><span>Cured by (pick who)</span>
            <select multiple size="4" data-neoterra-method-field="cureBy">${choices.map((choice) => `<option value="${esc(choice.id)}"${cureBy.has(choice.id) ? ' selected' : ''}>${esc(choice.name)}</option>`).join('')}</select></label>
        <label class="neoterra-field"><span>How the cure works</span>
            <textarea rows="2" maxlength="240" data-neoterra-method-field="cureHow">${esc(f.cureHow)}</textarea></label>
        <label class="neoterra-method-nocure"><input type="checkbox" data-neoterra-method-field="noCure"${f.noCure ? ' checked' : ''}> No cure</label>
        <fieldset class="neoterra-method-stages"><legend>Stage words (mildest first)</legend>
            ${[0, 1, 2].map((index) => `<input type="text" maxlength="24" aria-label="Stage ${index + 1} word" data-neoterra-method-field="stageWord${index}" value="${esc(words[index] ?? '')}">`).join('')}
        </fieldset>
        <div class="neoterra-method-actions">
            <button type="submit" class="menu_button neoterra-primary" data-neoterra-method-save>Save method</button>
            <button type="button" class="menu_button" data-neoterra-method-cancel>Cancel</button>
        </div>
    </form>`;
}

/**
 * The section markup. `form` is the open editor state (or null); it shows
 * under the owner it belongs to only. `choices` are the cure candidates.
 */
export function renderMethodsSection(panel, { form = null, choices = [], title = 'Corruption methods' } = {}) {
    if (!panel?.ownerId) return '';
    const open = form && form.ownerId === panel.ownerId ? form : null;
    return `<section class="neoterra-codex-section neoterra-methods" data-neoterra-methods="${esc(panel.ownerId)}">
        <h5>${esc(title)}</h5>
        ${panel.methods.length > 0
            ? `<ul class="neoterra-method-list">${panel.methods.map(renderMethodItem).join('')}</ul>`
            : `<p class="neoterra-empty">${esc(panel.ownerName)} has no corruption method yet.</p>`}
        ${open ? renderMethodForm(open, choices.filter((choice) => choice.id !== panel.ownerId)) : `<button type="button" class="menu_button" data-neoterra-method-add="${esc(panel.ownerId)}">Add a method</button>`}
    </section>`;
}

/** Editor fields read from a flat `{ fieldName: value }` map (the DOM reader builds it). */
export function methodFieldsFromValues(values = {}) {
    return {
        name: values.name ?? '',
        how: values.how ?? '',
        requirements: values.requirements ?? '',
        formKind: values.formKind ?? '',
        becomesText: values.becomesText ?? '',
        cureBy: Array.isArray(values.cureBy) ? values.cureBy : [],
        cureHow: values.cureHow ?? '',
        noCure: values.noCure === true,
        stageWords: [values.stageWord0 ?? '', values.stageWord1 ?? '', values.stageWord2 ?? ''],
    };
}
