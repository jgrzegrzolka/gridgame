import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

import { createOfflineApi, loadOfflineApiFixtures } from './offlineApi.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { aggregate } = require('../api/src/lib/aggregate.js');

const DEVICE = 'offline-test-device';
const SEED = [
  { puzzleId: 8, deviceId: 'seed-device-1', foundCodes: ['de', 'nl'], wrongCodes: ['at'], totalCount: 3 },
  { puzzleId: 8, deviceId: 'seed-device-2', foundCodes: ['de', 'nl', 'hu'], wrongCodes: [], totalCount: 3 },
  { puzzleId: 7, deviceId: 'seed-device-1', foundCodes: ['ar'], wrongCodes: [], totalCount: 9 },
];
const ME = { currentStreak: 3, maxStreak: 5, totalPlayed: 7 };

/** @param {Partial<Parameters<typeof createOfflineApi>[0]>} [opts] */
const api = (opts) => createOfflineApi({ seedResults: SEED, dailyMe: ME, ...opts });

/** A valid POST /api/v1/daily/result body, overridable per test. */
const result = (over = {}) => JSON.stringify({
  puzzleId: 8, foundCodes: ['de'], wrongCodes: ['at'], totalCount: 3,
  durationMs: 42_000, deviceId: DEVICE, turnstileToken: '', ...over,
});

// ---- daily stats ------------------------------------------------------------

test('GET daily/stats/{n} aggregates the seeded rows with the real API aggregator', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/daily/stats/8' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, aggregate(SEED.filter((s) => s.puzzleId === 8)));
  assert.equal(r.body.totalAttempts, 2);
});

test('GET daily/stats/{n} for a puzzle nobody played is the empty aggregate, not an error', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/daily/stats/3?fresh=1' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, aggregate([]));
});

test('GET daily/stats/{n} rejects a non-numeric puzzle id like the real endpoint', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/daily/stats/abc' });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'invalid_puzzleId' });
});

// ---- daily result -----------------------------------------------------------

test('POST daily/result accepts a valid attempt (204) and the stats then include it', () => {
  const a = api();
  const post = a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result() });
  assert.equal(post.status, 204);
  const stats = a.handle({ method: 'GET', url: '/api/v1/daily/stats/8?fresh=1' });
  assert.equal(stats.body.totalAttempts, 3);
  assert.equal(stats.body.perWrongCode.at, 2);
});

test('POST daily/result answers 409 for a second attempt from the same device', () => {
  const a = api();
  assert.equal(a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result() }).status, 204);
  const again = a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result({ foundCodes: ['de', 'nl'] }) });
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: 'already_submitted' });
});

test('POST daily/result validates the body with the real API validator', () => {
  const a = api();
  const bad = a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result({ foundCodes: ['de', 'de'] }) });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body, { error: 'duplicate_codes' });
  const notJson = a.handle({ method: 'POST', url: '/api/v1/daily/result', body: '{nope' });
  assert.equal(notJson.status, 400);
  assert.deepEqual(notJson.body, { error: 'invalid_json' });
});

test('submitted attempts live in memory only — a fresh API starts from the seeds again', () => {
  api().handle({ method: 'POST', url: '/api/v1/daily/result', body: result() });
  const fresh = api().handle({ method: 'GET', url: '/api/v1/daily/stats/8' });
  assert.equal(fresh.body.totalAttempts, 2);
});

test('the seed list passed in is never mutated', () => {
  const seeds = structuredClone(SEED);
  api({ seedResults: seeds }).handle({ method: 'POST', url: '/api/v1/daily/result', body: result() });
  assert.deepEqual(seeds, SEED);
});

// ---- player snapshot + identity --------------------------------------------

test('GET daily/me returns the mock player snapshot', () => {
  const r = api().handle({ method: 'GET', url: `/api/v1/daily/me?deviceId=${DEVICE}` });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, ME);
});

test('GET daily/me without a valid deviceId is a 400 like the real endpoint', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/daily/me' });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'invalid_deviceId' });
});

test('GET whoami has no durable cookie to restore from', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/whoami' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { deviceId: null });
});

test('GET sync/link reports the device as unlinked', () => {
  const r = api().handle({ method: 'GET', url: `/api/v1/sync/link?deviceId=${DEVICE}` });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { linked: false, linkedAt: null });
});

test('POST profile/ensure creates once (201) then reports existing (200)', () => {
  const a = api();
  const body = JSON.stringify({ deviceId: DEVICE });
  const first = a.handle({ method: 'POST', url: '/api/v1/profile/ensure', body });
  assert.equal(first.status, 201);
  assert.deepEqual(first.body, { ok: true, created: true });
  const second = a.handle({ method: 'POST', url: '/api/v1/profile/ensure', body });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { ok: true, created: false });
});

test('GET profile for a device with no profile row is nickname-less and auto (as deriveNicknameAuto says)', () => {
  const r = api().handle({ method: 'GET', url: `/api/v1/profile?id=${DEVICE}` });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { deviceId: DEVICE, nickname: null, nicknameAuto: true });
});

test('GET sync/hydrate for a brand-new device is the empty snapshot the real endpoint returns', () => {
  const r = api().handle({ method: 'GET', url: `/api/v1/sync/hydrate?deviceId=${DEVICE}` });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { daily: [], records: {}, nickname: null, syncBlob: null });
});

test('GET sync/hydrate without a valid deviceId is a 400', () => {
  const r = api().handle({ method: 'GET', url: '/api/v1/sync/hydrate?deviceId=x' });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'invalid_deviceId' });
});

test('POST profile/sync-blob (204) round-trips through sync/hydrate, per device', () => {
  const a = api();
  const blob = { engagement: { dailyShares: 2 } };
  const push = a.handle({ method: 'POST', url: '/api/v1/profile/sync-blob', body: JSON.stringify({ deviceId: DEVICE, blob }) });
  assert.equal(push.status, 204);
  assert.deepEqual(a.handle({ method: 'GET', url: `/api/v1/sync/hydrate?deviceId=${DEVICE}` }).body.syncBlob, blob);
  assert.equal(a.handle({ method: 'GET', url: '/api/v1/sync/hydrate?deviceId=someone-else' }).body.syncBlob, null);
});

test('POST profile/sync-blob rejects a non-object blob like the real endpoint', () => {
  for (const blob of [null, [], 'x']) {
    const r = api().handle({ method: 'POST', url: '/api/v1/profile/sync-blob', body: JSON.stringify({ deviceId: DEVICE, blob }) });
    assert.equal(r.status, 400, JSON.stringify(blob));
    assert.deepEqual(r.body, { error: 'invalid_blob' });
  }
});

test('GET sync/hydrate hands back the device\'s own daily results', () => {
  const a = api();
  a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result() });
  const mine = a.handle({ method: 'GET', url: `/api/v1/sync/hydrate?deviceId=${DEVICE}` }).body.daily;
  assert.deepEqual(mine, [{ puzzleId: 8, foundCodes: ['de'], wrongCodes: ['at'], totalCount: 3 }]);
  const seed = a.handle({ method: 'GET', url: '/api/v1/sync/hydrate?deviceId=seed-device-1' }).body.daily;
  assert.deepEqual(seed.map((/** @type {any} */ r) => r.puzzleId).sort(), [7, 8]);
});

// ---- dev toolbar + fallthrough ---------------------------------------------

test('POST dev/clear-local-rows drops this session\'s submissions and keeps the seeds', () => {
  const a = api();
  a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result() });
  const r = a.handle({ method: 'POST', url: '/api/v1/dev/clear-local-rows' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { scanned: 1, deleted: 1, failed: [] });
  assert.equal(a.handle({ method: 'GET', url: '/api/v1/daily/stats/8' }).body.totalAttempts, 2);
  // And the device may submit again, as after a real Cosmos cleanup.
  assert.equal(a.handle({ method: 'POST', url: '/api/v1/daily/result', body: result() }).status, 204);
});

test('any other /api route is a 404 that names offline mode', () => {
  for (const [method, url] of [['GET', '/api/v1/nope'], ['POST', '/api/v2/daily/result'], ['GET', '/api/nope']]) {
    const r = api().handle({ method, url });
    assert.equal(r.status, 404, url);
    assert.deepEqual(r.body, { error: 'not_available_offline' });
  }
});

test('a known route with the wrong method is a 405', () => {
  const r = api().handle({ method: 'DELETE', url: '/api/v1/daily/result' });
  assert.equal(r.status, 405);
});

// ---- committed fixtures -----------------------------------------------------

test('loadOfflineApiFixtures reads the committed offline/api/ fixtures', () => {
  const { seedResults, dailyMe } = loadOfflineApiFixtures(join(ROOT, 'offline'));
  assert.ok(Array.isArray(seedResults) && seedResults.length > 0);
  assert.equal(typeof dailyMe.currentStreak, 'number');
});

test('every seeded result is a valid attempt at a puzzle in the offline catalog', () => {
  const { seedResults } = loadOfflineApiFixtures(join(ROOT, 'offline'));
  const { validateResult } = require('../api/src/lib/validate.js');
  const puzzles = JSON.parse(readFileSync(join(ROOT, 'offline', 'catalog', 'puzzles.json'), 'utf-8'));
  const countries = new Set(JSON.parse(readFileSync(join(ROOT, 'flags', 'countries.json'), 'utf-8')).map((/** @type {any} */ c) => c.code));
  /** @type {Set<string>} */
  const seen = new Set();
  for (const row of seedResults) {
    const at = `seed ${row.deviceId} → #${row.puzzleId}`;
    assert.deepEqual(validateResult({ durationMs: 60_000, ...row }), { ok: true }, at);
    const p = puzzles.find((/** @type {any} */ e) => e.n === row.puzzleId);
    assert.ok(p, `${at}: no such puzzle in offline/catalog/puzzles.json`);
    assert.equal(row.totalCount, p.answers.length, `${at}: totalCount`);
    for (const c of row.foundCodes) assert.ok(p.answers.includes(c), `${at}: found ${c} is not an answer`);
    for (const c of row.wrongCodes) {
      assert.ok(!p.answers.includes(c), `${at}: wrong ${c} is an answer`);
      assert.ok(countries.has(c), `${at}: wrong ${c} is not a country code`);
    }
    const key = `${row.puzzleId}:${row.deviceId}`;
    assert.ok(!seen.has(key), `${at}: duplicate (puzzle, device) — the real API stores one row each`);
    seen.add(key);
  }
});

// =============================================================================
// Routes that were 404 before: every remaining production route is mocked.
// =============================================================================

const OTHER = 'offline-other-device';
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);

/** API with a controllable clock. */
function clocked(opts = {}) {
  let now = T0;
  const a = createOfflineApi({ seedResults: SEED, dailyMe: ME, now: () => now, ...opts });
  return { a, advance: (ms) => { now += ms; }, at: () => now };
}
const post = (a, url, body) => a.handle({ method: 'POST', url, body: JSON.stringify(body) });
const put = (a, url, body) => a.handle({ method: 'PUT', url, body: JSON.stringify(body) });
const get = (a, url) => a.handle({ method: 'GET', url });

// ---- health -------------------------------------------------------------------

test('GET /api/health answers { ok: true } like the real health function', () => {
  assert.deepEqual(get(api(), '/api/health'), { status: 200, body: { ok: true } });
});

// ---- PUT profile (nickname) -----------------------------------------------------

test('PUT profile stores the nickname (204); GET profile and sync/hydrate read it back', () => {
  const a = api();
  assert.equal(put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: '  Ala  ' }).status, 204);
  assert.deepEqual(get(a, `/api/v1/profile?id=${DEVICE}`).body, { deviceId: DEVICE, nickname: 'Ala', nicknameAuto: false });
  assert.equal(get(a, `/api/v1/sync/hydrate?deviceId=${DEVICE}`).body.nickname, 'Ala');
});

test('PUT profile with nickname null clears it back to auto', () => {
  const a = api();
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  assert.equal(put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: null }).status, 204);
  assert.deepEqual(get(a, `/api/v1/profile?id=${DEVICE}`).body, { deviceId: DEVICE, nickname: null, nicknameAuto: true });
});

test('PUT profile runs the real validator: length, moderation, JSON', () => {
  const a = api();
  assert.deepEqual(put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'x'.repeat(33) }).body, { error: 'invalid_nickname' });
  assert.deepEqual(put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'admin' }).body, { error: 'offensive_nickname' });
  assert.deepEqual(put(a, '/api/v1/profile', { deviceId: 'short', nickname: 'Ala' }).body, { error: 'invalid_deviceId' });
  assert.deepEqual(a.handle({ method: 'PUT', url: '/api/v1/profile', body: '{' }), { status: 400, body: { error: 'invalid_json' } });
});

test('profile rows are shared across routes: ensure after a nickname write reports "already exists"', () => {
  const a = api();
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  assert.deepEqual(post(a, '/api/v1/profile/ensure', { deviceId: DEVICE }), { status: 200, body: { ok: true, created: false } });
  // …and a sync-blob push keeps the nickname (buildProfileDoc preserves it).
  post(a, '/api/v1/profile/sync-blob', { deviceId: DEVICE, blob: { engagement: {} } });
  assert.equal(get(a, `/api/v1/profile?id=${DEVICE}`).body.nickname, 'Ala');
});

// ---- POST profile/requestDeletion ----------------------------------------------------

test('POST profile/requestDeletion stamps deletionRequestedAt and keeps the nickname (204)', () => {
  const { a, at } = clocked();
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  assert.equal(post(a, '/api/v1/profile/requestDeletion', { deviceId: DEVICE, turnstileToken: '' }).status, 204);
  const row = a.read('profiles').find((d) => d.id === DEVICE);
  assert.equal(row.deletionRequestedAt, at());
  assert.equal(row.nickname, 'Ala');
});

test('POST profile/requestDeletion validates the body', () => {
  assert.deepEqual(post(api(), '/api/v1/profile/requestDeletion', { turnstileToken: '' }), { status: 400, body: { error: 'invalid_deviceId' } });
});

// ---- POST quiz/record + GET quiz/leaderboard ---------------------------------------------

const record = (over = {}) => ({ deviceId: DEVICE, configKey: 'countries:60s', score: 30, durationMs: 60_000, lowerWins: false, ...over });
const LB_SEED = [
  { deviceId: 'fake-player-001', nickname: 'Vexilla', configKey: 'countries:60s', score: 41, durationMs: 60_000, hoursAgo: 2 },
  { deviceId: 'fake-player-002', nickname: null, configKey: 'countries:60s', score: 35, durationMs: 60_000, hoursAgo: 30 },
  { deviceId: 'fake-player-003', nickname: 'TooOld', configKey: 'countries:60s', score: 50, durationMs: 60_000, hoursAgo: 170 },
  { deviceId: 'fake-player-004', nickname: 'Zero', configKey: 'countries:60s', score: 0, durationMs: 60_000, hoursAgo: 1 },
  { deviceId: 'fake-player-001', nickname: 'Vexilla', configKey: 'countries:all', score: 3, durationMs: 400_000, hoursAgo: 5 },
  { deviceId: 'fake-player-005', nickname: 'Careful', configKey: 'countries:all', score: 3, durationMs: 300_000, hoursAgo: 6 },
];

test('POST quiz/record keeps the personal best and counts attempts (real mergeQuizRecord)', () => {
  const a = api();
  assert.equal(post(a, '/api/v1/quiz/record', record({ score: 30 })).status, 204);
  assert.equal(post(a, '/api/v1/quiz/record', record({ score: 20 })).status, 204);
  const rec = get(a, `/api/v1/sync/hydrate?deviceId=${DEVICE}`).body.records['countries:60s'];
  assert.equal(rec.score, 30);
  assert.equal(rec.attempts, 2);
});

test('POST quiz/record runs the real validator (per-mode score bound, lowerWins)', () => {
  const a = api();
  assert.deepEqual(post(a, '/api/v1/quiz/record', record({ score: 500 })).body, { error: 'invalid_score' });
  assert.deepEqual(post(a, '/api/v1/quiz/record', record({ lowerWins: undefined })).body, { error: 'invalid_lowerWins' });
  assert.deepEqual(post(a, '/api/v1/quiz/record', record({ configKey: 'Bad Key' })).body, { error: 'invalid_configKey' });
});

test('GET quiz/leaderboard: rolling 7-day window, timed boards drop score 0, best first', () => {
  const { a } = clocked({ seedLeaderboard: LB_SEED });
  const r = get(a, `/api/v1/quiz/leaderboard/countries:60s?deviceId=${DEVICE}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.configKey, 'countries:60s');
  assert.equal(r.body.windowMs, 7 * 24 * HOUR);
  assert.deepEqual(r.body.top.map((e) => [e.deviceId, e.nickname, e.score]), [
    ['fake-player-001', 'Vexilla', 41],
    ['fake-player-002', null, 35],
  ]);
  assert.equal(r.body.top[0].submittedAt, T0 - 2 * HOUR);
  assert.equal(r.body.you, null);
});

test('GET quiz/leaderboard: endurance boards rank fewer mistakes first, ties by faster time', () => {
  const { a } = clocked({ seedLeaderboard: LB_SEED });
  const top = get(a, `/api/v1/quiz/leaderboard/countries:all?deviceId=${DEVICE}`).body.top;
  assert.deepEqual(top.map((e) => e.deviceId), ['fake-player-005', 'fake-player-001']);
});

test('a quiz record lands on the leaderboard with the player\'s nickname and rank in `you`', () => {
  const { a } = clocked({ seedLeaderboard: LB_SEED });
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  post(a, '/api/v1/quiz/record', record({ score: 38 }));
  const body = get(a, `/api/v1/quiz/leaderboard/countries:60s?deviceId=${DEVICE}`).body;
  assert.deepEqual(body.top.map((e) => [e.nickname, e.score]), [['Vexilla', 41], ['Ala', 38], [null, 35]]);
  assert.deepEqual(body.you, { rank: 2, score: 38, durationMs: 60_000 });
  // A worse round is not a PB, so the board keeps 38.
  post(a, '/api/v1/quiz/record', record({ score: 12 }));
  assert.equal(get(a, `/api/v1/quiz/leaderboard/countries:60s?deviceId=${DEVICE}`).body.you.score, 38);
});

test('GET quiz/leaderboard validates configKey, mode and deviceId', () => {
  const a = api();
  assert.deepEqual(get(a, `/api/v1/quiz/leaderboard/NOPE!?deviceId=${DEVICE}`).body, { error: 'invalid_configKey' });
  assert.deepEqual(get(a, `/api/v1/quiz/leaderboard/countries:90s?deviceId=${DEVICE}`).body, { error: 'unknown_mode' });
  assert.deepEqual(get(a, '/api/v1/quiz/leaderboard/countries:60s').body, { error: 'invalid_deviceId' });
});

// ---- tic-tac-toe head-to-head ------------------------------------------------------------

test('POST ttt/result records both perspectives; GET ttt/result reads each side', () => {
  const a = api();
  assert.equal(post(a, '/api/v1/ttt/result', { deviceId: DEVICE, opponentId: OTHER, mode: '3x3', outcome: 'win' }).status, 204);
  post(a, '/api/v1/ttt/result', { deviceId: DEVICE, opponentId: OTHER, mode: '3x3', outcome: 'draw' });
  const mine = get(a, `/api/v1/ttt/result?deviceId=${DEVICE}&opponentId=${OTHER}`);
  assert.equal(mine.status, 200);
  assert.deepEqual(Object.keys(mine.body).sort(), ['deviceId', 'lastPlayedAt', 'm3x3', 'opponentId']);
  assert.deepEqual(mine.body.m3x3, { wins: 1, losses: 0, draws: 1 });
  assert.deepEqual(get(a, `/api/v1/ttt/result?deviceId=${OTHER}&opponentId=${DEVICE}`).body.m3x3, { wins: 0, losses: 1, draws: 1 });
});

test('GET ttt/result for a pair that never played is the empty record', () => {
  assert.deepEqual(get(api(), `/api/v1/ttt/result?deviceId=${DEVICE}&opponentId=${OTHER}`).body, {
    deviceId: DEVICE, opponentId: OTHER, m3x3: { wins: 0, losses: 0, draws: 0 }, lastPlayedAt: null,
  });
});

test('ttt/result validates: self match, outcome, ids', () => {
  const a = api();
  assert.deepEqual(post(a, '/api/v1/ttt/result', { deviceId: DEVICE, opponentId: DEVICE, mode: '3x3', outcome: 'win' }).body, { error: 'self_match' });
  assert.deepEqual(post(a, '/api/v1/ttt/result', { deviceId: DEVICE, opponentId: OTHER, mode: '3x3', outcome: 'maybe' }).body, { error: 'invalid_outcome' });
  assert.deepEqual(get(a, `/api/v1/ttt/result?deviceId=${DEVICE}&opponentId=${DEVICE}`).body, { error: 'self_match' });
  assert.deepEqual(get(a, `/api/v1/ttt/result?deviceId=${DEVICE}`).body, { error: 'invalid_opponentId' });
});

// ---- device linking: claim token → redeem → preview → merge → link ----------------------------

const ORIGIN = 'http://127.0.0.1:4290';

test('POST sync/claim/token mints a signed claim token, a local claim URL and a placeholder QR', () => {
  const r = api().handle({ method: 'POST', url: '/api/v1/sync/claim/token', body: JSON.stringify({ deviceId: DEVICE }), origin: ORIGIN });
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^[\w-]+\.[\w-]+$/);
  assert.equal(r.body.claimUrl, `${ORIGIN}/profile/sync/?claim=${encodeURIComponent(r.body.token)}`);
  assert.match(r.body.qrSvg, /^<svg [^>]*viewBox="[^"]+"[^>]*>[\s\S]*<\/svg>$/);
  assert.doesNotMatch(r.body.qrSvg, /href|<script/i, 'placeholder must be inert');
});

test('POST sync/claim/redeem resolves the token to the device that minted it, with its nickname', () => {
  const a = api();
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  const { token } = post(a, '/api/v1/sync/claim/token', { deviceId: DEVICE }).body;
  assert.deepEqual(post(a, '/api/v1/sync/claim/redeem', { token }), { status: 200, body: { targetDeviceId: DEVICE, targetNickname: 'Ala' } });
});

test('claim tokens are verified: tampered → invalid_token, older than 5 minutes → expired_token', () => {
  const { a, advance } = clocked();
  const { token } = post(a, '/api/v1/sync/claim/token', { deviceId: DEVICE }).body;
  assert.deepEqual(post(a, '/api/v1/sync/claim/redeem', { token: token.slice(0, -2) + 'xx' }).body, { error: 'invalid_token' });
  assert.deepEqual(post(a, '/api/v1/sync/claim/redeem', { token: 'garbage' }).body, { error: 'invalid_token' });
  advance(5 * 60_000 + 1);
  assert.deepEqual(post(a, '/api/v1/sync/claim/redeem', { token }).body, { error: 'expired_token' });
});

test('POST sync/preview reports same-device, daily overlaps and nickname conflicts', () => {
  const a = api();
  const { token } = post(a, '/api/v1/sync/claim/token', { deviceId: DEVICE }).body;
  assert.deepEqual(post(a, '/api/v1/sync/preview', { claimToken: token, sourceDeviceId: DEVICE }).body, { sameDevice: true, daily: null, profile: null });
  post(a, '/api/v1/daily/result', JSON.parse(result()));
  post(a, '/api/v1/daily/result', JSON.parse(result({ deviceId: OTHER })));
  put(a, '/api/v1/profile', { deviceId: DEVICE, nickname: 'Ala' });
  put(a, '/api/v1/profile', { deviceId: OTHER, nickname: 'Ola' });
  assert.deepEqual(post(a, '/api/v1/sync/preview', { claimToken: token, sourceDeviceId: OTHER }).body, {
    sameDevice: false, daily: { count: 1, samplePuzzleIds: [8] }, profile: { target: 'Ala', source: 'Ola' },
  });
  assert.deepEqual(post(a, '/api/v1/sync/preview', { claimToken: token, sourceDeviceId: 'x' }).body, { error: 'invalid_sourceDeviceId' });
});

test('POST sync/merge folds the source device into the target (real syncMerge planners) and links it', () => {
  const a = api();
  const { token } = post(a, '/api/v1/sync/claim/token', { deviceId: DEVICE }).body;
  post(a, '/api/v1/daily/result', JSON.parse(result({ deviceId: OTHER, puzzleId: 7, totalCount: 9, foundCodes: ['ar'], wrongCodes: [] })));
  post(a, '/api/v1/quiz/record', record({ deviceId: OTHER, score: 25 }));
  post(a, '/api/v1/ttt/result', { deviceId: OTHER, opponentId: 'third-device-01', mode: '3x3', outcome: 'win' });
  put(a, '/api/v1/profile', { deviceId: OTHER, nickname: 'Ola' });

  const r = post(a, '/api/v1/sync/merge', { claimToken: token, sourceDeviceId: OTHER, resolutions: { daily: 'target', nickname: 'source' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.merged, true);
  assert.equal(r.body.upsertFailures, 0);
  assert.equal(r.body.deleteFailures, 0);

  const target = get(a, `/api/v1/sync/hydrate?deviceId=${DEVICE}`).body;
  assert.deepEqual(target.daily.map((d) => d.puzzleId), [7]);
  assert.equal(target.records['countries:60s'].score, 25);
  assert.equal(target.nickname, 'Ola');
  assert.equal(get(a, `/api/v1/ttt/result?deviceId=${DEVICE}&opponentId=third-device-01`).body.m3x3.wins, 1);
  assert.deepEqual(get(a, `/api/v1/sync/hydrate?deviceId=${OTHER}`).body.daily, [], 'source rows are deleted');
  const link = get(a, `/api/v1/sync/link?deviceId=${DEVICE}`).body;
  assert.equal(link.linked, true);
  assert.equal(typeof link.linkedAt, 'number');
  // Community stats still count the attempt once, under the new owner.
  assert.equal(get(a, '/api/v1/daily/stats/7').body.totalAttempts, 2);
});

test('POST sync/merge onto itself is a no-op', () => {
  const a = api();
  const { token } = post(a, '/api/v1/sync/claim/token', { deviceId: DEVICE }).body;
  assert.deepEqual(post(a, '/api/v1/sync/merge', { claimToken: token, sourceDeviceId: DEVICE }).body, { merged: true, noop: true });
});

// ---- documents look like production's --------------------------------------------------------

test('session writes are tagged local: true like localhost writes in production; seeds are not', () => {
  const a = api();
  post(a, '/api/v1/daily/result', JSON.parse(result()));
  const rows = a.read('dailyResults');
  assert.ok(rows.filter((d) => d.deviceId.startsWith('seed-')).every((d) => !('local' in d)));
  const mine = rows.find((d) => d.deviceId === DEVICE);
  assert.equal(mine.id, `8:${DEVICE}`);
  assert.equal(mine.local, true);
  assert.equal(mine.v, 1);
});

test('read() hands out copies — callers cannot mutate the store', () => {
  const a = api();
  a.read('dailyResults')[0].foundCodes.push('zz');
  assert.equal(get(a, '/api/v1/daily/stats/8').body.perCodeFinds.zz, undefined);
});

// ---- committed leaderboard fixture ------------------------------------------------------------

test('the committed leaderboard fixture is made-up players with valid, in-window, rankable entries', () => {
  const { seedLeaderboard } = loadOfflineApiFixtures(join(ROOT, 'offline'));
  const { validateQuizRecord, validateProfileBody } = require('../api/src/lib/validate.js');
  assert.ok(Array.isArray(seedLeaderboard) && seedLeaderboard.length >= 10);
  const seen = new Set();
  for (const e of seedLeaderboard) {
    const at = `${e.deviceId} ${e.configKey}`;
    assert.deepEqual(validateQuizRecord({ ...e, lowerWins: e.configKey.endsWith(':all') }), { ok: true }, at);
    if (e.nickname !== null) assert.equal(validateProfileBody({ deviceId: e.deviceId, nickname: e.nickname }).ok, true, at);
    assert.ok(Number.isFinite(e.hoursAgo) && e.hoursAgo >= 0 && e.hoursAgo < 168, `${at}: hoursAgo inside the 7-day window`);
    assert.ok(!seen.has(at), `${at}: one entry per player per board`);
    seen.add(at);
  }
  for (const key of ['countries:60s', 'countries:all']) {
    assert.ok(seedLeaderboard.some((e) => e.configKey === key), `fixture seeds ${key}`);
  }
});

test('the committed fixtures populate the countries:60s board', () => {
  const a = createOfflineApi(loadOfflineApiFixtures(join(ROOT, 'offline')));
  const top = get(a, `/api/v1/quiz/leaderboard/countries:60s?deviceId=${DEVICE}`).body.top;
  assert.ok(top.length >= 5, `expected a populated board, got ${top.length}`);
});

// ---- no new dependencies ------------------------------------------------------------------------

test('the offline server only needs Node built-ins and repo files (no npm packages)', () => {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const packages = [];
  /** @param {string} file */
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    // Comments can quote prose like `apart from "x"`; only code counts.
    const src = readFileSync(file, 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    const specs = [
      ...src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
      ...src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((m) => m[1]);
    for (const spec of specs) {
      if (spec.startsWith('node:')) continue;
      if (spec.startsWith('.')) {
        let p = join(dirname(file), spec);
        if (!/\.(c|m)?js$|\.json$/.test(p)) p += '.js';
        walk(p);
      } else {
        packages.push(`${spec} (from ${file.slice(ROOT.length + 1)})`);
      }
    }
  };
  for (const entry of ['local-start.mjs', 'offlineServer.mjs', 'offlineApi.mjs']) walk(join(ROOT, 'scripts', entry));
  assert.deepEqual(packages, []);
});

test('POST profile/sync-blob enforces the real 100 KB cap (413)', () => {
  const r = post(api(), '/api/v1/profile/sync-blob', { deviceId: DEVICE, blob: { pad: 'x'.repeat(100 * 1024) } });
  assert.deepEqual(r, { status: 413, body: { error: 'blob_too_large' } });
});
