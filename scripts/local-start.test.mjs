import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseArgs, browserOpenCommand, startLocal, DEFAULT_PORT } from './local-start.mjs';
import { OFFLINE_META_TAG } from '../offlineMode.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('package.json wires `npm run local-start` to this script (plain node, works on Windows too)', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.scripts['local-start'], 'node scripts/local-start.mjs');
});

test('the default port is not the SWA dev port, so offline localStorage never mixes with `npm run dev`', () => {
  // localStorage is per origin (scheme + host + port). Sharing 4280 would let
  // mock-puzzle scores, parked submits and the "profile ensured" flag leak
  // into — and be flushed against — the real dev session.
  const SWA_EMULATOR_PORT = 4280; // `swa start` default, used by `npm run dev`
  assert.notEqual(DEFAULT_PORT, SWA_EMULATOR_PORT);
  assert.equal(DEFAULT_PORT, 4290);
});

test('parseArgs: defaults open the browser on the default port', () => {
  assert.deepEqual(parseArgs([]), { port: DEFAULT_PORT, open: true });
});

test('parseArgs: --port and --no-open', () => {
  assert.deepEqual(parseArgs(['--port', '5000', '--no-open']), { port: 5000, open: false });
  assert.deepEqual(parseArgs(['--port=5001']), { port: 5001, open: true });
});

test('parseArgs: rejects a bad port or an unknown flag with a readable message', () => {
  assert.throws(() => parseArgs(['--port', 'abc']), /--port/);
  assert.throws(() => parseArgs(['--port', '70000']), /--port/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown option: --bogus/);
});

test('browserOpenCommand picks the platform opener', () => {
  const url = 'http://127.0.0.1:4290/daily/';
  assert.deepEqual(browserOpenCommand('darwin', url), { command: 'open', args: [url] });
  assert.deepEqual(browserOpenCommand('linux', url), { command: 'xdg-open', args: [url] });
  // No shell in between: a URL with `&` can't be split by cmd.exe.
  assert.deepEqual(browserOpenCommand('win32', url), { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] });
});

test('startLocal serves offline mode and opens the browser on /daily/', async (t) => {
  /** @type {string[]} */
  const opened = [];
  const { server, url } = await startLocal({ root: ROOT, port: 0, open: true, openImpl: (u) => { opened.push(u); }, log: () => {} });
  t.after(() => new Promise((res) => server.close(() => res(undefined))));

  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/daily\/$/);
  assert.deepEqual(opened, [url]);

  const html = await new Promise((resolve, reject) => {
    get(url, (res) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
  assert.ok(String(html).includes(OFFLINE_META_TAG));
});

test('startLocal with open: false does not launch a browser', async (t) => {
  let calls = 0;
  const { server } = await startLocal({ root: ROOT, port: 0, open: false, openImpl: () => { calls++; }, log: () => {} });
  t.after(() => new Promise((res) => server.close(() => res(undefined))));
  assert.equal(calls, 0);
});

test('startLocal rejects with a clear message when the port is taken', async (t) => {
  const first = await startLocal({ root: ROOT, port: 0, open: false, log: () => {} });
  t.after(() => new Promise((res) => first.server.close(() => res(undefined))));
  const taken = Number(new URL(first.url).port);
  await assert.rejects(
    () => startLocal({ root: ROOT, port: taken, open: false, log: () => {} }),
    new RegExp(`Port ${taken} is already in use.*--port`),
  );
});
