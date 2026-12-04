import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wireCountryInput, flashWrongInput } from './countryInput.js';
import { createCountry } from './group.js';

/** @typedef {import('./group.js').Country} Country */

// ---- a DOM just big enough for the input + dropdown -------------------------

function makeClassList() {
  /** @type {Set<string>} */
  const set = new Set();
  return {
    /** @param {...string} cs */
    add: (...cs) => cs.forEach((c) => set.add(c)),
    /** @param {...string} cs */
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    /** @param {string} c */
    contains: (c) => set.has(c),
    /** @param {string} c @param {boolean} on */
    toggle: (c, on) => { if (on) set.add(c); else set.delete(c); },
  };
}

/**
 * @param {string} tag
 * @param {any} doc
 * @returns {any}
 */
function makeEl(tag, doc) {
  /** @type {Record<string, { fn: (e: any) => void, once: boolean }[]>} */
  const listeners = {};
  /** @type {any} */
  const el = {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    classList: makeClassList(),
    /** @type {any[]} */
    children: [],
    textContent: '',
    hidden: false,
    value: '',
    offsetWidth: 0,
    /** @param {string} type @param {(e: any) => void} fn @param {{ once?: boolean }} [opts] */
    addEventListener: (type, fn, opts) => { (listeners[type] ||= []).push({ fn, once: !!(opts && opts.once) }); },
    /** @param {string} type @param {Record<string, any>} [ev] */
    dispatch: (type, ev = {}) => {
      /** @type {any} */
      const event = { preventDefault() { event.defaultPrevented = true; }, defaultPrevented: false, ...ev };
      for (const l of [...(listeners[type] || [])]) {
        l.fn(event);
        if (l.once) listeners[type] = listeners[type].filter((x) => x !== l);
      }
      return event;
    },
    /** @param {any} c */
    appendChild: (c) => { el.children.push(c); return c; },
    /** @param {...any} cs */
    replaceChildren: (...cs) => { el.children = cs; },
    /** @param {string} sel */
    querySelectorAll: (sel) => (sel === 'li' ? el.children.filter((/** @type {any} */ c) => c.tagName === 'LI') : []),
  };
  return el;
}

/** @returns {any} */
function makeDoc() {
  /** @type {any} */
  const doc = { createElement: (/** @type {string} */ tag) => makeEl(tag, doc) };
  return doc;
}

/**
 * @param {string} code
 * @param {string} name
 * @param {number} nameScore
 * @param {string[]} [aliases]
 */
const country = (code, name, nameScore, aliases) => createCountry({
  code, name, nameScore, aliases, category: 'country', continent: 'Europe', primaryColors: [], additionalColors: [],
});

const COUNTRIES = [
  country('se', 'Sweden', 1),
  country('ch', 'Switzerland', 1),
  country('sz', 'Eswatini', 4, ['Swaziland']),
  country('ni', 'Niger', 3),
  country('ng', 'Nigeria', 2),
];

/** @param {{ pool?: Country[], excluded?: Set<string> }} [opts] */
function setup({ pool = COUNTRIES, excluded = new Set() } = {}) {
  const doc = makeDoc();
  const input = makeEl('input', doc);
  const list = makeEl('ul', doc);
  list.hidden = true;
  /** @type {string[]} */
  const picks = [];
  const state = { pool, excluded };
  const api = wireCountryInput({
    input,
    list,
    getPool: () => state.pool,
    getExcluded: () => state.excluded,
    onPick: (c) => picks.push(c.code),
  });
  /** @param {string} text */
  const type = (text) => { input.value = text; input.dispatch('input'); };
  /** @param {string} k */
  const key = (k) => input.dispatch('keydown', { key: k });
  const rows = () => list.children.map((/** @type {any} */ li) => li.children[0].textContent + (li.classList.contains('selected') ? '*' : ''));
  return { input, list, picks, state, api, type, key, rows };
}

// ---- behaviour ---------------------------------------------------------------

test('countryInput: typing lists matches with the first row selected', () => {
  const { type, rows, list } = setup();
  type('Nig');
  assert.deepEqual(rows(), ['Nigeria*', 'Niger']);
  assert.equal(list.hidden, false);
});

test('countryInput: fewer than three letters shows nothing', () => {
  const { type, list } = setup();
  type('Sw');
  assert.equal(list.children.length, 0);
  assert.equal(list.hidden, true);
});

test('countryInput: excluded codes never appear', () => {
  const { type, rows } = setup({ excluded: new Set(['ng']) });
  type('Nig');
  assert.deepEqual(rows(), ['Niger*']);
});

test('countryInput: a full, unambiguous name picks without Enter', () => {
  const { type, picks } = setup();
  type('Sweden');
  assert.deepEqual(picks, ['se']);
});

test('countryInput: an exact name that is also a prefix of another waits (Niger / Nigeria)', () => {
  const { type, picks } = setup();
  type('Niger');
  assert.deepEqual(picks, []);
});

test('countryInput: Enter picks the selected row; arrows move and wrap', () => {
  const { type, key, rows, picks } = setup();
  type('Nig');
  key('ArrowDown');
  assert.deepEqual(rows(), ['Nigeria', 'Niger*']);
  key('ArrowDown');
  assert.deepEqual(rows(), ['Nigeria*', 'Niger'], 'wraps to the top');
  key('ArrowUp');
  assert.deepEqual(rows(), ['Nigeria', 'Niger*'], 'wraps to the bottom');
  key('Enter');
  assert.deepEqual(picks, ['ni']);
});

test('countryInput: Enter with nothing to pick shakes the box instead', () => {
  const { type, key, picks, input } = setup();
  type('zzz');
  key('Enter');
  assert.deepEqual(picks, []);
  assert.equal(input.classList.contains('shake'), true);
  input.dispatch('animationend');
  assert.equal(input.classList.contains('shake'), false, 'the class clears so the next shake replays');
});

test('countryInput: Escape and clear() empty the box and close the dropdown', () => {
  const { type, key, input, list, api } = setup();
  type('Nig');
  key('Escape');
  assert.equal(input.value, '');
  assert.equal(list.hidden, true);
  type('Nig');
  api.clear();
  assert.equal(list.children.length, 0);
});

test('countryInput: mousedown picks a row (keeping focus), mouseenter selects it', () => {
  const { type, list, rows, picks } = setup();
  type('Nig');
  list.children[1].dispatch('mouseenter');
  assert.deepEqual(rows(), ['Nigeria', 'Niger*']);
  const ev = list.children[0].dispatch('mousedown');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(picks, ['ng']);
});

test('countryInput: the pool is read on every keystroke (language switch swaps it)', () => {
  const { type, rows, state } = setup();
  state.pool = [country('se', 'Szwecja', 1)];
  type('Szw');
  assert.deepEqual(rows(), ['Szwecja*']);
});

test('flashWrongInput: pink + shake for 700 ms, then clears', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const input = makeEl('input', makeDoc());
  flashWrongInput(input);
  assert.equal(input.classList.contains('wrong'), true);
  assert.equal(input.classList.contains('shake'), true);
  t.mock.timers.tick(700);
  assert.equal(input.classList.contains('wrong'), false);
  assert.equal(input.classList.contains('shake'), false);
});
