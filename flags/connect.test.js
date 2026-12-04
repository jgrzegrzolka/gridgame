import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  findChain,
  createConnectState,
  classifyConnectGuess,
  applyConnectGuess,
  connectingChain,
  connectPool,
  ISLAND_ENDS,
  puzzlePairs,
  randomPuzzle,
  resultRoutes,
} from './connect.js';
import { LAND_BORDERS } from './landBorders.js';

// A small line-with-a-branch graph:  a - b - c - d
//                                         \
//                                          x - y
// plus an island `z` with no neighbours.
const G = Object.freeze({
  a: ['b'],
  b: ['a', 'c', 'x'],
  c: ['b', 'd'],
  d: ['c'],
  x: ['b', 'y'],
  y: ['x'],
});

test('findChain: shortest chain over the whole graph when nothing restricts it', () => {
  assert.deepEqual(findChain(G, 'a', 'd'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(findChain(G, 'd', 'y'), ['d', 'c', 'b', 'x', 'y']);
});

test('findChain: direct neighbours connect with nothing in between', () => {
  assert.deepEqual(findChain(G, 'a', 'b', new Set()), ['a', 'b']);
});

test('findChain: start equal to end is a one-place chain', () => {
  assert.deepEqual(findChain(G, 'a', 'a'), ['a']);
});

test('findChain: only passes through allowed places (endpoints always allowed)', () => {
  assert.equal(findChain(G, 'a', 'd', new Set(['b'])), null, 'c is missing');
  assert.deepEqual(findChain(G, 'a', 'd', new Set(['b', 'c'])), ['a', 'b', 'c', 'd']);
});

test('findChain: extra allowed places off the route are left out of the chain', () => {
  assert.deepEqual(findChain(G, 'a', 'd', new Set(['x', 'y', 'b', 'c'])), ['a', 'b', 'c', 'd']);
});

test('findChain: null when no land route exists (island, unknown code)', () => {
  assert.equal(findChain(G, 'a', 'z'), null);
  assert.equal(findChain(G, 'z', 'a'), null);
  assert.equal(findChain(G, 'nope', 'a'), null);
});

test('classifyConnectGuess: endpoints, duplicates, and new guesses', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  assert.equal(classifyConnectGuess(s, 'a'), 'endpoint');
  assert.equal(classifyConnectGuess(s, 'd'), 'endpoint');
  assert.equal(classifyConnectGuess(s, 'b'), 'accepted');
  s.guesses.push('b');
  assert.equal(classifyConnectGuess(s, 'b'), 'duplicate');
});

test('applyConnectGuess: only an accepted guess is recorded', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  assert.equal(applyConnectGuess(G, s, 'a').kind, 'endpoint');
  assert.equal(applyConnectGuess(G, s, 'b').kind, 'accepted');
  assert.equal(applyConnectGuess(G, s, 'b').kind, 'duplicate');
  assert.deepEqual(s.guesses, ['b']);
});

test('applyConnectGuess: reports the chain the moment the ends are joined, in any typing order', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  assert.equal(applyConnectGuess(G, s, 'c').chain, null);
  assert.equal(applyConnectGuess(G, s, 'y').chain, null, 'a detour does not connect anything');
  assert.deepEqual(applyConnectGuess(G, s, 'b').chain, ['a', 'b', 'c', 'd']);
});

test('connectingChain: null before any guesses when the ends are not neighbours', () => {
  assert.equal(connectingChain(G, createConnectState({ start: 'a', end: 'd' })), null);
});

test('connectingChain: neighbouring ends are connected from the start', () => {
  assert.deepEqual(connectingChain(G, createConnectState({ start: 'a', end: 'b' })), ['a', 'b']);
});

test('connectPool: drops organisation flags and sub-national regions', () => {
  const pool = connectPool([
    { code: 'fr', category: 'country' },
    { code: 'gi', category: 'country' },
    { code: 'eu', category: 'other' },
    { code: 'gb-sct', category: 'country' },
  ]);
  assert.deepEqual(pool.map((c) => c.code), ['fr', 'gi']);
});

test('real graph: Portugal to Poland runs through Spain, France and Germany', () => {
  assert.deepEqual(findChain(LAND_BORDERS, 'pt', 'pl'), ['pt', 'es', 'fr', 'de', 'pl']);
});

test('real graph: well-known routes resolve', () => {
  // Europe to Asia over land, and Europe to Africa through Spain / Morocco.
  assert.ok(findChain(LAND_BORDERS, 'pt', 'cn'));
  assert.deepEqual(findChain(LAND_BORDERS, 'pt', 'ma'), ['pt', 'es', 'ma']);
  // The Americas are not connected to Eurasia by land.
  assert.equal(findChain(LAND_BORDERS, 'us', 'ru'), null);
  // Islands have no land route anywhere.
  assert.equal(findChain(LAND_BORDERS, 'is', 'no'), null);
});

// ---- Random puzzles ---------------------------------------------------------

const countries = JSON.parse(readFileSync(new URL('./countries.json', import.meta.url), 'utf8'));
const POOL_CODES = connectPool(countries).map((/** @type {{ code: string }} */ c) => c.code);

/** @param {{ start: string, end: string }[]} pairs */
const asText = (pairs) => pairs.map((p) => `${p.start}>${p.end}`).sort();

// Two "continents" and two islands:
//   a - b - c      (continent one: a line)
//   m - n - o      (continent two, no land link to the first)
//   p - q          (two places sharing one island)
//   z              (an island on its own)
const WORLD = Object.freeze({
  a: ['b'],
  b: ['a', 'c'],
  c: ['b'],
  m: ['n'],
  n: ['m', 'o'],
  o: ['n'],
  p: ['q'],
  q: ['p'],
});
const WORLD_CODES = ['a', 'b', 'c', 'm', 'n', 'o', 'p', 'q', 'z'];

test('puzzlePairs: only ends joined by land, never neighbours, never across the sea, in both directions', () => {
  assert.deepEqual(asText(puzzlePairs(WORLD, WORLD_CODES, [])), ['a>c', 'c>a', 'm>o', 'o>m']);
});

test('puzzlePairs: the route may only run through places the player can type', () => {
  // b is not typeable, so a and c can never be joined.
  assert.deepEqual(asText(puzzlePairs(WORLD, ['a', 'c', 'm', 'n', 'o'], [])), ['m>o', 'o>m']);
});

test('puzzlePairs: an excluded place is never an end, but can still be on the route', () => {
  assert.deepEqual(asText(puzzlePairs(WORLD, WORLD_CODES, ['o'])), ['a>c', 'c>a']);
  const line = { a: ['b'], b: ['a', 'c'], c: ['b', 'd'], d: ['c'] };
  assert.deepEqual(asText(puzzlePairs(line, ['a', 'b', 'c', 'd'], ['b'])), ['a>c', 'a>d', 'c>a', 'd>a']);
});

test('puzzlePairs: excludes the island ends by default', () => {
  const borneo = { th: ['la', 'my'], my: ['th', 'id', 'bn'], id: ['my'], bn: ['my'], la: ['th'] };
  assert.deepEqual(asText(puzzlePairs(borneo, Object.keys(borneo))), ['la>my', 'my>la']);
});

test('puzzlePairs: nothing to pick from an empty world', () => {
  assert.deepEqual(puzzlePairs({}, []), []);
  assert.deepEqual(puzzlePairs(WORLD, ['z']), []);
});

test('randomPuzzle: rand picks evenly across every pair, in puzzlePairs order', () => {
  const pairs = puzzlePairs(WORLD, WORLD_CODES);
  assert.equal(pairs.length, 4, 'a>c, c>a, m>o, o>m');
  pairs.forEach((pair, i) => {
    const rand = () => (i + 0.5) / pairs.length;
    assert.deepEqual(randomPuzzle(WORLD, WORLD_CODES, rand), pair);
  });
});

test('randomPuzzle: rand at the edges stays in range (0 is the first pair, 1 clamps to the last)', () => {
  const pairs = puzzlePairs(WORLD, WORLD_CODES);
  assert.deepEqual(randomPuzzle(WORLD, WORLD_CODES, () => 0), pairs[0]);
  assert.deepEqual(randomPuzzle(WORLD, WORLD_CODES, () => 0.999999), pairs[pairs.length - 1]);
  assert.deepEqual(randomPuzzle(WORLD, WORLD_CODES, () => 1), pairs[pairs.length - 1]);
});

test('randomPuzzle: null when no pair exists', () => {
  assert.equal(randomPuzzle(WORLD, ['p', 'q', 'z'], () => 0.5), null);
});

test('randomPuzzle: defaults to Math.random and returns a fresh object each time', () => {
  const pairs = asText(puzzlePairs(WORLD, WORLD_CODES));
  const first = randomPuzzle(WORLD, WORLD_CODES);
  const second = randomPuzzle(WORLD, WORLD_CODES);
  assert.ok(first && second);
  assert.ok(pairs.includes(`${first.start}>${first.end}`));
  assert.notEqual(first, second);
});

test('ISLAND_ENDS: each one really is a place in the graph, and reaches the Asian mainland only through Malaysia', () => {
  // Malaysia's land border with Indonesia (and Brunei's with Malaysia) is on
  // Borneo, and Indonesia's borders with Timor-Leste and Papua New Guinea are
  // on Timor and New Guinea. The graph joins all of them to Thailand through
  // the one "my" node, but no land route runs from those islands to the
  // Malay Peninsula. Pin that reasoning: take Malaysia out and they are cut off.
  const withoutMalaysia = new Set(Object.keys(LAND_BORDERS).filter((code) => code !== 'my'));
  for (const code of Object.keys(ISLAND_ENDS)) {
    assert.ok(code in LAND_BORDERS, `${code} is not in the graph, so listing it does nothing`);
    assert.ok(findChain(LAND_BORDERS, code, 'th'), `${code} should be joined to Thailand in the raw graph`);
    assert.equal(findChain(LAND_BORDERS, code, 'th', withoutMalaysia), null, `${code} reaches the mainland without Malaysia`);
  }
  assert.deepEqual(Object.keys(ISLAND_ENDS).sort(), ['bn', 'id', 'pg', 'tl']);
});

test('real graph: every random pair is joined by land, through typeable places, and is not already won', () => {
  const pool = new Set(POOL_CODES);
  const pairs = puzzlePairs(LAND_BORDERS, POOL_CODES);
  assert.ok(pairs.length > 1000, `expected plenty of puzzles, got ${pairs.length}`);
  const offenders = [];
  for (const { start, end } of pairs) {
    if (start === end) offenders.push(`${start}>${end}: same place`);
    if (!pool.has(start) || !pool.has(end)) offenders.push(`${start}>${end}: not typeable`);
    if (start in ISLAND_ENDS || end in ISLAND_ENDS) offenders.push(`${start}>${end}: island end`);
    if (LAND_BORDERS[start].includes(end)) offenders.push(`${start}>${end}: neighbours, won before the first guess`);
    if (!findChain(LAND_BORDERS, start, end, pool)) offenders.push(`${start}>${end}: no land route`);
  }
  assert.deepEqual(offenders, []);
});

test('real graph: islands and the sea between continents never appear in a random pair', () => {
  const pairs = asText(puzzlePairs(LAND_BORDERS, POOL_CODES));
  const ends = new Set(pairs.flatMap((p) => p.split('>')));
  // Islands with no land border at all, and the two-country islands (UK and
  // Ireland, Haiti and the Dominican Republic, Saint Martin's two halves).
  for (const island of ['is', 'jp', 'au', 'nz', 'cu', 'lk', 'gb', 'ie', 'ht', 'do', 'mf', 'sx', 'id', 'bn', 'tl', 'pg']) {
    assert.ok(!ends.has(island), `${island} should never be an end`);
  }
  // No pair spans the Americas and Afro-Eurasia.
  assert.ok(!pairs.includes('us>ru') && !pairs.includes('ru>us'));
  assert.ok(!pairs.includes('br>pt') && !pairs.includes('pt>br'));
  // Well-known puzzles are in, both ways round, on both landmasses.
  for (const pair of ['pt>pl', 'pl>pt', 'pt>cn', 'za>eg', 'ca>ar', 'ar>ca', 'my>cn']) {
    assert.ok(pairs.includes(pair), `${pair} should be a possible puzzle`);
  }
});

test('real graph: randomPuzzle hands the page a playable pair for any rand value', () => {
  const pool = new Set(POOL_CODES);
  for (let i = 0; i <= 200; i++) {
    const puzzle = randomPuzzle(LAND_BORDERS, POOL_CODES, () => i / 200);
    assert.ok(puzzle, `no puzzle for rand ${i / 200}`);
    assert.ok(findChain(LAND_BORDERS, puzzle.start, puzzle.end, pool));
    assert.ok(!LAND_BORDERS[puzzle.start].includes(puzzle.end));
  }
});

// ---- Result screen ----------------------------------------------------------

// Two ways across: a short one through b, a long one through c and e.
//   a - b - d
//    \       /
//     c --- e
const TWO_WAYS = Object.freeze({
  a: ['b', 'c'],
  b: ['a', 'd'],
  c: ['a', 'e'],
  d: ['b', 'e'],
  e: ['c', 'd'],
  x: [],
});

test('resultRoutes: after a win, both routes run from the start to the end, ends included', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  applyConnectGuess(TWO_WAYS, s, 'b');
  assert.deepEqual(resultRoutes(TWO_WAYS, s), { yours: ['a', 'b', 'd'], shortest: ['a', 'b', 'd'] });
});

test('resultRoutes: your route is the one you typed, even when a shorter one exists', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  applyConnectGuess(TWO_WAYS, s, 'c');
  applyConnectGuess(TWO_WAYS, s, 'e');
  assert.deepEqual(resultRoutes(TWO_WAYS, s), { yours: ['a', 'c', 'e', 'd'], shortest: ['a', 'b', 'd'] });
});

test('resultRoutes: guesses that did not help are not part of your route', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  for (const code of ['x', 'c', 'b']) applyConnectGuess(TWO_WAYS, s, code);
  assert.deepEqual(resultRoutes(TWO_WAYS, s).yours, ['a', 'b', 'd']);
});

test('resultRoutes: after giving up there is no route of yours, only the shortest one', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  applyConnectGuess(TWO_WAYS, s, 'c');
  assert.deepEqual(resultRoutes(TWO_WAYS, s), { yours: null, shortest: ['a', 'b', 'd'] });
});

test('resultRoutes: leaves the round state alone', () => {
  const s = createConnectState({ start: 'a', end: 'd' });
  applyConnectGuess(TWO_WAYS, s, 'b');
  resultRoutes(TWO_WAYS, s);
  assert.deepEqual(s, { start: 'a', end: 'd', guesses: ['b'] });
});

test('real graph: Portugal to Poland, typed the long way round, against the shortest route', () => {
  const s = createConnectState({ start: 'pt', end: 'pl' });
  for (const code of ['es', 'fr', 'ch', 'at', 'cz']) applyConnectGuess(LAND_BORDERS, s, code);
  assert.deepEqual(resultRoutes(LAND_BORDERS, s), {
    yours: ['pt', 'es', 'fr', 'ch', 'at', 'cz', 'pl'],
    shortest: ['pt', 'es', 'fr', 'de', 'pl'],
  });
});
