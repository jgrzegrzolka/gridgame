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
