/**
 * `npm run verify:connectgame`: play the Connect game in a real headless
 * browser and check what a player sees.
 *
 *   npm run verify:connectgame
 *   npm run verify:connectgame -- --browser /path/to/chrome     (optional)
 *   npm run verify:connectgame -- --games-per-region 10         (optional, default 3)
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
 *   5. the region chooser: the first load plays World with a pill for every
 *      region that has a puzzle (no Oceania pill; a hand-typed
 *      ?region=oceania plays World); picking Europe deals a European pair and
 *      both Play again links keep Europe; the chooser goes away after the
 *      first guess; a Polish page shows the Polish region names;
 *   6. the last region is remembered: after picking Europe, a bare /connect/
 *      plays Europe (and Play again keeps it); a ?region=asia link wins over
 *      the saved Europe without replacing it; picking World saves World; an
 *      invalid saved value plays World;
 *   7. the region stays on show: a Europe round's title reads
 *      "Europe · <start> → <end>" and its tab "Europe · <page title>", through
 *      a guess and onto the result, which adds a "Region: Europe" line;
 *      switching to Polish mid-round turns all three into "Europa"; a World
 *      round shows no region anywhere;
 *   8. every region, game by game: for each region the chooser shows (World,
 *      Europe, Asia, Africa, North America, South America) it clicks the pill
 *      and plays --games-per-region games (Play again between them), giving
 *      up each one. For every game the start, the end and every country on the
 *      shortest route the result screen shows must be in that region
 *      (continents straight from flags/countries.json), the route must be a
 *      real land route from the start to the end, of the shortest length, and
 *      the title must name the region (no region for World). One line per
 *      region; a country outside it is named with its continent.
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
import { connectPool, findChain, puzzlePairs, regionCodes } from '../flags/connect.js';
import { LAND_BORDERS } from '../flags/landBorders.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Games dealt in a row for the randomness check. */
const GAMES = 6;
/** Games played in every region by check 8, unless --games-per-region says otherwise. */
const GAMES_PER_REGION = 3;
const READY_TIMEOUT_MS = 20_000;
/** A far-off island: never an end, never on a route, so typing it only adds it to the map (Japan). */
const OFF_ROUTE_GUESS = 'jp';

// =============================================================================
// Arguments
// =============================================================================

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @returns {{ browserPath: string | null, gamesPerRegion: number }}
 */
export function parseArgs(argv, env) {
  let browserPath = env.VERIFY_CONNECTGAME_BROWSER || null;
  let gamesPerRegion = GAMES_PER_REGION;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--browser' || arg.startsWith('--browser=')) {
      const value = arg === '--browser' ? argv[++i] : arg.slice('--browser='.length);
      if (!value) throw new Error('--browser needs a path to a Chromium-based browser executable');
      browserPath = value;
    } else if (arg === '--games-per-region' || arg.startsWith('--games-per-region=')) {
      const value = arg === '--games-per-region' ? argv[++i] : arg.slice('--games-per-region='.length);
      const n = Number(value);
      if (!value || !Number.isInteger(n) || n < 1 || n > 50) throw new Error('--games-per-region needs a whole number from 1 to 50');
      gamesPerRegion = n;
    } else {
      throw new Error(`Unknown option: ${arg}  (supported: --browser <path>, --games-per-region <n>)`);
    }
  }
  return { browserPath, gamesPerRegion };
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

/**
 * @typedef {{ url: string, active: string[], start: string | null, end: string | null }} RegionGame
 *   one dealt game: the address (path + query), the pill text(s) marked
 *   active, and the pair as country codes
 * @typedef {{
 *   first: { labels: string[], active: string[], visible: boolean },
 *   oceania: RegionGame & { labels: string[] },
 *   games: RegionGame[],
 *   visibleAfterGuess: boolean,
 *   polish: { labels: string[], active: string[] },
 * }} RegionSeen
 *   `labels` / `active` are pill texts as shown; `first` is a fresh device's
 *   first load, `oceania` a hand-typed ?region=oceania, `games` the rounds
 *   after picking the region (the pick, then Play again).
 * @typedef {(region: string, start: string, end: string) => boolean} IsRegionPuzzle
 */

const listOf = (/** @type {string[]} */ xs) => xs.join(', ') || 'none';

/**
 * Problems with one dealt game: its active pill and whether its pair belongs to `region`.
 *
 * @param {string} name
 * @param {RegionGame} g
 * @param {string} region
 * @param {string} label the region's pill text
 * @param {IsRegionPuzzle} isValid
 * @returns {string[]}
 */
function gameProblems(name, g, region, label, isValid) {
  const problems = [];
  if (listOf(g.active) !== label) problems.push(`${name}: active pill ${listOf(g.active)}, expected ${label}`);
  if (!g.start || !g.end || !isValid(region, g.start, g.end)) problems.push(`${name}: ${g.start} → ${g.end} is not a ${region} puzzle`);
  return problems;
}

/**
 * @param {RegionSeen} seen
 * @param {{ region: string, slug: string, en: string[], pl: string[], isValid: IsRegionPuzzle }} want
 *   `en` / `pl`: the pill text of every region that should have a pill, in
 *   order, World first (Oceania has none)
 * @returns {Verdict}
 */
export function judgeRegionChoice(seen, want) {
  const problems = [];
  const label = want.en[want.en.indexOf(want.region)];
  const plLabel = want.pl[want.en.indexOf(want.region)];
  const world = want.en[0];
  if (listOf(seen.first.labels) !== listOf(want.en)) problems.push(`pills read ${listOf(seen.first.labels)}, expected ${listOf(want.en)}`);
  if (listOf(seen.first.active) !== world) problems.push(`World is not chosen on first load (active: ${listOf(seen.first.active)})`);
  if (!seen.first.visible) problems.push('the region chooser is not shown before the first guess');
  if (listOf(seen.oceania.labels) !== listOf(want.en)) problems.push(`?region=oceania: pills read ${listOf(seen.oceania.labels)}, expected ${listOf(want.en)}`);
  problems.push(...gameProblems('?region=oceania', seen.oceania, 'World', world, want.isValid));
  if (seen.games.length < 2) problems.push(`only ${seen.games.length} game(s) in ${want.region}`);
  seen.games.forEach((g, i) => {
    if (!g.url.includes(`region=${want.slug}`)) problems.push(`game ${i + 1}: url ${g.url} lost the region`);
    problems.push(...gameProblems(`game ${i + 1}`, g, want.region, label, want.isValid));
  });
  if (seen.visibleAfterGuess) problems.push('the region chooser is still shown after a guess');
  if (listOf(seen.polish.labels) !== listOf(want.pl)) problems.push(`Polish pills read ${listOf(seen.polish.labels)}, expected ${listOf(want.pl)}`);
  if (listOf(seen.polish.active) !== plLabel) problems.push(`Polish page: active pill ${listOf(seen.polish.active)}, expected ${plLabel}`);
  const pairs = seen.games.map((g) => `${g.start} → ${g.end}`).join(', ');
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : { ok: true, detail: `World by default, no Oceania pill (?region=oceania played ${seen.oceania.start} → ${seen.oceania.end}); ${want.region}: ${pairs} (kept through both Play again links); hidden after a guess; Polish: ${listOf(seen.polish.labels)}` };
}

/**
 * @typedef {{
 *   remembered: RegionGame,
 *   playAgain: RegionGame,
 *   urlWins: RegionGame,
 *   stillSaved: RegionGame,
 *   worldPicked: RegionGame,
 *   invalidSaved: RegionGame,
 * }} MemorySeen
 *   after picking `saved`: a bare /connect/ (`remembered`), its Play again, a
 *   ?region=<other> link, a bare /connect/ again (`stillSaved`); then after
 *   picking World, a bare /connect/ (`worldPicked`); then with an invalid
 *   value in storage, a bare /connect/ (`invalidSaved`).
 */

/**
 * @param {MemorySeen} seen
 * @param {{ saved: string, other: string, label: (region: string) => string, isValid: IsRegionPuzzle }} want
 * @returns {Verdict}
 */
export function judgeRegionMemory(seen, want) {
  const { saved, other, label, isValid } = want;
  const problems = [
    ...gameProblems(`saved ${saved}, bare /connect/`, seen.remembered, saved, label(saved), isValid),
    ...gameProblems('its Play again', seen.playAgain, saved, label(saved), isValid),
    ...gameProblems(`?region=${other.toLowerCase()} with ${saved} saved`, seen.urlWins, other, label(other), isValid),
    ...gameProblems(`bare /connect/ after the ?region=${other.toLowerCase()} link`, seen.stillSaved, saved, label(saved), isValid),
    ...gameProblems('World picked', seen.worldPicked, 'World', label('World'), isValid),
    ...gameProblems('invalid saved value', seen.invalidSaved, 'World', label('World'), isValid),
  ];
  if (!seen.playAgain.url.includes('region=')) problems.push(`its Play again: url ${seen.playAgain.url} lost the region`);
  const pair = (/** @type {RegionGame} */ g) => `${g.start} → ${g.end}`;
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : {
      ok: true,
      detail: `bare /connect/ played the saved ${saved} (${pair(seen.remembered)}, Play again ${pair(seen.playAgain)}); `
        + `?region=${other.toLowerCase()} won (${pair(seen.urlWins)}) and ${saved} stayed saved (${pair(seen.stillSaved)}); `
        + `after picking World: World (${pair(seen.worldPicked)}); invalid saved value: World (${pair(seen.invalidSaved)})`,
    };
}

/**
 * Split a game title into its region (null in a World game) and its pair.
 * "Europe · Portugal → Poland" → { region: 'Europe', start: 'Portugal', end: 'Poland' }.
 *
 * @param {string} title
 * @returns {{ region: string | null, start: string | null, end: string | null }}
 */
export function parseGameTitle(title) {
  const at = title.indexOf(' · ');
  const region = at >= 0 ? title.slice(0, at) : null;
  const pair = at >= 0 ? title.slice(at + 3) : title;
  const [start, end] = pair.split(' → ');
  return { region, start: start || null, end: end ?? null };
}

/**
 * @typedef {{ title: string, tab: string }} TitlesSeen  the game title and the browser tab title
 * @typedef {TitlesSeen & { region: string, regionVisible: boolean }} ResultTitlesSeen  plus the result's region line
 * @typedef {{
 *   playing: TitlesSeen,
 *   polishPlaying: TitlesSeen,
 *   polishResult: ResultTitlesSeen,
 *   englishResult: ResultTitlesSeen,
 *   world: TitlesSeen,
 *   worldResult: ResultTitlesSeen,
 * }} ShownSeen
 *   a regional round in English after a guess, the same round switched to
 *   Polish, its result (given up) in Polish and switched back to English;
 *   then a World round and its result
 * @typedef {{ region: string, app: string, result: string }} ShownLang
 *   in one language: the region's name, the page title, the result line
 */

/**
 * @param {ShownSeen} seen
 * @param {{ en: ShownLang, pl: ShownLang }} want
 * @returns {Verdict}
 */
export function judgeRegionShown(seen, want) {
  const problems = [];
  /** @param {string} name @param {TitlesSeen} got @param {ShownLang} lang */
  const titles = (name, got, lang) => {
    const parsed = parseGameTitle(got.title);
    if (parsed.region !== lang.region || !parsed.start || !parsed.end) {
      problems.push(`${name}: title "${got.title}", expected "${lang.region} · <start> → <end>"`);
    }
    const tab = `${lang.region} · ${lang.app}`;
    if (got.tab !== tab) problems.push(`${name}: tab title "${got.tab}", expected "${tab}"`);
  };
  /** @param {string} name @param {ResultTitlesSeen} got @param {ShownLang} lang */
  const resultLine = (name, got, lang) => {
    if (!got.regionVisible) problems.push(`${name}: region line hidden, expected "${lang.result}"`);
    else if (got.region !== lang.result) problems.push(`${name}: region line "${got.region}", expected "${lang.result}"`);
  };
  titles('during the round', seen.playing, want.en);
  titles('after switching to Polish', seen.polishPlaying, want.pl);
  titles('Polish result', seen.polishResult, want.pl);
  resultLine('Polish result', seen.polishResult, want.pl);
  titles('English result', seen.englishResult, want.en);
  resultLine('English result', seen.englishResult, want.en);
  for (const [name, got] of /** @type {const} */ ([['World game', seen.world], ['World result', seen.worldResult]])) {
    const parsed = parseGameTitle(got.title);
    if (parsed.region !== null || !parsed.start || !parsed.end) problems.push(`${name}: title "${got.title}" carries a region`);
    if (got.tab !== want.en.app) problems.push(`${name}: tab title "${got.tab}", expected "${want.en.app}"`);
  }
  if (seen.worldResult.regionVisible) problems.push(`World result: shows a region line "${seen.worldResult.region}"`);
  return problems.length
    ? { ok: false, detail: problems.join('; ') }
    : {
      ok: true,
      detail: `"${seen.playing.title}" / tab "${seen.playing.tab}"; in Polish "${seen.polishPlaying.title}" / "${seen.polishPlaying.tab}"; `
        + `result "${seen.polishResult.region}", back in English "${seen.englishResult.region}"; World: "${seen.world.title}" / "${seen.world.tab}", no region line`,
    };
}

/**
 * @typedef {{
 *   title: string,
 *   titleRegion: string | null,
 *   start: string | null,
 *   end: string | null,
 *   route: Array<string | null>,
 * }} RegionGamePlayed
 *   one game of check 8: its title and the region the title names (null:
 *   none), the ends as codes, and the shortest route the result screen showed
 *   as codes, start to end (null: a flag that could not be read)
 */

/**
 * Fewest countries on a land route from `start` to `end` (both counted), or
 * null when none. Written here rather than borrowed from flags/connect.js, so
 * the check does not trust the code it checks.
 *
 * @param {Readonly<Record<string, readonly string[]>>} graph
 * @param {string} start
 * @param {string} end
 * @returns {number | null}
 */
function shortestLength(graph, start, end) {
  const steps = new Map([[start, 1]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    if (queue[i] === end) return /** @type {number} */ (steps.get(end));
    for (const next of graph[queue[i]] || []) {
      if (steps.has(next)) continue;
      steps.set(next, /** @type {number} */ (steps.get(queue[i])) + 1);
      queue.push(next);
    }
  }
  return null;
}

/**
 * Check 8, one region: every game's start, end and shortest-route countries
 * are in `region` (World: anywhere), the route is a real shortest land route
 * from the start to the end, and the title names the region (World: none).
 *
 * @param {string} region 'World' or a continent as countries.json spells it
 * @param {RegionGamePlayed[]} games
 * @param {{
 *   label: string | null,
 *   minGames: number,
 *   graph: Readonly<Record<string, readonly string[]>>,
 *   continentOf: (code: string) => string | null | undefined,
 *   nameOf: (code: string) => string,
 * }} want  `label`: the region name the title should lead with (null for World)
 * @returns {Verdict}
 */
export function judgeRegionGames(region, games, want) {
  const { label, minGames, graph, continentOf, nameOf } = want;
  const problems = [];
  if (games.length < minGames) problems.push(`only ${games.length} game(s) played, expected ${minGames}`);
  /** @type {string[]} */
  const summaries = [];
  games.forEach((g, i) => {
    if (!g.start || !g.end) {
      problems.push(`game ${i + 1}: could not read the countries in "${g.title}"`);
      return;
    }
    const { start, end } = g;
    const who = (/** @type {string} */ c) => `${nameOf(c)} (${c})`;
    const game = `game ${i + 1} (${nameOf(start)} → ${nameOf(end)})`;
    if (label === null && g.titleRegion !== null) problems.push(`${game}: the title names ${g.titleRegion}, expected no region`);
    if (label !== null && g.titleRegion === null) problems.push(`${game}: the title does not name ${label}`);
    if (label !== null && g.titleRegion !== null && g.titleRegion !== label) problems.push(`${game}: the title names ${g.titleRegion}, not ${label}`);

    /** @param {string} code @param {string} role */
    const inRegion = (code, role) => {
      const continent = continentOf(code);
      if (continent !== region) problems.push(`${game}: ${role}${who(code)}${role ? '' : ' on the shortest route'} is in ${continent ?? 'no known continent'}, not ${region}`);
    };
    if (region !== 'World') {
      inRegion(start, 'start ');
      inRegion(end, 'end ');
    }

    const route = g.route;
    if (route.length === 0) {
      problems.push(`${game}: no shortest route on the result screen`);
      return;
    }
    if (route.some((c) => !c)) {
      problems.push(`${game}: could not read every flag of the shortest route`);
      return;
    }
    const codes = /** @type {string[]} */ (route);
    if (codes[0] !== start) problems.push(`${game}: the route starts at ${nameOf(codes[0])}, not ${nameOf(start)}`);
    if (codes[codes.length - 1] !== end) problems.push(`${game}: the route ends at ${nameOf(codes[codes.length - 1])}, not ${nameOf(end)}`);
    for (let k = 1; k < codes.length; k++) {
      if (!(graph[codes[k - 1]] || []).includes(codes[k])) problems.push(`${game}: ${nameOf(codes[k - 1])} and ${nameOf(codes[k])} do not share a land border`);
    }
    const fewest = shortestLength(graph, start, end);
    if (fewest !== null && codes.length !== fewest) problems.push(`${game}: the route has ${codes.length} countries, the shortest has ${fewest}`);
    if (region !== 'World') for (const c of codes.slice(1, -1)) inRegion(c, '');
    summaries.push(`${nameOf(start)} → ${nameOf(end)} (${codes.length})`);
  });
  if (problems.length) return { ok: false, detail: problems.join('; ') };
  const what = region === 'World' ? 'all joined by land' : `every start, end and shortest-route country in ${region}`;
  return { ok: true, detail: `${games.length} games, ${what}: ${summaries.join(', ')}` };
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
 * @param {number} [gamesPerRegion] games per region in check 8
 * @returns {Promise<{ checks: ConnectResults['checks'], errors: string[] }>}
 */
async function playConnect(browser, origin, root, log, gamesPerRegion = GAMES_PER_REGION) {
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
    const { start: a, end: b } = parseGameTitle(title);
    return { title, start: (a && codeOf.get(a)) ?? null, end: (b && codeOf.get(b)) ?? null };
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

    // 5 + 6: the region chooser, and the last region remembered.
    await regionFlow(page, origin, { readGame, type, playAgain, log, checks, errors });

    // 7: the region on show.
    await regionShownFlow(page, origin, { readGame, type, log, checks });

    // 8: every region, game by game.
    await everyRegionFlow(page, origin, { readGame, playAgain, log, checks, gamesPerRegion });
  } catch (err) {
    checks.push({ name: 'Playing the game', ok: false, detail: /** @type {Error} */ (err).message.split('\n')[0] });
  } finally {
    await context.close().catch(() => {});
  }
  return { checks, errors };
}

/**
 * Click a region pill as a player does. The active one saves without
 * reloading; any other loads the page in its region.
 *
 * @param {import('playwright-core').Page} page
 * @param {string} label the pill's text
 */
async function clickRegionPill(page, label) {
  const pill = `#connect-region-pills .pill:text-is("${label}")`;
  if (await page.locator(pill).evaluate((b) => b.classList.contains('active'))) await page.click(pill);
  else await Promise.all([page.waitForNavigation({ timeout: READY_TIMEOUT_MS }), page.click(pill)]);
}

/** The region the browser check picks, and the one a link asks for while it is saved. */
const REGION = 'Europe';
const REGION_SLUG = 'europe';
const OTHER_REGION = 'Asia';
const REGION_STORAGE_KEY = 'gridgame.connect.lastRegion';

/**
 * Checks 5 and 6, the region chooser and the remembered region, in the tab
 * the other checks used (its localStorage carries the saved region between
 * loads, as a player's browser does).
 *
 * @param {import('playwright-core').Page} page
 * @param {string} origin
 * @param {{
 *   readGame: () => Promise<{ title: string, start: string | null, end: string | null }>,
 *   type: (code: string) => Promise<void>,
 *   playAgain: (id: string) => Promise<void>,
 *   log: (line: string) => void,
 *   checks: ConnectResults['checks'],
 *   errors: string[],
 * }} h
 */
async function regionFlow(page, origin, { readGame, type, playAgain, log, checks, errors }) {
  const en = JSON.parse(readFileSync(join(ROOT, 'i18n', 'en.json'), 'utf8'));
  const pl = JSON.parse(readFileSync(join(ROOT, 'i18n', 'pl.json'), 'utf8'));
  const { pool } = countryNames(ROOT);
  const codes = pool.map((/** @type {{ code: string }} */ c) => c.code);
  // Every region with a pill: all but Oceania, which has no puzzle.
  const regions = ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America'];
  const slugOf = (/** @type {string} */ r) => r.toLowerCase().replace(/ /g, '-');
  const labelIn = (/** @type {any} */ dict, /** @type {string} */ r) => (r === 'World' ? dict.connect.regions.world : dict.variant[slugOf(r)]);
  /** @type {Map<string, Set<string>>} */
  const pairsOf = new Map();
  /** @type {IsRegionPuzzle} */
  const isValid = (region, s, e) => {
    if (!pairsOf.has(region)) {
      const within = region === 'World' ? null : regionCodes(pool, region);
      pairsOf.set(region, new Set(puzzlePairs(LAND_BORDERS, codes, undefined, within).map((p) => `${p.start}>${p.end}`)));
    }
    return /** @type {Set<string>} */ (pairsOf.get(region)).has(`${s}>${e}`);
  };

  const pillTexts = (/** @type {import('playwright-core').Page} */ p, /** @type {string} */ sel) =>
    p.$$eval(`#connect-region-pills ${sel}`, (bs) => bs.map((b) => (b.textContent || '').trim()));
  const here = () => { const u = new URL(page.url()); return u.pathname + u.search; };
  /** @returns {Promise<RegionGame>} the game on screen now */
  const current = async (/** @type {string} */ name) => {
    const g = await readGame();
    const seen = { url: here(), start: g.start, end: g.end, active: await pillTexts(page, '.pill.active') };
    log(`    ${name}: ${g.title} (${seen.url}, active ${listOf(seen.active)})`);
    return seen;
  };
  const open = async (/** @type {string} */ path, /** @type {string} */ name) => {
    await page.goto(`${origin}${path}`, { timeout: READY_TIMEOUT_MS });
    return current(name);
  };
  const pick = (/** @type {string} */ label) => clickRegionPill(page, label);

  // ---- 5. The chooser ----
  log(`• Region chooser: first load, ?region=oceania, then ${REGION}…`);
  // A fresh device: nothing saved (the earlier checks never picked a region).
  await page.evaluate((k) => localStorage.removeItem(k), REGION_STORAGE_KEY);
  await page.goto(`${origin}/connect/`, { timeout: READY_TIMEOUT_MS });
  await readGame();
  const first = { labels: await pillTexts(page, '.pill'), active: await pillTexts(page, '.pill.active'), visible: await page.isVisible('#connect-region') };
  const oceania = { ...(await open('/connect/?region=oceania', '?region=oceania')), labels: await pillTexts(page, '.pill') };
  /** @type {RegionGame[]} */
  const games = [];
  await pick(REGION); // the page reloads at ?region=europe
  games.push(await current(`${REGION} game 1`));
  await playAgain('play-again-inline'); // from the game's dock
  games.push(await current(`${REGION} game 2`));
  await type(OFF_ROUTE_GUESS); // a guess hides the chooser
  const visibleAfterGuess = await page.isVisible('#connect-region');
  await page.click('#give-up');
  await page.waitForSelector('#result:not([hidden])', { timeout: 5_000 });
  await playAgain('play-again'); // from the result
  games.push(await current(`${REGION} game 3`));

  // The same page in Polish.
  const plContext = await page.context().browser()?.newContext({ locale: 'pl-PL', reducedMotion: 'reduce', serviceWorkers: 'block' });
  if (!plContext) throw new Error('could not open a second browser context for the Polish check');
  /** @type {{ labels: string[], active: string[] }} */
  let polish;
  try {
    await plContext.addInitScript(() => { try { localStorage.setItem('gridgame.lang', 'pl'); } catch { /* ignore */ } });
    const plPage = await plContext.newPage();
    plPage.on('pageerror', (e) => errors.push(`page error (Polish page): ${e.message}`));
    plPage.on('console', (m) => { if (m.type() === 'error') errors.push(`console error (Polish page): ${m.text()}`); });
    await plPage.goto(`${origin}/connect/?region=${REGION_SLUG}`, { timeout: READY_TIMEOUT_MS });
    await plPage.waitForFunction(() => (document.getElementById('connect-title')?.textContent || '').includes('→'), null, { timeout: READY_TIMEOUT_MS });
    polish = { labels: await pillTexts(plPage, '.pill'), active: await pillTexts(plPage, '.pill.active') };
  } finally {
    await plContext.close().catch(() => {});
  }
  checks.push({
    name: 'Region chooser',
    ...judgeRegionChoice({ first, oceania, games, visibleAfterGuess, polish }, {
      region: REGION, slug: REGION_SLUG, en: regions.map((r) => labelIn(en, r)), pl: regions.map((r) => labelIn(pl, r)), isValid,
    }),
  });

  // ---- 6. The last region, remembered ----
  // Europe was picked above (saved), and nothing since has changed that.
  log(`• Last region remembered: ${REGION} saved…`);
  const remembered = await open('/connect/', `saved ${REGION}, bare /connect/`);
  await playAgain('play-again-inline');
  const playAgainGame = await current('its Play again');
  const urlWins = await open(`/connect/?region=${slugOf(OTHER_REGION)}`, `?region=${slugOf(OTHER_REGION)}`);
  const stillSaved = await open('/connect/', 'bare /connect/ again');
  await pick(labelIn(en, 'World'));
  const worldPicked = await open('/connect/', 'World picked, bare /connect/');
  await page.evaluate((k) => localStorage.setItem(k, 'atlantis'), REGION_STORAGE_KEY);
  const invalidSaved = await open('/connect/', 'invalid saved value, bare /connect/');
  checks.push({
    name: 'Last region remembered',
    ...judgeRegionMemory({ remembered, playAgain: playAgainGame, urlWins, stillSaved, worldPicked, invalidSaved }, {
      saved: REGION, other: OTHER_REGION, label: (r) => labelIn(en, r), isValid,
    }),
  });
}

/**
 * Check 7: the region stays on show in the game title, the tab title and the
 * result, follows a language switch mid-round, and never shows in World.
 *
 * @param {import('playwright-core').Page} page
 * @param {string} origin
 * @param {{
 *   readGame: () => Promise<{ title: string, start: string | null, end: string | null }>,
 *   type: (code: string) => Promise<void>,
 *   log: (line: string) => void,
 *   checks: ConnectResults['checks'],
 * }} h
 */
async function regionShownFlow(page, origin, { readGame, type, log, checks }) {
  const en = JSON.parse(readFileSync(join(ROOT, 'i18n', 'en.json'), 'utf8'));
  const pl = JSON.parse(readFileSync(join(ROOT, 'i18n', 'pl.json'), 'utf8'));
  /** @returns {ShownLang} */
  const lang = (/** @type {any} */ dict) => ({
    region: dict.variant[REGION_SLUG],
    app: dict.connect.title,
    result: dict.connect.resultRegion.replace('{name}', dict.variant[REGION_SLUG]),
  });
  const want = { en: lang(en), pl: lang(pl) };

  /** @returns {Promise<TitlesSeen>} */
  const titles = async () => ({ title: (await page.textContent('#connect-title') || '').trim(), tab: await page.title() });
  /** @returns {Promise<ResultTitlesSeen>} */
  const resultTitles = async () => ({
    ...(await titles()),
    region: (await page.textContent('#connect-result-region') || '').trim(),
    regionVisible: await page.isVisible('#connect-result-region'),
  });
  /** Flip the language with the page's own toggle and wait for the game title to follow. */
  const switchTo = async (/** @type {ShownLang} */ to) => {
    await page.click('#lang-toggle');
    await page.waitForFunction((prefix) => (document.getElementById('connect-title')?.textContent || '').startsWith(prefix), `${to.region} · `, { timeout: 5_000 })
      .catch(() => { /* judged below: the title is read as it is */ });
    await page.waitForTimeout(200);
  };
  const giveUp = async () => {
    await page.click('#give-up');
    await page.waitForSelector('#result:not([hidden])', { timeout: 5_000 });
  };

  log(`• Region on show: a ${REGION} round, switched to Polish and back, then a World round…`);
  await page.goto(`${origin}/connect/?region=${REGION_SLUG}`, { timeout: READY_TIMEOUT_MS });
  await readGame();
  await type(OFF_ROUTE_GUESS); // the chooser is gone now
  const playing = await titles();
  await switchTo(want.pl);
  const polishPlaying = await titles();
  await giveUp();
  const polishResult = await resultTitles();
  await switchTo(want.en);
  const englishResult = await resultTitles();

  await page.goto(`${origin}/connect/?region=world`, { timeout: READY_TIMEOUT_MS });
  await readGame();
  const world = await titles();
  await giveUp();
  const worldResult = await resultTitles();
  for (const [name, got] of /** @type {const} */ ([['during the round', playing], ['in Polish', polishPlaying], ['Polish result', polishResult], ['English result', englishResult], ['World', world], ['World result', worldResult]])) {
    log(`    ${name}: "${got.title}" / tab "${got.tab}"${'region' in got ? ` / line "${got.regionVisible ? got.region : '(hidden)'}"` : ''}`);
  }
  checks.push({ name: 'Region on show', ...judgeRegionShown({ playing, polishPlaying, polishResult, englishResult, world, worldResult }, want) });
}

/**
 * Check 8: every region the chooser shows, `gamesPerRegion` games each. One
 * check (one report line) per region.
 *
 * @param {import('playwright-core').Page} page
 * @param {string} origin
 * @param {{
 *   readGame: () => Promise<{ title: string, start: string | null, end: string | null }>,
 *   playAgain: (id: string) => Promise<void>,
 *   log: (line: string) => void,
 *   checks: ConnectResults['checks'],
 *   gamesPerRegion: number,
 * }} h
 */
async function everyRegionFlow(page, origin, { readGame, playAgain, log, checks, gamesPerRegion }) {
  const en = JSON.parse(readFileSync(join(ROOT, 'i18n', 'en.json'), 'utf8'));
  const { pool, nameOf, codeOf } = countryNames(ROOT);
  const continentOf = new Map(pool.map((/** @type {{ code: string, continent: string }} */ c) => [c.code, c.continent]));
  const slugOf = (/** @type {string} */ r) => r.toLowerCase().replace(/ /g, '-');
  const labelOf = (/** @type {string} */ r) => (r === 'World' ? en.connect.regions.world : en.variant[slugOf(r)]);
  const regionOfLabel = new Map(['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America', 'Oceania'].map((r) => [labelOf(r), r]));

  await page.goto(`${origin}/connect/`, { timeout: READY_TIMEOUT_MS });
  await readGame();
  const labels = await page.$$eval('#connect-region-pills .pill', (bs) => bs.map((b) => (b.textContent || '').trim()));
  log(`• Every region, ${gamesPerRegion} game(s) each: ${labels.join(', ')}…`);
  for (const pillLabel of labels) {
    const region = regionOfLabel.get(pillLabel);
    if (!region) {
      checks.push({ name: `Region "${pillLabel}"`, ok: false, detail: 'the chooser shows a pill that is not a region' });
      continue;
    }
    /** @type {RegionGamePlayed[]} */
    const games = [];
    try {
      await page.goto(`${origin}/connect/`, { timeout: READY_TIMEOUT_MS });
      await readGame();
      await clickRegionPill(page, pillLabel);
      for (let i = 0; i < gamesPerRegion; i++) {
        if (i > 0) await playAgain('play-again');
        const g = await readGame();
        await page.click('#give-up');
        await page.waitForSelector('#result:not([hidden])', { timeout: 5_000 });
        const routeNames = await page.$$eval('#connect-route li', (lis) => lis.map((li) => /** @type {HTMLElement} */ (li).dataset.name || ''));
        const route = routeNames.map((n) => codeOf.get(n) ?? null);
        games.push({ title: g.title, titleRegion: parseGameTitle(g.title).region, start: g.start, end: g.end, route });
        log(`    ${region} game ${i + 1}: ${g.title}; shortest route ${routeNames.join(' › ')}`);
      }
    } catch (err) {
      checks.push({ name: `Region ${region}`, ok: false, detail: `stopped after ${games.length} game(s): ${/** @type {Error} */ (err).message.split('\n')[0]}` });
      continue;
    }
    checks.push({
      name: `Region ${region}`,
      ...judgeRegionGames(region, games, {
        label: region === 'World' ? null : labelOf(region),
        minGames: gamesPerRegion,
        graph: LAND_BORDERS,
        continentOf: (c) => continentOf.get(c),
        nameOf: (c) => nameOf.get(c) ?? c,
      }),
    });
  }
}

// =============================================================================
// Orchestration
// =============================================================================

/**
 * @param {{ root?: string, browserPath?: string | null, gamesPerRegion?: number, log?: (line: string) => void }} [opts]
 * @returns {Promise<ConnectResults>}
 */
export async function runVerifyConnect({ root = ROOT, browserPath = null, gamesPerRegion = GAMES_PER_REGION, log = (l) => console.log(l) } = {}) {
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
      const played = await playConnect(browser, new URL(server.url).origin, root, log, gamesPerRegion);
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
  const results = await runVerifyConnect({ browserPath: args.browserPath, gamesPerRegion: args.gamesPerRegion });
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
