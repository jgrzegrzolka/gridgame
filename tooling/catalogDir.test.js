import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { resolveCatalogDir, CATALOG_FILES } from './catalogDir.js';
import { validateCatalog } from '../flags/dailyValidate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('resolveCatalogDir prefers the pulled .catalog/ working copy when it exists', () => {
  const exists = (/** @type {string} */ p) => p === join('/repo', '.catalog', 'puzzles.json');
  assert.equal(resolveCatalogDir('/repo', { exists }), join('/repo', '.catalog'));
});

test('resolveCatalogDir falls back to the committed offline/catalog/ mocks when nothing was pulled', () => {
  const exists = () => false;
  assert.equal(resolveCatalogDir('/repo', { exists }), join('/repo', 'offline', 'catalog'));
});

test('resolveCatalogDir ignores an empty .catalog/ folder (no puzzles.json inside)', () => {
  // `mkdir .catalog` without a successful pull must not shadow the mocks.
  const exists = (/** @type {string} */ p) => p === join('/repo', '.catalog');
  assert.equal(resolveCatalogDir('/repo', { exists }), join('/repo', 'offline', 'catalog'));
});

test('offline/catalog/ carries every catalog file the blob container holds', () => {
  assert.deepEqual([...CATALOG_FILES], ['puzzles', 'ideas', 'parked', 'policy']);
  for (const name of CATALOG_FILES) {
    const body = readFileSync(join(ROOT, 'offline', 'catalog', `${name}.json`), 'utf-8');
    assert.doesNotThrow(() => JSON.parse(body), `offline/catalog/${name}.json must be valid JSON`);
  }
});

test('offline/catalog/puzzles.json passes the shared push-time validator', () => {
  // Runs even when CI pulled the real catalog (and the daily tests read
  // that instead), so a countries.json edit that drifts a mock puzzle
  // fails here rather than rotting silently until someone goes offline.
  const puzzles = JSON.parse(readFileSync(join(ROOT, 'offline', 'catalog', 'puzzles.json'), 'utf-8'));
  assert.ok(Array.isArray(puzzles) && puzzles.length > 0, 'offline catalog must hold at least one puzzle');
  assert.doesNotThrow(() => validateCatalog({ puzzles }));
});
