/**
 * Local HTTP server for offline mode (`npm run local-start`).
 *
 * Stands in for everything `npm run dev` borrows from Azure — the SWA
 * emulator, the Functions runtime + Cosmos, the catalog blob — using only
 * Node built-ins (no `npm install` needed):
 *
 *   - Static files from the repo root, like SWA serves them. Every HTML
 *     page gets the offline marker injected into <head> (see
 *     offlineMode.js) — that is how the browser code *detects* offline
 *     mode and keeps its hands off Azure — and its catalog preload hints
 *     are pointed at the local mock catalog instead of the blob.
 *   - `/offline/catalog/*.json` — the committed mock catalog, where
 *     daily/catalogSource.js looks for it in offline mode.
 *   - `/api/*` — the mock API in scripts/offlineApi.mjs.
 *
 * Nothing here reaches out to the network. Dot-folders (`.git`,
 * `.catalog`, …) and the `api/` sources are never served.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

import { OFFLINE_META_TAG } from '../offlineMode.js';
import { BLOB_BASE, OFFLINE_CATALOG_BASE } from '../daily/catalogSource.js';
import { createOfflineApi, loadOfflineApiFixtures } from './offlineApi.mjs';

const MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
});

const MAX_BODY_BYTES = 1_000_000;

/**
 * Serve-time HTML rewrite: mark the page offline and keep its preload
 * hints off the blob. Source files stay untouched.
 *
 * @param {string} html
 * @returns {string}
 */
export function toOfflineHtml(html) {
  return html
    .replace(/<head(\s[^>]*)?>/i, (tag) => `${tag}\n    ${OFFLINE_META_TAG}`)
    .replaceAll(`${BLOB_BASE}/`, `${OFFLINE_CATALOG_BASE}/`);
}

/**
 * Map a request path (query ignored) to a file under `root`.
 * `{ kind: 'forbidden' }` for anything that escapes the root, touches a
 * dot-segment (`..`, `.git`, `.catalog`, …), is malformed, or sits under
 * `api/` — that prefix belongs to the mock API, and the Functions
 * sources (and any local.settings.json with secrets) must never leak.
 * Paths ending in `/` resolve to the folder's `index.html`.
 *
 * @param {string} root
 * @param {string} urlPath
 * @returns {{ kind: 'file', path: string } | { kind: 'forbidden' }}
 */
export function resolveStaticPath(root, urlPath) {
  const FORBIDDEN = /** @type {const} */ ({ kind: 'forbidden' });
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return FORBIDDEN;
  }
  if (decoded.includes('\0')) return FORBIDDEN;
  const segments = decoded.split(/[\\/]/).filter(Boolean);
  if (segments.some((s) => s.startsWith('.'))) return FORBIDDEN;
  if (segments[0] === 'api') return FORBIDDEN;
  const wantsIndex = segments.length === 0 || /[\\/]$/.test(decoded);
  const base = resolve(root);
  const path = join(base, ...segments, ...(wantsIndex ? ['index.html'] : []));
  if (!path.startsWith(base + sep)) return FORBIDDEN;
  return { kind: 'file', path };
}

/**
 * @param {{
 *   root: string,
 *   offlineDir?: string,
 *   api?: { handle(req: import('./offlineApi.mjs').ApiRequest): import('./offlineApi.mjs').ApiResponse },
 *   log?: (line: string) => void,
 * }} opts
 * @returns {import('node:http').Server}  not yet listening
 */
export function createOfflineServer({
  root,
  offlineDir = join(root, 'offline'),
  api = createOfflineApi(loadOfflineApiFixtures(offlineDir)),
  log = () => {},
}) {
  return createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const method = req.method ?? 'GET';
    handle(rawUrl, method, req, res).catch((err) => {
      log(`500 ${method} ${rawUrl}: ${err?.stack ?? err}`);
      if (!res.headersSent) send(res, 500, { 'content-type': MIME['.txt'] }, 'Internal error');
      else res.destroy();
    });
  });

  /**
   * @param {string} rawUrl
   * @param {string} method
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async function handle(rawUrl, method, req, res) {
    const [rawPath, query = ''] = splitOnce(rawUrl, '?');

    if (rawPath === '/api' || rawPath.startsWith('/api/')) {
      const body = await readBody(req);
      // The origin the browser used (Host header), so links the API mints —
      // the device-link claim URL — come back to this server.
      const origin = `http://${req.headers.host ?? 'localhost'}`;
      const out = api.handle({ method, url: rawUrl, body, origin });
      log(`${out.status} ${method} ${rawUrl} (mock api)`);
      if (out.body === undefined) return send(res, out.status, {}, '');
      return send(res, out.status, { 'content-type': MIME['.json'] }, JSON.stringify(out.body));
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return send(res, 405, { 'content-type': MIME['.txt'], allow: 'GET, HEAD' }, 'Method not allowed');
    }

    const target = resolveStaticPath(root, rawPath);
    const info = target.kind === 'file' ? await stat(target.path).catch(() => null) : null;
    if (target.kind !== 'file' || !info) {
      log(`404 ${method} ${rawUrl}`);
      return send(res, 404, { 'content-type': MIME['.txt'] }, 'Not found', method);
    }
    if (info.isDirectory()) {
      const location = `${rawPath}/${query ? `?${query}` : ''}`;
      return send(res, 301, { location }, '', method);
    }

    const ext = extname(target.path).toLowerCase();
    /** @type {string | Buffer} */
    let content = await readFile(target.path);
    if (ext === '.html') content = toOfflineHtml(content.toString('utf-8'));
    return send(res, 200, { 'content-type': MIME[ext] ?? 'application/octet-stream' }, content, method);
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {Record<string, string>} headers
 * @param {string | Buffer} body
 * @param {string} [method]  HEAD sends headers only
 */
function send(res, status, headers, body, method = 'GET') {
  res.writeHead(status, {
    'cache-control': 'no-store',
    // Exact length for every response that may carry a body; a 204 must not
    // declare one at all (RFC 9110 §8.6).
    ...(status === 204 ? {} : { 'content-length': String(Buffer.byteLength(body)) }),
    ...headers,
  });
  res.end(method === 'HEAD' ? undefined : body);
}

/**
 * @param {string} s
 * @param {string} sepChar
 * @returns {[string, string | undefined]}
 */
function splitOnce(s, sepChar) {
  const i = s.indexOf(sepChar);
  return i < 0 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1)];
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<string | undefined>}
 */
async function readBody(req) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks).toString('utf-8') : undefined;
}
