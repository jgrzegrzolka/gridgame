import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { isOfflineMode, OFFLINE_META_NAME, OFFLINE_META_TAG } from './offlineMode.js';

const ROOT = dirname(fileURLToPath(import.meta.url));

/**
 * Minimal stand-in for `document`: answers `querySelector` for the one
 * selector the detector asks, from a `{ name: content }` map of <meta> tags.
 *
 * @param {Record<string, string>} metas
 */
function fakeDoc(metas) {
  return {
    querySelector(/** @type {string} */ sel) {
      const m = /^meta\[name="([^"]+)"\]$/.exec(sel);
      if (!m || !(m[1] in metas)) return null;
      const content = metas[m[1]];
      return { getAttribute: (/** @type {string} */ a) => (a === 'content' ? content : null) };
    },
  };
}

test('isOfflineMode is false without a document (Node, workers, SSR)', () => {
  assert.equal(isOfflineMode(undefined), false);
  assert.equal(isOfflineMode(), false);
});

test('isOfflineMode is false on a page without the offline marker (production)', () => {
  assert.equal(isOfflineMode(fakeDoc({})), false);
  assert.equal(isOfflineMode(fakeDoc({ description: 'Daily flag puzzle' })), false);
});

test('isOfflineMode is true when the page carries the offline marker', () => {
  assert.equal(isOfflineMode(fakeDoc({ [OFFLINE_META_NAME]: 'offline' })), true);
});

test('isOfflineMode ignores the marker name with any other content', () => {
  assert.equal(isOfflineMode(fakeDoc({ [OFFLINE_META_NAME]: '' })), false);
  assert.equal(isOfflineMode(fakeDoc({ [OFFLINE_META_NAME]: 'online' })), false);
});

test('OFFLINE_META_TAG is exactly the marker isOfflineMode looks for', () => {
  const m = /^<meta name="([^"]+)" content="([^"]+)" \/>$/.exec(OFFLINE_META_TAG);
  assert.ok(m, `unexpected tag shape: ${OFFLINE_META_TAG}`);
  assert.equal(m[1], OFFLINE_META_NAME);
  assert.equal(isOfflineMode(fakeDoc({ [m[1]]: m[2] })), true);
});

test('no HTML page in the repo ships the offline marker (production stays online)', () => {
  // Only the local offline server (`npm run local-start`) may inject it —
  // at serve time, never in source. A committed marker would silently
  // cut production off from the catalog blob and telemetry.
  /** @type {string[]} */
  const offenders = [];
  const SKIP = new Set(['node_modules', '.git']);
  /** @param {string} dir */
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(ent.name)) continue;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.html') && readFileSync(p, 'utf-8').includes(OFFLINE_META_NAME)) {
        offenders.push(p);
      }
    }
  };
  walk(ROOT);
  assert.deepEqual(offenders, []);
});

test('the deploy workflow strips offline/ from the artifact and does not deploy for offline-only changes', () => {
  // The mocks are for `npm run local-start` only; shipping them would put a
  // fake catalog on the public site at /offline/catalog/. The changes gate
  // and the strip step must agree (see the CRITICAL note in deploy.yml).
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf-8');
  const drop = yml.split('\n').find((l) => /^\s*rm -rf node_modules\b/.test(l));
  assert.ok(drop, 'expected the "Drop dev-only artifacts" rm -rf line');
  assert.ok(drop.split(/\s+/).includes('offline'), `offline/ is not stripped: ${drop.trim()}`);

  const gate = /grep -vE '\^\(([^']+)\)'/.exec(yml);
  assert.ok(gate, 'expected the changes-gate ignore regex');
  const ignored = new RegExp(`^(${gate[1]})`);
  assert.ok(ignored.test('offline/catalog/puzzles.json'), 'offline/ changes must not trigger a deploy');
  assert.ok(!ignored.test('daily/page.js'), 'sanity: shipped paths still trigger a deploy');
});
