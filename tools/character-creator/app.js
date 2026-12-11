/**
 * Neo Terra character creator — page controller.
 *
 * Inlined by tools/build-creator.mjs next to core.js; every core export is in
 * scope here. No frameworks: state lives in `project`, the editor re-renders on
 * structural changes and only the preview re-renders while typing.
 */

import {
    FIELDS, FORM_KINDS, PROJECT_FORMAT, createProject, createSeasonLayer, createFormLayer, normalizeProject,
    resolveCharacter, compileCard, cardFileInfo, lintCard, assembleDescription, importCard, diffLayer,
    embedCardInPng, readCardFromPng, buildDraftPrompt, buildDraftRequest, readDraftResponse, emptyLayer,
} from './core.js';

const DATA = JSON.parse(document.getElementById('nt-data').textContent);
const STORAGE_KEY = 'neoterra-creator-project';
const SETTINGS_KEY = 'neoterra-creator-ai';

const $ = (selector, root = document) => root.querySelector(selector);

let project = loadStoredProject();
let selection = { kind: 'base', id: null };
let previewSeasonId = DATA.seasons.find((season) => season.playable !== false)?.id ?? null;
let aiSettings = loadAiSettings();
let saveTimer = null;

function loadStoredProject() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            return normalizeProject(JSON.parse(raw));
        }
    } catch {
        // Fall through to a fresh project.
    }
    return createProject();
}

function loadAiSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY) ?? sessionStorage.getItem(SETTINGS_KEY);
        if (raw) {
            return { provider: 'anthropic', baseUrl: '', apiKey: '', model: 'claude-sonnet-5-5', remember: false, ...JSON.parse(raw) };
        }
    } catch {
        // ignore
    }
    return { provider: 'anthropic', baseUrl: '', apiKey: '', model: 'claude-sonnet-5-5', remember: false };
}

function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
            setStatus('Saved in this browser');
        } catch {
            setStatus('Could not autosave (storage full?). Use Save project.');
        }
    }, 400);
}

function setStatus(message) {
    const node = $('#status');
    if (node) {
        node.textContent = message;
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function seasonById(id) {
    return DATA.seasons.find((season) => season.id === id) ?? null;
}

function seasonTitle(id) {
    return seasonById(id)?.title ?? id;
}

function currentLayer() {
    if (selection.kind === 'season') {
        return project.seasons.find((season) => season.id === selection.id) ?? project.base;
    }
    if (selection.kind === 'form') {
        return project.forms.find((form) => form.id === selection.id) ?? project.base;
    }
    return project.base;
}

/** Season/form the preview and export use for the current selection. */
function currentTarget() {
    const layer = currentLayer();
    if (selection.kind === 'form') {
        return { seasonId: layer.seasonId, formId: layer.id };
    }
    if (selection.kind === 'season') {
        return { seasonId: layer.seasonId, formId: null };
    }
    return { seasonId: previewSeasonId, formId: null };
}

/** What this layer inherits: the character resolved without the layer itself. */
function inheritedCharacter() {
    if (selection.kind === 'base') {
        return null;
    }
    const layer = currentLayer();
    if (selection.kind === 'season') {
        return resolveCharacter(project, { seasonId: null });
    }
    const hasSeason = project.seasons.some((season) => season.seasonId === layer.seasonId);
    return resolveCharacter(project, { seasonId: hasSeason ? layer.seasonId : null });
}

// ---------------------------------------------------------------------------
// Sidebar

function renderSidebar() {
    const items = [];
    items.push(navItem('base', null, 'Base character', 'Stable core for every season'));
    for (const season of project.seasons) {
        items.push(navItem('season', season.id, seasonTitle(season.seasonId), `${countOverrides(season)} change(s)`));
        for (const form of project.forms.filter((entry) => entry.seasonId === season.seasonId)) {
            items.push(navItem('form', form.id, form.name || `${form.kind} form`, `${form.kind} · ${countOverrides(form)} change(s)`, true));
        }
    }
    for (const form of project.forms.filter((entry) => !project.seasons.some((season) => season.seasonId === entry.seasonId))) {
        items.push(navItem('form', form.id, form.name || `${form.kind} form`, `${form.kind} · ${seasonTitle(form.seasonId)}`, true));
    }
    const usedSeasons = new Set(project.seasons.map((season) => season.seasonId));
    const seasonOptions = DATA.seasons
        .filter((season) => !usedSeasons.has(season.id))
        .map((season) => `<option value="${escapeHtml(season.id)}">${escapeHtml(season.title)}</option>`)
        .join('');
    const formSeasonOptions = DATA.seasons
        .map((season) => `<option value="${escapeHtml(season.id)}">${escapeHtml(season.title)}</option>`)
        .join('');
    $('#sidebar').innerHTML = `
        <div class="identity">
            <div class="portrait" id="portrait-preview">${project.portrait ? `<img alt="" src="${escapeHtml(project.portrait)}">` : `<span>${escapeHtml(initials())}</span>`}</div>
            <div>
                <div class="char-name">${escapeHtml(project.name || 'New character')}</div>
                <div class="char-code">${escapeHtml(project.codename || 'no codename')}</div>
            </div>
        </div>
        <nav class="layers">${items.join('')}</nav>
        <div class="add-block">
            <label>Add a season version
                <span class="row"><select id="add-season">${seasonOptions || '<option value="">All seasons added</option>'}</select><button type="button" id="add-season-btn" ${seasonOptions ? '' : 'disabled'}>Add</button></span>
            </label>
            <label>Add a form
                <span class="stack"><select id="add-form-kind">${FORM_KINDS.map((kind) => `<option>${kind}</option>`).join('')}</select><span class="row"><select id="add-form-season">${formSeasonOptions}</select><button type="button" id="add-form-btn">Add</button></span></span>
            </label>
        </div>`;
    $('#sidebar').querySelectorAll('[data-nav]').forEach((button) => {
        button.addEventListener('click', () => {
            selection = { kind: button.dataset.nav, id: button.dataset.id || null };
            renderAll();
        });
    });
    $('#add-season-btn')?.addEventListener('click', () => {
        const seasonId = $('#add-season').value;
        if (!seasonId) {
            return;
        }
        const layer = createSeasonLayer(seasonId);
        project.seasons.push(layer);
        project.seasons.sort((a, b) => DATA.seasons.findIndex((s) => s.id === a.seasonId) - DATA.seasons.findIndex((s) => s.id === b.seasonId));
        selection = { kind: 'season', id: layer.id };
        persist();
        renderAll();
    });
    $('#add-form-btn')?.addEventListener('click', () => {
        const layer = createFormLayer({ seasonId: $('#add-form-season').value, kind: $('#add-form-kind').value });
        project.forms.push(layer);
        selection = { kind: 'form', id: layer.id };
        persist();
        renderAll();
    });
}

function navItem(kind, id, title, subtitle, nested = false) {
    const active = selection.kind === kind && (selection.id ?? null) === (id ?? null);
    return `<button type="button" class="nav-item${active ? ' active' : ''}${nested ? ' nested' : ''}" data-nav="${kind}" data-id="${escapeHtml(id ?? '')}">
        <span class="nav-title">${escapeHtml(title)}</span><span class="nav-sub">${escapeHtml(subtitle)}</span></button>`;
}

function countOverrides(layer) {
    return Object.values(layer.fields ?? {}).filter((value) => String(value ?? '').trim()).length
        + (layer.newAbilities?.trim() ? 1 : 0)
        + Object.values(layer.card ?? {}).filter((value) => String(value ?? '').trim()).length
        + (layer.relationships?.length ?? 0) + (layer.counters?.length ?? 0) + (layer.events?.length ?? 0) + (layer.custom?.length ?? 0);
}

function initials() {
    const source = project.codename || project.name || '?';
    return source.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0].toUpperCase()).join('');
}

// ---------------------------------------------------------------------------
// Editor

function aiButton(target) {
    return aiSettings.apiKey ? `<button type="button" class="ai-btn" data-ai="${escapeHtml(target)}" title="Draft or rewrite with AI">✨ Draft</button>` : '';
}

function fieldBlock({ key, label, hint, rows, value, inherited, path, sensitive }) {
    const overridden = inherited !== null && String(value ?? '').trim().length > 0;
    const badge = inherited === null ? '' : overridden
        ? '<span class="badge changed">changed here</span><button type="button" class="link-btn" data-clear="' + escapeHtml(path) + '">reset to inherited</button>'
        : (inherited ? '<span class="badge inherit">inherited</span>' : '');
    const placeholder = inherited ? inherited : (hint ?? '');
    return `<div class="field${sensitive ? ' sensitive' : ''}">
        <div class="field-head"><label for="f-${escapeHtml(path)}">${escapeHtml(label)}</label>${badge}${aiButton(path)}</div>
        <textarea id="f-${escapeHtml(path)}" rows="${rows}" data-path="${escapeHtml(path)}"${inherited ? ' data-inherited="1"' : ''} placeholder="${escapeHtml(placeholder)}">${escapeHtml(value ?? '')}</textarea>
    </div>`;
}

function namedList(kind, title, help, items, keyName, keyLabel) {
    const rows = items.map((item, index) => `<div class="list-item">
        <div class="row"><input type="text" data-list="${kind}" data-index="${index}" data-prop="${keyName}" value="${escapeHtml(item[keyName] ?? '')}" placeholder="${escapeHtml(keyLabel)}"><button type="button" class="link-btn danger" data-remove="${kind}" data-index="${index}">Remove</button></div>
        <textarea rows="3" data-list="${kind}" data-index="${index}" data-prop="text" placeholder="Leave empty in a season or form to remove an inherited entry">${escapeHtml(item.text ?? '')}</textarea>
    </div>`).join('');
    return `<section class="group">
        <div class="group-head"><h3>${escapeHtml(title)}</h3><button type="button" data-add="${kind}">Add</button></div>
        <p class="help">${help}</p>${rows}</section>`;
}

function renderEditor() {
    const layer = currentLayer();
    const inherited = inheritedCharacter();
    const isBase = selection.kind === 'base';
    const parts = [];

    if (isBase) {
        parts.push(`<section class="group">
            <h2>Base character</h2>
            <p class="help">The stable core: who this person is in every season. Season versions and forms only store what changes.</p>
            <div class="grid2">
                <label>Name<input type="text" data-project="name" value="${escapeHtml(project.name)}" placeholder="Bai Laohu"></label>
                <label>Codename<input type="text" data-project="codename" value="${escapeHtml(project.codename)}" placeholder="Ivory Empress"></label>
                <label>Creator<input type="text" data-project="creator" value="${escapeHtml(project.creator)}"></label>
                <label>Tags (comma separated)<input type="text" data-project="tags" value="${escapeHtml(project.tags.join(', '))}"></label>
            </div>
            <div class="row portrait-row"><label class="file-btn">Portrait…<input type="file" id="portrait-input" accept="image/*" hidden></label>${project.portrait ? '<button type="button" class="link-btn" id="portrait-clear">Remove portrait</button>' : '<span class="help">Used for the PNG card. Without one, the PNG gets an initials placeholder.</span>'}</div>
        </section>`);
    } else if (selection.kind === 'season') {
        const season = seasonById(layer.seasonId);
        parts.push(`<section class="group">
            <div class="group-head"><h2>${escapeHtml(season?.title ?? layer.seasonId)}</h2><button type="button" class="link-btn danger" id="delete-layer">Delete season version</button></div>
            <p class="help">${escapeHtml(season?.era ?? '')}${season?.premise ? ` · ${escapeHtml(season.premise)}` : ''}</p>
            <p class="help">Fill in only what is different in this season. Empty fields inherit the base (shown greyed out).</p>
        </section>`);
    } else {
        parts.push(`<section class="group">
            <div class="group-head"><h2>${escapeHtml(layer.name || 'Unnamed form')}</h2><button type="button" class="link-btn danger" id="delete-layer">Delete form</button></div>
            <div class="grid2">
                <label>Form name<input type="text" data-layer-prop="name" value="${escapeHtml(layer.name)}" placeholder="Blood Bride"></label>
                <label>Kind<select data-layer-prop="kind">${FORM_KINDS.map((kind) => `<option${kind === layer.kind ? ' selected' : ''}>${kind}</option>`).join('')}</select></label>
                <label>Season<select data-layer-prop="seasonId">${DATA.seasons.map((season) => `<option value="${escapeHtml(season.id)}"${season.id === layer.seasonId ? ' selected' : ''}>${escapeHtml(season.title)}</option>`).join('')}</select></label>
            </div>
            <p class="help">A form inherits from this season's version (or the base). Fill in what the transformation changes.</p>
        </section>`);
    }

    const header = FIELDS.filter((field) => field.header);
    const body = FIELDS.filter((field) => !field.header);
    const block = (field) => {
        const blockHtml = fieldBlock({
            ...field,
            value: layer.fields?.[field.key] ?? '',
            inherited: inherited ? inherited.fields[field.key] ?? '' : null,
            path: `fields.${field.key}`,
        });
        if (field.key === 'abilities' && !isBase) {
            return blockHtml + fieldBlock({
                label: 'New Abilities (this season)',
                hint: 'Powers gained since the base. When set, the card shows the inherited powers as Original Abilities and these as New Abilities, like the Season 4 cards.',
                rows: 4,
                value: layer.newAbilities ?? '',
                inherited: inherited ? inherited.newAbilities : null,
                path: 'newAbilities',
            });
        }
        return blockHtml;
    };
    parts.push(`<section class="group"><h3>Header</h3><div class="grid2">${header.map(block).join('')}</div></section>`);
    parts.push(`<section class="group"><h3>Sections</h3>${body.map(block).join('')}</section>`);

    parts.push(namedList('relationships', 'Relationships', 'Becomes <code>Relationship with &lt;name&gt;:</code>. Name an existing character so the game can link them.', layer.relationships, 'with', 'Character name, e.g. Crimson Crush'));
    parts.push(namedList('counters', 'Matchups and counters', 'How this character answers a specific kind of opponent, e.g. <code>Draconic Countermeasures</code>.', layer.counters, 'label', 'Section label, e.g. Draconic Countermeasures'));
    parts.push(namedList('events', isBase ? 'History events' : 'Timeline events this season', 'Dated events placed after Background, e.g. <code>Going Public</code> (December 2041).', layer.events, 'label', 'Event label, e.g. Going Public'));
    parts.push(namedList('custom', 'Other sections', 'Any other labelled section. Unknown labels show in the Codex as extras.', layer.custom, 'label', 'Label'));

    const cardField = (key, label, rows, hint) => fieldBlock({
        label,
        hint,
        rows,
        value: layer.card?.[key] ?? '',
        inherited: inherited ? inherited.card[key] ?? '' : null,
        path: `card.${key}`,
    });
    parts.push(`<section class="group"><h3>Card text</h3>
        ${cardField('intro', 'Opening line', 2, 'Leave empty for the default: {{char}} is Name, a supervillainess known as Codename.')}
        ${cardField('scenario', 'Scenario', 5, 'Season 4 cards use "Current Events: …". The attached cards use a short dossier of the rival here.')}
        ${cardField('firstMes', 'First message', 8, 'Scene prose only, no card sections.')}
        ${cardField('mesExample', 'Example messages', 5, '<START>\n{{user}}: …\n{{char}}: …')}
        ${cardField('creatorNotes', 'Creator notes', 3, '')}
        <div class="field"><div class="field-head"><label for="f-greetings">Alternate greetings</label>${inherited && inherited.alternateGreetings.length ? `<span class="badge inherit">${inherited.alternateGreetings.length} inherited</span>` : ''}</div>
        <textarea id="f-greetings" rows="4" data-greetings="1" placeholder="Separate greetings with a line containing only ---">${escapeHtml((layer.alternateGreetings ?? []).join('\n---\n'))}</textarea></div>
    </section>`);

    const target = currentTarget();
    const seasonLore = seasonById(target.seasonId)?.lorebook ?? [];
    const loreRows = (layer.lorebook?.entries ?? []).map((entry, index) => `<div class="list-item">
        <div class="row"><input type="text" data-lore="${index}" data-prop="keys" value="${escapeHtml((entry.keys ?? []).join(', '))}" placeholder="Trigger keys, comma separated"><label class="check"><input type="checkbox" data-lore="${index}" data-prop="constant"${entry.constant ? ' checked' : ''}> always on</label><button type="button" class="link-btn danger" data-lore-remove="${index}">Remove</button></div>
        <textarea rows="3" data-lore="${index}" data-prop="content">${escapeHtml(entry.content ?? '')}</textarea></div>`).join('');
    parts.push(`<section class="group">
        <div class="group-head"><h3>Lorebook</h3><button type="button" id="lore-add">Add entry</button></div>
        <label class="check"><input type="checkbox" id="lore-defaults"${layer.lorebook?.useSeasonDefaults !== false ? ' checked' : ''}> Include the season's shared entries (${seasonLore.length} for ${escapeHtml(seasonById(target.seasonId)?.title ?? 'no season')}: ${escapeHtml(seasonLore.map((entry) => entry.keys[0]).join(', ') || 'none')})</label>
        ${loreRows}
    </section>`);

    $('#editor').innerHTML = parts.join('');
    bindEditor();
}

function setPath(target, path, value) {
    const [head, key] = path.split('.');
    if (!key) {
        target[head] = value;
        return;
    }
    target[head] = target[head] ?? {};
    target[head][key] = value;
}

function bindEditor() {
    const editor = $('#editor');
    const layer = currentLayer();
    editor.querySelectorAll('textarea[data-path]').forEach((node) => {
        node.addEventListener('input', () => {
            setPath(layer, node.dataset.path, node.value);
            updateBadge(node);
            changed(false);
            renderSidebar();
        });
        autosize(node);
    });
    editor.querySelectorAll('[data-project]').forEach((node) => {
        node.addEventListener('input', () => {
            const key = node.dataset.project;
            project[key] = key === 'tags' ? node.value.split(',').map((tag) => tag.trim()).filter(Boolean) : node.value;
            changed(false);
            renderSidebar();
        });
    });
    editor.querySelectorAll('[data-layer-prop]').forEach((node) => {
        if (node.tagName === 'SELECT') {
            node.addEventListener('change', () => {
                layer[node.dataset.layerProp] = node.value;
                changed(true);
            });
            return;
        }
        node.addEventListener('input', () => {
            layer[node.dataset.layerProp] = node.value;
            changed(false);
            renderSidebar();
        });
    });
    editor.querySelectorAll('[data-clear]').forEach((node) => {
        node.addEventListener('click', () => {
            setPath(layer, node.dataset.clear, '');
            changed(true);
        });
    });
    editor.querySelectorAll('[data-add]').forEach((node) => {
        node.addEventListener('click', () => {
            const kind = node.dataset.add;
            layer[kind] = layer[kind] ?? [];
            layer[kind].push(kind === 'relationships' ? { with: '', text: '' } : { label: '', text: '' });
            changed(true);
        });
    });
    editor.querySelectorAll('[data-remove]').forEach((node) => {
        node.addEventListener('click', () => {
            layer[node.dataset.remove].splice(Number(node.dataset.index), 1);
            changed(true);
        });
    });
    editor.querySelectorAll('[data-list]').forEach((node) => {
        node.addEventListener('input', () => {
            layer[node.dataset.list][Number(node.dataset.index)][node.dataset.prop] = node.value;
            changed(false);
        });
    });
    const greetings = editor.querySelector('[data-greetings]');
    greetings?.addEventListener('input', () => {
        layer.alternateGreetings = greetings.value.split(/\n-{3,}\n/).map((entry) => entry.trim()).filter(Boolean);
        changed(false);
    });
    $('#lore-defaults')?.addEventListener('change', (event) => {
        layer.lorebook = layer.lorebook ?? { useSeasonDefaults: true, entries: [] };
        layer.lorebook.useSeasonDefaults = event.target.checked;
        changed(false);
    });
    $('#lore-add')?.addEventListener('click', () => {
        layer.lorebook = layer.lorebook ?? { useSeasonDefaults: true, entries: [] };
        layer.lorebook.entries.push({ keys: [], content: '', constant: false });
        changed(true);
    });
    editor.querySelectorAll('[data-lore]').forEach((node) => {
        const handler = () => {
            const entry = layer.lorebook.entries[Number(node.dataset.lore)];
            if (node.dataset.prop === 'keys') {
                entry.keys = node.value.split(',').map((key) => key.trim()).filter(Boolean);
            } else if (node.dataset.prop === 'constant') {
                entry.constant = node.checked;
            } else {
                entry.content = node.value;
            }
            changed(false);
        };
        node.addEventListener(node.type === 'checkbox' ? 'change' : 'input', handler);
    });
    editor.querySelectorAll('[data-lore-remove]').forEach((node) => {
        node.addEventListener('click', () => {
            layer.lorebook.entries.splice(Number(node.dataset.loreRemove), 1);
            changed(true);
        });
    });
    $('#delete-layer')?.addEventListener('click', () => {
        openConfirm('Delete this version? This cannot be undone (except by reopening a saved project file).', () => {
            if (selection.kind === 'season') {
                project.seasons = project.seasons.filter((season) => season.id !== selection.id);
            } else {
                project.forms = project.forms.filter((form) => form.id !== selection.id);
            }
            selection = { kind: 'base', id: null };
            changed(true);
        });
    });
    $('#portrait-input')?.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (file) {
            project.portrait = await downscaleImage(file, 1024);
            changed(true);
        }
    });
    $('#portrait-clear')?.addEventListener('click', () => {
        project.portrait = null;
        changed(true);
    });
    editor.querySelectorAll('[data-ai]').forEach((node) => {
        node.addEventListener('click', () => runDraft(node.dataset.ai, node));
    });
}

/** Keep a field's inherited/changed badge in step while typing, without a re-render. */
function updateBadge(node) {
    if (selection.kind === 'base') {
        return;
    }
    const head = node.closest('.field')?.querySelector('.field-head');
    if (!head) {
        return;
    }
    head.querySelectorAll('.badge, [data-clear]').forEach((element) => element.remove());
    const label = head.querySelector('label');
    if (node.value.trim()) {
        label.insertAdjacentHTML('afterend', `<span class="badge changed">changed here</span><button type="button" class="link-btn" data-clear="${escapeHtml(node.dataset.path)}">reset to inherited</button>`);
        head.querySelector('[data-clear]').addEventListener('click', () => {
            setPath(currentLayer(), node.dataset.path, '');
            changed(true);
        });
    } else if (node.dataset.inherited) {
        label.insertAdjacentHTML('afterend', '<span class="badge inherit">inherited</span>');
    }
}

function autosize(node) {
    const resize = () => {
        node.style.height = 'auto';
        node.style.height = `${Math.min(600, node.scrollHeight + 2)}px`;
    };
    node.addEventListener('input', resize);
    requestAnimationFrame(resize);
}

function changed(structural) {
    persist();
    if (structural) {
        renderAll();
    } else {
        renderPreview();
    }
}

// ---------------------------------------------------------------------------
// Preview and export

function renderPreview() {
    const target = currentTarget();
    const issues = lintCard(project, { ...target, data: DATA });
    const character = resolveCharacter(project, target);
    const description = assembleDescription(character);
    const file = cardFileInfo(project, { ...target, data: DATA });
    const seasonSelect = selection.kind === 'base'
        ? `<label>Preview as<select id="preview-season"><option value="">No season (base only)</option>${DATA.seasons.map((season) => `<option value="${escapeHtml(season.id)}"${season.id === previewSeasonId ? ' selected' : ''}>${escapeHtml(season.title)}</option>`).join('')}</select></label>`
        : '';
    const icon = { error: '⛔', warn: '⚠️', info: 'ℹ️' };
    $('#preview').innerHTML = `
        <div class="preview-head">
            ${seasonSelect}
            <div class="file-info"><div><span class="muted">File</span> <code>${escapeHtml(file.path)}</code></div>
            ${file.registryId ? `<div><span class="muted">Registry id</span> <code>${escapeHtml(file.registryId)}</code></div>` : ''}</div>
            <div class="row export-row">
                <button type="button" id="dl-json" class="primary">Download JSON</button>
                <button type="button" id="dl-png" class="primary">Download PNG</button>
                <button type="button" id="copy-desc">Copy description</button>
            </div>
        </div>
        <ul class="issues">${issues.length ? issues.map((issue) => `<li class="${issue.level}">${icon[issue.level]} ${escapeHtml(issue.message)}</li>`).join('') : '<li class="ok">✅ No issues found.</li>'}</ul>
        <h4>Description <span class="muted">(${description.length.toLocaleString('en-US')} chars)</span></h4>
        <pre class="desc">${escapeHtml(description)}</pre>
        ${character.card.scenario ? `<h4>Scenario</h4><pre class="desc">${escapeHtml(character.card.scenario)}</pre>` : ''}
        ${character.card.firstMes ? `<h4>First message</h4><pre class="desc">${escapeHtml(character.card.firstMes)}</pre>` : ''}`;
    $('#preview-season')?.addEventListener('change', (event) => {
        previewSeasonId = event.target.value || null;
        renderAll();
    });
    $('#dl-json').addEventListener('click', () => {
        const card = compileCard(project, { ...target, data: DATA });
        download(new Blob([`${JSON.stringify(card, null, 4)}\n`], { type: 'application/json' }), file.jsonName);
    });
    $('#dl-png').addEventListener('click', async () => {
        const card = compileCard(project, { ...target, data: DATA });
        const png = await portraitPng();
        download(new Blob([embedCardInPng(png, card)], { type: 'image/png' }), file.pngName);
    });
    $('#copy-desc').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(description);
            setStatus('Description copied');
        } catch {
            setStatus('Copy failed; select the text instead');
        }
    });
}

function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Downloaded ${name}`);
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not read the image.'));
        image.src = src;
    });
}

async function downscaleImage(file, max) {
    const url = URL.createObjectURL(file);
    try {
        const image = await loadImage(url);
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function portraitPng() {
    const canvas = document.createElement('canvas');
    if (project.portrait) {
        const image = await loadImage(project.portrait);
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
    } else {
        canvas.width = 400;
        canvas.height = 600;
        const context = canvas.getContext('2d');
        const gradient = context.createLinearGradient(0, 0, 400, 600);
        gradient.addColorStop(0, '#1b1440');
        gradient.addColorStop(1, '#0b2a3a');
        context.fillStyle = gradient;
        context.fillRect(0, 0, 400, 600);
        context.fillStyle = '#e9e6ff';
        context.textAlign = 'center';
        context.font = 'bold 140px system-ui, sans-serif';
        context.fillText(initials(), 200, 330);
        context.font = '28px system-ui, sans-serif';
        context.fillText(project.codename || project.name || '', 200, 420);
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Toolbar: projects, import, AI settings

function openConfirm(message, onYes) {
    const dialog = $('#confirm-dialog');
    $('#confirm-text').textContent = message;
    dialog.returnValue = '';
    dialog.onclose = () => {
        if (dialog.returnValue === 'yes') {
            onYes();
        }
    };
    dialog.showModal();
}

function bindToolbar() {
    $('#new-btn').addEventListener('click', () => {
        openConfirm('Start a new character? The current one stays only if you saved it as a project file.', () => {
            project = createProject();
            selection = { kind: 'base', id: null };
            changed(true);
        });
    });
    $('#save-btn').addEventListener('click', () => {
        const name = (project.codename || project.name || 'character').replace(/[\\/:*?"<>|]+/g, ' ').trim();
        download(new Blob([`${JSON.stringify(project, null, 2)}\n`], { type: 'application/json' }), `${name}.ntchar.json`);
    });
    $('#open-input').addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) {
            return;
        }
        try {
            project = normalizeProject(JSON.parse(await file.text()));
            selection = { kind: 'base', id: null };
            changed(true);
            setStatus(`Opened ${file.name}`);
        } catch (error) {
            setStatus(error.message);
        }
    });
    $('#import-input').addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) {
            return;
        }
        try {
            const card = /\.png$/i.test(file.name)
                ? readCardFromPng(new Uint8Array(await file.arrayBuffer()))
                : JSON.parse(await file.text());
            openImport(importCard(card), file.name);
        } catch (error) {
            setStatus(`Import failed: ${error.message}`);
        }
    });
    $('#ai-btn').addEventListener('click', openAiSettings);
}

function openImport(imported, fileName) {
    const dialog = $('#import-dialog');
    $('#import-title').textContent = `Import ${fileName}`;
    $('#import-season').innerHTML = DATA.seasons.map((season) => `<option value="${escapeHtml(season.id)}">${escapeHtml(season.title)}</option>`).join('');
    const guess = /season\s*(\d)/i.exec(fileName)?.[1];
    if (guess) {
        $('#import-season').value = `s${guess}`;
    }
    $('#import-form-kind').innerHTML = FORM_KINDS.map((kind) => `<option>${kind}</option>`).join('');
    dialog.returnValue = '';
    dialog.onclose = () => {
        const mode = dialog.returnValue;
        if (!mode) {
            return;
        }
        if (mode === 'base') {
            project = createProject({ name: imported.name, codename: imported.codename });
            project.tags = imported.tags;
            project.creator = imported.creator;
            project.base = { ...emptyLayer(), ...imported.layer, lorebook: { useSeasonDefaults: true, entries: [] } };
            selection = { kind: 'base', id: null };
        } else if (mode === 'season') {
            const seasonId = $('#import-season').value;
            project.seasons = project.seasons.filter((season) => season.seasonId !== seasonId);
            const layer = { ...createSeasonLayer(seasonId), ...diffLayer(project.base, imported.layer) };
            project.seasons.push(layer);
            selection = { kind: 'season', id: layer.id };
        } else if (mode === 'form') {
            const layer = {
                ...createFormLayer({ seasonId: $('#import-season').value, kind: $('#import-form-kind').value, name: imported.codename || imported.name }),
                ...diffLayer(resolveFlatLayer($('#import-season').value), imported.layer),
            };
            project.forms.push(layer);
            selection = { kind: 'form', id: layer.id };
        }
        changed(true);
        setStatus(`Imported ${fileName}`);
    };
    dialog.showModal();
}

/** The resolved base + season as one layer, for diffing an imported form. */
function resolveFlatLayer(seasonId) {
    const character = resolveCharacter(project, { seasonId });
    return { ...emptyLayer(), fields: character.fields, card: character.card, relationships: character.relationships, counters: character.counters, custom: character.custom };
}

function openAiSettings() {
    const dialog = $('#ai-dialog');
    $('#ai-provider').value = aiSettings.provider;
    $('#ai-base').value = aiSettings.baseUrl;
    $('#ai-key').value = aiSettings.apiKey;
    $('#ai-model').value = aiSettings.model;
    $('#ai-remember').checked = aiSettings.remember;
    dialog.returnValue = '';
    dialog.onclose = () => {
        if (dialog.returnValue !== 'save') {
            return;
        }
        aiSettings = {
            provider: $('#ai-provider').value,
            baseUrl: $('#ai-base').value.trim(),
            apiKey: $('#ai-key').value.trim(),
            model: $('#ai-model').value.trim(),
            remember: $('#ai-remember').checked,
        };
        localStorage.removeItem(SETTINGS_KEY);
        sessionStorage.removeItem(SETTINGS_KEY);
        (aiSettings.remember ? localStorage : sessionStorage).setItem(SETTINGS_KEY, JSON.stringify(aiSettings));
        renderAll();
    };
    dialog.showModal();
}

async function runDraft(path, button) {
    const layer = currentLayer();
    const [head, key] = path.split('.');
    const targetKey = key ?? head;
    const instruction = $('#ai-note').value.trim();
    const prompt = buildDraftPrompt(project, { ...currentTarget(), data: DATA, target: targetKey, instruction });
    const request = buildDraftRequest(aiSettings, prompt);
    button.disabled = true;
    button.textContent = '… drafting';
    try {
        const response = await fetch(request.url, request.init);
        const json = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(json?.error?.message ?? `HTTP ${response.status}`);
        }
        const draft = readDraftResponse(aiSettings, json);
        if (!draft) {
            throw new Error('The model returned no text.');
        }
        setPath(layer, path, draft);
        changed(true);
        setStatus('Draft inserted. Review it before exporting.');
    } catch (error) {
        setStatus(`AI draft failed: ${error.message}`);
        button.disabled = false;
        button.textContent = '✨ Draft';
    }
}

function renderAll() {
    renderSidebar();
    renderEditor();
    renderPreview();
    $('#ai-note-wrap').hidden = !aiSettings.apiKey;
    $('#ai-btn').textContent = aiSettings.apiKey ? `AI: ${aiSettings.model}` : 'AI settings';
}

bindToolbar();
renderAll();
// Exposed for tests and the console.
window.neoterraCreator = { get project() { return project; }, compile: (target) => compileCard(project, { ...target, data: DATA }), PROJECT_FORMAT };
