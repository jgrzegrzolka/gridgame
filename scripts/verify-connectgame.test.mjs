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
  formatReport,
} from './verify-connectgame.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- wiring ---------------------------------------------------------------------

test('package.json wires `npm run verify:connectgame` to this script', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.scripts['verify:connectgame'], 'node scripts/verify-connectgame.mjs');
});

test('parseArgs: no options needed; --browser <path> / env override; unknown flags rejected', () => {
  assert.deepEqual(parseArgs([], {}), { browserPath: null });
  assert.deepEqual(parseArgs(['--browser', '/x/chrome'], {}), { browserPath: '/x/chrome' });
  assert.deepEqual(parseArgs(['--browser=/y/chrome'], {}), { browserPath: '/y/chrome' });
  assert.deepEqual(parseArgs([], { VERIFY_CONNECTGAME_BROWSER: '/env/chrome' }), { browserPath: '/env/chrome' });
  assert.throws(() => parseArgs(['--browser'], {}), /--browser needs a path/);
  assert.throws(() => parseArgs(['--nope'], {}), /Unknown option: --nope/);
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
