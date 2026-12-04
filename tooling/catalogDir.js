/**
 * Where the test suite (and other Node-side tooling) reads the daily
 * catalog from.
 *
 * The blob container `styetanotherquiz/catalog` is the source of truth;
 * `node authoring/pull.mjs` copies it into `.catalog/` (gitignored). CI
 * always pulls first, so tests there run against the real catalog.
 *
 * Without Azure access there is nothing to pull. Rather than failing on
 * ENOENT, tooling falls back to the committed mock catalog in
 * `offline/catalog/` — the same files `npm run local-start` serves to
 * the browser. A pulled copy always wins, so this changes nothing for
 * anyone who can reach the blob.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Files held in the catalog container (mirrors authoring/lib/catalog.mjs FILES). */
export const CATALOG_FILES = Object.freeze(['puzzles', 'ideas', 'parked', 'policy']);

/**
 * @param {string} root  repo root (the folder holding package.json)
 * @param {{ exists?: (path: string) => boolean }} [opts]  injectable for tests
 * @returns {string}  absolute catalog directory
 */
export function resolveCatalogDir(root, { exists = existsSync } = {}) {
  const pulled = join(root, '.catalog');
  if (exists(join(pulled, 'puzzles.json'))) return pulled;
  return join(root, 'offline', 'catalog');
}
