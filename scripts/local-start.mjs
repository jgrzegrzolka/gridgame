/**
 * `npm run local-start` — run the site locally with NO Azure access and
 * open today's daily puzzle in the browser.
 *
 *   npm run local-start                       # http://127.0.0.1:4290/daily/
 *   npm run local-start -- --port 5000
 *   npm run local-start -- --no-open          # don't launch a browser
 *
 * Serves the repo through scripts/offlineServer.mjs: pages are marked
 * offline (the browser code detects it and stays off Azure), the daily
 * catalog comes from `offline/catalog/`, and `/api/*` is a local mock fed
 * by `offline/api/`. Node built-ins only — no `npm install`, no Azure
 * Functions Core Tools, no Azurite, no credentials.
 *
 * `npm run dev` is unaffected and keeps talking to Azure as before.
 */

import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

import { createOfflineServer } from './offlineServer.mjs';

/**
 * Not 4280 (the SWA emulator behind `npm run dev`): localStorage is scoped
 * per origin including the port, so a separate port keeps mock-puzzle
 * scores and flags out of the real dev session.
 */
export const DEFAULT_PORT = 4290;
const HOST = '127.0.0.1';
const START_PATH = '/daily/';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string[]} argv  arguments after the script name
 * @returns {{ port: number, open: boolean }}
 */
export function parseArgs(argv) {
  let port = DEFAULT_PORT;
  let open = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-open') {
      open = false;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg === '--port' ? argv[++i] : arg.slice('--port='.length);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new Error(`--port expects a number between 1 and 65535 (got ${JSON.stringify(raw)})`);
      }
      port = n;
    } else {
      throw new Error(`Unknown option: ${arg}  (supported: --port <n>, --no-open)`);
    }
  }
  return { port, open };
}

/**
 * How to ask the OS to open `url` in the default browser. No shell is
 * involved on any platform, so nothing in the URL gets reinterpreted.
 *
 * @param {string} platform  `process.platform`
 * @param {string} url
 * @returns {{ command: string, args: string[] }}
 */
export function browserOpenCommand(platform, url) {
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

/**
 * Best-effort: launch the default browser, never crash the server over it.
 *
 * @param {string} url
 * @param {(line: string) => void} log
 */
function openInBrowser(url, log) {
  const { command, args } = browserOpenCommand(process.platform, url);
  const fail = () => log(`Could not open a browser automatically — open ${url} yourself.`);
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', fail);
    child.unref();
  } catch {
    fail();
  }
}

/**
 * Start the offline server and (optionally) open the daily page.
 *
 * @param {{
 *   root?: string,
 *   port?: number,
 *   open?: boolean,
 *   openImpl?: (url: string) => void,
 *   log?: (line: string) => void,
 * }} [opts]
 * @returns {Promise<{ server: import('node:http').Server, url: string }>}
 */
export async function startLocal({
  root = ROOT,
  port = DEFAULT_PORT,
  open = true,
  log = (line) => console.log(line),
  openImpl = (url) => openInBrowser(url, log),
} = {}) {
  const server = createOfflineServer({ root, log: (line) => log(`  ${line}`) });
  await new Promise((resolve, reject) => {
    server.once('error', (/** @type {NodeJS.ErrnoException} */ err) => {
      reject(
        err.code === 'EADDRINUSE'
          ? new Error(`Port ${port} is already in use. Stop whatever is using it, or pick another: npm run local-start -- --port <n>`)
          : err,
      );
    });
    server.listen(port, HOST, () => resolve(undefined));
  });
  const actualPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const url = `http://${HOST}:${actualPort}${START_PATH}`;
  log('');
  log('  Yet Another Quiz — OFFLINE mode (no Azure)');
  log(`  Daily puzzle:  ${url}`);
  log('  Catalog:       offline/catalog/   API: mock (offline/api/)');
  log('  Press Ctrl+C to stop.');
  log('');
  if (open) openImpl(url);
  return { server, url };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exit(2);
  }
  try {
    const { server } = await startLocal(opts);
    const stop = () => server.close(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
