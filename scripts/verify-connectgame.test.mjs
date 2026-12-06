import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  parseArgs,
  playwrightChromiums,
  connectBrowserCandidates,
  judgeRandomGames,
  judgeBlankStart,
  judgeGuessAppears,
  judgeWinResult,
  judgeGiveUpResult,
  judgeRegionChoice,
  judgeRegionMemory,
  judgeRegionShown,
  parseGameTitle,
  judgeRegionGames,
  formatReport,
} from './verify-connectgame.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- wiring ---------------------------------------------------------------------

test('package.json wires `npm run verify:connectgame` to this script', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.scripts['verify:connectgame'], 'node scripts/verify-connectgame.mjs');
});

test('parseArgs: no options needed; --browser <path> / env override; unknown flags rejected', () => {
  assert.deepEqual(parseArgs([], {}), { browserPath: null, gamesPerRegion: 3 });
  assert.deepEqual(parseArgs(['--browser', '/x/chrome'], {}), { browserPath: '/x/chrome', gamesPerRegion: 3 });
  assert.deepEqual(parseArgs(['--browser=/y/chrome'], {}), { browserPath: '/y/chrome', gamesPerRegion: 3 });
  assert.deepEqual(parseArgs([], { VERIFY_CONNECTGAME_BROWSER: '/env/chrome' }), { browserPath: '/env/chrome', gamesPerRegion: 3 });
  assert.throws(() => parseArgs(['--browser'], {}), /--browser needs a path/);
  assert.throws(() => parseArgs(['--nope'], {}), /Unknown option: --nope/);
});

test('parseArgs: --games-per-region <n> plays more (or fewer) games in every region', () => {
  assert.deepEqual(parseArgs(['--games-per-region', '10'], {}), { browserPath: null, gamesPerRegion: 10 });
  assert.deepEqual(parseArgs(['--games-per-region=1', '--browser', '/x'], {}), { browserPath: '/x', gamesPerRegion: 1 });
  for (const bad of ['0', '-2', '2.5', 'many', '', '51']) {
    assert.throws(() => parseArgs(['--games-per-region', bad], {}), /--games-per-region needs a whole number from 1 to 50/, bad);
  }
  assert.throws(() => parseArgs(['--games-per-region'], {}), /--games-per-region needs a whole number from 1 to 50/);
});

// ---- finding a browser with no path from the user -----------------------------------

/** A fake browsers directory: { dirName: [relative executable paths that exist] }. */
function fakeBrowsersDir(/** @type {Record<string, string[]>} */ tree, root = '/pw') {
  const files = new Set(Object.entries(tree).flatMap(([d, exes]) => exes.map((e) => `${root}/${d}/${e}`)));
  return {
    readdir: (/** @type {string} */ dir) => (dir === root ? Object.keys(tree) : []),
    exists: (/** @type {string} */ p) => files.has(p),
  };
}

test('playwrightChromiums: other Chromium builds in Playwright\'s browser folder, newest first', () => {
  // The sandbox case: playwright-core wants chromium-1228, the folder holds older builds.
  const fs = fakeBrowsersDir({
    'chromium-1194': ['chrome-linux/chrome'],
    'chromium-1208': ['chrome-linux64/chrome'],
    'chromium_headless_shell-1208': ['chrome-headless-shell-linux64/chrome-headless-shell'],
    'chromium-1200': [], // unpacked badly: no executable, skipped
    'ffmpeg-1011': ['ffmpeg-linux'],
    'firefox-1490': ['firefox/firefox'],
  });
  const found = playwrightChromiums({ managedPath: '/pw/chromium-1228/chrome-linux64/chrome', ...fs });
  assert.deepEqual(found.map((c) => c.options.executablePath), [
    '/pw/chromium-1208/chrome-linux64/chrome',
    '/pw/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
    '/pw/chromium-1194/chrome-linux/chrome',
  ]);
  assert.match(found[0].label, /Playwright browser folder: chromium-1208/);
});

test('playwrightChromiums: Windows and macOS layouts are recognised too', () => {
  const fs = fakeBrowsersDir({
    'chromium-1100': ['chrome-win/chrome.exe'],
    'chromium-1101': ['chrome-mac/Chromium.app/Contents/MacOS/Chromium'],
  });
  assert.deepEqual(playwrightChromiums({ managedPath: '/pw/chromium-1228/chrome-win/chrome.exe', ...fs }).map((c) => c.options.executablePath), [
    '/pw/chromium-1101/chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    '/pw/chromium-1100/chrome-win/chrome.exe',
  ]);
});

test('playwrightChromiums: no managed path or an unreadable folder means nothing found (never throws)', () => {
  assert.deepEqual(playwrightChromiums({ managedPath: null, readdir: () => [], exists: () => false }), []);
  const throwing = { readdir: () => { throw new Error('EACCES'); }, exists: () => false };
  assert.deepEqual(playwrightChromiums({ managedPath: '/pw/chromium-1228/chrome-linux64/chrome', ...throwing }), []);
});

test('connectBrowserCandidates: explicit path wins; else Chrome, Edge, Playwright\'s own build, then other builds', () => {
  const fs = fakeBrowsersDir({ 'chromium-1208': ['chrome-linux64/chrome'] });
  assert.deepEqual(
    connectBrowserCandidates({ browserPath: '/x/chrome', managedPath: '/pw/chromium-1228/chrome-linux64/chrome', ...fs }).map((c) => c.label),
    ['browser at /x/chrome'],
  );
  assert.deepEqual(
    connectBrowserCandidates({ browserPath: null, managedPath: '/pw/chromium-1228/chrome-linux64/chrome', ...fs }).map((c) => c.label),
    ['installed Google Chrome', 'installed Microsoft Edge', 'Chromium from the Playwright browser folder: chromium-1208 (/pw/chromium-1208/chrome-linux64/chrome)'],
  );
});

// ---- judging what the browser saw --------------------------------------------------

/** Pairs the page may deal: a>c, c>a, m>o, o>m. */
const VALID = new Set(['a>c', 'c>a', 'm>o', 'o>m']);
const isValid = (/** @type {string} */ s, /** @type {string} */ e) => VALID.has(`${s}>${e}`);

test('judgeRandomGames: every game a valid land-joined pair, and they vary', () => {
  const games = [{ start: 'a', end: 'c' }, { start: 'm', end: 'o' }, { start: 'c', end: 'a' }, { start: 'o', end: 'm' }];
  const v = judgeRandomGames(games, isValid);
  assert.equal(v.ok, true);
  assert.match(v.detail, /4 games, 4 different pairs/);
});

test('judgeRandomGames: the same pair every time is not random', () => {
  const v = judgeRandomGames([{ start: 'a', end: 'c' }, { start: 'a', end: 'c' }, { start: 'a', end: 'c' }], isValid);
  assert.equal(v.ok, false);
  assert.match(v.detail, /only 1 different pair/);
});

test('judgeRandomGames: one repeat among several games is allowed (chance), two are not', () => {
  const g = (/** @type {string} */ s, /** @type {string} */ e) => ({ start: s, end: e });
  assert.equal(judgeRandomGames([g('a', 'c'), g('a', 'c'), g('m', 'o'), g('o', 'm')], isValid).ok, true);
  assert.equal(judgeRandomGames([g('a', 'c'), g('a', 'c'), g('m', 'o'), g('m', 'o')], isValid).ok, false);
});

test('judgeRandomGames: an invalid or unreadable pair fails and is named', () => {
  const v = judgeRandomGames([{ start: 'a', end: 'c' }, { start: 'a', end: 'm' }, { start: null, end: 'c', title: 'Atlantis → C' }], isValid);
  assert.equal(v.ok, false);
  assert.match(v.detail, /a → m is not a land-joined puzzle/);
  assert.match(v.detail, /could not read the countries in "Atlantis → C"/);
  assert.equal(judgeRandomGames([], isValid).ok, false);
});

test('judgeBlankStart: each game shows a blank map with only its two ends', () => {
  const ok = judgeBlankStart([{ start: 'a', end: 'c', drawn: { blank: true, codes: ['c', 'a'] } }]);
  assert.equal(ok.ok, true);
  const outlines = judgeBlankStart([{ start: 'a', end: 'c', drawn: { blank: true, codes: ['a', 'c', 'b', 'x'] } }]);
  assert.equal(outlines.ok, false);
  assert.match(outlines.detail, /a → c: map shows a, b, c, x/);
  const notBlank = judgeBlankStart([{ start: 'a', end: 'c', drawn: { blank: false, codes: ['a', 'c'] } }]);
  assert.equal(notBlank.ok, false);
  assert.match(notBlank.detail, /not blank/);
  assert.equal(judgeBlankStart([]).ok, false);
});

test('judgeGuessAppears: the typed country joins the ends on the map and in the guess row', () => {
  const seen = { guess: 'b', drawn: { blank: true, codes: ['a', 'b', 'c'] }, tiles: 1, counter: 'Guesses: 1' };
  assert.equal(judgeGuessAppears({ start: 'a', end: 'c' }, seen).ok, true);
  const missing = judgeGuessAppears({ start: 'a', end: 'c' }, { ...seen, drawn: { blank: true, codes: ['a', 'c'] } });
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /map shows a, c/);
  assert.equal(judgeGuessAppears({ start: 'a', end: 'c' }, { ...seen, tiles: 0 }).ok, false);
  assert.equal(judgeGuessAppears({ start: 'a', end: 'c' }, { ...seen, counter: 'Guesses: 0' }).ok, false);
});

/** What a correct win screen looks like for a > b > c, names as tiles show them. */
const WIN = {
  yourTitle: 'Your route: 3', yourTitleVisible: true, yours: ['A', 'B', 'C'],
  shortestTitle: 'Shortest route: 3', shortest: ['A', 'B', 'C'],
  guessRowVisible: false, mapBlank: false, mentionsConnected: false,
};
const WANT = { yours: ['A', 'B', 'C'], shortest: ['A', 'B', 'C'] };

test('judgeWinResult: your route and the shortest route, counted and flagged from start to end', () => {
  assert.equal(judgeWinResult(WIN, WANT).ok, true);
});

test('judgeWinResult: each way the win screen can be wrong is reported', () => {
  const cases = [
    [{ yourTitle: 'Your route: 1' }, /heading "Your route: 1", expected "Your route: 3"/],
    [{ yourTitleVisible: false }, /Your route heading is hidden/],
    [{ yours: ['B'] }, /your route flags B, expected A › B › C/],
    [{ shortestTitle: 'Shortest route' }, /heading "Shortest route", expected "Shortest route: 3"/],
    [{ shortest: ['B'] }, /shortest route flags B, expected A › B › C/],
    [{ guessRowVisible: true }, /row of typed flags is still shown/],
    [{ mapBlank: true }, /map is still blank/],
    [{ mentionsConnected: true }, /"Connected!" text/],
  ];
  for (const [change, why] of cases) {
    const v = judgeWinResult({ ...WIN, ...change }, WANT);
    assert.equal(v.ok, false, JSON.stringify(change));
    assert.match(v.detail, /** @type {RegExp} */ (why));
  }
});

test('judgeGiveUpResult: no route of yours, the shortest route with both ends, typed row kept', () => {
  const seen = { yourTitleVisible: false, yours: [], shortestTitle: 'Shortest route: 3', shortest: ['A', 'B', 'C'], guessRowVisible: true, mapBlank: false };
  assert.equal(judgeGiveUpResult(seen, { shortest: ['A', 'B', 'C'] }).ok, true);
  assert.match(judgeGiveUpResult({ ...seen, yourTitleVisible: true }, { shortest: ['A', 'B', 'C'] }).detail, /Your route is shown after giving up/);
  assert.match(judgeGiveUpResult({ ...seen, shortest: ['B'] }, { shortest: ['A', 'B', 'C'] }).detail, /shortest route flags B/);
  assert.match(judgeGiveUpResult({ ...seen, guessRowVisible: false }, { shortest: ['A', 'B', 'C'] }).detail, /typed flags disappeared/);
  assert.match(judgeGiveUpResult({ ...seen, mapBlank: true }, { shortest: ['A', 'B', 'C'] }).detail, /map is still blank/);
});

// ---- the report -------------------------------------------------------------------------

const PASSING = {
  setupError: null,
  browser: 'Chromium from the Playwright browser folder: chromium-1208',
  server: { ok: true, detail: 'http://127.0.0.1:5000/ answered' },
  checks: [
    { name: 'A random puzzle each game', ok: true, detail: '6 games, 6 different pairs' },
    { name: 'Blank map with only the start and the end', ok: true, detail: 'all 6 games' },
  ],
  errors: [],
  stopped: { ok: true, detail: 'port closed' },
};

test('formatReport: all green → exit 0, every check listed', () => {
  const { exitCode, text } = formatReport(PASSING);
  assert.equal(exitCode, 0);
  assert.match(text, /verify:connectgame PASSED/);
  assert.match(text, /✔ A random puzzle each game: 6 games, 6 different pairs/);
  assert.match(text, /✔ Server stopped: port closed/);
});

test('formatReport: a failed check, a page error or a server left running → exit 1', () => {
  const failed = formatReport({ ...PASSING, checks: [...PASSING.checks, { name: 'Result screen', ok: false, detail: 'heading wrong' }] });
  assert.equal(failed.exitCode, 1);
  assert.match(failed.text, /verify:connectgame FAILED/);
  assert.match(failed.text, /✘ Result screen: heading wrong/);
  const errored = formatReport({ ...PASSING, errors: ['TypeError: x is undefined'] });
  assert.equal(errored.exitCode, 1);
  assert.match(errored.text, /✘ 1 page \/ console error/);
  assert.match(errored.text, /TypeError: x is undefined/);
  assert.equal(formatReport({ ...PASSING, stopped: { ok: false, detail: 'port still open' } }).exitCode, 1);
  assert.equal(formatReport({ ...PASSING, server: { ok: false, detail: 'no answer' }, checks: [] }).exitCode, 1);
});

test('formatReport: could not run (no browser) → exit 2 with what to do', () => {
  const { exitCode, text } = formatReport({ ...PASSING, setupError: 'No Chromium-based browser could be started', checks: [], server: null });
  assert.equal(exitCode, 2);
  assert.match(text, /could not run/);
  assert.match(text, /No Chromium-based browser/);
});

// ---- region chooser -------------------------------------------------------------

const EN_REGIONS = ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America'];
const PL_REGIONS = ['Świat', 'Europa', 'Azja', 'Afryka', 'Ameryka Północna', 'Ameryka Południowa'];
const LABEL = Object.fromEntries(EN_REGIONS.map((r) => [r, r]));
const PAIRS = {
  World: new Set(['pt>cn', 'za>eg', 'pt>pl', 'my>cn']),
  Europe: new Set(['pt>pl', 'pl>pt', 'fr>pl', 'de>it']),
  Asia: new Set(['my>cn', 'in>vn']),
};
const inRegion = (/** @type {string} */ region, /** @type {string} */ s, /** @type {string} */ e) =>
  !!(/** @type {any} */ (PAIRS)[region]?.has(`${s}>${e}`));
const regionWant = { region: 'Europe', slug: 'europe', en: EN_REGIONS, pl: PL_REGIONS, isValid: inRegion };

/** What a correct page shows: World on first load, no Oceania anywhere, three Europe games, Polish labels. */
function goodRegionSeen() {
  return {
    first: { labels: EN_REGIONS, active: ['World'], visible: true },
    oceania: { url: '/connect/?region=oceania', labels: EN_REGIONS, active: ['World'], start: 'pt', end: 'cn' },
    games: [
      { url: '/connect/?region=europe', start: 'pt', end: 'pl', active: ['Europe'] },
      { url: '/connect/?region=europe', start: 'fr', end: 'pl', active: ['Europe'] },
      { url: '/connect/?region=europe', start: 'de', end: 'it', active: ['Europe'] },
    ],
    visibleAfterGuess: false,
    polish: { labels: PL_REGIONS, active: ['Europa'] },
  };
}

test('judgeRegionChoice: World by default, no Oceania pill, ?region=oceania plays World, Europe kept through Play again, Polish', () => {
  const v = judgeRegionChoice(goodRegionSeen(), regionWant);
  assert.equal(v.ok, true, v.detail);
  assert.match(v.detail, /pt → pl/);
  assert.match(v.detail, /no Oceania/);
});

test('judgeRegionChoice: each way the region chooser can be wrong is reported', () => {
  /** @type {Array<[(s: ReturnType<typeof goodRegionSeen>) => void, RegExp]>} */
  const cases = [
    [(s) => { s.first.labels = [...EN_REGIONS, 'Oceania']; }, /pills read .*Oceania/],
    [(s) => { s.first.active = []; }, /World is not chosen/],
    [(s) => { s.first.visible = false; }, /not shown before the first guess/],
    [(s) => { s.oceania.labels = [...EN_REGIONS, 'Oceania']; }, /\?region=oceania: pills read/],
    [(s) => { s.oceania.active = ['Oceania']; }, /\?region=oceania: active pill Oceania, expected World/],
    [(s) => { s.oceania.start = null; s.oceania.end = null; }, /\?region=oceania: null → null is not a World puzzle/],
    [(s) => { s.games[1].url = '/connect/'; }, /game 2: url \/connect\/ lost the region/],
    [(s) => { s.games[2].start = 'es'; s.games[2].end = 'cn'; }, /game 3: es → cn is not a Europe puzzle/],
    [(s) => { s.games[0].active = ['World']; }, /game 1: active pill World/],
    [(s) => { s.games = s.games.slice(0, 1); }, /only 1 game/],
    [(s) => { s.visibleAfterGuess = true; }, /still shown after a guess/],
    [(s) => { s.polish.labels = EN_REGIONS; }, /Polish pills read/],
    [(s) => { s.polish.active = ['Świat']; }, /Polish page: active pill/],
  ];
  for (const [spoil, why] of cases) {
    const seen = goodRegionSeen();
    spoil(seen);
    const v = judgeRegionChoice(seen, regionWant);
    assert.equal(v.ok, false, String(why));
    assert.match(v.detail, why);
  }
});

// ---- last region remembered -------------------------------------------------------

const memoryWant = { saved: 'Europe', other: 'Asia', label: (/** @type {string} */ r) => LABEL[r], isValid: inRegion };

/** What a correct page shows after the player picked Europe. */
function goodMemorySeen() {
  return {
    remembered: { url: '/connect/', active: ['Europe'], start: 'pt', end: 'pl' },
    playAgain: { url: '/connect/?region=europe', active: ['Europe'], start: 'fr', end: 'pl' },
    urlWins: { url: '/connect/?region=asia', active: ['Asia'], start: 'my', end: 'cn' },
    stillSaved: { url: '/connect/', active: ['Europe'], start: 'de', end: 'it' },
    worldPicked: { url: '/connect/', active: ['World'], start: 'za', end: 'eg' },
    invalidSaved: { url: '/connect/', active: ['World'], start: 'pt', end: 'cn' },
  };
}

test('judgeRegionMemory: the bare page plays the picked region, the address wins, World when nothing valid is saved', () => {
  const v = judgeRegionMemory(goodMemorySeen(), memoryWant);
  assert.equal(v.ok, true, v.detail);
  assert.match(v.detail, /Europe/);
});

test('judgeRegionMemory: each way the memory can be wrong is reported', () => {
  /** @type {Array<[(s: ReturnType<typeof goodMemorySeen>) => void, RegExp]>} */
  const cases = [
    [(s) => { s.remembered.active = ['World']; }, /saved Europe, bare \/connect\/: active pill World, expected Europe/],
    [(s) => { s.remembered.start = 'pt'; s.remembered.end = 'cn'; }, /saved Europe, bare \/connect\/: pt → cn is not a Europe puzzle/],
    [(s) => { s.playAgain.url = '/connect/'; }, /Play again: url \/connect\/ lost the region/],
    [(s) => { s.urlWins.active = ['Europe']; }, /\?region=asia with Europe saved: active pill Europe, expected Asia/],
    [(s) => { s.stillSaved.active = ['Asia']; }, /after the \?region=asia link: active pill Asia, expected Europe/],
    [(s) => { s.worldPicked.active = ['Europe']; }, /World picked: active pill Europe, expected World/],
    [(s) => { s.invalidSaved.active = ['Europe']; }, /invalid saved value: active pill Europe, expected World/],
    [(s) => { s.invalidSaved.start = null; }, /invalid saved value: null → cn is not a World puzzle/],
  ];
  for (const [spoil, why] of cases) {
    const seen = goodMemorySeen();
    spoil(seen);
    const v = judgeRegionMemory(seen, memoryWant);
    assert.equal(v.ok, false, String(why));
    assert.match(v.detail, why);
  }
});

// ---- the region on show ----------------------------------------------------------

test('parseGameTitle: the pair, and the region when the title leads with one', () => {
  assert.deepEqual(parseGameTitle('Portugal → Poland'), { region: null, start: 'Portugal', end: 'Poland' });
  assert.deepEqual(parseGameTitle('Europe · Portugal → Poland'), { region: 'Europe', start: 'Portugal', end: 'Poland' });
  assert.deepEqual(parseGameTitle('Ameryka Północna · Kanada → Panama'), { region: 'Ameryka Północna', start: 'Kanada', end: 'Panama' });
  assert.deepEqual(parseGameTitle(''), { region: null, start: null, end: null });
});

const SHOWN_WANT = {
  en: { region: 'Europe', app: 'Yet Another Quiz: Connect the Countries', result: 'Region: Europe' },
  pl: { region: 'Europa', app: 'Yet Another Quiz: Połącz kraje', result: 'Region: Europa' },
};

/** A correct page: a Europe round in English, switched to Polish mid-round, given up, switched back; then a World round. */
function goodShownSeen() {
  return {
    playing: { title: 'Europe · Portugal → Poland', tab: 'Europe · Yet Another Quiz: Connect the Countries' },
    polishPlaying: { title: 'Europa · Portugalia → Polska', tab: 'Europa · Yet Another Quiz: Połącz kraje' },
    polishResult: { title: 'Europa · Portugalia → Polska', tab: 'Europa · Yet Another Quiz: Połącz kraje', region: 'Region: Europa', regionVisible: true },
    englishResult: { title: 'Europe · Portugal → Poland', tab: 'Europe · Yet Another Quiz: Connect the Countries', region: 'Region: Europe', regionVisible: true },
    world: { title: 'Spain → China', tab: 'Yet Another Quiz: Connect the Countries' },
    worldResult: { title: 'Spain → China', tab: 'Yet Another Quiz: Connect the Countries', region: '', regionVisible: false },
  };
}

test('judgeRegionShown: the region in the title, the tab and the result, in both languages; nothing for World', () => {
  const v = judgeRegionShown(goodShownSeen(), SHOWN_WANT);
  assert.equal(v.ok, true, v.detail);
  assert.match(v.detail, /Europe · Portugal → Poland/);
  assert.match(v.detail, /Europa/);
});

test('judgeRegionShown: each way the region can go missing or stale is reported', () => {
  /** @type {Array<[(s: ReturnType<typeof goodShownSeen>) => void, RegExp]>} */
  const cases = [
    [(s) => { s.playing.title = 'Portugal → Poland'; }, /during the round: title "Portugal → Poland", expected "Europe · <start> → <end>"/],
    [(s) => { s.playing.tab = 'Yet Another Quiz: Connect the Countries'; }, /during the round: tab title "Yet Another Quiz: Connect the Countries", expected "Europe · Yet Another Quiz: Connect the Countries"/],
    [(s) => { s.polishPlaying.title = 'Europe · Portugalia → Polska'; }, /after switching to Polish: title "Europe · Portugalia → Polska", expected "Europa · <start> → <end>"/],
    [(s) => { s.polishPlaying.tab = 'Yet Another Quiz: Połącz kraje'; }, /after switching to Polish: tab title/],
    [(s) => { s.polishResult.regionVisible = false; }, /Polish result: region line hidden, expected "Region: Europa"/],
    [(s) => { s.polishResult.region = 'Region: Europe'; }, /Polish result: region line "Region: Europe", expected "Region: Europa"/],
    [(s) => { s.englishResult.region = 'Region: Europa'; }, /English result: region line "Region: Europa", expected "Region: Europe"/],
    [(s) => { s.englishResult.title = 'Europa · Portugal → Poland'; }, /English result: title/],
    [(s) => { s.world.title = 'World · Spain → China'; }, /World game: title "World · Spain → China" carries a region/],
    [(s) => { s.world.tab = 'World · Yet Another Quiz: Connect the Countries'; }, /World game: tab title "World · Yet Another Quiz: Connect the Countries", expected "Yet Another Quiz: Connect the Countries"/],
    [(s) => { s.worldResult.regionVisible = true; s.worldResult.region = 'Region: World'; }, /World result: shows a region line "Region: World"/],
  ];
  for (const [spoil, why] of cases) {
    const seen = goodShownSeen();
    spoil(seen);
    const v = judgeRegionShown(seen, SHOWN_WANT);
    assert.equal(v.ok, false, String(why));
    assert.match(v.detail, why);
  }
});

// ---- every region, game by game ----------------------------------------------------

// A small map:   ad
//               /  \
//   pt - es ------ fr - de - pl
//         \
//          ma - dz        (ma, dz in Africa)
const MINI = {
  pt: ['es'], es: ['pt', 'fr', 'ma', 'ad'], ad: ['es', 'fr'], fr: ['es', 'ad', 'de'],
  de: ['fr', 'pl'], pl: ['de'], ma: ['es', 'dz'], dz: ['ma'],
};
const CONTINENT = { pt: 'Europe', es: 'Europe', ad: 'Europe', fr: 'Europe', de: 'Europe', pl: 'Europe', ma: 'Africa', dz: 'Africa' };
const NAME = { pt: 'Portugal', es: 'Spain', ad: 'Andorra', fr: 'France', de: 'Germany', pl: 'Poland', ma: 'Morocco', dz: 'Algeria' };
const miniWant = (/** @type {string | null} */ label, minGames = 2) => ({
  label,
  minGames,
  graph: MINI,
  continentOf: (/** @type {string} */ c) => /** @type {any} */ (CONTINENT)[c],
  nameOf: (/** @type {string} */ c) => /** @type {any} */ (NAME)[c] ?? c,
});
/** @returns {{ title: string, titleRegion: string | null, start: string | null, end: string | null, route: Array<string | null> }} */
const game = (/** @type {string | null} */ region, /** @type {string[]} */ route) => ({
  title: `${region ? `${region} · ` : ''}${NAME[/** @type {keyof typeof NAME} */ (route[0])]} → ${NAME[/** @type {keyof typeof NAME} */ (route[route.length - 1])]}`,
  titleRegion: region,
  start: route[0],
  end: route[route.length - 1],
  route,
});

test('judgeRegionGames: every start, end and route country in the region, on a real shortest land route', () => {
  const v = judgeRegionGames('Europe', [game('Europe', ['pt', 'es', 'fr', 'de', 'pl']), game('Europe', ['pt', 'es', 'fr'])], miniWant('Europe'));
  assert.equal(v.ok, true, v.detail);
  assert.match(v.detail, /2 games/);
  assert.match(v.detail, /every start, end and shortest-route country in Europe/);
  assert.match(v.detail, /Portugal → Poland \(5\)/);
});

test('judgeRegionGames: World has no region to stay in, just real shortest land routes and no region in the title', () => {
  const v = judgeRegionGames('World', [game(null, ['pt', 'es', 'ma', 'dz']), game(null, ['pl', 'de', 'fr', 'es', 'ma'])], miniWant(null));
  assert.equal(v.ok, true, v.detail);
  assert.match(v.detail, /all joined by land/);
  assert.equal(judgeRegionGames('World', [game('World', ['pt', 'es', 'ma']), game(null, ['pt', 'es', 'fr'])], miniWant(null)).ok, false);
});

test('judgeRegionGames: a country outside the region is named, with its role and its continent', () => {
  const cases = /** @type {Array<[string[], RegExp]>} */ ([
    [['pt', 'es', 'ma', 'dz'], /game 1 \(Portugal → Algeria\): end Algeria \(dz\) is in Africa, not Europe/],
    [['pt', 'es', 'ma', 'dz'], /game 1 \(Portugal → Algeria\): Morocco \(ma\) on the shortest route is in Africa, not Europe/],
    [['ma', 'es', 'fr'], /game 1 \(Morocco → France\): start Morocco \(ma\) is in Africa, not Europe/],
  ]);
  for (const [route, why] of cases) {
    const v = judgeRegionGames('Europe', [game('Europe', route), game('Europe', ['pt', 'es', 'fr'])], miniWant('Europe'));
    assert.equal(v.ok, false, String(why));
    assert.match(v.detail, why);
  }
});

test('judgeRegionGames: each other way a game can be wrong is reported', () => {
  const ok = game('Europe', ['pt', 'es', 'fr']);
  /** @type {Array<[ReturnType<typeof game>, RegExp]>} */
  const cases = [
    [{ ...game('Europe', ['pt', 'es', 'fr', 'de', 'pl']), titleRegion: null }, /game 1 \(Portugal → Poland\): the title does not name Europe/],
    [{ ...game('Europe', ['pt', 'es', 'fr', 'de', 'pl']), titleRegion: 'Asia' }, /the title names Asia, not Europe/],
    [game('Europe', ['pt', 'es', 'ad', 'fr', 'de', 'pl']), /the route has 6 countries, the shortest has 5/],
    [game('Europe', ['pt', 'fr', 'de', 'pl']), /Portugal and France do not share a land border/],
    [{ ...game('Europe', ['pt', 'es', 'fr']), end: 'de' }, /the route ends at France, not Germany/],
    [{ ...game('Europe', ['pt', 'es', 'fr']), start: 'es' }, /the route starts at Portugal, not Spain/],
    [{ ...game('Europe', ['pt', 'es', 'fr']), start: null }, /could not read the countries in "Europe · Portugal → France"/],
    [{ ...game('Europe', ['pt', 'es', 'fr']), route: ['pt', null, 'fr'] }, /could not read every flag of the shortest route/],
    [{ ...game('Europe', ['pt', 'es', 'fr']), route: [] }, /no shortest route on the result screen/],
  ];
  for (const [bad, why] of cases) {
    const v = judgeRegionGames('Europe', [bad, ok], miniWant('Europe'));
    assert.equal(v.ok, false, String(why));
    assert.match(v.detail, why);
  }
});

test('judgeRegionGames: fewer games than asked for fails', () => {
  const v = judgeRegionGames('Europe', [game('Europe', ['pt', 'es', 'fr'])], miniWant('Europe', 3));
  assert.equal(v.ok, false);
  assert.match(v.detail, /only 1 game\(s\) played, expected 3/);
});
