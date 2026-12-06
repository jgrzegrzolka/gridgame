import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  regionSlug,
  regionFromSearch,
  regionHref,
  regionLabel,
  dealPuzzle,
  regionPills,
  REGION_STORAGE_KEY,
  getSavedRegion,
  saveRegion,
  resolveRegion,
  gameTitle,
  tabTitle,
  resultRegionText,
} from './regionChoice.js';
import { CONNECT_REGIONS, connectPool, findChain, puzzlePairs, regionCodes } from '../flags/connect.js';
import { LAND_BORDERS } from '../flags/landBorders.js';

const countries = JSON.parse(readFileSync(new URL('../flags/countries.json', import.meta.url), 'utf8'));
/** @type {{ code: string, continent: string }[]} */
const POOL = connectPool(countries);
const continentOf = new Map(POOL.map((c) => [c.code, c.continent]));
const en = JSON.parse(readFileSync(new URL('../i18n/en.json', import.meta.url), 'utf8'));
const pl = JSON.parse(readFileSync(new URL('../i18n/pl.json', import.meta.url), 'utf8'));

/** A t() over one language file, falling back like the real one. */
const translator = (/** @type {any} */ dict) => (/** @type {string} */ key, /** @type {string} */ fallback) => {
  const v = key.split('.').reduce((o, k) => (o == null ? o : o[k]), dict);
  return typeof v === 'string' ? v : fallback;
};
const echo = (/** @type {string} */ _key, /** @type {string} */ fallback) => fallback;

// ---- URL ----------------------------------------------------------------------

test('regionSlug: lower case, spaces to dashes (the same slugs as the variant.* keys)', () => {
  assert.deepEqual(CONNECT_REGIONS.map(regionSlug), ['world', 'europe', 'asia', 'africa', 'north-america', 'south-america', 'oceania']);
});

test('regionFromSearch: reads ?region=<slug>; nothing or anything unknown is World', () => {
  assert.equal(regionFromSearch(''), 'World');
  assert.equal(regionFromSearch('?region=europe'), 'Europe');
  assert.equal(regionFromSearch('?region=north-america'), 'North America');
  assert.equal(regionFromSearch('?x=1&region=south-america'), 'South America');
  assert.equal(regionFromSearch('?region=oceania'), 'Oceania');
  assert.equal(regionFromSearch('?region=world'), 'World');
  assert.equal(regionFromSearch('?region=EUROPE'), 'Europe', 'case does not matter');
  assert.equal(regionFromSearch('?region=atlantis'), 'World');
  assert.equal(regionFromSearch('?region='), 'World');
  assert.equal(regionFromSearch('?region=antarctica'), 'World', 'not a Connect region');
});

test('regionHref: every region, World included, is spelled out as ?region=<slug>', () => {
  // Spelled out for World too: the bare page now means "the saved region",
  // so a World game's Play again must not drop into a saved Europe.
  assert.equal(regionHref('/connect/', 'World'), '/connect/?region=world');
  assert.equal(regionHref('/connect/', 'Europe'), '/connect/?region=europe');
  assert.equal(regionHref('/connect/', 'North America'), '/connect/?region=north-america');
});

test('regionHref and regionFromSearch round-trip every region', () => {
  for (const region of CONNECT_REGIONS) {
    const href = regionHref('/connect/', region);
    assert.equal(regionFromSearch(href.slice(href.indexOf('?'))), region);
  }
});

// ---- Labels -------------------------------------------------------------------

test('regionLabel: English and Polish names for every region', () => {
  assert.deepEqual(CONNECT_REGIONS.map((r) => regionLabel(r, translator(en))),
    ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America', 'Oceania']);
  assert.deepEqual(CONNECT_REGIONS.map((r) => regionLabel(r, translator(pl))),
    ['Świat', 'Europa', 'Azja', 'Afryka', 'Ameryka Północna', 'Ameryka Południowa', 'Oceania']);
});

test('regionLabel: falls back to the English name before the strings load', () => {
  assert.deepEqual(CONNECT_REGIONS.map((r) => regionLabel(r, echo)), [...CONNECT_REGIONS]);
});

test('i18n: the region heading exists in English and Polish; the retired "no puzzle" note is gone', () => {
  for (const [lang, dict] of [['en', en], ['pl', pl]]) {
    assert.equal(typeof dict.connect.region, 'string', `${lang}: connect.region`);
    assert.equal(typeof dict.connect.regions?.world, 'string', `${lang}: connect.regions.world`);
    assert.equal(dict.connect.noRegionPuzzle, undefined, `${lang}: connect.noRegionPuzzle is no longer shown`);
  }
});

// ---- Dealing ------------------------------------------------------------------

test('dealPuzzle: with no region (World) it deals exactly what randomPuzzle always dealt', () => {
  const all = puzzlePairs(LAND_BORDERS, POOL.map((c) => c.code));
  for (const i of [0, 1, 17, 500, all.length - 1]) {
    const rand = () => (i + 0.5) / all.length;
    assert.deepEqual(dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region: 'World', rand }), { region: 'World', puzzle: all[i] });
  }
});

for (const region of /** @type {const} */ (['Europe', 'Asia', 'Africa', 'North America', 'South America'])) {
  test(`dealPuzzle, ${region}: the pair and its shortest route stay in ${region}`, () => {
    for (let i = 0; i <= 50; i++) {
      const dealt = dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region, rand: () => i / 50 });
      assert.equal(dealt.region, region);
      const route = findChain(LAND_BORDERS, dealt.puzzle.start, dealt.puzzle.end);
      assert.ok(route, `${dealt.puzzle.start}>${dealt.puzzle.end}`);
      assert.deepEqual(route.filter((c) => continentOf.get(c) !== region), [], route.join('-'));
    }
  });
}

test('dealPuzzle: a region with no puzzle (Oceania) falls back to World instead of breaking the page', () => {
  const dealt = dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region: 'Oceania', rand: () => 0.5 });
  assert.equal(dealt.region, 'World');
  assert.ok(dealt.puzzle && findChain(LAND_BORDERS, dealt.puzzle.start, dealt.puzzle.end));
});

test('dealPuzzle: defaults to Math.random', () => {
  const dealt = dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region: 'South America' });
  const pairs = puzzlePairs(LAND_BORDERS, POOL.map((c) => c.code), undefined, regionCodes(POOL, 'South America'));
  assert.ok(pairs.some((p) => p.start === dealt.puzzle.start && p.end === dealt.puzzle.end));
});

// ---- Pills --------------------------------------------------------------------

test('regionPills: one pill per playable region, in CONNECT_REGIONS order, the current one active', () => {
  const pills = regionPills({ graph: LAND_BORDERS, pool: POOL, current: 'Europe', pathname: '/connect/', translate: translator(en) });
  assert.deepEqual(pills.map((p) => p.region), ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America']);
  assert.deepEqual(pills.filter((p) => p.active).map((p) => p.region), ['Europe']);
  assert.deepEqual(pills.map((p) => p.label), ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America']);
  assert.deepEqual(pills.map((p) => p.href), [
    '/connect/?region=world', '/connect/?region=europe', '/connect/?region=asia', '/connect/?region=africa',
    '/connect/?region=north-america', '/connect/?region=south-america',
  ]);
});

test('regionPills: a region with no puzzle (Oceania) is left out, not shown disabled', () => {
  const pills = regionPills({ graph: LAND_BORDERS, pool: POOL, current: 'World', pathname: '/connect/', translate: translator(en) });
  assert.ok(!pills.some((p) => p.region === 'Oceania'));
  for (const p of pills) assert.deepEqual(Object.keys(p).sort(), ['active', 'href', 'label', 'region']);
  // On a hand-typed ?region=oceania the page plays World, so World is the active pill.
  const fallback = regionPills({ graph: LAND_BORDERS, pool: POOL, current: dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region: 'Oceania' }).region, pathname: '/connect/', translate: echo });
  assert.deepEqual(fallback.filter((p) => p.active).map((p) => p.region), ['World']);
});

test('regionPills: labels follow the language', () => {
  const pills = regionPills({ graph: LAND_BORDERS, pool: POOL, current: 'World', pathname: '/connect/', translate: translator(pl) });
  assert.deepEqual(pills.map((p) => p.label), ['Świat', 'Europa', 'Azja', 'Afryka', 'Ameryka Północna', 'Ameryka Południowa']);
});

// ---- The last region, remembered ----------------------------------------------

/** A localStorage stand-in. */
function fakeStore(/** @type {Record<string, string>} */ init = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: (/** @type {string} */ k) => (data.has(k) ? /** @type {string} */ (data.get(k)) : null),
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => { data.set(k, String(v)); },
  };
}
/** A localStorage that throws, as Safari's private mode and blocked storage do. */
const brokenStore = {
  getItem: () => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
};

test('REGION_STORAGE_KEY: namespaced like flagQuiz\'s last-variant key', () => {
  assert.equal(REGION_STORAGE_KEY, 'gridgame.connect.lastRegion');
});

test('saveRegion / getSavedRegion: round-trip every region, stored as its slug', () => {
  for (const region of CONNECT_REGIONS) {
    const store = fakeStore();
    saveRegion(store, region);
    assert.equal(store.data.get(REGION_STORAGE_KEY), regionSlug(region));
    assert.equal(getSavedRegion(store), region);
  }
});

test('getSavedRegion: null when nothing is saved, the value is not a region, or storage is unavailable', () => {
  assert.equal(getSavedRegion(fakeStore()), null);
  assert.equal(getSavedRegion(fakeStore({ [REGION_STORAGE_KEY]: 'atlantis' })), null);
  assert.equal(getSavedRegion(fakeStore({ [REGION_STORAGE_KEY]: '' })), null);
  assert.equal(getSavedRegion(fakeStore({ [REGION_STORAGE_KEY]: 'Europe' })), 'Europe', 'case does not matter');
  assert.equal(getSavedRegion(null), null);
  assert.equal(getSavedRegion(brokenStore), null);
});

test('saveRegion: never throws when storage is unavailable', () => {
  assert.doesNotThrow(() => saveRegion(brokenStore, 'Europe'));
  assert.doesNotThrow(() => saveRegion(null, 'Europe'));
});

test('resolveRegion: ?region in the address wins, then the saved region, then World', () => {
  assert.equal(resolveRegion('', null), 'World', 'nothing anywhere');
  assert.equal(resolveRegion('', 'Europe'), 'Europe', 'the saved region');
  assert.equal(resolveRegion('?region=asia', 'Europe'), 'Asia', 'the address wins');
  assert.equal(resolveRegion('?region=world', 'Europe'), 'World', 'an explicit World wins too');
  assert.equal(resolveRegion('?region=asia', null), 'Asia');
  // Any ?region value in the address is the address's choice, read as before:
  // unknown is World. (dealPuzzle then turns Oceania into World.)
  assert.equal(resolveRegion('?region=atlantis', 'Europe'), 'World');
  assert.equal(resolveRegion('?region=oceania', 'Europe'), 'Oceania');
  // An empty ?region= says nothing, so the saved region stands.
  assert.equal(resolveRegion('?region=', 'Europe'), 'Europe');
  assert.equal(resolveRegion('?other=1', 'Africa'), 'Africa');
});

test('resolveRegion + dealPuzzle: ?region=oceania plays World even with a saved region', () => {
  const dealt = dealPuzzle({ graph: LAND_BORDERS, pool: POOL, region: resolveRegion('?region=oceania', 'Europe'), rand: () => 0.3 });
  assert.equal(dealt.region, 'World');
});

// ---- The region on show during the round and after it ------------------------

test('gameTitle: a World game is just the pair, as before', () => {
  assert.equal(gameTitle('World', 'Portugal', 'Poland', translator(en)), 'Portugal → Poland');
  assert.equal(gameTitle('World', 'Portugalia', 'Polska', translator(pl)), 'Portugalia → Polska');
});

test('gameTitle: any other region leads with its name in the active language', () => {
  assert.equal(gameTitle('Europe', 'Portugal', 'Poland', translator(en)), 'Europe · Portugal → Poland');
  assert.equal(gameTitle('Europe', 'Portugalia', 'Polska', translator(pl)), 'Europa · Portugalia → Polska');
  assert.equal(gameTitle('North America', 'Canada', 'Panama', translator(en)), 'North America · Canada → Panama');
  assert.equal(gameTitle('South America', 'Chile', 'Wenezuela', translator(pl)), 'Ameryka Południowa · Chile → Wenezuela');
  assert.equal(gameTitle('Asia', 'China', 'India', echo), 'Asia · China → India', 'English before the strings load');
});

test('tabTitle: a World game keeps the page title; any other region leads with its name', () => {
  assert.equal(tabTitle('World', translator(en)), en.connect.title);
  assert.equal(tabTitle('World', translator(pl)), pl.connect.title);
  assert.equal(tabTitle('World', echo), 'Yet Another Quiz: Connect the Countries');
  assert.equal(tabTitle('Europe', translator(en)), 'Europe · Yet Another Quiz: Connect the Countries');
  assert.equal(tabTitle('Africa', translator(pl)), `Afryka · ${pl.connect.title}`);
});

test('resultRegionText: empty for World (no line), else "Region: <name>" in the active language', () => {
  assert.equal(resultRegionText('World', translator(en)), '');
  assert.equal(resultRegionText('World', translator(pl)), '');
  assert.equal(resultRegionText('Europe', translator(en)), 'Region: Europe');
  assert.equal(resultRegionText('Europe', translator(pl)), 'Region: Europa');
  assert.equal(resultRegionText('North America', translator(pl)), 'Region: Ameryka Północna');
  assert.equal(resultRegionText('Asia', echo), 'Region: Asia');
});

test('i18n: the result line has a {name} slot in English and Polish', () => {
  assert.equal(en.connect.resultRegion, 'Region: {name}');
  assert.match(pl.connect.resultRegion, /\{name\}/);
});
