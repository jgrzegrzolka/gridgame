import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  parseArgs,
  parseApiRoutes,
  API_PROBES,
  findUncoveredRoutes,
  runApiChecks,
  discoverPages,
  classifyRequestUrl,
  browserCandidates,
  judgePage,
  formatReport,
  startServerProcess,
} from './verify-offline.mjs';
import { startLocal } from './local-start.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FUNCTIONS = join(ROOT, 'api', 'src', 'functions');

// ---- wiring -------------------------------------------------------------------

test('package.json wires `npm run verify:offline` to this script', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.scripts['verify:offline'], 'node scripts/verify-offline.mjs');
});

test('parseArgs: --browser <path> / --browser=<path>, env fallback, unknown flags rejected', () => {
  assert.deepEqual(parseArgs([], {}), { browserPath: null });
  assert.deepEqual(parseArgs(['--browser', '/x/chrome'], {}), { browserPath: '/x/chrome' });
  assert.deepEqual(parseArgs(['--browser=/y/chrome'], {}), { browserPath: '/y/chrome' });
  assert.deepEqual(parseArgs([], { VERIFY_OFFLINE_BROWSER: '/env/chrome' }), { browserPath: '/env/chrome' });
  assert.throws(() => parseArgs(['--browser'], {}), /--browser needs a path/);
  assert.throws(() => parseArgs(['--nope'], {}), /Unknown option: --nope/);
});

// ---- API endpoints: the list comes from PRODUCTION, not from the mock -------------

test('parseApiRoutes reads every route + method the production Azure Functions register', () => {
  const routes = parseApiRoutes(FUNCTIONS);
  const keys = routes.map((r) => `${r.method} ${r.route}`);
  assert.equal(keys.length, 21, keys.join('\n'));
  for (const k of [
    'GET /api/health',
    'GET /api/v1/daily/stats/{puzzleId}',
    'PUT /api/v1/profile',
    'GET /api/v1/profile',
    'GET /api/v1/quiz/leaderboard/{configKey}',
    'POST /api/v1/ttt/result',
    'GET /api/v1/ttt/result',
    'POST /api/v1/sync/merge',
  ]) assert.ok(keys.includes(k), `missing ${k}`);
  assert.equal(new Set(keys).size, keys.length, 'no duplicates');
});

test('parseApiRoutes handles a function without an explicit route and multi-method registrations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-'));
  try {
    writeFileSync(join(dir, 'a.js'), "app.http('ping', {\n  methods: ['GET'],\n  handler: async () => ({}) });");
    writeFileSync(join(dir, 'b.js'), "app.http('thing', {\n  route: 'v1/thing/{id}',\n  methods: [\"GET\", 'DELETE'],\n  handler });");
    writeFileSync(join(dir, 'notes.md'), 'app.http(\'ignored\', {})');
    assert.deepEqual(parseApiRoutes(dir).map((r) => `${r.method} ${r.route}`), [
      'GET /api/ping',
      'DELETE /api/v1/thing/{id}',
      'GET /api/v1/thing/{id}',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every production route has exactly one probe in the verify script', () => {
  assert.deepEqual(findUncoveredRoutes(parseApiRoutes(FUNCTIONS), API_PROBES), { missing: [], unknown: [] });
});

test('findUncoveredRoutes reports a production route without a probe (and a probe for no route)', () => {
  const routes = [{ method: 'GET', route: '/api/health' }, { method: 'POST', route: '/api/v1/new/thing' }];
  const probes = [{ method: 'GET', route: '/api/health' }, { method: 'GET', route: '/api/v1/gone' }];
  assert.deepEqual(findUncoveredRoutes(routes, /** @type {any} */ (probes)), {
    missing: ['POST /api/v1/new/thing'],
    unknown: ['GET /api/v1/gone'],
  });
});

test('runApiChecks: every probe gets a 2xx from the real offline server', async (t) => {
  const { server, url } = await startLocal({ root: ROOT, port: 0, open: false, log: () => {} });
  t.after(() => new Promise((res) => server.close(() => res(undefined))));
  const results = await runApiChecks(new URL(url).origin);
  assert.equal(results.length, API_PROBES.length);
  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
  for (const r of results) assert.ok(r.status >= 200 && r.status < 300, `${r.method} ${r.path} → ${r.status}`);
});

test('runApiChecks explains 404, 405, other non-2xx and network errors', async () => {
  const answers = new Map([
    ['/api/health', { status: 404, text: '{"error":"not_available_offline"}' }],
    ['/api/v1/daily/stats/8', { status: 405, text: '' }],
    ['/api/v1/daily/me', { status: 400, text: '{"error":"invalid_deviceId"}' }],
  ]);
  /** @type {typeof fetch} */
  const fetchImpl = /** @type {any} */ (async (/** @type {string} */ u) => {
    const path = new URL(u).pathname;
    if (path === '/api/v1/whoami') throw new Error('ECONNREFUSED');
    const a = answers.get(path) ?? { status: 200, text: '{}' };
    return { status: a.status, ok: a.status < 300, text: async () => a.text, json: async () => JSON.parse(a.text || '{}') };
  });
  const byPath = Object.fromEntries((await runApiChecks('http://127.0.0.1:1', { fetchImpl })).map((r) => [r.path.split('?')[0], r]));
  assert.match(byPath['/api/health'].reason, /404.*not mocked/i);
  assert.match(byPath['/api/v1/daily/stats/8'].reason, /405.*method/i);
  assert.match(byPath['/api/v1/daily/me'].reason, /400.*invalid_deviceId/);
  assert.match(byPath['/api/v1/whoami'].reason, /ECONNREFUSED/);
  for (const p of ['/api/health', '/api/v1/daily/stats/8', '/api/v1/daily/me', '/api/v1/whoami']) assert.equal(byPath[p].ok, false, p);
});

// ---- pages --------------------------------------------------------------------

test('discoverPages finds every HTML page of the site (not tooling, not node_modules)', () => {
  const pages = discoverPages(ROOT);
  const paths = pages.map((p) => p.path);
  assert.equal(paths.length, 19, paths.join('\n'));
  for (const p of ['/', '/daily/', '/daily/archive.html', '/daily/backlog/play.html?n=1', '/daily/ideas/play.html?k=1', '/profile/sync/', '/ticTacToe/solo/']) {
    assert.ok(paths.includes(p), `missing ${p}`);
  }
  assert.ok(paths.every((p) => p.startsWith('/') && !p.includes('node_modules') && !p.includes('/.')));
  assert.equal(pages.find((p) => p.path === '/daily/')?.ready, '#game:not([hidden])');
});

// ---- traffic ------------------------------------------------------------------

test('classifyRequestUrl: only 127.0.0.1 counts as local; everything else on the network is external', () => {
  assert.equal(classifyRequestUrl('http://127.0.0.1:4291/daily/'), 'local');
  assert.equal(classifyRequestUrl('ws://127.0.0.1:1999/parties/main/x'), 'local');
  assert.equal(classifyRequestUrl('https://styetanotherquiz.blob.core.windows.net/catalog/puzzles.json'), 'external');
  assert.equal(classifyRequestUrl('https://js.monitor.azure.com/scripts/b/ai.3.gbl.min.js'), 'external');
  assert.equal(classifyRequestUrl('http://localhost:4290/'), 'external');
  assert.equal(classifyRequestUrl('http://127.0.0.1.evil.example/'), 'external');
  assert.equal(classifyRequestUrl('wss://gridgame-ttt.jgrzegrzolka.partykit.dev/parties/main/'), 'external');
  for (const u of ['data:image/svg+xml,<svg/>', 'blob:http://127.0.0.1:4291/abc', 'about:blank']) {
    assert.equal(classifyRequestUrl(u), 'non-network', u);
  }
});

// ---- browser choice -------------------------------------------------------------

test('browserCandidates: an explicit path wins; otherwise installed Chrome, Edge, then Playwright\'s own Chromium', () => {
  assert.deepEqual(browserCandidates({ browserPath: '/x/chrome', managedPath: '/pw/chrome', exists: () => true }), [
    { label: 'browser at /x/chrome', options: { executablePath: '/x/chrome' } },
  ]);
  assert.deepEqual(browserCandidates({ browserPath: null, managedPath: '/pw/chrome', exists: () => true }).map((c) => c.label), [
    'installed Google Chrome', 'installed Microsoft Edge', 'Playwright Chromium (/pw/chrome)',
  ]);
  assert.deepEqual(browserCandidates({ browserPath: null, managedPath: '/pw/chrome', exists: () => false }).map((c) => c.label), [
    'installed Google Chrome', 'installed Microsoft Edge',
  ]);
});

// ---- judging a page load --------------------------------------------------------------

const CLEAN = { status: 200, ready: true, pageErrors: [], consoleErrors: [], failedRequests: [], badResponses: [], loadError: null };

test('judgePage: a clean load passes', () => {
  assert.deepEqual(judgePage(CLEAN), { ok: true, reasons: [] });
});

test('judgePage: every kind of problem fails with its own explanation', () => {
  const r = judgePage({
    status: 404,
    ready: false,
    pageErrors: ['ReferenceError: x is not defined'],
    consoleErrors: ['Failed to load resource'],
    failedRequests: ['GET http://127.0.0.1:1/a.js net::ERR_CONNECTION_REFUSED'],
    badResponses: ['500 GET http://127.0.0.1:1/api/v1/daily/me'],
    loadError: null,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reasons.length, 6);
  assert.match(r.reasons.join('\n'), /HTTP 404/);
  assert.match(r.reasons.join('\n'), /never showed its content/);
  assert.match(r.reasons.join('\n'), /ReferenceError/);
  assert.match(r.reasons.join('\n'), /ERR_CONNECTION_REFUSED/);
  assert.match(r.reasons.join('\n'), /500 GET/);
});

test('judgePage: a navigation that never completed is reported as such', () => {
  const r = judgePage({ ...CLEAN, status: null, loadError: 'Timeout 20000ms exceeded' });
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /did not load: Timeout/);
});

// ---- report + exit code -------------------------------------------------------------

const PASS = {
  setupError: null,
  server: { ok: true, detail: 'http://127.0.0.1:4291/daily/ (offline marker present)' },
  api: [{ method: 'GET', path: '/api/health', route: '/api/health', status: 200, ok: true, reason: '' }],
  pages: [{ path: '/daily/', ok: true, reasons: [], requests: 12 }],
  traffic: { observed: 40, local: 38, nonNetwork: 2, external: [] },
  stopped: { ok: true, detail: 'port 4291 closed' },
  browser: 'installed Google Chrome',
};

test('formatReport: all green → exit 0 and a summary of what was tested', () => {
  const { exitCode, text } = formatReport(PASS);
  assert.equal(exitCode, 0);
  assert.match(text, /PASSED/);
  assert.match(text, /Server started/);
  assert.match(text, /1\/1 API endpoints/);
  assert.match(text, /1\/1 pages/);
  assert.match(text, /0 requests left 127\.0\.0\.1/);
  assert.match(text, /Server stopped/);
  assert.match(text, /installed Google Chrome/);
});

test('formatReport: any failed check → exit 1 and each failure explained', () => {
  const { exitCode, text } = formatReport({
    ...PASS,
    api: [...PASS.api, { method: 'PUT', path: '/api/v1/profile', route: '/api/v1/profile', status: 405, ok: false, reason: 'HTTP 405: method not mocked' }],
    pages: [...PASS.pages, { path: '/privacy/', ok: false, reasons: ['console error: boom'], requests: 3 }],
    traffic: { ...PASS.traffic, external: ['GET https://styetanotherquiz.blob.core.windows.net/catalog/puzzles.json (from /daily/)'] },
  });
  assert.equal(exitCode, 1);
  assert.match(text, /FAILED/);
  assert.match(text, /PUT \/api\/v1\/profile.*405/);
  assert.match(text, /\/privacy\/.*console error: boom/s);
  assert.match(text, /blob\.core\.windows\.net/);
});

test('formatReport: a server that did not stop is a failure too', () => {
  const { exitCode, text } = formatReport({ ...PASS, stopped: { ok: false, detail: 'port 4291 still accepts connections' } });
  assert.equal(exitCode, 1);
  assert.match(text, /still accepts connections/);
});

test('formatReport: setup problems (no browser, no playwright-core) → exit 2 with what to do', () => {
  const { exitCode, text } = formatReport({ ...PASS, setupError: 'No Chromium-based browser found. Install Google Chrome, or …' });
  assert.equal(exitCode, 2);
  assert.match(text, /could not run/i);
  assert.match(text, /No Chromium-based browser found/);
});

// ---- the server process ------------------------------------------------------------------

test('startServerProcess runs the real `local-start` CLI, serves offline pages, and stop() frees the port', async () => {
  const srv = await startServerProcess(ROOT);
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/daily\/$/);
    const html = await (await fetch(srv.url)).text();
    assert.match(html, /<meta name="yaq-mode" content="offline"/);
  } finally {
    await srv.stop();
  }
  const port = Number(new URL(srv.url).port);
  const refused = await new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(true));
  });
  assert.equal(refused, true, `port ${port} should be closed after stop()`);
});
