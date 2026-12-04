import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { catalogUrl, fetchCatalog, OFFLINE_CATALOG_BASE } from './catalogSource.js';
import { OFFLINE_META_NAME } from '../offlineMode.js';

test('catalogUrl returns the blob URL for each catalog file', () => {
  assert.equal(
    catalogUrl('puzzles'),
    'https://styetanotherquiz.blob.core.windows.net/catalog/puzzles.json',
  );
  assert.equal(
    catalogUrl('ideas'),
    'https://styetanotherquiz.blob.core.windows.net/catalog/ideas.json',
  );
  assert.equal(
    catalogUrl('parked'),
    'https://styetanotherquiz.blob.core.windows.net/catalog/parked.json',
  );
  assert.equal(
    catalogUrl('policy'),
    'https://styetanotherquiz.blob.core.windows.net/catalog/policy.json',
  );
});

// ---- offline mode (npm run local-start) ------------------------------------


const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NAMES = /** @type {const} */ (['puzzles', 'ideas', 'parked', 'policy']);

/** A fetch double that records the URL and answers with `body`. */
function recordingFetch(body = []) {
  /** @type {string[]} */
  const urls = [];
  const fetchImpl = async (/** @type {string} */ url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => body };
  };
  return { urls, fetchImpl };
}

test('catalogUrl in offline mode points at the local mock catalog, never the blob', () => {
  for (const name of NAMES) {
    const url = catalogUrl(name, { offline: true });
    assert.equal(url, `/offline/catalog/${name}.json`);
    assert.ok(!url.includes('blob.core.windows.net'));
  }
});

test('catalogUrl with offline: false is the production blob URL', () => {
  assert.equal(
    catalogUrl('puzzles', { offline: false }),
    'https://styetanotherquiz.blob.core.windows.net/catalog/puzzles.json',
  );
});

test('every offline catalog URL maps onto a committed file under offline/catalog/', () => {
  assert.equal(OFFLINE_CATALOG_BASE, '/offline/catalog');
  for (const name of NAMES) {
    const path = join(ROOT, ...catalogUrl(name, { offline: true }).split('/').filter(Boolean));
    assert.ok(existsSync(path), `${path} missing`);
  }
});

test('fetchCatalog reads from the blob on a normal page', async () => {
  const { urls, fetchImpl } = recordingFetch();
  await fetchCatalog('puzzles', { fetchImpl });
  assert.deepEqual(urls, ['https://styetanotherquiz.blob.core.windows.net/catalog/puzzles.json']);
});

test('fetchCatalog detects the offline marker on the page and stays local', async (t) => {
  const prev = /** @type {any} */ (globalThis).document;
  /** @type {any} */ (globalThis).document = {
    querySelector: (/** @type {string} */ sel) =>
      sel === `meta[name="${OFFLINE_META_NAME}"]` ? { getAttribute: () => 'offline' } : null,
  };
  t.after(() => { /** @type {any} */ (globalThis).document = prev; });

  const { urls, fetchImpl } = recordingFetch([{ n: 1 }]);
  const data = await fetchCatalog('puzzles', { fetchImpl });
  assert.deepEqual(urls, ['/offline/catalog/puzzles.json']);
  assert.deepEqual(data, [{ n: 1 }]);
});

test('fetchCatalog still throws on a non-2xx response', async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(() => fetchCatalog('ideas', { fetchImpl, offline: true }), /fetch ideas\.json: HTTP 404/);
});
