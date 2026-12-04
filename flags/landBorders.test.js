import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LAND_BORDERS } from './landBorders.js';

const countries = JSON.parse(readFileSync(new URL('./countries.json', import.meta.url), 'utf8'));
const borderCounts = JSON.parse(readFileSync(new URL('./metrics/borders.json', import.meta.url), 'utf8')).values;
const worldMap = readFileSync(new URL('../flagQuiz/worldMap.svg', import.meta.url), 'utf8');

/**
 * Places whose list is deliberately longer than the borders.json count. The
 * standard trivia figure for China (14) leaves out its own SARs, but for the
 * Connect graph Hong Kong and Macau genuinely touch China and need the edge.
 * Keep this list short and explained; anything else is a data bug.
 */
const COUNT_EXCEPTIONS = {
  cn: { extra: ['hk', 'mo'], why: "China's standard count of 14 excludes its own SARs" },
};

const codes = new Set(countries.map((/** @type {{ code: string }} */ c) => c.code));

test('landBorders: every code (key and neighbour) is a real place in countries.json', () => {
  const offenders = [];
  for (const [code, list] of Object.entries(LAND_BORDERS)) {
    if (!codes.has(code)) offenders.push(`key ${code}`);
    for (const n of list) if (!codes.has(n)) offenders.push(`${code} -> ${n}`);
  }
  assert.deepEqual(offenders, []);
});

test('landBorders: adjacency is symmetric (if A touches B then B touches A)', () => {
  const offenders = [];
  for (const [code, list] of Object.entries(LAND_BORDERS)) {
    for (const n of list) {
      if (!(LAND_BORDERS[n] || []).includes(code)) offenders.push(`${code} lists ${n}, but ${n} does not list ${code}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('landBorders: no self-loops and no duplicate neighbours', () => {
  const offenders = [];
  for (const [code, list] of Object.entries(LAND_BORDERS)) {
    if (list.includes(code)) offenders.push(`${code} lists itself`);
    if (new Set(list).size !== list.length) offenders.push(`${code} has a duplicate neighbour`);
  }
  assert.deepEqual(offenders, []);
});

test('landBorders: each list length matches the neighbour count in metrics/borders.json', () => {
  const offenders = [];
  for (const [code, list] of Object.entries(LAND_BORDERS)) {
    const exception = COUNT_EXCEPTIONS[/** @type {keyof typeof COUNT_EXCEPTIONS} */ (code)];
    const expected = (borderCounts[code] ?? 0) + (exception ? exception.extra.length : 0);
    if (list.length !== expected) {
      offenders.push(`${code}: lists ${list.length} neighbours, borders.json says ${borderCounts[code]}`);
    }
    if (exception) {
      for (const e of exception.extra) if (!list.includes(e)) offenders.push(`${code}: exception names ${e} but the list lacks it`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('landBorders: every place borders.json counts as bordered has a list (subdivisions excepted)', () => {
  // Sub-national entries (es-ct, gb-nir, ...) are left out by design: the
  // game's units are the sovereign / territorial places, not their regions.
  const missing = Object.entries(borderCounts)
    .filter(([code, n]) => n > 0 && !code.includes('-') && !(code in LAND_BORDERS))
    .map(([code]) => code);
  assert.deepEqual(missing, []);
});

test('landBorders: no sub-national code appears anywhere in the graph', () => {
  const offenders = [];
  for (const [code, list] of Object.entries(LAND_BORDERS)) {
    if (code.includes('-')) offenders.push(code);
    for (const n of list) if (n.includes('-')) offenders.push(`${code} -> ${n}`);
  }
  assert.deepEqual(offenders, []);
});

test('landBorders: every place in the graph is drawn on the world map', () => {
  const missing = Object.keys(LAND_BORDERS).filter((code) => !worldMap.includes(`id="${code}"`));
  assert.deepEqual(missing, []);
});
