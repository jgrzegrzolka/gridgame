/**
 * `npm run verify:connectgame`: play the Connect game in a real headless
 * browser and check what a player sees.
 *
 *   npm run verify:connectgame
 *   npm run verify:connectgame -- --browser /path/to/chrome     (optional)
 *   VERIFY_CONNECTGAME_BROWSER=/path/to/chrome npm run verify:connectgame
 *
 * What it checks:
 *   1. a random puzzle each game: six games in a row (the first load, then
 *      Play again five times) each deal a pair joined by land, and the pairs
 *      vary;
 *   2. a blank map with only the start and the end: in each of those games the
 *      map draws exactly the two end countries and nothing else;
 *   3. a guessed country appears: typing a country on the route draws it on
 *      the map next to the ends, adds its flag to the guess row and counts it;
 *   4. the result screen: finishing the route shows "Your route: N" and
 *      "Shortest route: N", each a row of flags from the start to the end, with
 *      the whole map back; giving up on the next game shows only the shortest
 *      route and keeps the typed flags.
 *   Plus: no uncaught page error or console error anywhere along the way.
 *
 * It starts the offline server itself (the real `npm run local-start` CLI on a
 * free port, no Azure) and stops it again. The browser is found without a
 * path: installed Chrome, then Edge, then Playwright's own Chromium, then any
 * other Chromium build in Playwright's browser folder (in this sandbox that is
 * the Chromium preinstalled under $PLAYWRIGHT_BROWSERS_PATH, an older build
 * than the one playwright-core would download). `--browser` overrides.
 *
 * Exit code: 0 all checks passed · 1 a check failed · 2 could not run.
 * Lives in scripts/ (stripped from the deploy artifact).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

import { browserCandidates, startServerProcess } from './verify-offline.mjs';
import { connectPool, findChain, puzzlePairs } from '../flags/connect.js';
import { LAND_BORDERS } from '../flags/landBorders.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Games dealt in a row for the randomness check. */
const GAMES = 6;
const READY_TIMEOUT_MS = 20_000;
/** A far-off island: never an end, never on a route, so typing it only adds it to the map (Japan). */
const OFF_ROUTE_GUESS = 'jp';

// =============================================================================
// Arguments
// =============================================================================

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @returns {{ browserPath: string | null }}
 */
export function parseArgs(argv, env) {
  let browserPath = env.VERIFY_CONNECTGAME_BROWSER || null;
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
// Browser: found without a path from the user
// =============================================================================

/** Where the executable sits inside a Playwright Chromium folder, per platform. */
const CHROMIUM_LAYOUTS = [
  'chrome-linux64/chrome',
  'chrome-linux/chrome',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-linux/headless_shell',
  'chrome-win64/chrome.exe',
  'chrome-win/chrome.exe',
  'chrome-headless-shell-win64/chrome-headless-shell.exe',
  'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
  'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  'chrome-headless-shell-mac-x64/chrome-headless-shell',
];

/**
 * Every Chromium build in Playwright's browser folder (the folder holding the
 * build playwright-core wants, `managedPath`), newest first, full Chromium
 * before the headless shell of the same build. playwright-core only ever
 * looks for its own exact build; a machine (or sandbox) can hold others that
 * drive this check just as well.
 *
 * @param {{ managedPath: string | null, readdir: (dir: string) => string[], exists: (p: string) => boolean }} o
 * @returns {Array<{ label: string, options: { executablePath: string } }>}
 */
export function playwrightChromiums({ managedPath, readdir, exists }) {
  if (!managedPath) return [];
  // <browsers>/chromium-1228/chrome-linux64/chrome → <browsers>
  const parts = managedPath.split(/[\\/]/);
  const buildAt = parts.findIndex((p) => /^chromium(_headless_shell)?-\d+$/.test(p));
  if (buildAt < 1) return [];
  const browsersDir = parts.slice(0, buildAt).join('/');
  let entries;
  try {
    entries = readdir(browsersDir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of entries) {
    const m = /^chromium(_headless_shell)?-(\d+)$/.exec(name);
    if (!m) continue;
    const exe = CHROMIUM_LAYOUTS.map((l) => `${browsersDir}/${name}/${l}`).find((p) => exists(p));
    if (exe) found.push({ name, build: Number(m[2]), shell: !!m[1], exe });
  }
  found.sort((a, b) => b.build - a.build || Number(a.shell) - Number(b.shell));
  return found.map((f) => ({
    label: `Chromium from the Playwright browser folder: ${f.name} (${f.exe})`,
    options: { executablePath: f.exe },
  }));
}

/**
 * verify:offline's order (explicit path, Chrome, Edge, Playwright's own
 * build), then any other Chromium build in Playwright's browser folder.
 *
 * @param {{ browserPath: string | null, managedPath: string | null, readdir: (dir: string) => string[], exists: (p: string) => boolean }} o
 */
export function connectBrowserCandidates({ browserPath, managedPath, readdir, exists }) {
  const base = browserCandidates({ browserPath, managedPath, exists });
  if (browserPath) return base;
  const taken = new Set(base.map((c) => /** @type {any} */ (c.options).executablePath).filter(Boolean));
  return [...base, ...playwrightChromiums({ managedPath, readdir, exists }).filter((c) => !taken.has(c.options.executablePath))];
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
  const candidates = connectBrowserCandidates({ browserPath, managedPath, exists: existsSync, readdir: (d) => readdirSync(d) });
  for (const c of candidates) {
    try {
      const browser = await pw.chromium.launch({ ...c.options, headless: true, timeout: 30_000 });
      return { browser, label: c.label };
    } catch (err) {
      tried.push(`  - ${c.label}: ${/** @type {Error} */ (err).message.split('\n')[0]}`);
    }
  }
  throw new Error(
    'No Chromium-based browser could be started.\n' + tried.join('\n') + '\n' +
    '  Fix one of:\n' +
    '  - install Google Chrome or Microsoft Edge, or\n' +
    '  - run `npx playwright-core install chromium` once, or\n' +
    '  - point at a Chromium/Chrome executable: npm run verify:connectgame -- --browser <path>',
  );
}

// =============================================================================
// Verdicts: pure, so each one is unit-tested (verify-connectgame.test.mjs)
// =============================================================================

/** @typedef {{ ok: boolean, detail: string }} Verdict */
/** @typedef {{ blank: boolean, codes: string[] }} Drawn  what the map renders: the country of every visible shape */

const sorted = (/** @type {string[]} */ xs) => [...xs].sort();
const sameSet = (/** @type {string[]} */ a, /** @type {string[]} */ b) => sorted(a).join() === sorted(b).join();
const route = (/** @type {string[]} */ names) => names.join(' › ');

/**
 * @param {Array<{ start: string | null, end: string | null, title?: string }>} games
 * @param {(start: string, end: string) => boolean} isValid  a pair the game may deal (joined by land, not neighbours)
 * @returns {Verdict}
 */
export function judgeRandomGames(games, isValid) {
  if (games.length < 2) return { ok: false, detail: `only ${games.length} game(s) observed` };
  const problems = [];
  for (const g of games) {
    if (!g.start || !g.end) problems.push(`could not read the countries in "${g.title ?? '?'}"`);
    else if (!isValid(g.start, g.end)) problems.push(`${g.start} → ${g.end} is not a land-joined puzzle`);
  }
  const distinct = new Set(games.map((g) => `${g.start}>${g.end}`)).size;
  // One repeat in a handful of games can be chance (1 in ~17 000 pairs); two cannot.
  if (distinct < games.length - 1) problems.push(`only ${distinct} different pair(s) in ${games.length} games`);
  const pairs = games.map((g) => `${g.start} → ${g.end}`).join(', ');
  return problems.length
    ? { ok: false, detail: `${problems.join('; ')} (${pairs})` }
    : { ok: true, detail: `${games.length} games, ${distinct} different pairs, all joined by land: ${pairs}` };
}

/**
 * @param {Array<{ start: string | null, end: string | null, drawn: Drawn }>} games
 * @returns {Verdict}
 */
export function judgeBlankStart(games) {
  if (games.length === 0) return { ok: false, detail: 'no game observed' };
  const problems = [];
  for (const g of games) {
    const want = [g.start ?? '?', g.end ?? '?'];
    if (!g.drawn.blank) problems.push(`${g.start} → ${g.end}: map is not blank`);
    if (!sameSet(g.drawn.codes, want)) problems.push(`${g.start} → ${g.end}: map shows ${sorted(g.drawn.codes).join(', ')}, expected only ${sorted(want).join(', ')}`);
  }
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : { ok: true, detail: `all ${games.length} games started on a blank map showing only their two ends` };
}

/**
 * @param {{ start: string, end: string }} game
 * @param {{ guess: string, drawn: Drawn, tiles: number, counter: string }} seen  right after typing the first guess
 * @returns {Verdict}
 */
export function judgeGuessAppears(game, seen) {
  const want = [game.start, game.end, seen.guess];
  const problems = [];
  if (!sameSet(seen.drawn.codes, want)) problems.push(`map shows ${sorted(seen.drawn.codes).join(', ')}, expected ${sorted(want).join(', ')}`);
  if (!seen.drawn.blank) problems.push('map is no longer blank');
  if (seen.tiles !== 1) problems.push(`guess row holds ${seen.tiles} flags, expected 1`);
  if (seen.counter !== 'Guesses: 1') problems.push(`counter reads "${seen.counter}", expected "Guesses: 1"`);
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : { ok: true, detail: `typed ${seen.guess}: drawn next to ${game.start} and ${game.end}, flag added, counter "Guesses: 1"` };
}

/**
 * @typedef {{
 *   yourTitle: string, yourTitleVisible: boolean, yours: string[],
 *   shortestTitle: string, shortest: string[],
 *   guessRowVisible: boolean, mapBlank: boolean, mentionsConnected?: boolean,
 * }} ResultSeen  tile lists are country names as the tiles show them
 */

/**
 * @param {ResultSeen} seen
 * @param {{ yours: string[], shortest: string[] }} want
 * @returns {Verdict}
 */
export function judgeWinResult(seen, want) {
  const problems = [];
  const wantYourTitle = `Your route: ${want.yours.length}`;
  const wantShortTitle = `Shortest route: ${want.shortest.length}`;
  if (!seen.yourTitleVisible) problems.push('Your route heading is hidden');
  if (seen.yourTitle !== wantYourTitle) problems.push(`heading "${seen.yourTitle}", expected "${wantYourTitle}"`);
  if (route(seen.yours) !== route(want.yours)) problems.push(`your route flags ${route(seen.yours)}, expected ${route(want.yours)}`);
  if (seen.shortestTitle !== wantShortTitle) problems.push(`heading "${seen.shortestTitle}", expected "${wantShortTitle}"`);
  if (route(seen.shortest) !== route(want.shortest)) problems.push(`shortest route flags ${route(seen.shortest)}, expected ${route(want.shortest)}`);
  if (seen.guessRowVisible) problems.push('the row of typed flags is still shown');
  if (seen.mapBlank) problems.push('the map is still blank');
  if (seen.mentionsConnected) problems.push('the page still shows the old "Connected!" text');
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : { ok: true, detail: `"${wantYourTitle}" ${route(seen.yours)} / "${wantShortTitle}" ${route(seen.shortest)}, whole map back` };
}

/**
 * @param {ResultSeen} seen
 * @param {{ shortest: string[] }} want
 * @returns {Verdict}
 */
export function judgeGiveUpResult(seen, want) {
  const problems = [];
  const wantShortTitle = `Shortest route: ${want.shortest.length}`;
  if (seen.yourTitleVisible || seen.yours.length) problems.push('Your route is shown after giving up');
  if (seen.shortestTitle !== wantShortTitle) problems.push(`heading "${seen.shortestTitle}", expected "${wantShortTitle}"`);
  if (route(seen.shortest) !== route(want.shortest)) problems.push(`shortest route flags ${route(seen.shortest)}, expected ${route(want.shortest)}`);
  if (!seen.guessRowVisible) problems.push('the typed flags disappeared');
  if (seen.mapBlank) problems.push('the map is still blank');
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : { ok: true, detail: `no "Your route"; "${wantShortTitle}" ${route(seen.shortest)}; typed flags kept; whole map back` };
}

// =============================================================================
// Report
// =============================================================================

/**
 * @typedef {{
 *   setupError: string | null,
 *   browser: string | null,
 *   server: { ok: boolean, detail: string } | null,
 *   checks: Array<{ name: string, ok: boolean, detail: string }>,
 *   errors: string[],
 *   stopped: { ok: boolean, detail: string } | null,
 * }} ConnectResults
 */

/**
 * @param {ConnectResults} r
 * @returns {{ exitCode: 0 | 1 | 2, text: string }}
 */
export function formatReport(r) {
  const lines = [''];
  if (r.setupError) {
    lines.push('verify:connectgame could not run (exit code 2)', '', `  ${r.setupError}`, '');
    if (r.stopped) lines.push(`  Server: ${r.stopped.ok ? 'stopped' : 'NOT stopped'} (${r.stopped.detail})`, '');
    return { exitCode: 2, text: lines.join('\n') };
  }
  const mark = (/** @type {boolean} */ ok) => (ok ? '✔' : '✘');
  const serverOk = !!r.server?.ok;
  const stoppedOk = !!r.stopped?.ok;
  const pass = serverOk && r.checks.length > 0 && r.checks.every((c) => c.ok) && r.errors.length === 0 && stoppedOk;
  lines.push(pass ? 'verify:connectgame PASSED' : 'verify:connectgame FAILED: see ✘ below', '');
  lines.push(`  Browser: ${r.browser ?? 'none'}`);
  lines.push(`  ${mark(serverOk)} Server started: ${r.server ? r.server.detail : 'not started'}`);
  for (const c of r.checks) lines.push(`  ${mark(c.ok)} ${c.name}: ${c.detail}`);
  lines.push(`  ${mark(r.errors.length === 0)} ${r.errors.length} page / console error(s)`);
  for (const e of r.errors) lines.push(`      ${e}`);
  lines.push(`  ${mark(stoppedOk)} Server stopped: ${r.stopped ? r.stopped.detail : 'unknown'}`);
  lines.push('');
  return { exitCode: pass ? 0 : 1, text: lines.join('\n') };
}

// =============================================================================
// Playing the game
// =============================================================================

/** English names as the page shows them, and back. */
function countryNames(root) {
  const countries = JSON.parse(readFileSync(join(root, 'flags', 'countries.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(root, 'i18n', 'en.json'), 'utf8'));
  const pool = connectPool(countries);
  const nameOf = new Map(pool.map((/** @type {{ code: string, name: string }} */ c) => [c.code, en.country?.[c.code] ?? c.name]));
  const codeOf = new Map([...nameOf].map(([code, name]) => [name, code]));
  return { pool, nameOf, codeOf };
}

/**
 * Play through the checks in one browser tab.
 *
 * @param {import('playwright-core').Browser} browser
 * @param {string} origin
 * @param {string} root
 * @param {(line: string) => void} log
 * @returns {Promise<{ checks: ConnectResults['checks'], errors: string[] }>}
 */
async function playConnect(browser, origin, root, log) {
  const { pool, nameOf, codeOf } = countryNames(root);
  const valid = new Set(puzzlePairs(LAND_BORDERS, pool.map((/** @type {{ code: string }} */ c) => c.code)).map((p) => `${p.start}>${p.end}`));
  const names = (/** @type {string[]} */ codes) => codes.map((c) => nameOf.get(c) ?? c);
  /** @type {ConnectResults['checks']} */
  const checks = [];
  /** @type {string[]} */
  const errors = [];

  const context = await browser.newContext({ viewport: { width: 900, height: 1000 }, locale: 'en-US', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(() => { try { localStorage.setItem('gridgame.lang', 'en'); } catch { /* ignore */ } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console error: ${m.text()}`); });

  /** Wait for a dealt game with its map mounted; read the pair from the title. */
  const readGame = async () => {
    await page.waitForFunction(() => (document.getElementById('connect-title')?.textContent || '').includes('→'), null, { timeout: READY_TIMEOUT_MS });
    await page.waitForSelector('#flag-map-section > svg', { timeout: READY_TIMEOUT_MS });
    await page.waitForTimeout(400); // flags painted
    const title = (await page.textContent('#connect-title') || '').trim();
    const [a, b] = title.split(' → ');
    return { title, start: codeOf.get(a) ?? null, end: codeOf.get(b) ?? null };
  };
  /** The country of every map shape the browser actually renders (computed visibility). */
  const drawn = () => page.evaluate(() => {
    const svg = document.querySelector('#flag-map-section > svg');
    const codes = new Set();
    for (const el of svg ? svg.querySelectorAll('path, circle, line, polygon, rect, image') : []) {
      if (el.closest('defs')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'visible' || cs.display === 'none' || cs.opacity === '0') continue;
      const owner = el.getAttribute('data-hit-for') || el.closest('.map-country')?.id || `(${el.id || el.tagName})`;
      codes.add(owner);
    }
    return { blank: !!document.getElementById('flag-map-section')?.classList.contains('is-blank'), codes: [...codes] };
  });
  const tileCount = () => page.$$eval('#connect-guesses li', (lis) => lis.length);
  /** Type a country the way a player does and wait for its flag to land. */
  const type = async (/** @type {string} */ code) => {
    const before = await tileCount();
    const name = nameOf.get(code) ?? code;
    await page.fill('#connect-input', name);
    await page.waitForTimeout(150);
    if ((await tileCount()) === before) {
      // Not picked outright (the name is a prefix of another): pick its own row.
      const exact = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
      const row = page.locator('#connect-suggestions li').filter({ hasText: exact });
      if (await row.count()) await row.first().click();
      else await page.press('#connect-input', 'Enter');
    }
    await page.waitForFunction((n) => document.querySelectorAll('#connect-guesses li').length === n + 1, before, { timeout: 5_000 });
    await page.waitForTimeout(300);
  };
  /** What the result screen shows, as a player sees it. */
  const result = async () => {
    await page.waitForSelector('#result:not([hidden])', { timeout: 5_000 });
    await page.waitForTimeout(500);
    const row = (/** @type {string} */ id) => page.$$eval(`#${id} li`, (lis) => lis.map((li) => /** @type {HTMLElement} */ (li).dataset.name || ''));
    return {
      yourTitleVisible: await page.isVisible('#connect-your-title'),
      yourTitle: (await page.textContent('#connect-your-title') || '').trim(),
      yours: await row('connect-your-route'),
      shortestTitle: (await page.textContent('#connect-shortest-title') || '').trim(),
      shortest: await row('connect-route'),
      guessRowVisible: await page.isVisible('#connect-guesses'),
      mapBlank: (await drawn()).blank,
      mentionsConnected: /Connected!/.test(await page.innerText('body')),
    };
  };
  const playAgain = async (/** @type {string} */ id) => {
    await Promise.all([page.waitForNavigation({ timeout: READY_TIMEOUT_MS }), page.click(`#${id}`)]);
  };

  try {
    // 1 + 2: deal six games (first load, then Play again), each on a blank map.
    log(`• Dealing ${GAMES} games (first load, then Play again)…`);
    await page.goto(`${origin}/connect/`, { timeout: READY_TIMEOUT_MS });
    /** @type {Array<{ title: string, start: string | null, end: string | null, drawn: Drawn }>} */
    const games = [];
    for (let i = 0; i < GAMES; i++) {
      if (i > 0) await playAgain('play-again-inline');
      const g = await readGame();
      games.push({ ...g, drawn: await drawn() });
      log(`    game ${i + 1}: ${g.title}`);
    }
    checks.push({ name: 'A random puzzle each game', ...judgeRandomGames(games, (s, e) => valid.has(`${s}>${e}`)) });
    checks.push({ name: 'Blank map with only the start and the end', ...judgeBlankStart(games) });

    // 3: a guess appears. The off-route island, because a route country can
    // end the round at once (one country in between) and leave nothing to see.
    const game = games[games.length - 1];
    if (!game.start || !game.end) throw new Error(`could not read the last game's countries ("${game.title}")`);
    const shortest = findChain(LAND_BORDERS, game.start, game.end) ?? [];
    log(`• Typing ${nameOf.get(OFF_ROUTE_GUESS)} in ${game.title}…`);
    await type(OFF_ROUTE_GUESS);
    const counter = (await page.textContent('#connect-count') || '').trim();
    checks.push({
      name: 'A guessed country appears',
      ...judgeGuessAppears({ start: game.start, end: game.end }, { guess: OFF_ROUTE_GUESS, drawn: await drawn(), tiles: await tileCount(), counter }),
    });

    // 4a: type the route: the win screen.
    log(`• Typing the route: ${names(shortest.slice(1, -1)).join(', ')}…`);
    for (const code of shortest.slice(1, -1)) await type(code);
    checks.push({ name: 'Result screen after a win', ...judgeWinResult(await result(), { yours: names(shortest), shortest: names(shortest) }) });

    // 4b: Play again from the result, type one country, give up.
    log('• Next game: one guess, then giving up…');
    await playAgain('play-again');
    const next = await readGame();
    if (!next.start || !next.end) throw new Error(`could not read the countries in "${next.title}"`);
    await type(OFF_ROUTE_GUESS);
    await page.click('#give-up');
    const nextShortest = findChain(LAND_BORDERS, next.start, next.end) ?? [];
    checks.push({ name: `Result screen after giving up (${next.title})`, ...judgeGiveUpResult(await result(), { shortest: names(nextShortest) }) });
  } catch (err) {
    checks.push({ name: 'Playing the game', ok: false, detail: /** @type {Error} */ (err).message.split('\n')[0] });
  } finally {
    await context.close().catch(() => {});
  }
  return { checks, errors };
}

// =============================================================================
// Orchestration
// =============================================================================

/**
 * @param {{ root?: string, browserPath?: string | null, log?: (line: string) => void }} [opts]
 * @returns {Promise<ConnectResults>}
 */
export async function runVerifyConnect({ root = ROOT, browserPath = null, log = (l) => console.log(l) } = {}) {
  /** @type {ConnectResults} */
  const r = { setupError: null, browser: null, server: null, checks: [], errors: [], stopped: null };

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
  const stopOnSignal = async (/** @type {NodeJS.Signals} */ signal) => {
    const stopped = server ? await server.stop() : { ok: true, detail: 'no server was running' };
    await browser?.close().catch(() => {});
    console.log(`\nverify:connectgame interrupted (${signal}). Server ${stopped.ok ? 'stopped' : 'NOT stopped'} (${stopped.detail}).`);
    process.exit(signal === 'SIGTERM' ? 143 : 130);
  };
  process.once('SIGINT', stopOnSignal);
  process.once('SIGTERM', stopOnSignal);
  try {
    log('• Starting the offline server (npm run local-start)…');
    try {
      server = await startServerProcess(root);
      const origin = new URL(server.url).origin;
      const res = await fetch(`${origin}/connect/`);
      r.server = res.status === 200
        ? { ok: true, detail: `${origin}/connect/ answered 200` }
        : { ok: false, detail: `${origin}/connect/ answered ${res.status}` };
    } catch (err) {
      r.server = { ok: false, detail: /** @type {Error} */ (err).message.split('\n')[0] };
    }
    if (server && r.server.ok) {
      const played = await playConnect(browser, new URL(server.url).origin, root, log);
      r.checks = played.checks;
      r.errors = played.errors;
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
    console.error(`verify:connectgame: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 2;
    return;
  }
  const results = await runVerifyConnect({ browserPath: args.browserPath });
  const { exitCode, text } = formatReport(results);
  console.log(text);
  process.exitCode = exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`verify:connectgame crashed: ${err?.stack ?? err}`);
    process.exitCode = 2;
  });
}
