/**
 * Catalog source — single source of truth is the public-read Azure
 * blob `styetanotherquiz/catalog`. The page fetches `puzzles.json`,
 * `ideas.json`, etc. directly from there in both prod and local dev
 * (the blob is small and CORS-allowed for both origins).
 *
 * Feature R replaced the old `live.json` + `backlog.json` split with a
 * single dated `puzzles.json`; the page filters by date locally. The
 * authoring path is `npm run catalog:pull` → edit `.catalog/` → `npm
 * run catalog:push`, not commit-and-deploy.
 *
 * Offline mode (`npm run local-start`, see offlineMode.js) is the one
 * exception: the page never touches the blob and reads the committed
 * mock catalog from `/offline/catalog/` on the local server instead.
 */

import { isOfflineMode } from '../offlineMode.js';

/** Production catalog container (public-read blob). */
export const BLOB_BASE = 'https://styetanotherquiz.blob.core.windows.net/catalog';

/** Root-relative path the offline server exposes `offline/catalog/` on. */
export const OFFLINE_CATALOG_BASE = '/offline/catalog';

/** @type {Record<'puzzles' | 'ideas' | 'parked' | 'policy', string>} */
const BLOB_FILE = {
  puzzles: 'puzzles.json',
  ideas: 'ideas.json',
  parked: 'parked.json',
  policy: 'policy.json',
};

/**
 * @param {keyof typeof BLOB_FILE} name
 * @param {{ offline?: boolean }} [opts]  defaults to detecting the page's mode
 * @returns {string}
 */
export function catalogUrl(name, { offline = isOfflineMode() } = {}) {
  return `${offline ? OFFLINE_CATALOG_BASE : BLOB_BASE}/${BLOB_FILE[name]}`;
}

/**
 * @param {keyof typeof BLOB_FILE} name
 * @param {{ offline?: boolean, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<any>}  matches the implicit `any` returned by the
 *                          native `fetch().json()` it replaces
 */
export async function fetchCatalog(name, { offline, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(catalogUrl(name, { offline }));
  if (!res.ok) throw new Error(`fetch ${name}.json: HTTP ${res.status}`);
  return res.json();
}
