/**
 * Connect's region choice: which part of the world the start and the end are
 * dealt from. Pure (no DOM), so connect/regionChoice.test.js covers it; the
 * page (connect/page.js) turns regionPills() into buttons.
 *
 * The choice lives in the URL, `?region=<slug>` (`/connect/?region=europe`),
 * and picking a pill also saves it on the device (saveRegion). Which region a
 * page plays (resolveRegion): a `?region=` in the address, else the saved
 * one, else World, so a first visit plays exactly as before regions existed.
 * Play again reloads the page at regionHref(...), which always spells the
 * region out (World too), so it keeps the region whatever is saved. The slugs
 * are the `variant.*` i18n keys the rest of the app already translates
 * continents with ("north-america").
 *
 * Regions without a single puzzle (Oceania, with today's borders) get no pill;
 * `?region=oceania` typed by hand plays World (dealPuzzle).
 *
 * The rules for a regional pair (both ends and every shortest route inside
 * the region) are in flags/connect.js: puzzlePairs / randomPuzzle `within`.
 */

import { CONNECT_REGIONS, hasPuzzle, randomPuzzle, regionCodes } from '../flags/connect.js';

/** @typedef {import('../flags/connect.js').ConnectRegion} ConnectRegion */
/** @typedef {import('../flags/connect.js').BorderGraph} BorderGraph */
/** @typedef {(key: string, fallback: string) => string} Translate */
/** @typedef {{ code: string, continent?: string | null }} PoolEntry */

/** The URL parameter carrying the region. */
export const REGION_PARAM = 'region';

/** localStorage key for the last region picked, as its slug. Named like flagQuiz's `gridgame.flagquiz.lastVariant`. */
export const REGION_STORAGE_KEY = 'gridgame.connect.lastRegion';

/** @typedef {{ getItem(key: string): string | null, setItem(key: string, value: string): void }} RegionStore */

/**
 * @param {ConnectRegion} region
 * @returns {string} 'World' → 'world', 'North America' → 'north-america'
 */
export function regionSlug(region) {
  return region.toLowerCase().replace(/ /g, '-');
}

/**
 * The region a page URL asks for. Missing, empty or unknown is World.
 *
 * @param {string} search `window.location.search`
 * @returns {ConnectRegion}
 */
export function regionFromSearch(search) {
  return regionFromSlug(new URLSearchParams(search).get(REGION_PARAM)) ?? 'World';
}

/**
 * @param {string | null | undefined} slug
 * @returns {ConnectRegion | null} null for anything that is not a region's slug
 */
function regionFromSlug(slug) {
  const s = (slug || '').toLowerCase();
  return CONNECT_REGIONS.find((r) => regionSlug(r) === s) ?? null;
}

/**
 * The region the player picked last time on this device, or null when none is
 * saved, the saved value is not a region, or storage can't be read (private
 * browsing, blocked storage).
 *
 * @param {Pick<RegionStore, 'getItem'> | null | undefined} store usually `window.localStorage`
 * @returns {ConnectRegion | null}
 */
export function getSavedRegion(store) {
  try {
    return store ? regionFromSlug(store.getItem(REGION_STORAGE_KEY)) : null;
  } catch {
    return null;
  }
}

/**
 * Remember the region the player picked. Never throws: if storage is
 * unavailable the pick still plays, it just isn't remembered.
 *
 * @param {Pick<RegionStore, 'setItem'> | null | undefined} store usually `window.localStorage`
 * @param {ConnectRegion} region
 */
export function saveRegion(store, region) {
  try {
    if (store) store.setItem(REGION_STORAGE_KEY, regionSlug(region));
  } catch {
    // Not remembered; nothing else to do.
  }
}

/**
 * The region a page load plays. A `?region=` in the address always wins (read
 * as regionFromSearch: an unknown value is World, as it always was); with no
 * `?region=` (or an empty one) the saved region; with neither, World.
 *
 * @param {string} search `window.location.search`
 * @param {ConnectRegion | null} saved getSavedRegion(...)
 * @returns {ConnectRegion}
 */
export function resolveRegion(search, saved) {
  if (new URLSearchParams(search).get(REGION_PARAM)) return regionFromSearch(search);
  return saved ?? 'World';
}

/**
 * The page URL for a region, always with `?region=<slug>` (World included:
 * the bare page means "the saved region", so a World game's Play again has to
 * say World).
 *
 * @param {string} pathname `window.location.pathname`
 * @param {ConnectRegion} region
 * @returns {string}
 */
export function regionHref(pathname, region) {
  return `${pathname}?${REGION_PARAM}=${regionSlug(region)}`;
}

/**
 * The region's name in the active language. Continents reuse the app's
 * `variant.*` strings (flagQuiz, findFlag); World has its own key.
 *
 * @param {ConnectRegion} region
 * @param {Translate} translate
 * @returns {string}
 */
export function regionLabel(region, translate) {
  if (region === 'World') return translate('connect.regions.world', 'World');
  return translate(`variant.${regionSlug(region)}`, region);
}

/**
 * Deal a round from `region`. A region with no puzzle at all (Oceania, whose
 * only land border leads to Asia) can only be asked for by editing the URL,
 * since it has no pill; it falls back to World rather than leave the page
 * without a pair. The returned `region` is the one actually dealt from.
 *
 * @param {{
 *   graph: BorderGraph,
 *   pool: PoolEntry[],
 *   region: ConnectRegion,
 *   rand?: () => number,
 * }} args
 * @returns {{ region: ConnectRegion, puzzle: import('../flags/connect.js').ConnectPuzzle }}
 */
export function dealPuzzle({ graph, pool, region, rand = Math.random }) {
  const codes = pool.map((c) => c.code);
  const puzzle = randomPuzzle(graph, codes, rand, regionCodes(pool, region));
  if (puzzle) return { region, puzzle };
  if (region === 'World') throw new Error('Connect: no puzzle anywhere in the world');
  return dealPuzzle({ graph, pool, region: 'World', rand });
}

/**
 * @typedef {{
 *   region: ConnectRegion,
 *   label: string,
 *   href: string,
 *   active: boolean,
 * }} RegionPill
 */

/**
 * One pill per region that has at least one puzzle, in CONNECT_REGIONS order.
 * A region with none (Oceania) is left out rather than shown disabled: a
 * button that can never be used only confuses, and a tooltip explaining it
 * never shows on a phone. `active` is the region being played. Call again
 * after a language switch for new labels.
 *
 * @param {{
 *   graph: BorderGraph,
 *   pool: PoolEntry[],
 *   current: ConnectRegion,
 *   pathname: string,
 *   translate: Translate,
 * }} args
 * @returns {RegionPill[]}
 */
export function regionPills({ graph, pool, current, pathname, translate }) {
  const codes = pool.map((c) => c.code);
  return CONNECT_REGIONS
    .filter((region) => hasPuzzle(graph, codes, regionCodes(pool, region)))
    .map((region) => ({
      region,
      label: regionLabel(region, translate),
      href: regionHref(pathname, region),
      active: region === current,
    }));
}

// ---- The region on show ---------------------------------------------------------
//
// The chooser goes away once the round is under way, so the region stays in
// view in the game title, on the result screen and in the browser tab. A
// World game shows none of it: it reads exactly as before regions existed.
// Everything goes through `translate`, so calling these again after a
// language switch gives the new language.

/** Between the region and what follows it, in the game and tab titles. */
const REGION_SEPARATOR = ' · ';

/**
 * The game title: "Portugal → Poland" in a World game, else
 * "Europe · Portugal → Poland".
 *
 * @param {ConnectRegion} region
 * @param {string} startName the start's name in the active language
 * @param {string} endName the end's name in the active language
 * @param {Translate} translate
 * @returns {string}
 */
export function gameTitle(region, startName, endName, translate) {
  const pair = `${startName} → ${endName}`;
  return region === 'World' ? pair : `${regionLabel(region, translate)}${REGION_SEPARATOR}${pair}`;
}

/**
 * The browser tab title: the page's own title in a World game, else led by
 * the region ("Europe · Yet Another Quiz: Connect the Countries"), so it
 * still shows when the tab is too narrow for the rest.
 *
 * @param {ConnectRegion} region
 * @param {Translate} translate
 * @returns {string}
 */
export function tabTitle(region, translate) {
  const page = translate('connect.title', 'Yet Another Quiz: Connect the Countries');
  return region === 'World' ? page : `${regionLabel(region, translate)}${REGION_SEPARATOR}${page}`;
}

/**
 * The result screen's region line ("Region: Europe"), or '' in a World game,
 * where the page hides the line.
 *
 * @param {ConnectRegion} region
 * @param {Translate} translate
 * @returns {string}
 */
export function resultRegionText(region, translate) {
  if (region === 'World') return '';
  return translate('connect.resultRegion', 'Region: {name}').replace('{name}', regionLabel(region, translate));
}
