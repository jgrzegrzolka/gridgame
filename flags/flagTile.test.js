import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlagTile } from './flagTile.js';
import { _seedCacheForTests, _resetCacheForTests } from '../i18n.js';
import { createCountry } from './group.js';

/** @param {string} code @param {string} name */
const country = (code, name) => createCountry({
  code, name, category: 'country', continent: 'Europe', primaryColors: [], additionalColors: [],
});

/**
 * Minimal `document.createElement` for the duration of one test.
 * @param {import('node:test').TestContext} t
 */
function withFakeDocument(t) {
  /** @param {string} tag @returns {any} */
  const make = (tag) => {
    /** @type {Record<string, (() => void)[]>} */
    const listeners = {};
    /** @type {any} */
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      /** @type {any[]} */
      children: [],
      /** @param {any} c */
      appendChild: (c) => { el.children.push(c); return c; },
      /** @param {string} type @param {() => void} fn */
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
      click: () => (listeners.click || []).forEach((fn) => fn()),
    };
    return el;
  };
  const prev = globalThis.document;
  globalThis.document = /** @type {any} */ ({ createElement: make });
  t.after(() => { globalThis.document = prev; });
}

function fakeZoom() {
  const img = { src: '', alt: '' };
  const p = { textContent: '' };
  return {
    img, p, opened: 0,
    /** @param {string} sel */
    querySelector: (sel) => (sel === 'img' ? img : sel === 'p' ? p : null),
    showModal() { this.opened++; },
    close() {},
    addEventListener() {},
  };
}

test('createFlagTile: a named, lazily loaded flag in a hover-tip tile', (t) => {
  withFakeDocument(t);
  const li = /** @type {any} */ (createFlagTile(country('pl', 'Poland'), { svgBase: '../flags/svg/' }));
  assert.equal(li.className, 'find-tile hover-tip');
  assert.equal(li.dataset.name, 'Poland');
  assert.equal(li.dataset.tip, 'Poland');
  const img = li.children[0];
  assert.equal(img.src, '../flags/svg/pl.svg');
  assert.equal(img.alt, 'Poland');
  assert.equal(img.loading, 'lazy');
});

test('createFlagTile: uses the active language for the name', (t) => {
  withFakeDocument(t);
  _seedCacheForTests({ country: { pl: 'Polska' } });
  t.after(_resetCacheForTests);
  const li = /** @type {any} */ (createFlagTile(country('pl', 'Poland'), { svgBase: '../flags/svg/' }));
  assert.equal(li.dataset.name, 'Polska');
  assert.equal(li.children[0].alt, 'Polska');
});

test('createFlagTile: a click opens the zoom dialog on this flag', (t) => {
  withFakeDocument(t);
  const zoom = fakeZoom();
  const li = /** @type {any} */ (createFlagTile(country('de', 'Germany'), { svgBase: '../flags/svg/', zoom }));
  li.click();
  assert.equal(zoom.opened, 1);
  assert.equal(zoom.img.src, '../flags/svg/de.svg');
  assert.equal(zoom.p.textContent, 'Germany');
});
