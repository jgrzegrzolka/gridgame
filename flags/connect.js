/**
 * Connect mode: pure game logic (no DOM).
 *
 * The player is shown two places, a start and an end, and types other places
 * one at a time. Every typed place lands on the map. The round is won as soon
 * as the start and the end are joined by an unbroken chain of land borders
 * running only through places the player has typed. Typing a place that does
 * not help (an island, something on the other side of the world) is allowed;
 * it just shows up on the map and counts as a guess.
 *
 * Each round is a random pair (randomPuzzle) whose ends are joined by land:
 * never an island, never two landmasses with the sea between them, and never
 * two neighbours (that round would be won before the first guess).
 *
 * Adjacency comes from `flags/landBorders.js`. Everything here takes the graph
 * as a parameter so tests can use tiny hand-made graphs.
 */

/** @typedef {Readonly<Record<string, readonly string[]>>} BorderGraph */

/**
 * Places that are never picked as the start or the end of a random puzzle even
 * though the graph joins them to the Asian mainland. The graph has one node
 * per country, and Malaysia is both on the Malay Peninsula (bordering
 * Thailand) and on Borneo (bordering Indonesia and Brunei). So the graph
 * "walks" from Borneo to Thailand through Malaysia, and on from Indonesia to
 * Timor-Leste and Papua New Guinea, but no land route runs from those islands
 * to the mainland. Puzzles must be joined by land, so these are left out as
 * ends. Players may still type them; they just never help.
 *
 * connect.test.js pins that every entry is cut off from the mainland once
 * Malaysia is taken out of the graph.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const ISLAND_ENDS = Object.freeze({
  bn: 'Brunei: all of it is on Borneo',
  id: 'Indonesia: its land borders are on Borneo, Timor and New Guinea',
  pg: 'Papua New Guinea: on New Guinea',
  tl: 'Timor-Leste: on Timor',
});

/**
 * Shortest chain of land borders from `start` to `end`, as a list of codes
 * including both ends, or null when there is none.
 *
 * `allowed` restricts which places the chain may pass through (the endpoints
 * are always allowed). Pass null to search the whole graph, which is how the
 * page works out the best possible answer. Breadth-first, so the chain it
 * returns has the fewest places in between; ties resolve by the graph's list
 * order, which is stable.
 *
 * @param {BorderGraph} graph
 * @param {string} start
 * @param {string} end
 * @param {ReadonlySet<string> | null} [allowed]
 * @returns {string[] | null}
 */
export function findChain(graph, start, end, allowed = null) {
  if (start === end) return [start];
  /** @type {Map<string, string | null>} */
  const cameFrom = new Map([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const here = queue[i];
    for (const next of graph[here] || []) {
      if (cameFrom.has(next)) continue;
      if (next !== end && allowed && !allowed.has(next)) continue;
      cameFrom.set(next, here);
      if (next === end) return walkBack(cameFrom, end);
      queue.push(next);
    }
  }
  return null;
}

/**
 * @param {Map<string, string | null>} cameFrom
 * @param {string} end
 * @returns {string[]}
 */
function walkBack(cameFrom, end) {
  /** @type {string[]} */
  const chain = [];
  /** @type {string | null | undefined} */
  let at = end;
  while (at != null) {
    chain.push(at);
    at = cameFrom.get(at);
  }
  return chain.reverse();
}

/**
 * @typedef {{ start: string, end: string, guesses: string[] }} ConnectState
 */

/**
 * Fresh round state.
 *
 * @param {{ start: string, end: string }} puzzle
 * @returns {ConnectState}
 */
export function createConnectState(puzzle) {
  return { start: puzzle.start, end: puzzle.end, guesses: [] };
}

/**
 * What typing `code` would do, without changing anything:
 *   - 'endpoint'  it's the start or the end, which are already on the map
 *   - 'duplicate' it was already guessed
 *   - 'accepted'  a new guess
 *
 * @param {ConnectState} state
 * @param {string} code
 * @returns {'endpoint' | 'duplicate' | 'accepted'}
 */
export function classifyConnectGuess(state, code) {
  if (code === state.start || code === state.end) return 'endpoint';
  if (state.guesses.includes(code)) return 'duplicate';
  return 'accepted';
}

/**
 * Record a guess and report whether the start and the end are now connected.
 * Mutates `state.guesses` (appends) only when the guess is accepted; the
 * other outcomes leave the state untouched.
 *
 * `chain` is the connecting chain through the player's own guesses (endpoints
 * included) once there is one, else null. It is the shortest such chain, so
 * guesses that did not end up being needed are left out of it.
 *
 * @param {BorderGraph} graph
 * @param {ConnectState} state
 * @param {string} code
 * @returns {{ kind: 'endpoint' | 'duplicate' | 'accepted', chain: string[] | null }}
 */
export function applyConnectGuess(graph, state, code) {
  const kind = classifyConnectGuess(state, code);
  if (kind === 'accepted') state.guesses.push(code);
  return { kind, chain: connectingChain(graph, state) };
}

/**
 * The chain joining the start to the end through the player's guesses, or
 * null while they are not joined yet.
 *
 * @param {BorderGraph} graph
 * @param {ConnectState} state
 * @returns {string[] | null}
 */
export function connectingChain(graph, state) {
  return findChain(graph, state.start, state.end, new Set(state.guesses));
}

/**
 * The places a player may type: every real place (not an organisation flag
 * like the EU or the UN) that is not a sub-national region. Regions are left
 * out because the graph treats the United Kingdom and Spain as the units, so
 * typing "Scotland" could never help and would only confuse.
 *
 * @template {{ code: string, category?: string }} C
 * @param {C[]} countries
 * @returns {C[]}
 */
export function connectPool(countries) {
  return countries.filter((c) => c.category !== 'other' && !c.code.includes('-'));
}

/**
 * @typedef {{ start: string, end: string }} ConnectPuzzle
 */

/**
 * Every puzzle a round may be, as ordered start / end pairs (both directions
 * are listed, since Portugal to Poland and Poland to Portugal read
 * differently). A pair qualifies when:
 *   - both ends are in `codes` (the places a player can type) and neither is
 *     in `excluded`;
 *   - a land route joins them running only through places in `codes`, so the
 *     player can always type their way across (excluded places may be on the
 *     route, they just can't be an end);
 *   - they are not neighbours, which would be won before the first guess.
 *
 * Order follows `codes`, so the list is stable for a given input.
 *
 * @param {BorderGraph} graph
 * @param {Iterable<string>} codes the places a player can type
 * @param {Iterable<string>} [excluded] places never used as an end (island ends by default)
 * @returns {ConnectPuzzle[]}
 */
export function puzzlePairs(graph, codes, excluded = Object.keys(ISLAND_ENDS)) {
  const typeable = new Set(codes);
  const banned = new Set(excluded);

  // Label each typeable place with the landmass it sits on: everything
  // reachable from it over land through typeable places gets the same label.
  /** @type {Map<string, string>} */
  const landmass = new Map();
  for (const code of typeable) {
    if (landmass.has(code)) continue;
    landmass.set(code, code);
    const queue = [code];
    for (let i = 0; i < queue.length; i++) {
      for (const next of graph[queue[i]] || []) {
        if (!typeable.has(next) || landmass.has(next)) continue;
        landmass.set(next, code);
        queue.push(next);
      }
    }
  }

  const ends = [...typeable].filter((code) => !banned.has(code));
  /** @type {ConnectPuzzle[]} */
  const pairs = [];
  for (const start of ends) {
    const neighbours = graph[start] || [];
    for (const end of ends) {
      if (end === start || landmass.get(end) !== landmass.get(start) || neighbours.includes(end)) continue;
      pairs.push({ start, end });
    }
  }
  return pairs;
}

/**
 * A random puzzle, every qualifying pair (see puzzlePairs) equally likely, or
 * null when there are none.
 *
 * `rand` is injectable so the choice is testable; it must behave like
 * `Math.random` (in `[0, 1)`). The index is clamped anyway, so a stub
 * returning exactly 1 still lands on the last pair.
 *
 * @param {BorderGraph} graph
 * @param {Iterable<string>} codes the places a player can type
 * @param {() => number} [rand]
 * @returns {ConnectPuzzle | null}
 */
export function randomPuzzle(graph, codes, rand = Math.random) {
  const pairs = puzzlePairs(graph, codes);
  if (pairs.length === 0) return null;
  const i = Math.min(pairs.length - 1, Math.max(0, Math.floor(rand() * pairs.length)));
  return pairs[i];
}

/**
 * The two routes the result screen shows, each a full chain from the start
 * to the end (both included, so a route's length is the number of flags it
 * shows):
 *   - `yours`: the route the player's own guesses made, or null when the
 *     round ended without one (they gave up). Guesses that did not help are
 *     left out, and when the guesses allow more than one way across, the
 *     shortest of those is shown.
 *   - `shortest`: the best possible route over the whole graph, or null if
 *     the ends are not joined at all (random puzzles always are).
 *
 * @param {BorderGraph} graph
 * @param {ConnectState} state
 * @returns {{ yours: string[] | null, shortest: string[] | null }}
 */
export function resultRoutes(graph, state) {
  return {
    yours: connectingChain(graph, state),
    shortest: findChain(graph, state.start, state.end),
  };
}
