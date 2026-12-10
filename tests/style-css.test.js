import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// A brace left open nests every later rule inside it, and the browser then
// drops those rules silently (a bad merge of two appended blocks did this).
test('style.css has balanced braces at every block', () => {
    const css = readFileSync(join(ROOT, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    let line = 1;
    for (const ch of css) {
        if (ch === '\n') line += 1;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            assert.ok(depth >= 0, `unexpected } near line ${line}`);
        }
    }
    assert.equal(depth, 0, 'a { is never closed');
});
