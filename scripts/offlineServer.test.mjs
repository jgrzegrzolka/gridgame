import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { createOfflineServer, toOfflineHtml, resolveStaticPath } from './offlineServer.mjs';
import { isOfflineMode, OFFLINE_META_TAG, OFFLINE_META_NAME } from '../offlineMode.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOB = 'https://styetanotherquiz.blob.core.windows.net/catalog/';

// ---- toOfflineHtml ------------------------------------------------------------

test('toOfflineHtml injects the offline marker as the first thing in <head>', () => {
  const out = toOfflineHtml('<!doctype html><html><head>\n<title>x</title></head><body></body></html>');
  assert.ok(out.includes(`<head>\n    ${OFFLINE_META_TAG}\n<title>`), out);
});

test('toOfflineHtml handles a <head> with attributes and injects only once', () => {
  const out = toOfflineHtml('<html><HEAD data-x="1"><title>x</title></HEAD><body><head></head></body></html>');
  assert.equal(out.split(OFFLINE_META_NAME).length - 1, 1);
  assert.ok(out.startsWith(`<html><HEAD data-x="1">\n    ${OFFLINE_META_TAG}`), out);
});

test('toOfflineHtml points catalog preloads at the local mock catalog', () => {
  const out = toOfflineHtml(`<head><link rel="preload" href="${BLOB}puzzles.json" as="fetch" /></head>`);
  assert.ok(out.includes('href="/offline/catalog/puzzles.json"'), out);
  assert.ok(!out.includes('blob.core.windows.net'));
});

test('toOfflineHtml on the real daily page leaves no Azure URL behind', () => {
  const out = toOfflineHtml(readFileSync(join(ROOT, 'daily', 'index.html'), 'utf-8'));
  assert.ok(!/blob\.core\.windows\.net|azure/i.test(out));
  // …and the page, as served, is detectably offline.
  const doc = {
    querySelector: (/** @type {string} */ sel) =>
      out.includes(OFFLINE_META_TAG) && sel === `meta[name="${OFFLINE_META_NAME}"]`
        ? { getAttribute: () => 'offline' }
        : null,
  };
  assert.equal(isOfflineMode(doc), true);
});

// ---- resolveStaticPath --------------------------------------------------------

test('resolveStaticPath maps URL paths onto files under the root', () => {
  // resolve(): on Windows '/r' becomes '<drive>:\r', as it does inside resolveStaticPath.
  const root = resolve('/r');
  assert.deepEqual(resolveStaticPath('/r', '/flags/countries.json'), { kind: 'file', path: join(root, 'flags', 'countries.json') });
  assert.deepEqual(resolveStaticPath('/r', '/daily/'), { kind: 'file', path: join(root, 'daily', 'index.html') });
  assert.deepEqual(resolveStaticPath('/r', '/'), { kind: 'file', path: join(root, 'index.html') });
});

test('resolveStaticPath refuses anything outside the root or inside a dot-folder', () => {
  for (const p of ['/../package.json', '/%2e%2e/secret', '/daily/%2E%2E/%2E%2E/x', '/.git/config', '/.catalog/puzzles.json', '/api/.funcignore', '/a%00b', '/%E0%A4%A']) {
    assert.deepEqual(resolveStaticPath('/r', p), { kind: 'forbidden' }, p);
  }
});

test('resolveStaticPath never serves the api/ sources (that prefix is the mock API)', () => {
  assert.deepEqual(resolveStaticPath('/r', '/api/local.settings.json'), { kind: 'forbidden' });
});

// ---- over HTTP ----------------------------------------------------------------

/** @type {import('node:http').Server} */
let server;
/** @type {number} */
let port;

before(async () => {
  server = createOfflineServer({ root: ROOT });
  await new Promise((res) => server.listen(0, '127.0.0.1', () => res(undefined)));
  port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
});
after(() => new Promise((res) => server.close(() => res(undefined))));

/**
 * @param {string} method
 * @param {string} path
 * @param {string} [body]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, text: string }>}
 */
function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('GET /daily/ serves the daily page marked offline, with no Azure URL', async () => {
  const r = await call('GET', '/daily/');
  assert.equal(r.status, 200);
  assert.match(String(r.headers['content-type']), /^text\/html/);
  assert.ok(r.text.includes(OFFLINE_META_TAG));
  assert.ok(!r.text.includes('blob.core.windows.net'));
});

test('GET /daily redirects to /daily/ so the page\'s relative URLs resolve', async () => {
  const r = await call('GET', '/daily?n=3');
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, '/daily/?n=3');
});

test('GET /offline/catalog/puzzles.json serves the committed mock catalog', async () => {
  const r = await call('GET', '/offline/catalog/puzzles.json');
  assert.equal(r.status, 200);
  assert.match(String(r.headers['content-type']), /^application\/json/);
  assert.deepEqual(JSON.parse(r.text), JSON.parse(readFileSync(join(ROOT, 'offline', 'catalog', 'puzzles.json'), 'utf-8')));
});

test('static assets get their real content types and ignore the ?v= cache-buster', async () => {
  const js = await call('GET', '/daily/page.js?v=__BUILD__');
  assert.equal(js.status, 200);
  assert.match(String(js.headers['content-type']), /^text\/javascript/);
  const svg = await call('GET', '/flags/svg/pl.svg');
  assert.equal(svg.status, 200);
  assert.match(String(svg.headers['content-type']), /^image\/svg\+xml/);
  const css = await call('GET', '/common.css');
  assert.match(String(css.headers['content-type']), /^text\/css/);
});

test('responses carry an exact Content-Length (no chunked encoding)', async () => {
  const api = await call('POST', '/api/v1/profile/ensure', JSON.stringify({ deviceId: 'length-test-device' }));
  assert.equal(api.headers['content-length'], String(Buffer.byteLength(api.text)));
  assert.equal(api.headers['transfer-encoding'], undefined);
  const page = await call('GET', '/daily/');
  assert.equal(page.headers['content-length'], String(Buffer.byteLength(page.text)));
});

test('responses are never cached, so edits show on reload', async () => {
  const r = await call('GET', '/flags/countries.json');
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('missing files are 404, forbidden paths are 404 too (nothing to probe)', async () => {
  assert.equal((await call('GET', '/nope/nothing.js')).status, 404);
  assert.equal((await call('GET', '/.git/config')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/%2e%2e/etc/passwd')).status, 404);
});

test('/api/* is answered by the mock API', async () => {
  const stats = await call('GET', '/api/v1/daily/stats/8');
  assert.equal(stats.status, 200);
  assert.match(String(stats.headers['content-type']), /^application\/json/);
  assert.equal(typeof JSON.parse(stats.text).totalAttempts, 'number');

  const body = JSON.stringify({ puzzleId: 8, foundCodes: ['de'], wrongCodes: [], totalCount: 8, durationMs: 1000, deviceId: 'http-test-device' });
  const post = await call('POST', '/api/v1/daily/result', body);
  assert.equal(post.status, 204);
  assert.equal(post.text, '');
  assert.equal(post.headers['content-length'], undefined, 'a 204 must not carry Content-Length (RFC 9110)');

  const unknown = await call('GET', '/api/v1/nope');
  assert.equal(unknown.status, 404);
  assert.deepEqual(JSON.parse(unknown.text), { error: 'not_available_offline' });
});

test('only GET and HEAD are served for static files', async () => {
  assert.equal((await call('POST', '/daily/')).status, 405);
  const head = await call('HEAD', '/daily/');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('the claim link minted over HTTP points back at this local server', async () => {
  const r = await call('POST', '/api/v1/sync/claim/token', JSON.stringify({ deviceId: 'origin-test-device' }));
  assert.equal(r.status, 200);
  assert.ok(JSON.parse(r.text).claimUrl.startsWith(`http://127.0.0.1:${port}/profile/sync/?claim=`), r.text);
});

test('every production API route answers over HTTP (none is left as "not available offline")', async () => {
  const dev = 'http-routes-device';
  const calls = [
    ['GET', '/api/health'],
    ['PUT', '/api/v1/profile', { deviceId: dev, nickname: 'Ala' }],
    ['POST', '/api/v1/quiz/record', { deviceId: dev, configKey: 'countries:60s', score: 10, durationMs: 60000, lowerWins: false }],
    ['GET', `/api/v1/quiz/leaderboard/countries:60s?deviceId=${dev}`],
    ['POST', '/api/v1/ttt/result', { deviceId: dev, opponentId: 'http-routes-other', mode: '3x3', outcome: 'win' }],
    ['GET', `/api/v1/ttt/result?deviceId=${dev}&opponentId=http-routes-other`],
    ['POST', '/api/v1/profile/requestDeletion', { deviceId: dev }],
  ];
  for (const [method, path, body] of calls) {
    const r = await call(/** @type {string} */ (method), /** @type {string} */ (path), body ? JSON.stringify(body) : undefined);
    assert.ok(r.status === 200 || r.status === 204, `${method} ${path} → ${r.status} ${r.text}`);
  }
});
