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
  CONNECT_REGIONS,
  regionCodes,
  hasPuzzle,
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

// ---- Regions ----------------------------------------------------------------

test('CONNECT_REGIONS: World first, then the six continents a player can pick', () => {
  assert.deepEqual(
    [...CONNECT_REGIONS],
    ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America', 'Oceania'],
  );
  assert.ok(Object.isFrozen(CONNECT_REGIONS));
});

test('regionCodes: World is no restriction (null), a continent is the set of its codes', () => {
  const list = [
    { code: 'fr', continent: 'Europe' },
    { code: 'de', continent: 'Europe' },
    { code: 'cn', continent: 'Asia' },
  ];
  assert.equal(regionCodes(list, 'World'), null);
  assert.deepEqual([...(regionCodes(list, 'Europe') || [])].sort(), ['de', 'fr']);
  assert.deepEqual([...(regionCodes(list, 'Asia') || [])], ['cn']);
  assert.deepEqual([...(regionCodes(list, 'Oceania') || [])], []);
});

test('regionCodes: an unknown region is an error, not a silent empty pool', () => {
  assert.throws(() => regionCodes([], 'Atlantis'), /Atlantis/);
  assert.throws(() => regionCodes([], 'Antarctica'), /Antarctica/);
});

// One landmass, two regions. Lower-case letters are region "in", upper-case
// are outside it:
//   a - b - c - d        the in-region line
//   a - X - c            a shortcut from a to c through the outside
//   d - e                e hangs off d
//   f - Y - e            f is in the region but only reachable through Y
const MIXED = Object.freeze({
  a: ['b', 'X'],
  b: ['a', 'c'],
  c: ['b', 'X', 'd'],
  d: ['c', 'e'],
  e: ['d', 'Y'],
  f: ['Y'],
  X: ['a', 'c'],
  Y: ['e', 'f'],
});
const MIXED_CODES = Object.keys(MIXED);
const IN = new Set(['a', 'b', 'c', 'd', 'e', 'f']);

test('puzzlePairs within a region: both ends and every shortest route stay inside', () => {
  // a>c: two shortest routes (a-b-c and a-X-c); one leaves, so it is out.
  // a>d, a>e: every shortest route passes c via b or X; X leaves, so out.
  // b>d, b>e, c>e: only in-region shortest routes, so in.
  // f>anything: f is only reachable through Y, so out.
  assert.deepEqual(asText(puzzlePairs(MIXED, MIXED_CODES, [], IN)), ['b>d', 'b>e', 'c>e', 'd>b', 'e>b', 'e>c']);
});

test('puzzlePairs within a region: out when the shortest route leaves even if a longer one stays inside', () => {
  // a - b - c - d - e  inside, a - Z - e  outside: a>e is 2 via Z, 4 inside.
  const ring = { a: ['b', 'Z'], b: ['a', 'c'], c: ['b', 'd'], d: ['c', 'e'], e: ['d', 'Z'], Z: ['a', 'e'] };
  const pairs = asText(puzzlePairs(ring, Object.keys(ring), [], new Set(['a', 'b', 'c', 'd', 'e'])));
  assert.ok(!pairs.includes('a>e') && !pairs.includes('e>a'));
  assert.ok(pairs.includes('a>c') && pairs.includes('b>d'));
});

test('puzzlePairs within a region: still never neighbours, never excluded ends, only typeable places', () => {
  assert.deepEqual(asText(puzzlePairs(MIXED, MIXED_CODES, ['e'], IN)), ['b>d', 'd>b']);
  // c is in the region but not typeable, so nothing can run through it.
  assert.deepEqual(asText(puzzlePairs(MIXED, ['a', 'b', 'd', 'e', 'f', 'X', 'Y'], [], IN)), []);
});

test('puzzlePairs within null is the plain, unrestricted list', () => {
  assert.deepEqual(puzzlePairs(MIXED, MIXED_CODES, [], null), puzzlePairs(MIXED, MIXED_CODES, []));
});

test('randomPuzzle within a region: rand picks evenly across the regional pairs only', () => {
  const regional = puzzlePairs(MIXED, MIXED_CODES, undefined, IN);
  assert.equal(regional.length, 6);
  regional.forEach((pair, i) => {
    assert.deepEqual(randomPuzzle(MIXED, MIXED_CODES, () => (i + 0.5) / regional.length, IN), pair);
  });
  assert.deepEqual(randomPuzzle(MIXED, MIXED_CODES, () => 1, IN), regional[regional.length - 1]);
});

test('randomPuzzle within a region: null when the region has no playable pair', () => {
  assert.equal(randomPuzzle(MIXED, MIXED_CODES, () => 0.5, new Set(['a', 'X'])), null);
  assert.equal(randomPuzzle(MIXED, MIXED_CODES, () => 0.5, new Set()), null);
});

// ---- Regions on the real graph ----------------------------------------------

/** @type {{ code: string, category?: string, continent: string }[]} */
const POOL = connectPool(countries);

/**
 * Every place that lies on at least one shortest route from `start` to `end`
 * over the whole graph. Written independently of connect.js: a place v is on
 * a shortest route exactly when dist(start, v) + dist(v, end) = dist(start, end).
 *
 * @param {string} start
 * @param {string} end
 */
function onAnyShortestRoute(start, end) {
  /** @param {string} from */
  const dist = (from) => {
    const d = new Map([[from, 0]]);
    const queue = [from];
    for (let i = 0; i < queue.length; i++) {
      for (const next of LAND_BORDERS[queue[i]] || []) {
        if (!d.has(next)) {
          d.set(next, /** @type {number} */ (d.get(queue[i])) + 1);
          queue.push(next);
        }
      }
    }
    return d;
  };
  const fromStart = dist(start);
  const fromEnd = dist(end);
  const total = fromStart.get(end);
  assert.ok(total !== undefined, `${start}>${end} is not joined by land`);
  return [...fromStart.keys()].filter((v) => fromEnd.has(v) && /** @type {number} */ (fromStart.get(v)) + /** @type {number} */ (fromEnd.get(v)) === total);
}

const continentOf = new Map(POOL.map((c) => [c.code, c.continent]));

for (const region of ['Europe', 'Asia', 'Africa', 'North America', 'South America']) {
  test(`real graph, ${region}: every generated pair and its shortest route stay in ${region}`, () => {
    const within = regionCodes(POOL, region);
    const pairs = puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, within);
    assert.ok(pairs.length > 0, `${region} should have puzzles`);
    /** @param {string} code */
    const inside = (code) => continentOf.get(code) === region;
    for (const { start, end } of pairs) {
      assert.ok(inside(start) && inside(end), `${start}>${end}: an end is outside ${region}`);
      const shown = findChain(LAND_BORDERS, start, end);
      assert.ok(shown, `${start}>${end}: not joined`);
      assert.deepEqual(shown.filter((c) => !inside(c)), [], `${start}>${end}: shortest route ${shown.join('-')} leaves ${region}`);
      const any = onAnyShortestRoute(start, end);
      assert.deepEqual(any.filter((c) => !inside(c)), [], `${start}>${end}: a tied shortest route leaves ${region}`);
      assert.ok(!LAND_BORDERS[start].includes(end), `${start}>${end}: neighbours`);
    }
    // And what randomPuzzle actually deals, across the whole rand range.
    for (let i = 0; i <= 200; i++) {
      const puzzle = randomPuzzle(LAND_BORDERS, POOL_CODES, () => i / 200, within);
      assert.ok(puzzle, `${region}: no puzzle for rand ${i / 200}`);
      const route = findChain(LAND_BORDERS, puzzle.start, puzzle.end);
      assert.ok(route && route.every(inside), `${region}: dealt ${puzzle.start}>${puzzle.end} via ${route && route.join('-')}`);
    }
  });
}

test('real graph, regions: known puzzles are in, routes through another continent are out', () => {
  /** @param {string} region */
  const pairsOf = (region) => asText(puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, regionCodes(POOL, region)));
  const europe = pairsOf('Europe');
  const asia = pairsOf('Asia');
  assert.ok(europe.includes('pt>pl') && europe.includes('pl>pt'));
  assert.ok(!europe.includes('al>ee'), 'Albania to Estonia is shortest through Türkiye, Azerbaijan and Russia');
  assert.ok(!europe.includes('bg>ru'), 'Bulgaria to Russia ties with a route through Türkiye and Azerbaijan');
  assert.ok(asia.includes('my>cn'));
  assert.ok(!asia.includes('ge>kz'), 'Georgia to Kazakhstan is shortest through Russia');
  assert.ok(pairsOf('Africa').includes('za>eg'));
  assert.ok(pairsOf('North America').includes('ca>pa'));
  assert.ok(pairsOf('South America').includes('ar>ve'));
});

test('real graph, Oceania: no puzzle exists, so none is dealt', () => {
  // The only Oceanian place with a land border is Papua New Guinea, whose one
  // neighbour is Indonesia (Asia), and it is an island end anyway.
  const within = regionCodes(POOL, 'Oceania');
  assert.deepEqual(puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, within), []);
  assert.equal(randomPuzzle(LAND_BORDERS, POOL_CODES, () => 0.5, within), null);
});

test('real graph, World: exactly the current behaviour (any pair joined by land)', () => {
  const within = regionCodes(POOL, 'World');
  assert.deepEqual(puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, within), puzzlePairs(LAND_BORDERS, POOL_CODES));
  for (let i = 0; i <= 200; i++) {
    const rand = () => i / 200;
    assert.deepEqual(randomPuzzle(LAND_BORDERS, POOL_CODES, rand, within), randomPuzzle(LAND_BORDERS, POOL_CODES, rand));
  }
  // Cross-continent puzzles are still dealt in World.
  const pairs = asText(puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, within));
  assert.ok(pairs.includes('pt>cn') && pairs.includes('al>ee'));
});

// ---- hasPuzzle ----------------------------------------------------------------

test('hasPuzzle: true exactly when puzzlePairs would list something', () => {
  assert.equal(hasPuzzle(WORLD, WORLD_CODES), true);
  assert.equal(hasPuzzle(WORLD, ['p', 'q', 'z']), false, 'only neighbours and an island');
  assert.equal(hasPuzzle({}, []), false);
  assert.equal(hasPuzzle(MIXED, MIXED_CODES, IN), true);
  assert.equal(hasPuzzle(MIXED, MIXED_CODES, new Set(['a', 'X'])), false);
  assert.equal(hasPuzzle(MIXED, MIXED_CODES, null), true);
});

test('real graph, hasPuzzle: every region but Oceania has a puzzle', () => {
  const playable = CONNECT_REGIONS.filter((r) => hasPuzzle(LAND_BORDERS, POOL_CODES, regionCodes(POOL, r)));
  assert.deepEqual(playable, ['World', 'Europe', 'Asia', 'Africa', 'North America', 'South America']);
  for (const r of CONNECT_REGIONS) {
    const within = regionCodes(POOL, r);
    assert.equal(hasPuzzle(LAND_BORDERS, POOL_CODES, within), puzzlePairs(LAND_BORDERS, POOL_CODES, undefined, within).length > 0, r);
  }
});
