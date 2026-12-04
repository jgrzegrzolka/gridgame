/**
 * Connect's result screen: one route section is a heading with the route's
 * length ("Your route: 4") over a row of flags running from the start to the
 * end. The page renders two, your route and the shortest route (the routes
 * come from flags/connect.js `resultRoutes`).
 *
 * Takes the heading and list elements, the already-translated label (with a
 * `{n}` for the count) and a tile factory, so it can be tested with plain
 * stand-ins instead of a DOM.
 */

/**
 * Fill one route section, or hide its heading and empty it when there is no
 * route (the player gave up, so there is no route of theirs). Safe to call
 * again, e.g. on a language switch: the heading and tiles are replaced.
 *
 * @template T
 * @param {{
 *   title: Pick<HTMLElement, 'hidden' | 'textContent'>,
 *   list: { replaceChildren: (...nodes: T[]) => void },
 *   route: string[] | null,
 *   label: string,
 *   tileFor: (code: string) => T,
 * }} args
 */
export function renderRoute({ title, list, route, label, tileFor }) {
  title.hidden = !route;
  title.textContent = route ? label.replace('{n}', String(route.length)) : '';
  list.replaceChildren(...(route ? route.map(tileFor) : []));
}
