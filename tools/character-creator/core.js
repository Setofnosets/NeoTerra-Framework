/**
 * Neo Terra character creator — pure card logic.
 *
 * A character project is one base character plus season overlays plus form
 * variants (corrupted, cleansed, …). `compileCard` merges the layers for one
 * season/form and returns a SillyTavern `chara_card_v3` card in the house
 * format used by `Chars/`. Everything here is browser-safe and IO-free: the
 * standalone page (`tools/character-creator.html`) inlines this file, and the
 * Node tests import it directly.
 */

export const PROJECT_FORMAT = 'neoterra-character-project';
export const PROJECT_VERSION = 1;

/**
 * Description sections in house order. `header` fields sit above the prose.
 * `aliases` lists label spellings that import maps onto the same field.
 */
export const FIELDS = Object.freeze([
    { key: 'gender', label: 'Gender', header: true, core: true, rows: 1 },
    { key: 'species', label: 'Species', header: true, core: true, rows: 1 },
    { key: 'identityStatus', label: 'Identity Status', header: true, rows: 1, hint: 'Secret identity, public identity, public figure…' },
    { key: 'aliases', label: 'Aliases', header: true, rows: 2, hint: 'Ivory Empress (supervillain name). Bai Laohu (civilian name).', aliases: ['Common Aliases/Codenames', 'Common Aliases', 'Aliases/Codenames'] },
    { key: 'occupation', label: 'Occupation', header: true, rows: 1 },
    { key: 'side', label: 'Side', header: true, rows: 1, hint: 'Hero, villain, vigilante, neutral, civilian' },
    { key: 'faction', label: 'Faction', header: true, rows: 1 },
    { key: 'threatLevel', label: 'Threat Level', header: true, rows: 1, hint: 'D · C · B · A · S · SS · EX · BEYOND · OMEGA, with + or -' },
    { key: 'appearance', label: 'Appearance', core: true, rows: 5, aliases: ['Civilian Appearance'] },
    { key: 'attire', label: 'Attire', rows: 4, aliases: ['Superhero Attire', 'Supervillain Attire', 'Hero Attire', 'Villain Attire', 'Vigilante Attire'] },
    { key: 'civilianAttire', label: 'Civilian Attire', rows: 3, aliases: ['Non-themed Attire', 'Casual Attire'] },
    { key: 'abilities', label: 'Abilities', rows: 6, aliases: ['Natural Abilities', 'Suit Abilities'] },
    { key: 'gear', label: 'Gear', rows: 2, aliases: ['Special Weapon'] },
    { key: 'fightingStyle', label: 'Fighting Style', rows: 3, aliases: ['Combat Style'] },
    { key: 'background', label: 'Background', core: true, rows: 6 },
    { key: 'goals', label: 'Goals/Motives', rows: 3, aliases: ['Goals/Motive', 'Goals', 'Motive', 'Motivation'] },
    { key: 'personality', label: 'Personality', core: true, rows: 5, aliases: ['Behavior'] },
    { key: 'speech', label: 'Speech/Mannerisms', rows: 4, aliases: ['Speech', 'Speech/Mannerism'] },
    { key: 'sexualPreference', label: 'Sexual Preference', rows: 3, sensitive: true, aliases: ['Sexual Information', 'Sexual Personality', 'Kink'] },
    { key: 'corruptionMethod', label: 'Corruption Method', rows: 4, hint: 'How this character converts the people they defeat, its requirements, and what victims become.' },
    { key: 'weakness', label: 'Weaknesses/Counters', rows: 3, aliases: ['Weakness', 'Weaknesses', 'Main Weaknesses/Counters'] },
    { key: 'likes', label: 'Likes', rows: 2, aliases: ['Like', 'Loves'] },
    { key: 'dislikes', label: 'Dislikes', rows: 2, aliases: ['Dislike'] },
]);

const FIELD_BY_KEY = new Map(FIELDS.map((field) => [field.key, field]));

/** Card-level (non-description) text fields a layer may override. */
export const CARD_FIELDS = Object.freeze(['intro', 'scenario', 'firstMes', 'mesExample', 'creatorNotes']);

export const THREAT_LEVELS = Object.freeze(['D', 'C', 'B', 'A', 'S', 'SS', 'EX', 'BEYOND', 'OMEGA']);

export const FORM_KINDS = Object.freeze(['corrupted', 'cleansed', 'treated', 'infected', 'coldhearted', 'knighted', 'poisoned']);

const LABEL_PATTERN = /^[ \t]*([A-Z][^\n:]{1,50}?)[ \t]*:[ \t]*/gm;

function text(value) {
    return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function list(value) {
    return Array.isArray(value) ? value : [];
}

function normalizeLabel(label) {
    return String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

let idCounter = 0;
export function newId(prefix = 'id') {
    idCounter += 1;
    return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

/** An empty layer: every override is optional. */
export function emptyLayer() {
    return {
        fields: {},
        newAbilities: '',
        relationships: [],
        counters: [],
        events: [],
        custom: [],
        card: {},
        alternateGreetings: [],
        lorebook: { useSeasonDefaults: true, entries: [] },
    };
}

/** A new, empty character project. */
export function createProject({ name = '', codename = '' } = {}) {
    return {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        name,
        codename,
        creator: '',
        tags: [],
        portrait: null,
        base: emptyLayer(),
        seasons: [],
        forms: [],
    };
}

export function createSeasonLayer(seasonId) {
    return { id: newId('season'), seasonId, ...emptyLayer() };
}

export function createFormLayer({ seasonId, kind = 'corrupted', name = '' }) {
    return { id: newId('form'), seasonId, kind, name, ...emptyLayer() };
}

/** Fill in missing keys so older or hand-edited project files still load. */
export function normalizeProject(raw) {
    if (!raw || typeof raw !== 'object' || raw.format !== PROJECT_FORMAT) {
        throw new Error('Not a Neo Terra character project file.');
    }
    const layer = (value, extra = {}) => ({ ...emptyLayer(), ...extra, ...(value ?? {}), lorebook: { useSeasonDefaults: true, entries: [], ...(value?.lorebook ?? {}) } });
    return {
        ...createProject(),
        ...raw,
        tags: list(raw.tags),
        base: layer(raw.base),
        seasons: list(raw.seasons).map((season) => layer(season, { id: newId('season') })),
        forms: list(raw.forms).map((form) => layer(form, { id: newId('form'), kind: 'corrupted', name: '' })),
    };
}

/** Merge named entries: a later layer replaces by key, and an empty text removes. */
function mergeNamed(lists, keyOf) {
    const out = new Map();
    for (const items of lists) {
        for (const item of list(items)) {
            const key = normalizeLabel(keyOf(item));
            if (!key) {
                continue;
            }
            if (!text(item.text)) {
                out.delete(key);
            } else {
                out.set(key, { ...item, text: text(item.text) });
            }
        }
    }
    return [...out.values()];
}

/**
 * Resolve the layers that apply to a season/form choice, base first.
 *
 * @returns {{ layers: object[], season: object|null, form: object|null }}
 */
export function layerStack(project, { seasonId = null, formId = null } = {}) {
    const form = formId ? project.forms.find((entry) => entry.id === formId) ?? null : null;
    const effectiveSeason = form?.seasonId ?? seasonId;
    const season = effectiveSeason ? project.seasons.find((entry) => entry.seasonId === effectiveSeason) ?? null : null;
    return { layers: [project.base, season, form].filter(Boolean), season, form, seasonId: effectiveSeason ?? null };
}

/**
 * Merge base + season + form into one flat character.
 */
export function resolveCharacter(project, selection = {}) {
    const { layers, season, form, seasonId } = layerStack(project, selection);
    const fields = {};
    for (const field of FIELDS) {
        for (const layer of layers) {
            const value = text(layer.fields?.[field.key]);
            if (value) {
                fields[field.key] = value;
            }
        }
    }
    // A season that adds new powers keeps the old ones as Original Abilities,
    // the way the S4 cards do.
    let newAbilities = '';
    for (const layer of layers.slice(1)) {
        const value = text(layer.newAbilities);
        if (value) {
            newAbilities = value;
        }
    }
    const card = {};
    for (const key of CARD_FIELDS) {
        for (const layer of layers) {
            const value = text(layer.card?.[key]);
            if (value) {
                card[key] = value;
            }
        }
    }
    let alternateGreetings = [];
    for (const layer of layers) {
        const greetings = list(layer.alternateGreetings).map(text).filter(Boolean);
        if (greetings.length > 0) {
            alternateGreetings = greetings;
        }
    }
    return {
        name: text(project.name),
        codename: text(form?.name) || text(project.codename),
        baseCodename: text(project.codename),
        seasonId,
        season,
        form,
        fields,
        newAbilities,
        relationships: mergeNamed(layers.map((layer) => layer.relationships), (item) => item.with),
        counters: mergeNamed(layers.map((layer) => layer.counters), (item) => item.label),
        events: mergeNamed(layers.map((layer) => layer.events), (item) => item.label),
        custom: mergeNamed(layers.map((layer) => layer.custom), (item) => item.label),
        card,
        alternateGreetings,
        lorebookLayers: layers.map((layer) => layer.lorebook ?? { useSeasonDefaults: true, entries: [] }),
    };
}

function roleNoun(side, gender) {
    const female = /^f/i.test(gender ?? '');
    const value = String(side ?? '').toLowerCase();
    if (value.includes('villain')) {
        return female ? 'supervillainess' : 'supervillain';
    }
    if (value.includes('vigilante')) {
        return 'vigilante';
    }
    if (value.includes('hero')) {
        return female ? 'superheroine' : 'superhero';
    }
    return '';
}

/** The default opening line: `{{char}} is Bai Laohu, a supervillainess known as Ivory Empress.` */
export function defaultIntro(character) {
    const name = character.name || 'Unnamed';
    const noun = roleNoun(character.fields.side, character.fields.gender);
    if (character.codename && character.codename !== name) {
        return `{{char}} is ${name}, ${noun ? `a ${noun} ` : ''}known as ${character.codename}.`;
    }
    return noun ? `{{char}} is ${name}, a ${noun}.` : `{{char}} is ${name}.`;
}

/** Ordered `[label, text]` sections for the description. */
export function descriptionSections(character) {
    const sections = [['Setting/World', 'Neo Terra']];
    const push = (label, value) => {
        const body = text(value);
        if (body) {
            sections.push([label, body]);
        }
    };
    for (const field of FIELDS) {
        const value = character.fields[field.key];
        if (field.key === 'abilities' && character.newAbilities) {
            push('Original Abilities', value);
            push('New Abilities', character.newAbilities);
        } else {
            push(field.label, value);
        }
        if (field.key === 'fightingStyle') {
            for (const counter of character.counters) {
                push(counter.label, counter.text);
            }
        }
        if (field.key === 'background') {
            for (const event of character.events) {
                push(event.label, event.text);
            }
        }
        if (field.key === 'goals') {
            for (const tie of character.relationships) {
                push(`Relationship with ${text(tie.with)}`, tie.text);
            }
        }
    }
    for (const section of character.custom) {
        push(section.label, section.text);
    }
    return sections;
}

/** The labelled `[{{char}} is … ]` block in house format. */
export function assembleDescription(character) {
    const intro = text(character.card.intro) || defaultIntro(character);
    const body = descriptionSections(character).map(([label, value]) => `${label}: ${value}`).join('\n\n');
    return `[${intro}\n\n${body}]`;
}

/** Season lorebook defaults plus every layer's own entries, deduplicated by keys. */
export function buildLorebook(character, seasonData = null) {
    const useDefaults = character.lorebookLayers.every((layer) => layer.useSeasonDefaults !== false);
    const entries = [];
    const seen = new Set();
    const add = (entry) => {
        const keys = list(entry.keys).map((key) => String(key).trim()).filter(Boolean);
        const content = text(entry.content);
        if (keys.length === 0 || !content) {
            return;
        }
        const signature = keys.map(normalizeLabel).sort().join('|');
        if (seen.has(signature)) {
            return;
        }
        seen.add(signature);
        entries.push({ keys, content, constant: entry.constant === true, comment: text(entry.comment) });
    };
    if (useDefaults) {
        for (const entry of list(seasonData?.lorebook)) {
            add(entry);
        }
    }
    for (const layer of character.lorebookLayers) {
        for (const entry of list(layer.entries)) {
            add(entry);
        }
    }
    return entries.map((entry, index) => ({
        id: index,
        keys: entry.keys,
        secondary_keys: [],
        comment: entry.comment,
        content: entry.content,
        constant: entry.constant,
        selective: false,
        insertion_order: 100,
        enabled: true,
        position: 'before_char',
        use_regex: true,
        extensions: {
            position: 0,
            exclude_recursion: false,
            display_index: index,
            probability: 100,
            useProbability: true,
            depth: 4,
            selectiveLogic: 0,
            group: '',
            group_override: false,
            group_weight: 100,
            prevent_recursion: false,
            delay_until_recursion: false,
            scan_depth: null,
            match_whole_words: null,
            use_group_scoring: false,
            case_sensitive: null,
            automation_id: '',
            role: 0,
            vectorized: false,
            sticky: null,
            cooldown: null,
            delay: null,
        },
    }));
}

/**
 * Compile one season/form of a project into a `chara_card_v3` card.
 *
 * @param {object} project
 * @param {{ seasonId?: string|null, formId?: string|null, data?: object, now?: Date }} options
 */
export function compileCard(project, { seasonId = null, formId = null, data = null, now = new Date() } = {}) {
    const character = resolveCharacter(project, { seasonId, formId });
    const seasonData = data?.seasons?.find((season) => season.id === character.seasonId) ?? null;
    const description = assembleDescription(character);
    const displayName = character.form ? (character.codename || character.name) : character.name;
    const entries = buildLorebook(character, seasonData);
    const tags = [...new Set(list(project.tags).map(text).filter(Boolean))];
    const firstMes = character.card.firstMes ?? '';
    const scenario = character.card.scenario ?? '';
    const mesExample = character.card.mesExample ?? '';
    const creatorNotes = character.card.creatorNotes ?? '';
    const createDate = now.toISOString();
    const cardData = {
        name: displayName || 'Unnamed',
        description,
        personality: '',
        scenario,
        first_mes: firstMes,
        mes_example: mesExample,
        creator_notes: creatorNotes,
        system_prompt: '',
        post_history_instructions: '',
        alternate_greetings: character.alternateGreetings,
        tags,
        creator: text(project.creator),
        character_version: character.seasonId ? `${character.seasonId}${character.form ? `-${character.form.kind}` : ''}` : '',
        extensions: {
            talkativeness: '0.5',
            fav: false,
            world: '',
            depth_prompt: { prompt: '', depth: 4, role: 'system' },
        },
        group_only_greetings: [],
    };
    if (entries.length > 0) {
        cardData.character_book = { name: `${displayName} lore`, entries };
    }
    return {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: cardData,
        // Legacy mirror kept for older SillyTavern builds; the framework reads `data.*` only.
        name: cardData.name,
        description,
        personality: '',
        scenario,
        first_mes: firstMes,
        mes_example: mesExample,
        creatorcomment: creatorNotes,
        avatar: 'none',
        talkativeness: '0.5',
        fav: false,
        tags,
        create_date: createDate,
    };
}

/** Same algorithm as `slugify` in tools/build-data.mjs, so ids match the registry. */
export function slugify(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/\.+/g, '.')
        .replace(/^\.+|\.+$/g, '');
}

function safeFileText(value) {
    return String(value ?? '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function capitalize(value) {
    return value ? value[0].toUpperCase() + value.slice(1) : value;
}

/**
 * Repo-ready filename, folder and predicted registry id.
 *
 * Base: `Name-Codename.json`. Form: `Form Name (Corrupted Codename).json`, so
 * `build-data` reads the form kind from the parenthetical.
 */
export function cardFileInfo(project, { seasonId = null, formId = null, data = null } = {}) {
    const character = resolveCharacter(project, { seasonId, formId });
    const name = safeFileText(project.name) || 'Unnamed';
    const codename = safeFileText(project.codename);
    const baseStem = codename && codename !== name ? `${name}-${codename}` : name;
    let stem = baseStem;
    if (character.form) {
        const formName = safeFileText(character.form.name) || `${capitalize(character.form.kind)} ${codename || name}`;
        stem = `${formName} (${capitalize(character.form.kind)} ${codename || name})`;
    }
    const season = data?.seasons?.find((entry) => entry.id === character.seasonId) ?? null;
    const folder = season?.folder ?? (character.seasonId ? character.seasonId.toUpperCase() : null);
    return {
        stem,
        jsonName: `${stem}.json`,
        pngName: `${stem}.png`,
        folder,
        path: folder ? `Chars/${folder}/${stem}.json` : `${stem}.json`,
        registryId: character.seasonId ? `${character.seasonId}.${slugify(stem)}` : null,
    };
}

function seasonYears(season) {
    const source = `${season?.era ?? ''} ${season?.anchorDate ?? ''}`;
    const years = [...source.matchAll(/\b(20\d\d)\b/g)].map((match) => Number(match[1]));
    return years.length > 0 ? { min: Math.min(...years), max: Math.max(...years) } : null;
}

/**
 * Advisory checks. Nothing here blocks an export; it tells the author what the
 * framework or the house style will trip over.
 *
 * @returns {Array<{ level: 'error'|'warn'|'info', message: string }>}
 */
export function lintCard(project, { seasonId = null, formId = null, data = null } = {}) {
    const issues = [];
    const add = (level, message) => issues.push({ level, message });
    const character = resolveCharacter(project, { seasonId, formId });
    const season = data?.seasons?.find((entry) => entry.id === character.seasonId) ?? null;

    if (!text(project.name)) {
        add('error', 'The character has no name.');
    }
    for (const field of FIELDS.filter((entry) => entry.core)) {
        if (!character.fields[field.key]) {
            add('warn', `${field.label} is empty; every repo card has it.`);
        }
    }
    if (character.form && !text(character.form.name)) {
        add('info', 'This form has no name of its own; the filename will use the form kind.');
    }

    const threat = character.fields.threatLevel;
    if (threat && !new RegExp(`^(${THREAT_LEVELS.join('|')})[+-]?\\b`, 'i').test(threat) && !/^(varies|variable)/i.test(threat)) {
        add('warn', `Threat Level "${threat.slice(0, 30)}" is not on the D–OMEGA scale.`);
    }

    const factions = list(data?.factions);
    const faction = character.fields.faction;
    if (faction && factions.length > 0) {
        const lower = faction.toLowerCase();
        const known = factions.some((entry) => [entry.name, entry.id, ...list(entry.aliases)].some((name) => name && lower.includes(String(name).toLowerCase())));
        if (!known) {
            add('info', `Faction "${faction.slice(0, 40)}" is not in data/factions.json; that is fine for a new faction.`);
        }
    }

    const roster = list(data?.characters);
    for (const tie of character.relationships) {
        const target = text(tie.with).toLowerCase();
        if (target && roster.length > 0 && !roster.some((entry) => [entry.displayName, ...list(entry.aliases)].some((name) => String(name).toLowerCase() === target))) {
            add('info', `Relationship target "${tie.with}" does not match a known character name or alias.`);
        }
    }

    if (character.fields.abilities && !character.fields.weakness && !character.counters.length) {
        add('info', 'The character has abilities but no Weaknesses/Counters section.');
    }

    const years = seasonYears(season);
    if (years) {
        const description = assembleDescription(character);
        const all = `${description}\n${character.card.scenario ?? ''}\n${character.card.firstMes ?? ''}`;
        const late = [...new Set([...all.matchAll(/\b(20\d\d)\b/g)].map((match) => Number(match[1])).filter((year) => year > years.max))];
        if (late.length > 0) {
            add('warn', `Mentions ${late.join(', ')}, after this season's era (${season.era}). The character should not know the future.`);
        }
    }

    const firstMes = character.card.firstMes ?? '';
    if (!firstMes) {
        add('warn', 'There is no first message.');
    } else if (/^\s*\[?\{\{char\}\} is /.test(firstMes) || /^(Appearance|Background|Personality|Setting\/World):/m.test(firstMes)) {
        add('warn', 'The first message contains card sections; it should be scene prose only.');
    }
    const mesExample = character.card.mesExample ?? '';
    if (mesExample && character.name) {
        const escaped = character.name.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`^${escaped}[^:\\n]{0,30}:`, 'm').test(mesExample)) {
            add('warn', 'Example messages use the character\'s name as the speaker; use {{char}}: instead.');
        }
    }

    if (seasonId === null && formId === null) {
        // Base preview only.
    } else if (!season && character.seasonId) {
        add('info', `Season "${character.seasonId}" is not in the bundled season data.`);
    }

    const file = cardFileInfo(project, { seasonId: character.seasonId, formId, data });
    if (file.registryId && roster.some((entry) => entry.id === file.registryId)) {
        add('info', `A repo card already has the id ${file.registryId}; exporting replaces it.`);
    }

    const length = assembleDescription(character).length;
    if (length > 10000) {
        add('warn', `The description is ${length.toLocaleString('en-US')} characters; repo cards run 4,000–8,500.`);
    }
    return issues;
}

// ---------------------------------------------------------------------------
// Import: read an existing card's description back into fields.

const IMPORT_LABELS = new Map();
for (const field of FIELDS) {
    IMPORT_LABELS.set(normalizeLabel(field.label), field.key);
    for (const alias of field.aliases ?? []) {
        IMPORT_LABELS.set(normalizeLabel(alias), field.key);
    }
}
const IMPORT_IGNORED = new Set(['setting world', 'name']);

/**
 * Split a card description into a layer. Unknown labels become custom sections.
 *
 * @returns {{ name: string, codename: string, layer: object }}
 */
export function importCard(card) {
    const data = card?.data && typeof card.data === 'object' ? card.data : card;
    if (!data || typeof data.description !== 'string') {
        throw new Error('The file has no character description.');
    }
    const description = data.description.replace(/\r\n?/g, '\n').trim();
    const layer = emptyLayer();
    const opening = description.replace(/^\[/, '').split('\n')[0];
    const matches = [...description.matchAll(LABEL_PATTERN)];
    if (matches.length > 0) {
        const intro = description.slice(0, matches[0].index).replace(/^\[/, '').trim();
        if (intro) {
            layer.card.intro = intro;
        }
    }
    for (let index = 0; index < matches.length; index += 1) {
        const match = matches[index];
        const next = matches[index + 1];
        const label = match[1].trim();
        let body = description.slice(match.index + match[0].length, next ? next.index : description.length).trim();
        if (!next) {
            body = body.replace(/\]\s*$/, '').trim();
        }
        const normalized = normalizeLabel(label);
        if (IMPORT_IGNORED.has(normalized) || !body) {
            continue;
        }
        const tie = label.match(/^(?:relationship|relationships|history|rivalry|dynamic)\s+with\s+(.+)$/i);
        if (tie) {
            layer.relationships.push({ with: tie[1].trim(), text: body });
            continue;
        }
        if (/(?:^|\s)(?:countermeasures?|counters?)$/i.test(label) && !/weakness/i.test(label)) {
            layer.counters.push({ label, text: body });
            continue;
        }
        if (normalized === 'original abilities') {
            layer.fields.abilities = body;
            continue;
        }
        if (normalized === 'new abilities') {
            layer.newAbilities = body;
            continue;
        }
        const key = IMPORT_LABELS.get(normalized);
        if (key && !layer.fields[key]) {
            layer.fields[key] = body;
            continue;
        }
        layer.custom.push({ label, text: body });
    }
    layer.card.scenario = text(data.scenario);
    layer.card.firstMes = text(data.first_mes);
    layer.card.mesExample = text(data.mes_example);
    layer.card.creatorNotes = text(data.creator_notes);
    layer.alternateGreetings = list(data.alternate_greetings).map(text).filter(Boolean);
    layer.lorebook = {
        useSeasonDefaults: false,
        entries: list(data.character_book?.entries).map((entry) => ({
            keys: list(entry.keys),
            content: text(entry.content),
            constant: entry.constant === true,
            comment: text(entry.comment),
        })).filter((entry) => entry.keys.length > 0 && entry.content),
    };

    const known = opening.match(/\{\{char\}\} is ([^,.\n]+?)(?:,|\.|$)/);
    const codename = opening.match(/known as ['"‘“]?([^'"’”.,\n]+)/);
    return {
        name: text(known?.[1]) || text(data.name),
        codename: text(codename?.[1]),
        tags: list(data.tags).filter((tag) => typeof tag === 'string'),
        creator: text(data.creator),
        layer,
    };
}

/**
 * Turn a full imported layer into a season overlay: keep only what differs
 * from the base, so the season shows exactly what changed.
 */
export function diffLayer(base, layer) {
    const out = emptyLayer();
    for (const field of FIELDS) {
        const value = text(layer.fields?.[field.key]);
        if (value && value !== text(base.fields?.[field.key])) {
            out.fields[field.key] = value;
        }
    }
    out.newAbilities = text(layer.newAbilities);
    for (const key of CARD_FIELDS) {
        const value = text(layer.card?.[key]);
        if (value && value !== text(base.card?.[key])) {
            out.card[key] = value;
        }
    }
    const differs = (items, baseItems, keyOf) => list(items).filter((item) => !list(baseItems).some((other) => normalizeLabel(keyOf(other)) === normalizeLabel(keyOf(item)) && text(other.text) === text(item.text)));
    out.relationships = differs(layer.relationships, base.relationships, (item) => item.with);
    out.counters = differs(layer.counters, base.counters, (item) => item.label);
    out.custom = differs(layer.custom, base.custom, (item) => item.label);
    out.alternateGreetings = list(layer.alternateGreetings);
    out.lorebook = layer.lorebook ?? out.lorebook;
    return out;
}

// ---------------------------------------------------------------------------
// PNG cards: SillyTavern reads the card from `ccv3` / `chara` tEXt chunks.

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

export function crc32(bytes) {
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) {
        crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function latin1(value) {
    return Uint8Array.from(value, (char) => char.charCodeAt(0) & 0xff);
}

export function base64Utf8(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
}

function decodeBase64Utf8(value) {
    const binary = atob(value);
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** Read PNG chunks from bytes. */
export function readPngChunks(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 8 || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) {
        throw new Error('Not a PNG file.');
    }
    const chunks = [];
    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length = view.getUint32(offset);
        const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
        const data = bytes.subarray(offset + 8, offset + 8 + length);
        chunks.push({ type, data });
        offset += 12 + length;
        if (type === 'IEND') {
            break;
        }
    }
    return chunks;
}

function encodeChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(latin1(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

function textChunk(keyword, value) {
    const key = latin1(keyword);
    const body = latin1(value);
    const data = new Uint8Array(key.length + 1 + body.length);
    data.set(key, 0);
    data.set(body, key.length + 1);
    return encodeChunk('tEXt', data);
}

/**
 * Embed a card into PNG bytes: drops old card chunks and writes `chara` (V2
 * view) and `ccv3` (V3) before IEND, the way SillyTavern does.
 */
export function embedCardInPng(pngBytes, card) {
    const chunks = readPngChunks(pngBytes).filter((chunk) => {
        if (chunk.type !== 'tEXt') {
            return true;
        }
        const keyword = String.fromCharCode(...chunk.data.subarray(0, Math.max(0, chunk.data.indexOf(0))));
        return keyword !== 'chara' && keyword !== 'ccv3';
    });
    const v2 = { ...card, spec: 'chara_card_v2', spec_version: '2.0' };
    const parts = [Uint8Array.from(PNG_SIGNATURE)];
    for (const chunk of chunks) {
        if (chunk.type === 'IEND') {
            parts.push(textChunk('chara', base64Utf8(JSON.stringify(v2))));
            parts.push(textChunk('ccv3', base64Utf8(JSON.stringify(card))));
        }
        parts.push(encodeChunk(chunk.type, chunk.data));
    }
    const size = parts.reduce((total, part) => total + part.length, 0);
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** Read a card back out of PNG bytes (`ccv3` preferred, then `chara`). */
export function readCardFromPng(pngBytes) {
    const found = {};
    for (const chunk of readPngChunks(pngBytes)) {
        if (chunk.type !== 'tEXt') {
            continue;
        }
        const split = chunk.data.indexOf(0);
        const keyword = String.fromCharCode(...chunk.data.subarray(0, split));
        if (keyword === 'ccv3' || keyword === 'chara') {
            let value = '';
            for (let index = split + 1; index < chunk.data.length; index += 0x8000) {
                value += String.fromCharCode(...chunk.data.subarray(index, Math.min(chunk.data.length, index + 0x8000)));
            }
            found[keyword] = value;
        }
    }
    const encoded = found.ccv3 ?? found.chara;
    if (!encoded) {
        throw new Error('This PNG has no character card in it.');
    }
    return JSON.parse(decodeBase64Utf8(encoded));
}

// ---------------------------------------------------------------------------
// AI drafting (optional). Builds the request; the page sends it.

/**
 * Prompt for drafting one section in the house voice.
 */
export function buildDraftPrompt(project, { seasonId = null, formId = null, data = null, target, instruction = '' }) {
    const character = resolveCharacter(project, { seasonId, formId });
    const season = data?.seasons?.find((entry) => entry.id === character.seasonId) ?? null;
    const description = assembleDescription(character);
    const field = FIELD_BY_KEY.get(target);
    const label = field?.label ?? target;
    const current = field ? character.fields[target] ?? '' : character.card[target] ?? '';
    const system = [
        'You write character cards for Neo Terra, a superhero/supervillain city setting for SillyTavern roleplay.',
        'House style: dense, specific prose in the third person present tense; refer to the character by name or codename; no meta commentary; no second person.',
        'Abilities always carry concrete limits or costs. Never invent events after the season\'s era; the character does not know the future.',
        target === 'firstMes'
            ? 'Write only the opening scene: narrative prose with dialogue, 700–1,400 characters, no labels, no card sections.'
            : target === 'mesExample'
                ? 'Write example dialogue blocks that start with <START> and use {{char}}: and {{user}}: as speaker labels.'
                : `Return only the body text of the "${label}" section, without the label.`,
    ].join('\n');
    const user = [
        season ? `Season: ${season.title} (${season.era}).\nPremise: ${season.premise ?? ''}\nTone: ${season.toneNotes ?? ''}` : 'Season: not set (timeless base card).',
        character.form ? `Form: ${character.form.kind} form "${character.form.name || ''}" of ${character.name}.` : '',
        `Card so far:\n${description}`,
        current ? `Current "${label}" text to improve:\n${current}` : `Write the "${label}" section.`,
        instruction ? `Author's instruction: ${instruction}` : '',
    ].filter(Boolean).join('\n\n');
    return { system, user };
}

/**
 * Build a fetch request for the configured provider.
 *
 * @param {{ provider: 'anthropic'|'openai', baseUrl?: string, apiKey: string, model: string }} settings
 */
export function buildDraftRequest(settings, prompt) {
    if (settings.provider === 'anthropic') {
        return {
            url: `${(settings.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')}/v1/messages`,
            init: {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-api-key': settings.apiKey,
                    'anthropic-version': '2023-06-01',
                    'anthropic-dangerous-direct-browser-access': 'true',
                },
                body: JSON.stringify({
                    model: settings.model,
                    max_tokens: 2000,
                    system: prompt.system,
                    messages: [{ role: 'user', content: prompt.user }],
                }),
            },
        };
    }
    return {
        url: `${(settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`,
        init: {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${settings.apiKey}`,
            },
            body: JSON.stringify({
                model: settings.model,
                max_tokens: 2000,
                messages: [
                    { role: 'system', content: prompt.system },
                    { role: 'user', content: prompt.user },
                ],
            }),
        },
    };
}

/** Pull the text out of either provider's response. */
export function readDraftResponse(settings, json) {
    const value = settings.provider === 'anthropic'
        ? list(json?.content).filter((part) => part?.type === 'text').map((part) => part.text).join('')
        : json?.choices?.[0]?.message?.content ?? '';
    return String(value ?? '').trim().replace(/^```[a-z]*\n?|\n?```$/g, '').trim();
}
