import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, 'index.html'), 'utf-8');
const css = readFileSync(join(HERE, 'index.css'), 'utf-8');
const pageJs = readFileSync(join(HERE, 'page.js'), 'utf-8');

/** The hero's flag row, markup only (no nested <div>, so the first </div> closes it). */
function stampRow() {
  const m = html.match(/<div class="hero-stamps"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(m, 'index.html must carry a .hero-stamps row');
  return m[1];
}

// ---- the row is static markup, which is the whole point ----

test('hero: the flag row ships in the HTML, not painted by JS after boot', () => {
  // This is a PERFORMANCE contract, not a style preference. The row used to be
  // built in `mountHeroFlags()` inside `bootI18n().then(...)`, so decorative
  // markup waited on a 91KB translation fetch it never reads — the headline and
  // CTA beside it painted instantly, and the flags popped in visibly late.
  // Static markup paints with everything else.
  //
  // If a later change needs these drawn dynamically (e.g. random from a larger
  // pool), that is a deliberate trade against first paint: delete this test on
  // purpose rather than working around it.
  assert.ok(!/hero-stamps/.test(pageJs), 'page.js must not touch the hero stamp row');
  assert.ok(!/FAKE_FLAGS|fakeFlags/.test(pageJs), 'the fake flags must not be imported at runtime');
});

test('hero: four invented flag stamps, each cross-fading through layered designs', () => {
  const row = stampRow();
  const stamps = row.match(/class="hero-stamp(?:\s[^"]*)?"/g) || [];
  assert.equal(stamps.length, 4, 'four stamps — fills the phone row (the 4th is hidden on desktop)');
  // Each stamp holds more than one layer so it can cross-fade between designs.
  const layers = row.match(/<i\b/g) || [];
  assert.ok(layers.length >= stamps.length * 2, 'each stamp carries multiple <i> flag layers');
});

test('hero: the row is decorative and announced to nobody', () => {
  // Invented flags carry no meaning for a screen reader.
  assert.match(html, /<div class="hero-stamps"[^>]*aria-hidden="true"/);
});

test('hero: no external references — the row must not cost a request', () => {
  // The reason the flags are inline CSS gradients rather than <img src>. An
  // external ref here would reintroduce exactly the late-paint this arrangement
  // removes.
  const row = stampRow();
  assert.ok(!/<img\b/.test(row), 'no <img>');
  assert.ok(!/<image\b/.test(row), 'no <image>');
  assert.ok(!/<use\b/.test(row), 'no <use>');
  assert.ok(!/\burl\(/.test(row), 'no url() reference');
  assert.ok(!/\bhref=/.test(row), 'no href');
});

test('hero: the invented flags stay obviously invented, so they cannot spoil a real puzzle', () => {
  // Being fake is the point — abstract flags in the site's invented palette,
  // never a real country flag. Pinned by artwork rather than by comment: a
  // well-meaning swap to real flags would turn the landing page into a spoiler
  // for whoever recognises them.
  const row = stampRow();
  assert.match(row, /#2a9d8f/, 'the invented teal field');
  assert.match(row, /#c65f9a/, 'the invented magenta field');
  assert.match(row, /#241f22/, 'the invented near-black field');
});

// ---- motion is opt-out ----

test('hero: the headline rise is the whole entrance, and it is paced to be seen', () => {
  // Two decisions in one assertion pair, both deliberate and both easy to
  // undo by accident.
  //
  // 0.9s: at the 0.5s this shipped with, the rise finished before the eye
  // settled and read as the page loading rather than as an entrance.
  //
  // And home stays OUT of the shared `.enter` / `--enter-i` mechanism in
  // common.css (where it is listed EXEMPT). Staging the stamps, CTA and game
  // list behind the headline was tried and rejected — busier, not clearer.
  // If a later change wants home on the shared mechanism, that is a design
  // reversal to make on purpose, not a drive-by.
  assert.match(css, /\.hero-title\s*\{[\s\S]*?animation:\s*riseIn 0\.9s ease both;[\s\S]*?\}/);
  assert.ok(!/class="[^"]*\benter\b/.test(html), 'home must not opt into the shared page entrance');
  assert.ok(!/--enter-i/.test(html), 'no shared entrance order on home');
});

test('hero: the stamp animation respects prefers-reduced-motion', () => {
  // The cross-fade is decorative; a reduced-motion visitor must get a still
  // page. index.css disables the layer animation under the media query.
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.hero-stamp > i\s*\{\s*animation:\s*none/,
    'reduced-motion must stop the stamp cross-fade',
  );
});

// ---- Connect: reachable from the home burger only (not a home tile yet) ----

/** The home page's burger menu block. */
function homeBurger() {
  const m = html.match(/<nav id="burger-panel"[^>]*>[\s\S]*?<\/nav>/);
  assert.ok(m, 'index.html must carry the burger panel');
  return m[0];
}

test('home burger: Connect sits after "Make a puzzle", above the coffee divider', () => {
  const hrefs = [...homeBurger().matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, ['findFlag/', 'connect/', 'https://suppi.pl/jgrzegrzolka']);
});

test('home burger: the Connect item is translated (Connect the countries / Połącz kraje)', () => {
  assert.match(homeBurger(), /<li><a href="connect\/" data-i18n="connect\.heading">Connect the countries<\/a><\/li>/);
});

test('home page: Connect is not on the main screen yet, only in the burger', () => {
  const outsideBurger = html.replace(homeBurger(), '');
  assert.doesNotMatch(outsideBurger, /connect\//);
  assert.doesNotMatch(pageJs, /connect\//, 'page.js must not add a Connect tile or link');
});
