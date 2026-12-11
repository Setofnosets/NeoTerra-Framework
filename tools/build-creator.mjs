#!/usr/bin/env node
/**
 * Build the standalone character creator page.
 *
 * Inlines `tools/character-creator/core.js`, `app.js`, and a snapshot of the
 * season, faction, and character data into one self-contained HTML file
 * (`tools/character-creator.html`) that opens straight from disk.
 *
 *   node tools/build-creator.mjs          write the page
 *   node tools/build-creator.mjs --check  fail if the page is stale
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = join(ROOT, 'tools', 'character-creator');
const OUTPUT = join(ROOT, 'tools', 'character-creator.html');

const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

/** Lorebook entries shared by at least half of the cards in a folder. */
function commonLorebook(cardFiles) {
    const counts = new Map();
    for (const file of cardFiles) {
        let card;
        try {
            card = JSON.parse(readFileSync(file, 'utf8'));
        } catch {
            continue;
        }
        const seen = new Set();
        for (const entry of card?.data?.character_book?.entries ?? []) {
            const keys = (entry.keys ?? []).map((key) => String(key).trim()).filter(Boolean);
            const content = String(entry.content ?? '').replace(/\r\n?/g, '\n').trim();
            if (keys.length === 0 || !content) {
                continue;
            }
            const signature = keys.map((key) => key.toLowerCase()).sort().join('|');
            if (seen.has(signature)) {
                continue;
            }
            seen.add(signature);
            const bucket = counts.get(signature) ?? { count: 0, order: counts.size, variants: new Map(), keys, constant: entry.constant === true };
            bucket.count += 1;
            bucket.variants.set(content, (bucket.variants.get(content) ?? 0) + 1);
            counts.set(signature, bucket);
        }
    }
    const threshold = Math.max(1, Math.ceil(cardFiles.length / 2));
    return [...counts.values()]
        .filter((bucket) => bucket.count >= threshold)
        .sort((a, b) => a.order - b.order)
        .map((bucket) => {
            const [content] = [...bucket.variants.entries()].sort((a, b) => b[1] - a[1])[0];
            return { keys: bucket.keys, content, constant: bucket.constant };
        });
}

function cardsIn(folder) {
    const dir = join(ROOT, 'Chars', folder);
    if (!existsSync(dir)) {
        return [];
    }
    return readdirSync(dir).filter((name) => name.endsWith('.json')).sort().map((name) => join(dir, name));
}

export function buildCreatorData() {
    const index = readJson('data/seasons/index.json');
    const allCards = ['S1', 'S1Dark', 'S2', 'S3', 'S4', 'Others'].flatMap(cardsIn);
    const seasons = index.seasons.map((entry) => {
        const season = readJson(join('data/seasons', entry.file));
        const folder = entry.folder ?? (entry.id === 'sandbox' ? 'Others' : entry.id.toUpperCase());
        const cards = cardsIn(folder);
        return {
            id: season.id,
            title: season.title,
            era: season.era ?? '',
            anchorDate: season.anchorDate ?? null,
            premise: season.premise ?? '',
            toneNotes: season.toneNotes ?? '',
            playerRole: season.playerRole ?? null,
            folder,
            factionIds: (season.factions ?? []).map((faction) => faction.id),
            threats: (season.threats ?? []).map((threat) => ({ id: threat.id, name: threat.name, agenda: threat.agenda ?? '' })),
            lorebook: commonLorebook(cards.length > 0 ? cards : allCards),
        };
    });
    const factions = readJson('data/factions.json').factions.map((faction) => ({
        id: faction.id,
        name: faction.name,
        aliases: faction.aliases ?? [],
        side: faction.side ?? null,
    }));
    const characters = readJson('data/characters/index.json').entries.map((entry) => ({
        id: entry.id,
        seasonId: entry.seasonId,
        displayName: entry.displayName,
        aliases: entry.aliases ?? [],
        side: entry.side ?? null,
        formKind: entry.formKind,
        threatLevel: entry.threatLevel ?? null,
    }));
    const methods = (readJson('data/corruption/methods.json').methods ?? []).map((method) => ({
        id: method.id,
        name: method.name,
        ownerId: method.ownerId ?? null,
    }));
    return { schemaVersion: 1, seasons, factions, characters, methods };
}

/** Inline module source: strip `export` and the core import so both share one scope. */
function inlineModule(source) {
    return source
        .replace(/^import\s[\s\S]*?\sfrom\s+['"][^'"]+['"];?\n/gm, '')
        .replace(/^export (?=(?:async )?function|const|let|class)/gm, '');
}

export function buildCreatorPage() {
    const template = readFileSync(join(SOURCE_DIR, 'app.html'), 'utf8');
    const core = inlineModule(readFileSync(join(SOURCE_DIR, 'core.js'), 'utf8'));
    const app = inlineModule(readFileSync(join(SOURCE_DIR, 'app.js'), 'utf8'));
    // `</` inside inline JSON would close the script element.
    const data = JSON.stringify(buildCreatorData()).replace(/<\//g, '<\\/');
    const banner = '<!-- Generated by tools/build-creator.mjs from tools/character-creator/. Do not edit; run `npm run build:creator`. -->\n';
    return banner + template
        .replace('/*__DATA__*/', () => data)
        .replace('/*__CORE__*/', () => core)
        .replace('/*__APP__*/', () => app);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const page = buildCreatorPage();
    if (process.argv.includes('--check')) {
        const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, 'utf8') : '';
        if (current !== page) {
            console.error('tools/character-creator.html is stale. Run `npm run build:creator`.');
            process.exit(1);
        }
        console.log('Character creator page is up to date.');
    } else {
        writeFileSync(OUTPUT, page);
        console.log(`Wrote ${OUTPUT.replace(`${ROOT}/`, '')} (${Math.round(page.length / 1024)} KB)`);
    }
}
