/**
 * Offline mode — running the site with no access to Azure.
 *
 * `npm run local-start` (scripts/local-start.mjs) serves the site from a
 * small local server that injects `OFFLINE_META_TAG` into the <head> of
 * every HTML page it serves. Modules that would otherwise reach an Azure
 * resource from the browser check `isOfflineMode()` and stay local:
 *
 *   - daily/catalogSource.js — reads the mock catalog from
 *     `/offline/catalog/` instead of the `styetanotherquiz` blob.
 *   - analytics/index.js — never loads Application Insights.
 *
 * (Same-origin `/api/*` calls need no switch: under local-start they are
 * answered by the local server's mock API, not by Azure Functions.)
 *
 * Production can't enter this mode: no committed HTML carries the marker
 * (pinned by offlineMode.test.js), and SWA serves the files untouched.
 */

export const OFFLINE_META_NAME = 'yaq-mode';
const OFFLINE_META_CONTENT = 'offline';

/** The exact tag the offline server injects right after `<head>`. */
export const OFFLINE_META_TAG = `<meta name="${OFFLINE_META_NAME}" content="${OFFLINE_META_CONTENT}" />`;

/**
 * @param {{ querySelector(selector: string): { getAttribute(name: string): string | null } | null } | undefined} [doc]
 *        defaults to the page's `document`; absent outside a browser.
 * @returns {boolean}
 */
export function isOfflineMode(doc = /** @type {any} */ (globalThis).document) {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  const meta = doc.querySelector(`meta[name="${OFFLINE_META_NAME}"]`);
  return meta?.getAttribute('content') === OFFLINE_META_CONTENT;
}
