/**
 * Connect: join two countries over land by typing the countries in between.
 *
 * DOM glue only. The rules (what counts as connected, the shortest route) are
 * in flags/connect.js, the adjacency in flags/landBorders.js, the text box in
 * flags/countryInput.js and the flag tiles in flags/flagTile.js, all tested.
 * Each page load plays a random pair joined by land, so Play again, which
 * reloads the page, deals a new one.
 *
 * Before the first guess the player can pick a region (World, Europe, ...):
 * the pair and its shortest route then stay inside it. The choice is the
 * `?region=` URL parameter, and a pick is also saved on the device, so
 * opening /connect/ with no `?region=` plays the region picked last time
 * (World if none). Play again links to the same region. Once the chooser is
 * gone the region stays in view: it leads the game title ("Europe · Portugal
 * → Poland") and the browser tab title, and the result screen has a
 * "Region: Europe" line. A World game shows none of that. The rules are in
 * connect/regionChoice.js.
 *
 * The result screen shows two routes, each as flags from the start to the
 * end with its length: the player's own (win only) and the shortest one
 * (connect/resultView.js renders them).
 *
 * The map speaks flagQuiz's language: every country on it (start, finish and
 * each guess) shows its flag. During play the map is blank: only those
 * countries are drawn, so the outlines in between don't give the route away.
 * When the round ends the whole map comes back and the route gets a verdict on
 * top: green for route countries the player typed, red for the ones they
 * missed (only possible after giving up).
 */

import { loadCountries } from '../flags/group.js';
import { LAND_BORDERS } from '../flags/landBorders.js';
import { createConnectState, applyConnectGuess, findChain, connectPool, resultRoutes } from '../flags/connect.js';
import { wireCountryInput } from '../flags/countryInput.js';
import { createFlagTile } from '../flags/flagTile.js';
import { wireFlagZoomBackdropClose } from '../flags/flagZoom.js';
import { mountFlagMap, paintCountryFlag, computeMainlandsBbox, revealBlankMap } from '../flagQuiz/flagMap.js';
import { attachZoomPan, regionalFrame } from '../flagQuiz/mapZoom.js';
import { t, countryName, withLocalizedAliases, autoRelocalize } from '../i18n.js';
import { refreshTileNames } from '../langRefresh.js';
import { runCelebration } from '../confetti.js';
import { renderRoute } from './resultView.js';
import { resolveRegion, getSavedRegion, saveRegion, regionHref, dealPuzzle, regionPills, gameTitle, tabTitle, resultRegionText } from './regionChoice.js';

const SVG_BASE = '../flags/svg/';
const MAP_URL = '../flagQuiz/worldMap.svg';

export function bootConnect() {
  const titleEl = document.getElementById('connect-title');
  const inputEl = /** @type {HTMLInputElement} */ (document.getElementById('connect-input'));
  const countEl = document.getElementById('connect-count');
  const inputWrapEl = document.getElementById('connect-input-wrap');
  const guessesEl = document.getElementById('connect-guesses');
  const playDockEl = document.getElementById('connect-play-dock');
  const mapEl = document.getElementById('flag-map-section');
  const resultEl = document.getElementById('result');
  const resultRegionEl = document.getElementById('connect-result-region');
  const yourTitleEl = document.getElementById('connect-your-title');
  const yourRouteEl = document.getElementById('connect-your-route');
  const shortestTitleEl = document.getElementById('connect-shortest-title');
  const shortestRouteEl = document.getElementById('connect-route');
  const regionEl = document.getElementById('connect-region');
  const regionPillsEl = document.getElementById('connect-region-pills');
  const zoom = /** @type {HTMLDialogElement} */ (document.getElementById('zoom'));
  wireFlagZoomBackdropClose(zoom);

  return fetch('../flags/countries.json')
    .then((r) => r.json())
    .then((raw) => {
      const pool = withLocalizedAliases(connectPool(loadCountries(raw)));
      autoRelocalize(pool); // keeps search aliases in the active language
      const byCode = new Map(pool.map((c) => [c.code, c]));
      // The region in the address, else the one picked last time, else World.
      // dealt.region is the one actually played (a region without a puzzle,
      // i.e. a hand-typed ?region=oceania, falls back to World).
      const dealt = dealPuzzle({ graph: LAND_BORDERS, pool, region: resolveRegion(window.location.search, getSavedRegion(window.localStorage)) });
      const region = dealt.region;
      const state = createConnectState(dealt.puzzle);

      // Play again = load the page afresh, as flagQuiz and the daily do, in
      // the same region.
      for (const id of ['play-again', 'play-again-inline']) {
        const link = /** @type {HTMLAnchorElement | null} */ (document.getElementById(id));
        if (link) link.href = regionHref(window.location.pathname, region);
      }
      const shortest = findChain(LAND_BORDERS, state.start, state.end);
      let finished = false;

      /** @param {string} code */
      const nameOf = (code) => countryName(byCode.get(code));
      /** @param {string} code */
      const tileFor = (code) => createFlagTile(byCode.get(code), { svgBase: SVG_BASE, zoom });

      // ---- Map ---------------------------------------------------------------

      /** @type {any} */
      let svg = null;
      /** @type {ReturnType<typeof attachZoomPan> | null} */
      let camera = null;

      /**
       * Ease the camera onto these countries (their main landmasses).
       * @param {string[]} codes
       * @param {number} [durationMs]
       */
      function frame(codes, durationMs = 480) {
        if (!svg || !camera) return;
        const bbox = computeMainlandsBbox(svg, codes);
        if (bbox) camera.animateTo(regionalFrame(bbox, camera.getOriginal(), { pad: 1.5 }), { durationMs });
      }

      /** @param {string} code */
      const showFlag = (code) => { if (svg) paintCountryFlag(svg, code, SVG_BASE, null); };

      void mountFlagMap({
        container: mapEl,
        url: MAP_URL,
        scopeCodes: pool.map((c) => c.code),
        fullscreenLabel: t('menu.fullscreen', 'Toggle fullscreen'),
        blank: true, // only the countries in play are drawn until the round ends
      }).then((mounted) => {
        if (!mounted) return;
        // Given up before the map arrived: finish() had nothing to reveal yet.
        if (finished) revealBlankMap(mapEl);
        svg = mounted;
        camera = attachZoomPan(svg, { containZoomOut: true, freePan: false });
        [state.start, state.end, ...state.guesses].forEach(showFlag);
        frame([state.start, state.end], 0);
      });

      // ---- Region ------------------------------------------------------------

      /**
       * One findFlag-style pill per playable region, the one being played
       * .active. Picking one saves it (the next bare /connect/ plays it) and,
       * if it's another region, reloads the page there. Rebuilt on a language
       * switch for the new labels.
       */
      function renderRegionPills() {
        const buttons = regionPills({ graph: LAND_BORDERS, pool, current: region, pathname: window.location.pathname, translate: t }).map((pill) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pill';
          btn.textContent = pill.label;
          btn.classList.toggle('active', pill.active);
          btn.setAttribute('aria-pressed', String(pill.active));
          btn.addEventListener('click', () => {
            saveRegion(window.localStorage, pill.region);
            if (!pill.active) window.location.href = pill.href;
          });
          return btn;
        });
        regionPillsEl.replaceChildren(...buttons);
      }

      // ---- Text --------------------------------------------------------------

      function renderText() {
        titleEl.textContent = gameTitle(region, nameOf(state.start), nameOf(state.end), t);
        // bootI18n / a language switch set the tab from <title data-i18n>;
        // this runs after both, so the region-led title is the one that stays.
        document.title = tabTitle(region, t);
        countEl.textContent = t('connect.guesses', 'Guesses: {n}').replace('{n}', String(state.guesses.length));
      }

      /** Both result routes, flags from the start to the end, each headed by its length. */
      function renderResult() {
        if (!finished) return;
        resultRegionEl.textContent = resultRegionText(region, t);
        resultRegionEl.hidden = !resultRegionEl.textContent;
        const { yours, shortest } = resultRoutes(LAND_BORDERS, state);
        renderRoute({ title: yourTitleEl, list: yourRouteEl, route: yours, tileFor, label: t('connect.yourRoute', 'Your route: {n}') });
        renderRoute({ title: shortestTitleEl, list: shortestRouteEl, route: shortest, tileFor, label: t('connect.shortestRoute', 'Shortest route: {n}') });
      }

      // ---- Round -------------------------------------------------------------

      const countryInput = wireCountryInput({
        input: inputEl,
        list: document.getElementById('connect-suggestions'),
        getPool: () => pool,
        getExcluded: () => new Set([state.start, state.end, ...state.guesses]),
        onPick: (country) => {
          const { kind, chain } = applyConnectGuess(LAND_BORDERS, state, country.code);
          if (kind !== 'accepted') {
            countryInput.shake();
            return;
          }
          countryInput.clear();
          guessesEl.insertBefore(tileFor(country.code), guessesEl.firstChild);
          showFlag(country.code);
          renderText();
          // The region is picked before the game: once it's under way, the
          // choice goes away (switching would throw the round away).
          regionEl.hidden = true;
          if (chain) finish(chain, true);
          else frame([state.start, state.end, country.code]);
        },
      });

      /**
       * End the round: put a verdict on the route (green where the player
       * typed it, red where they did not), show the result, hand over the dock.
       * @param {string[]} route the connecting chain, both ends included
       * @param {boolean} won
       */
      function finish(route, won) {
        if (finished) return;
        finished = true;
        revealBlankMap(mapEl);
        const between = route.slice(1, -1);
        if (svg) {
          for (const code of between) {
            paintCountryFlag(svg, code, SVG_BASE, state.guesses.includes(code) ? 'correct' : 'wrong');
          }
        }
        frame(route);
        inputWrapEl.hidden = true;
        playDockEl.hidden = true;
        regionEl.hidden = true;
        // A win shows the player's route instead of the row of typed flags;
        // after a give-up that row is all they have, so it stays.
        guessesEl.hidden = won;
        renderResult();
        resultEl.hidden = false;
        renderText();
        if (won) runCelebration('fireworks');
      }

      document.getElementById('give-up').addEventListener('click', () => {
        if (shortest) finish(shortest, false);
      });

      // Soft language switch: the title, count and route headings are built
      // from t() / countryName(), the tiles re-translate through refreshTileNames.
      document.addEventListener('langchanged', () => {
        renderText();
        renderRegionPills();
        renderResult();
        refreshTileNames();
        countryInput.refresh();
      });

      renderRegionPills();
      renderText();
      if (!('ontouchstart' in window)) inputEl.focus();
    });
}
