import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Wiring guards for connect/page.js (DOM glue, no unit harness; the behaviour
 * it wires is tested in flagQuiz/flagMap.test.js). During play the map is
 * blank: only the start, the end and each typed country are drawn, so the
 * outlines of the countries in between don't give the route away. When the
 * round ends (win or give up) the whole map comes back, as it was before.
 */
const src = readFileSync(new URL('./page.js', import.meta.url), 'utf8');

/** The body of `function <name>(...) { ... }`, by brace counting. */
function functionBody(/** @type {string} */ name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const open = src.indexOf('{', src.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

test('connect page mounts the map blank', () => {
  const mount = src.slice(src.indexOf('mountFlagMap({'), src.indexOf('})', src.indexOf('mountFlagMap({')));
  assert.match(mount, /\bblank:\s*true\b/);
});

test('connect page reveals a map that only finished loading after the round ended', () => {
  // The map is fetched in the background, so a player can give up before it
  // arrives. finish() has then already run (with no map to reveal), so the
  // mount callback has to bring the whole map back itself. Passing
  // `blank: !finished` to the mount does not work: it is read when the fetch
  // starts, not when it lands.
  const onMounted = src.slice(src.indexOf('}).then((mounted) => {'), src.indexOf('});', src.indexOf('}).then((mounted) => {')));
  assert.match(onMounted, /if \(finished\) revealBlankMap\(mapEl\);/);
});

test('connect page brings the whole map back when the round ends (win or give up)', () => {
  // finish() is the single end-of-round path: the win (a guess completes the
  // chain) and the Give up button both go through it.
  assert.match(functionBody('finish'), /revealBlankMap\(mapEl\)/);
  assert.match(src, /import \{[^}]*\brevealBlankMap\b[^}]*\} from '\.\.\/flagQuiz\/flagMap\.js'/);
});

test('connect page paints each typed country onto the map as it is accepted', () => {
  // paintCountryFlag tags it .is-flagged, which is what shows through the blank map.
  assert.match(src, /const showFlag = \(code\) => \{ if \(svg\) paintCountryFlag\(svg, code, SVG_BASE, null\); \};/);
  assert.match(src, /countryInput\.clear\(\);[\s\S]{0,200}showFlag\(country\.code\);/);
});

// ---- Result screen ------------------------------------------------------------
//
//   Your route: 4          (win only)
//   <flags, start to end>
//
//   Shortest route: 3
//   <flags, start to end>

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const resultHtml = html.slice(html.indexOf('<section id="result"'), html.indexOf('</section>', html.indexOf('<section id="result"')));
const en = JSON.parse(readFileSync(new URL('../i18n/en.json', import.meta.url), 'utf8'));
const pl = JSON.parse(readFileSync(new URL('../i18n/pl.json', import.meta.url), 'utf8'));

test('result markup: your route, then the shortest route, each a heading over a row of flags', () => {
  const ids = [...resultHtml.matchAll(/<(h2|ul)\b[^>]*\bid="([^"]+)"/g)].map((m) => `${m[1]}#${m[2]}`);
  assert.deepEqual(ids, ['h2#connect-your-title', 'ul#connect-your-route', 'h2#connect-shortest-title', 'ul#connect-route']);
});

test('result markup: no "Connected! Guesses" line any more', () => {
  assert.doesNotMatch(html, /connect-score|final-score/);
  assert.doesNotMatch(src, /connect-score|connect\.won|scoreEl/);
});

test('result markup: the route headings carry no data-i18n (page.js writes them with the count)', () => {
  // bootI18n would overwrite a data-i18n heading with a string that has no
  // count in it, on boot and again on every soft language switch.
  for (const id of ['connect-your-title', 'connect-shortest-title']) {
    const tag = resultHtml.match(new RegExp(`<h2\\b[^>]*id="${id}"[^>]*>`));
    assert.ok(tag, id);
    assert.doesNotMatch(tag[0], /data-i18n/, id);
  }
  assert.match(resultHtml, /<h2\b[^>]*id="connect-your-title"[^>]*\bhidden\b/, 'your route starts hidden (there is none until a win)');
});

test('connect page renders both routes, ends included, when the round ends', () => {
  const body = functionBody('renderResult');
  assert.match(body, /resultRoutes\(LAND_BORDERS, state\)/);
  assert.match(body, /renderRoute\(\{[^}]*route: yours[^}]*label: t\('connect\.yourRoute', 'Your route: \{n\}'\)/);
  assert.match(body, /renderRoute\(\{[^}]*route: shortest[^}]*label: t\('connect\.shortestRoute', 'Shortest route: \{n\}'\)/);
  assert.match(functionBody('finish'), /renderResult\(\);/);
  assert.doesNotMatch(src, /slice\(1, -1\)\.map\(tileFor\)/, 'the old flags-in-between-only list');
});

test('connect page: on a win your route replaces the row of typed flags; after giving up that row stays', () => {
  assert.match(functionBody('finish'), /guessesEl\.hidden = won;/);
});

test('connect page re-renders the route headings on a language switch', () => {
  const onLang = src.slice(src.indexOf("addEventListener('langchanged'"), src.indexOf('});', src.indexOf("addEventListener('langchanged'")));
  assert.match(onLang, /renderResult\(\);/);
  assert.match(functionBody('renderResult'), /if \(!finished\) return;/);
});

test('i18n: both route headings exist in every language with a {n} count; the retired keys are gone', () => {
  for (const [lang, dict] of [['en', en], ['pl', pl]]) {
    for (const key of ['yourRoute', 'shortestRoute']) {
      assert.match(dict.connect[key], /\{n\}/, `${lang}: connect.${key}`);
    }
    assert.equal(dict.connect.won, undefined, `${lang}: connect.won is no longer shown anywhere`);
    assert.equal(dict.connect.shortest, undefined, `${lang}: connect.shortest was replaced by shortestRoute`);
  }
  assert.equal(en.connect.yourRoute, 'Your route: {n}');
  assert.equal(en.connect.shortestRoute, 'Shortest route: {n}');
});

test('every element connect hides with .hidden really disappears (no class display rule outranks [hidden])', () => {
  // The flagParty/hiddenGuards.test.js trap: a class rule such as
  // `.find-found { display: grid }` beats the browser's `[hidden] { display:
  // none }`, so `el.hidden = true` leaves it on screen unless the stylesheet
  // also carries `.find-found[hidden] { display: none }`. Connect hides its
  // row of typed flags on a win, so that row needs the guard.
  const clean = (/** @type {string} */ css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = ['../common.css', '../findFlag/index.css'].map((f) => clean(readFileSync(new URL(f, import.meta.url), 'utf8'))).join('\n');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sels: m[1].split(',').map((x) => x.trim()), body: m[2] }));
  const setsDisplay = (/** @type {string} */ cls) => rules.some((r) => r.sels.includes(`.${cls}`) && /display:\s*(?!none)/.test(r.body));
  const guarded = (/** @type {string} */ cls) => rules.some((r) => r.sels.includes(`.${cls}[hidden]`) && /display:\s*none/.test(r.body));

  // Element variables page.js toggles `.hidden` on, and the classes they carry in index.html.
  const hiddenVars = new Set([...src.matchAll(/\b(\w+El)\.hidden = /g)].map((m) => m[1]));
  const idOf = Object.fromEntries([...src.matchAll(/const (\w+El) = [^;]*getElementById\('([\w-]+)'\)/g)].map((m) => [m[1], m[2]]));
  const offenders = [];
  let checked = 0;
  for (const v of hiddenVars) {
    const id = idOf[v];
    assert.ok(id, `${v} is not looked up by id`);
    const tag = html.match(new RegExp(`<[a-z0-9]+\\b[^>]*\\bid="${id}"[^>]*>`));
    assert.ok(tag, `#${id} not in index.html`);
    const classes = (tag[0].match(/\bclass="([^"]*)"/) || [, ''])[1].split(/\s+/).filter(Boolean);
    for (const cls of classes) {
      checked++;
      if (setsDisplay(cls) && !guarded(cls)) offenders.push(`#${id} (.${cls})`);
    }
  }
  assert.ok(hiddenVars.has('guessesEl'), 'the row of typed flags is hidden on a win');
  assert.ok(checked >= 3, `expected to check the hidden elements' classes, checked ${checked}`);
  assert.deepEqual(offenders, []);
});

// ---- Region chooser -------------------------------------------------------------
//
//   REGION
//   [World] [Europe] [Asia] [Africa] [North America] [South America] [Oceania]
//
// findFlag's chooser look (.chooser-section heading over .chooser-pills of
// .pill buttons, .active on the chosen one). The pair comes from the chosen
// region; the choice lives in the URL (?region=europe), so Play again, which
// reloads the page at its own href, keeps it. The pure parts are in
// connect/regionChoice.js (regionChoice.test.js).

const gameHtml = html.slice(html.indexOf('<section id="game"'), html.indexOf('<dialog id="zoom"'));

test('region markup: a chooser section with a translated heading and a pill row, at the top of the game', () => {
  const section = gameHtml.match(/<section\b[^>]*\bid="connect-region"[^>]*>/);
  assert.ok(section, '#connect-region inside #game');
  assert.match(section[0], /\bclass="chooser-section"/);
  assert.match(gameHtml, /<h2\b[^>]*data-i18n="connect\.region"[^>]*>Region<\/h2>/);
  assert.match(gameHtml, /<div\b[^>]*\bclass="chooser-pills"[^>]*\bid="connect-region-pills"|<div\b[^>]*\bid="connect-region-pills"[^>]*\bclass="chooser-pills"/);
  assert.ok(gameHtml.indexOf('id="connect-region"') < gameHtml.indexOf('class="find-header"'), 'chosen before the pair is shown');
});

test('connect page deals the pair from the region in the URL, else the saved one', () => {
  const imports = (src.match(/import \{([^}]*)\} from '\.\/regionChoice\.js'/) || [, ''])[1];
  for (const name of ['resolveRegion', 'getSavedRegion', 'saveRegion', 'dealPuzzle', 'regionHref', 'regionPills']) {
    assert.match(imports, new RegExp(`\\b${name}\\b`), name);
  }
  assert.match(src, /resolveRegion\(window\.location\.search, getSavedRegion\(window\.localStorage\)\)/);
  assert.doesNotMatch(src, /regionFromSearch\(/, 'the address alone no longer decides');
  assert.match(src, /dealPuzzle\(\{[^}]*graph: LAND_BORDERS[^}]*\}\)/);
  assert.doesNotMatch(src, /randomPuzzle\(/, 'every deal goes through dealPuzzle');
});

test('connect page: Play again keeps the region (its href carries ?region=)', () => {
  assert.match(src, /link\.href = regionHref\(window\.location\.pathname, region\)/);
  assert.doesNotMatch(src, /link\.href = window\.location\.pathname;/);
});

test('connect page: region pills are findFlag .pill buttons; the chosen one is .active; none is ever disabled', () => {
  const body = functionBody('renderRegionPills');
  assert.match(body, /regionPills\(\{/);
  assert.match(body, /className = 'pill'/);
  assert.match(body, /classList\.toggle\('active', pill\.active\)/);
  assert.match(body, /setAttribute\('aria-pressed', String\(pill\.active\)\)/);
  assert.doesNotMatch(body, /\.disabled\b|\.title\b|pill\.note/, 'regions without a puzzle are left out instead');
});

test('connect page: picking a pill saves the region, then loads it', () => {
  const body = functionBody('renderRegionPills');
  assert.match(body, /saveRegion\(window\.localStorage, pill\.region\);[\s\S]{0,80}window\.location\.href = pill\.href/);
});

test('connect page: the region can only be changed before the first guess', () => {
  const onPick = src.slice(src.indexOf('onPick: (country) => {'), src.indexOf('},\n      });', src.indexOf('onPick: (country) => {')));
  assert.match(onPick, /countryInput\.clear\(\);[\s\S]*regionEl\.hidden = true;/);
  assert.match(functionBody('finish'), /regionEl\.hidden = true;/);
});

test('connect page re-labels the region pills on a language switch', () => {
  const onLang = src.slice(src.indexOf("addEventListener('langchanged'"), src.indexOf('});', src.indexOf("addEventListener('langchanged'")));
  assert.match(onLang, /renderRegionPills\(\);/);
});

test('no disabled-pill styling is left behind (nothing disables a pill any more)', () => {
  const common = readFileSync(new URL('../common.css', import.meta.url), 'utf8');
  assert.doesNotMatch(common, /\.pill:disabled/);
});

// ---- The region on show --------------------------------------------------------
//
//   Europe · Portugal → Poland        (game title; a World game has no prefix)
//   REGION: EUROPE                    (result screen, World: hidden)
//   Europe · Yet Another Quiz: ...    (browser tab)

test('result markup: a region line leads the result, hidden until page.js fills it, no data-i18n', () => {
  const first = resultHtml.slice(resultHtml.indexOf('>') + 1).match(/<(\w+)\b[^>]*>/);
  assert.ok(first);
  assert.match(first[0], /^<p\b[^>]*\bid="connect-result-region"/, 'the first element of #result');
  assert.match(first[0], /\bclass="result-section-title"/);
  assert.match(first[0], /\bhidden\b/);
  assert.doesNotMatch(first[0], /data-i18n/, 'it carries the region name, so bootI18n must not overwrite it');
});

test('connect page: the game title and the tab title come from gameTitle / tabTitle', () => {
  const body = functionBody('renderText');
  assert.match(body, /titleEl\.textContent = gameTitle\(region, nameOf\(state\.start\), nameOf\(state\.end\), t\);/);
  assert.match(body, /document\.title = tabTitle\(region, t\);/);
  assert.doesNotMatch(src, /titleEl\.textContent = `/, 'the old hand-built title');
});

test('connect page: the result screen names the region (hidden for World)', () => {
  const body = functionBody('renderResult');
  assert.match(body, /resultRegionEl\.textContent = resultRegionText\(region, t\);/);
  assert.match(body, /resultRegionEl\.hidden = !resultRegionEl\.textContent;/);
  assert.match(src, /const resultRegionEl = document\.getElementById\('connect-result-region'\);/);
});

test('connect page: a language switch re-renders the titles after bootI18n resets the tab title', () => {
  // reloadI18n re-applies <title data-i18n> and only then fires langchanged,
  // so renderText in the handler has the last word on the tab title.
  const onLang = src.slice(src.indexOf("addEventListener('langchanged'"), src.indexOf('});', src.indexOf("addEventListener('langchanged'")));
  assert.match(onLang, /renderText\(\);/);
  assert.match(onLang, /renderResult\(\);/);
});
