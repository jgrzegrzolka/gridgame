/**
 * `npm run verify:offline` — prove the site works with no Azure at all.
 *
 *   npm run verify:offline
 *   npm run verify:offline -- --browser "C:\Program Files\Google\Chrome\Application\chrome.exe"
 *   VERIFY_OFFLINE_BROWSER=/path/to/chrome npm run verify:offline
 *
 * What it checks, in order:
 *   1. the offline server starts: the real `npm run local-start` CLI
 *      (scripts/local-start.mjs) on a free port, serving /daily/ with the
 *      offline marker;
 *   2. every API endpoint answers: the list is read from the PRODUCTION
 *      Azure Functions (api/src/functions/*.js), not from the mock, so a new
 *      production route that the mock lacks fails here. Each one is called
 *      over HTTP and must answer 2xx (a 404/405 means "not mocked");
 *   3. every page loads in headless Chromium: all HTML pages of the site,
 *      no HTTP error, no uncaught exception, no console error, no failed or
 *      erroring request, and key pages must actually render their content;
 *   4. no traffic leaves 127.0.0.1: every browser request and WebSocket is
 *      observed; anything to another host is recorded as a failure AND
 *      blocked, so a regression can never reach real Azure from here;
 *   5. the server is stopped again (its port no longer accepts connections).
 *
 * Exit code: 0 all checks passed · 1 a check failed · 2 could not run
 * (no browser, playwright-core missing, bad arguments). A report explaining
 * what was tested — or what failed and why — is printed either way.
 *
 * Browser: `playwright-core` (already a devDependency, also used by
 * scripts/generate-contours.mjs) drives an installed Chromium-based browser:
 * `--browser <path>` / $VERIFY_OFFLINE_BROWSER if given, otherwise installed
 * Google Chrome, then Microsoft Edge, then Playwright's own Chromium if one
 * was installed with `npx playwright-core install chromium`.
 *
 * Production is unaffected: this file lives in scripts/ (stripped from the
 * deploy artifact) and only talks to the local offline server it started.
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_LOAD_TIMEOUT_MS = 20_000;
const READY_TIMEOUT_MS = 10_000;
const SETTLE_TIMEOUT_MS = 4_000;
const SERVER_START_TIMEOUT_MS = 15_000;

// =============================================================================
// Arguments
// =============================================================================

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @returns {{ browserPath: string | null }}
 */
export function parseArgs(argv, env) {
  let browserPath = env.VERIFY_OFFLINE_BROWSER || null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--browser' || arg.startsWith('--browser=')) {
      const value = arg === '--browser' ? argv[++i] : arg.slice('--browser='.length);
      if (!value) throw new Error('--browser needs a path to a Chromium-based browser executable');
      browserPath = value;
    } else {
      throw new Error(`Unknown option: ${arg}  (supported: --browser <path>)`);
    }
  }
  return { browserPath };
}

// =============================================================================
// API endpoints — the list of routes comes from the production Functions
// =============================================================================

/**
 * @typedef {{ name: string, method: string, route: string }} ApiRoute
 *   `route` is the full template, e.g. `/api/v1/daily/stats/{puzzleId}`.
 */

/**
 * Read every `app.http(name, { route, methods })` registration in the
 * Azure Functions folder. Static parse: the handlers need `@azure/functions`
 * to load, and this must run with no API dependencies installed.
 *
 * @param {string} functionsDir
 * @returns {ApiRoute[]}  one entry per (route, method), sorted
 */
export function parseApiRoutes(functionsDir) {
  /** @type {ApiRoute[]} */
  const out = [];
  for (const file of readdirSync(functionsDir).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(join(functionsDir, file), 'utf-8');
    const chunks = src.split(/\bapp\.http\(/).slice(1);
    for (const chunk of chunks) {
      const name = /^\s*['"]([^'"]+)['"]/.exec(chunk)?.[1];
      if (!name) continue;
      const head = chunk.split(/\bhandler\b/)[0];
      const route = /\broute\s*:\s*['"]([^'"]+)['"]/.exec(head)?.[1] ?? name;
      const methodsSrc = /\bmethods\s*:\s*\[([^\]]*)\]/.exec(head)?.[1] ?? "'GET'";
      for (const m of methodsSrc.matchAll(/['"]([A-Za-z]+)['"]/g)) {
        out.push({ name, method: m[1].toUpperCase(), route: `/api/${route}` });
      }
    }
  }
  return out.sort((a, b) => `${a.route} ${a.method}`.localeCompare(`${b.route} ${b.method}`));
}

/**
 * @typedef {{ deviceA: string, deviceB: string, claimToken: string | null }} ProbeContext
 * @typedef {{
 *   method: string,
 *   route: string,
 *   path: (c: ProbeContext) => string,
 *   body?: (c: ProbeContext) => unknown,
 *   capture?: (json: any, c: ProbeContext) => void,
 * }} ApiProbe
 */

const q = encodeURIComponent;

/**
 * One valid request per production route, in an order that lets later
 * calls use what earlier ones created (the claim token feeds redeem /
 * preview / merge). Each must answer 2xx against the offline mock.
 *
 * @type {ApiProbe[]}
 */
export const API_PROBES = [
  { method: 'GET', route: '/api/health', path: () => '/api/health' },
  {
    method: 'POST', route: '/api/v1/daily/result', path: () => '/api/v1/daily/result',
    body: (c) => ({ puzzleId: 8, foundCodes: ['de', 'nl'], wrongCodes: ['at'], totalCount: 8, durationMs: 30_000, deviceId: c.deviceA, turnstileToken: '' }),
  },
  { method: 'GET', route: '/api/v1/daily/stats/{puzzleId}', path: () => '/api/v1/daily/stats/8?fresh=1' },
  { method: 'GET', route: '/api/v1/daily/me', path: (c) => `/api/v1/daily/me?deviceId=${q(c.deviceA)}` },
  { method: 'GET', route: '/api/v1/whoami', path: () => '/api/v1/whoami' },
  { method: 'POST', route: '/api/v1/profile/ensure', path: () => '/api/v1/profile/ensure', body: (c) => ({ deviceId: c.deviceA }) },
  { method: 'PUT', route: '/api/v1/profile', path: () => '/api/v1/profile', body: (c) => ({ deviceId: c.deviceA, nickname: 'Verifier' }) },
  { method: 'GET', route: '/api/v1/profile', path: (c) => `/api/v1/profile?id=${q(c.deviceA)}` },
  {
    method: 'POST', route: '/api/v1/profile/sync-blob', path: () => '/api/v1/profile/sync-blob',
    body: (c) => ({ deviceId: c.deviceA, blob: { engagement: {} } }),
  },
  { method: 'GET', route: '/api/v1/sync/hydrate', path: (c) => `/api/v1/sync/hydrate?deviceId=${q(c.deviceA)}` },
  {
    method: 'POST', route: '/api/v1/quiz/record', path: () => '/api/v1/quiz/record',
    body: (c) => ({ deviceId: c.deviceA, configKey: 'countries:60s', score: 12, durationMs: 60_000, lowerWins: false }),
  },
  {
    method: 'GET', route: '/api/v1/quiz/leaderboard/{configKey}',
    path: (c) => `/api/v1/quiz/leaderboard/countries:60s?deviceId=${q(c.deviceA)}&fresh=1`,
  },
  {
    method: 'POST', route: '/api/v1/ttt/result', path: () => '/api/v1/ttt/result',
    body: (c) => ({ deviceId: c.deviceA, opponentId: c.deviceB, mode: '3x3', outcome: 'win', turnstileToken: '' }),
  },
  { method: 'GET', route: '/api/v1/ttt/result', path: (c) => `/api/v1/ttt/result?deviceId=${q(c.deviceA)}&opponentId=${q(c.deviceB)}` },
  {
    method: 'POST', route: '/api/v1/sync/claim/token', path: () => '/api/v1/sync/claim/token',
    body: (c) => ({ deviceId: c.deviceA }),
    capture: (json, c) => { c.claimToken = typeof json?.token === 'string' ? json.token : null; },
  },
  { method: 'POST', route: '/api/v1/sync/claim/redeem', path: () => '/api/v1/sync/claim/redeem', body: (c) => ({ token: c.claimToken }) },
  {
    method: 'POST', route: '/api/v1/sync/preview', path: () => '/api/v1/sync/preview',
    body: (c) => ({ claimToken: c.claimToken, sourceDeviceId: c.deviceB }),
  },
  {
    method: 'POST', route: '/api/v1/sync/merge', path: () => '/api/v1/sync/merge',
    body: (c) => ({ claimToken: c.claimToken, sourceDeviceId: c.deviceB, resolutions: { daily: 'target', nickname: 'target' } }),
  },
  { method: 'GET', route: '/api/v1/sync/link', path: (c) => `/api/v1/sync/link?deviceId=${q(c.deviceA)}` },
  { method: 'POST', route: '/api/v1/dev/clear-local-rows', path: () => '/api/v1/dev/clear-local-rows' },
  {
    method: 'POST', route: '/api/v1/profile/requestDeletion', path: () => '/api/v1/profile/requestDeletion',
    body: (c) => ({ deviceId: c.deviceA, turnstileToken: '' }),
  },
];

/**
 * @param {Array<Pick<ApiRoute, 'method' | 'route'>>} routes  production routes
 * @param {Array<Pick<ApiProbe, 'method' | 'route'>>} probes
 * @returns {{ missing: string[], unknown: string[] }}  routes with no probe /
 *   probes that match no production route
 */
export function findUncoveredRoutes(routes, probes) {
  const r = new Set(routes.map((x) => `${x.method} ${x.route}`));
  const p = new Set(probes.map((x) => `${x.method} ${x.route}`));
  return { missing: [...r].filter((k) => !p.has(k)), unknown: [...p].filter((k) => !r.has(k)) };
}

/**
 * @typedef {{ method: string, route: string, path: string, status: number | null, ok: boolean, reason: string }} ApiResult
 */

/**
 * Call every probe against `origin` and explain anything that is not 2xx.
 *
 * @param {string} origin  e.g. http://127.0.0.1:4291
 * @param {{ probes?: ApiProbe[], fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<ApiResult[]>}
 */
export async function runApiChecks(origin, { probes = API_PROBES, fetchImpl = globalThis.fetch } = {}) {
  /** @type {ProbeContext} */
  const ctx = {
    deviceA: `verify-offline-a-${randomUUID().slice(0, 8)}`,
    deviceB: `verify-offline-b-${randomUUID().slice(0, 8)}`,
    claimToken: null,
  };
  /** @type {ApiResult[]} */
  const results = [];
  for (const probe of probes) {
    const path = probe.path(ctx);
    const body = probe.body ? JSON.stringify(probe.body(ctx)) : undefined;
    const base = { method: probe.method, route: probe.route, path };
    try {
      const res = await fetchImpl(`${origin}${path}`, {
        method: probe.method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body,
      });
      const text = await res.text();
      const ok = res.status >= 200 && res.status < 300;
      if (ok && probe.capture) probe.capture(text ? JSON.parse(text) : null, ctx);
      results.push({ ...base, status: res.status, ok, reason: ok ? '' : explainStatus(res.status, text) });
    } catch (err) {
      results.push({ ...base, status: null, ok: false, reason: `request failed: ${/** @type {Error} */ (err).message}` });
    }
  }
  return results;
}

/**
 * @param {number} status
 * @param {string} text
 */
function explainStatus(status, text) {
  const detail = text ? `: ${text.slice(0, 200)}` : '';
  if (status === 404) return `HTTP 404, endpoint not mocked offline${detail}`;
  if (status === 405) return `HTTP 405, the mock does not accept this method for this route${detail}`;
  return `HTTP ${status}${detail}`;
}

// =============================================================================
// Pages
// =============================================================================

/** Query strings for pages that need one to show real content. */
const PAGE_QUERY = /** @type {Record<string, string>} */ ({
  '/daily/backlog/play.html': '?n=1',
  '/daily/ideas/play.html': '?k=1',
});

/**
 * Pages whose content is worth proving actually rendered (catalog fetched,
 * API answered), not just that the document loaded. Selector must appear.
 */
const PAGE_READY = /** @type {Record<string, string>} */ ({
  '/daily/': '#game:not([hidden])',
  '/daily/archive.html': '#archive-list li',
  '/daily/backlog/play.html?n=1': '#game:not([hidden])',
  '/daily/ideas/play.html?k=1': '#game:not([hidden])',
  '/flagQuiz/': '#game:not([hidden])',
  '/profile/': '#achievements-grid:not([hidden])',
  '/profile/sync/': '#sync-qr-container:not([hidden])',
});

/** Folders that hold no site pages. */
const NOT_SITE = new Set(['node_modules', 'api', 'scripts', 'offline', 'infra', 'authoring', 'docs', 'party', 'tooling']);

/**
 * Every HTML page of the site, as the URL path to open.
 *
 * @param {string} root
 * @returns {Array<{ path: string, ready: string | null }>}
 */
export function discoverPages(root) {
  /** @type {string[]} */
  const files = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || (dir === root && NOT_SITE.has(ent.name)) || ent.name === 'node_modules') continue;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.html')) files.push(p);
    }
  };
  walk(root);
  return files
    .map((f) => {
      const rel = `/${relative(root, f).split(sep).join('/')}`;
      const base = rel.endsWith('/index.html') ? rel.slice(0, -'index.html'.length) : rel;
      const path = base + (PAGE_QUERY[base] ?? '');
      return { path, ready: PAGE_READY[path] ?? null };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

// =============================================================================
// Traffic
// =============================================================================

/**
 * @param {string} url
 * @returns {'local' | 'external' | 'non-network'}
 */
export function classifyRequestUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'external';
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return 'non-network';
  return u.hostname === '127.0.0.1' ? 'local' : 'external';
}

// =============================================================================
// Judging one page load
// =============================================================================

/**
 * @typedef {{
 *   status: number | null,
 *   ready: boolean,
 *   readySelector?: string | null,
 *   pageErrors: string[],
 *   consoleErrors: string[],
 *   failedRequests: string[],
 *   badResponses: string[],
 *   loadError: string | null,
 * }} PageObservation
 */

/**
 * @param {PageObservation} o
 * @returns {{ ok: boolean, reasons: string[] }}
 */
export function judgePage(o) {
  /** @type {string[]} */
  const reasons = [];
  if (o.loadError) reasons.push(`did not load: ${o.loadError}`);
  if (!o.loadError && o.status !== 200) reasons.push(`document answered HTTP ${o.status}`);
  if (!o.loadError && !o.ready) reasons.push(`never showed its content (waited for ${o.readySelector ?? 'its ready marker'})`);
  for (const e of o.pageErrors) reasons.push(`uncaught error: ${e}`);
  for (const e of o.consoleErrors) reasons.push(`console error: ${e}`);
  for (const e of o.failedRequests) reasons.push(`request failed: ${e}`);
  for (const e of o.badResponses) reasons.push(`error response: ${e}`);
  return { ok: reasons.length === 0, reasons };
}

// =============================================================================
// Report
// =============================================================================

/**
 * @typedef {{
 *   setupError: string | null,
 *   browser: string | null,
 *   server: { ok: boolean, detail: string } | null,
 *   api: ApiResult[],
 *   pages: Array<{ path: string, ok: boolean, reasons: string[], requests: number }>,
 *   traffic: { observed: number, local: number, nonNetwork: number, external: string[] },
 *   stopped: { ok: boolean, detail: string } | null,
 * }} VerifyResults
 */

/**
 * @param {VerifyResults} r
 * @returns {{ exitCode: 0 | 1 | 2, text: string }}
 */
export function formatReport(r) {
  const lines = [''];
  if (r.setupError) {
    lines.push('verify:offline could not run (exit code 2)', '', `  ${r.setupError}`, '');
    if (r.stopped) lines.push(`  Server: ${r.stopped.ok ? 'stopped' : 'NOT stopped'} (${r.stopped.detail})`, '');
    return { exitCode: 2, text: lines.join('\n') };
  }
  const apiFailed = r.api.filter((a) => !a.ok);
  const pagesFailed = r.pages.filter((p) => !p.ok);
  const serverOk = !!r.server?.ok;
  const stoppedOk = !!r.stopped?.ok;
  const trafficOk = r.traffic.external.length === 0;
  const pass = serverOk && r.api.length > 0 && apiFailed.length === 0 && r.pages.length > 0 && pagesFailed.length === 0 && trafficOk && stoppedOk;
  const mark = (/** @type {boolean} */ ok) => (ok ? '✔' : '✘');

  lines.push(pass ? 'verify:offline PASSED: the site works without Azure' : 'verify:offline FAILED: see ✘ below', '');
  lines.push(`  ${mark(serverOk)} Server started: ${r.server ? r.server.detail : 'not started'}`);
  lines.push(`  ${mark(r.api.length > 0 && apiFailed.length === 0)} ${r.api.length - apiFailed.length}/${r.api.length} API endpoints answered 2xx (every route of api/src/functions, no 404/405)`);
  for (const a of apiFailed) lines.push(`      ✘ ${a.method} ${a.path}: ${a.reason}`);
  lines.push(`  ${mark(r.pages.length > 0 && pagesFailed.length === 0)} ${r.pages.length - pagesFailed.length}/${r.pages.length} pages loaded in headless Chromium (${r.browser ?? 'no browser'}) without errors`);
  for (const p of pagesFailed) {
    lines.push(`      ✘ ${p.path}`);
    for (const reason of p.reasons) lines.push(`          ${reason}`);
  }
  lines.push(`  ${mark(trafficOk)} ${r.traffic.external.length} requests left 127.0.0.1 (${r.traffic.observed} browser requests observed: ${r.traffic.local} to 127.0.0.1, ${r.traffic.nonNetwork} data/blob URLs)`);
  for (const e of r.traffic.external) lines.push(`      ✘ blocked: ${e}`);
  lines.push(`  ${mark(stoppedOk)} Server stopped: ${r.stopped ? r.stopped.detail : 'unknown'}`);
  lines.push('');
  if (pass) {
    lines.push('  Pages checked: ' + r.pages.map((p) => p.path).join(', '));
    lines.push('');
  }
  return { exitCode: pass ? 0 : 1, text: lines.join('\n') };
}

// =============================================================================
// The offline server, as a child process (the real CLI)
// =============================================================================

/** @returns {Promise<number>} a port that was free a moment ago */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
}

/** @param {number} port @returns {Promise<boolean>} */
function portAcceptsConnections(port) {
  return new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

/**
 * Start `node scripts/local-start.mjs --no-open --port <free>` and wait for
 * it to announce its URL.
 *
 * @param {string} root
 * @returns {Promise<{ url: string, port: number, stop: () => Promise<{ ok: boolean, detail: string }> }>}
 */
export async function startServerProcess(root) {
  const port = await freePort();
  const child = spawn(process.execPath, [join(root, 'scripts', 'local-start.mjs'), '--no-open', '--port', String(port)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let exited = false;
  const exitedP = new Promise((resolve) => child.once('exit', () => { exited = true; resolve(undefined); }));

  const stop = async () => {
    if (!exited) {
      child.kill();
      await Promise.race([exitedP, new Promise((r) => setTimeout(r, 5_000))]);
      if (!exited) { child.kill('SIGKILL'); await exitedP; }
    }
    const open = await portAcceptsConnections(port);
    return open
      ? { ok: false, detail: `port ${port} still accepts connections after stopping the server` }
      : { ok: true, detail: `process exited, port ${port} closed` };
  };

  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`no "Daily puzzle:" line within ${SERVER_START_TIMEOUT_MS / 1000}s`)), SERVER_START_TIMEOUT_MS);
    /** @param {Error | null} err @param {string} [u] */
    function done(err, u) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      if (err) reject(err); else resolve(u);
    }
    /** @param {Buffer} chunk */
    function onData(chunk) {
      output += chunk.toString();
      const m = /Daily puzzle:\s+(http:\/\/\S+)/.exec(output);
      if (m) done(null, m[1]);
    }
    child.stdout.on('data', onData);
    child.stderr.on('data', (c) => { output += c.toString(); });
    child.once('exit', (code) => done(new Error(`local-start exited with code ${code}`)));
    child.once('error', (e) => done(e));
  }).catch(async (/** @type {Error} */ err) => {
    await stop();
    throw new Error(`${err.message}\n${output.trim()}`);
  });

  return { url: /** @type {string} */ (url), port, stop };
}

// =============================================================================
// Browser
// =============================================================================

/**
 * @param {{ browserPath: string | null, managedPath: string | null, exists: (p: string) => boolean }} o
 * @returns {Array<{ label: string, options: Record<string, string> }>}
 */
export function browserCandidates({ browserPath, managedPath, exists }) {
  if (browserPath) return [{ label: `browser at ${browserPath}`, options: { executablePath: browserPath } }];
  const list = [
    { label: 'installed Google Chrome', options: { channel: 'chrome' } },
    { label: 'installed Microsoft Edge', options: { channel: 'msedge' } },
  ];
  if (managedPath && exists(managedPath)) list.push({ label: `Playwright Chromium (${managedPath})`, options: { executablePath: managedPath } });
  return list;
}

/**
 * @param {string | null} browserPath
 * @returns {Promise<{ browser: import('playwright-core').Browser, label: string }>}
 */
async function launchBrowser(browserPath) {
  /** @type {typeof import('playwright-core')} */
  let pw;
  try {
    pw = await import('playwright-core');
  } catch {
    throw new Error('playwright-core is not installed. It is already a devDependency of this repo: run `npm install` once, then retry.');
  }
  let managedPath = null;
  try { managedPath = pw.chromium.executablePath(); } catch { /* none registered */ }
  const tried = [];
  for (const c of browserCandidates({ browserPath, managedPath, exists: existsSync })) {
    try {
      const browser = await pw.chromium.launch({ ...c.options, headless: true, timeout: 30_000 });
      return { browser, label: c.label };
    } catch (err) {
      tried.push(`  - ${c.label}: ${/** @type {Error} */ (err).message.split('\n')[0]}`);
    }
  }
  throw new Error(
    'No Chromium-based browser could be started for the headless check.\n' +
    tried.join('\n') + '\n' +
    '  Fix one of:\n' +
    '  - install Google Chrome or Microsoft Edge, or\n' +
    '  - run `npx playwright-core install chromium` once, or\n' +
    '  - point at a Chromium/Chrome executable: npm run verify:offline -- --browser <path>',
  );
}

/**
 * Load every page in a fresh tab, record what happened, block external traffic.
 *
 * @param {import('playwright-core').Browser} browser
 * @param {string} origin
 * @param {Array<{ path: string, ready: string | null }>} pages
 * @param {(line: string) => void} log
 */
async function checkPages(browser, origin, pages, log) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const traffic = { observed: 0, local: 0, nonNetwork: 0, external: /** @type {string[]} */ ([]) };
  let current = '(none)';

  context.on('request', (req) => {
    traffic.observed += 1;
    const kind = classifyRequestUrl(req.url());
    if (kind === 'local') traffic.local += 1;
    else if (kind === 'non-network') traffic.nonNetwork += 1;
  });
  // Record AND block: nothing may leave 127.0.0.1, not even by accident.
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (classifyRequestUrl(url) === 'external') {
      traffic.external.push(`${route.request().method()} ${url} (from ${current})`);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  await context.routeWebSocket((u) => classifyRequestUrl(u.toString()) === 'external', (ws) => {
    traffic.external.push(`WebSocket ${ws.url()} (from ${current})`);
    ws.close();
  });

  const results = [];
  for (const { path, ready } of pages) {
    current = path;
    const page = await context.newPage();
    /** @type {PageObservation} */
    const obs = { status: null, ready: ready === null, readySelector: ready, pageErrors: [], consoleErrors: [], failedRequests: [], badResponses: [], loadError: null };
    let requests = 0;
    let watching = true;
    page.on('request', () => { requests += 1; });
    page.on('pageerror', (e) => { if (watching) obs.pageErrors.push(e.message); });
    page.on('console', (m) => { if (watching && m.type() === 'error') obs.consoleErrors.push(m.text()); });
    page.on('requestfailed', (req) => {
      const why = req.failure()?.errorText ?? '';
      // External requests are reported (and blocked) under traffic; an
      // ERR_ABORTED is the browser cancelling a request, not a failure.
      if (!watching || classifyRequestUrl(req.url()) !== 'local' || why.includes('ERR_ABORTED')) return;
      obs.failedRequests.push(`${req.method()} ${req.url()} ${why}`);
    });
    page.on('response', (res) => {
      if (watching && res.status() >= 400 && classifyRequestUrl(res.url()) === 'local') {
        obs.badResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
      }
    });
    try {
      const res = await page.goto(origin + path, { waitUntil: 'load', timeout: PAGE_LOAD_TIMEOUT_MS });
      obs.status = res ? res.status() : null;
      if (ready) obs.ready = await page.waitForSelector(ready, { state: 'attached', timeout: READY_TIMEOUT_MS }).then(() => true, () => false);
      await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }).catch(() => {});
    } catch (err) {
      obs.loadError = /** @type {Error} */ (err).message.split('\n')[0];
    }
    watching = false;
    await page.close();
    const verdict = judgePage(obs);
    log(`  ${verdict.ok ? '✔' : '✘'} ${path}`);
    results.push({ path, ok: verdict.ok, reasons: verdict.reasons, requests });
  }
  await context.close();
  return { results, traffic };
}

// =============================================================================
// Orchestration
// =============================================================================

/**
 * @param {{ root?: string, browserPath?: string | null, log?: (line: string) => void }} [opts]
 * @returns {Promise<VerifyResults>}
 */
export async function runVerify({ root = ROOT, browserPath = null, log = (l) => console.log(l) } = {}) {
  /** @type {VerifyResults} */
  const r = {
    setupError: null, browser: null, server: null, api: [], pages: [],
    traffic: { observed: 0, local: 0, nonNetwork: 0, external: [] }, stopped: null,
  };

  log('• Launching headless Chromium…');
  let browser;
  try {
    const launched = await launchBrowser(browserPath);
    browser = launched.browser;
    r.browser = launched.label;
    log(`  using ${launched.label}`);
  } catch (err) {
    r.setupError = /** @type {Error} */ (err).message;
    return r;
  }

  /** @type {Awaited<ReturnType<typeof startServerProcess>> | null} */
  let server = null;
  /** Ctrl+C / kill: never leave the server behind, and say what happened. */
  const stopOnSignal = async (/** @type {NodeJS.Signals} */ signal) => {
    const stopped = server ? await server.stop() : { ok: true, detail: 'no server was running' };
    await browser?.close().catch(() => {});
    console.log(`\nverify:offline interrupted (${signal}): checks not completed. Server ${stopped.ok ? 'stopped' : 'NOT stopped'} (${stopped.detail}).`);
    process.exit(signal === 'SIGTERM' ? 143 : 130);
  };
  process.once('SIGINT', stopOnSignal);
  process.once('SIGTERM', stopOnSignal);
  try {
    log('• Starting the offline server (npm run local-start)…');
    try {
      server = await startServerProcess(root);
      const res = await fetch(server.url);
      const html = await res.text();
      const marked = html.includes('<meta name="yaq-mode" content="offline"');
      r.server = res.status === 200 && marked
        ? { ok: true, detail: `${server.url} answered 200 with the offline marker` }
        : { ok: false, detail: `${server.url} answered ${res.status}${marked ? '' : ' without the offline marker'}` };
    } catch (err) {
      r.server = { ok: false, detail: /** @type {Error} */ (err).message };
    }

    if (server && r.server.ok) {
      const origin = new URL(server.url).origin;
      log('• Calling every API endpoint…');
      const coverage = findUncoveredRoutes(parseApiRoutes(join(root, 'api', 'src', 'functions')), API_PROBES);
      r.api = [
        ...(await runApiChecks(origin)),
        ...coverage.missing.map((k) => ({
          method: k.split(' ')[0], route: k.split(' ')[1], path: k.split(' ')[1], status: null, ok: false,
          reason: 'production route has no probe in scripts/verify-offline.mjs (add one, and a mock in scripts/offlineApi.mjs if missing)',
        })),
        ...coverage.unknown.map((k) => ({
          method: k.split(' ')[0], route: k.split(' ')[1], path: k.split(' ')[1], status: null, ok: false,
          reason: 'probe matches no production route in api/src/functions (route renamed or removed?)',
        })),
      ];
      log('• Loading every page in headless Chromium…');
      const pageRun = await checkPages(browser, origin, discoverPages(root), log);
      r.pages = pageRun.results;
      r.traffic = pageRun.traffic;
    }
  } finally {
    await browser.close().catch(() => {});
    log('• Stopping the server…');
    r.stopped = server ? await server.stop() : { ok: true, detail: 'no server was running' };
    process.off('SIGINT', stopOnSignal);
    process.off('SIGTERM', stopOnSignal);
  }
  return r;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(`verify:offline: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 2;
    return;
  }
  const results = await runVerify({ browserPath: args.browserPath });
  const { exitCode, text } = formatReport(results);
  console.log(text);
  process.exitCode = exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`verify:offline crashed: ${err?.stack ?? err}`);
    process.exitCode = 2;
  });
}
