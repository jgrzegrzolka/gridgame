/**
 * Mock `/api/*` for offline mode (`npm run local-start`).
 *
 * In production these routes are Azure Functions backed by Cosmos DB
 * (`api/src/functions/*`). Offline, the local server answers every one of
 * them from this module instead: no Functions runtime, no Cosmos, no
 * network, and no npm packages — only Node built-ins and repo code.
 *
 * How it stays faithful: the business logic of the real API lives in pure
 * modules under `api/src/lib/` (validation, document builders, merge
 * planners, leaderboard ranking, stats aggregation, token signing). This
 * mock calls those same modules and keeps the documents they produce in an
 * in-memory stand-in for the five Cosmos containers. What is re-implemented
 * here is only the thin I/O glue each `api/src/functions/*.js` handler
 * wraps around them.
 *
 * What it deliberately does NOT reproduce: rate limiting, Turnstile, the
 * daily `not_released` check, the `gg_did` cookie (so `whoami` always says
 * null), response caching, and `daily/me`, which stays the fixed snapshot
 * in `offline/api/dailyMe.json`. See offline/README.md.
 *
 * State: seeded from `offline/api/*.json` (made-up data) at start; writes
 * during the session live in memory only and are tagged `local: true`, the
 * way production tags writes from a localhost request. Restart = clean
 * slate; the committed fixtures are never written to.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { aggregate } = require('../api/src/lib/aggregate.js');
const {
  validateResult,
  validatePuzzleIdParam,
  validateDeviceIdParam,
  validateProfileBody,
  validateProfileDeletionBody,
  validateQuizRecord,
  validateConfigKeyParam,
  validateTttResultBody,
} = require('../api/src/lib/validate.js');
const { buildDailyResultDoc } = require('../api/src/lib/dailyResultDoc.js');
const { buildProfileDoc, deriveNicknameAuto } = require('../api/src/lib/profileDoc.js');
const { mergeQuizRecord } = require('../api/src/lib/quizRecordDoc.js');
const { lowerWinsFromConfigKey } = require('../api/src/lib/quizRecordKey.js');
const {
  todayDateKey, dateKeyDaysAgo, makePk, mergeDailyLeaderboard, buildDailyLeaderboardDoc,
} = require('../api/src/lib/dailyLeaderboardDoc.js');
const {
  findMineInTop, computeYou, qualifiesForLeaderboard, cmpEntries, dedupByDevice, rankInSorted,
} = require('../api/src/lib/leaderboardRank.js');
const { mergePairResult, mirrorOutcome } = require('../api/src/lib/tttPairDoc.js');
const { signToken, verifyToken } = require('../api/src/lib/syncToken.js');
const {
  planDailyMerge, planQuizMerge, planTttMerge, planProfileMerge, countDailyConflicts, detectProfileConflict,
} = require('../api/src/lib/syncMerge.js');

/**
 * @typedef {{
 *   puzzleId: number,
 *   deviceId: string,
 *   foundCodes: string[],
 *   wrongCodes?: string[],
 *   totalCount: number,
 * }} ResultRow
 *
 * @typedef {{
 *   deviceId: string,
 *   nickname: string | null,
 *   configKey: string,
 *   score: number,
 *   durationMs: number,
 *   hoursAgo: number,
 * }} LeaderboardSeed  made-up board entry; `hoursAgo` is resolved against
 *   the clock at start so the seeds always sit inside the 7-day window.
 *
 * @typedef {{ status: number, body?: unknown }} ApiResponse
 *
 * @typedef {{ method: string, url: string, body?: string, origin?: string }} ApiRequest
 *   `url` is the request path + query (`/api/v1/daily/me?deviceId=…`);
 *   `body` the raw request text, when there is one; `origin` the site
 *   origin the request came in on (used for the device-link claim URL).
 *
 * @typedef {Record<string, any>} Doc
 */

// ---- constants mirrored from the handlers ------------------------------------

/** Partition-key field per container (infra/operations.md). */
const PARTITION_KEY = /** @type {const} */ ({
  dailyResults: 'puzzleId',
  profiles: 'id',
  quizRecords: 'id',
  tttPairs: 'deviceId',
  dailyLeaderboards: 'pk',
});
/** @typedef {keyof typeof PARTITION_KEY} Container */

const SYNC_BLOB_MAX_JSON_LEN = 100 * 1024;          // functions/profileSyncBlob.js
const LEADERBOARD_WINDOW_MS = 168 * 60 * 60 * 1000; // functions/quizLeaderboard.js
const LEADERBOARD_WINDOW_DAYS = 8;
const LEADERBOARD_PER_PARTITION = 50;
const LEADERBOARD_TOP_N = 10;
const EMPTY_TTT_PAIR = { m3x3: { wins: 0, losses: 0, draws: 0 } }; // functions/getTttResult.js
const SEED_DURATION_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * Stands in for PASSKEY_HMAC_SECRET. Not a secret: tokens it signs are only
 * ever accepted by this in-memory mock.
 */
const OFFLINE_CLAIM_SECRET = 'offline-mode-claim-tokens-are-not-secret';

/**
 * Made-up stand-in for the QR code. Production draws a real QR with the
 * `qrcode-svg` package; offline mode takes no npm dependencies, and a phone
 * could not reach the 127.0.0.1 server anyway — open the claim link shown
 * under it in another browser instead.
 */
const PLACEHOLDER_QR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240" role="img" aria-label="QR code placeholder (offline mode)">' +
  '<rect width="240" height="240" fill="#ffffff"/>' +
  '<g fill="#2B1D24">' +
  '<rect x="16" y="16" width="56" height="56"/><rect x="168" y="16" width="56" height="56"/><rect x="16" y="168" width="56" height="56"/>' +
  '</g><g fill="#ffffff">' +
  '<rect x="24" y="24" width="40" height="40"/><rect x="176" y="24" width="40" height="40"/><rect x="24" y="176" width="40" height="40"/>' +
  '</g><g fill="#2B1D24">' +
  '<rect x="32" y="32" width="24" height="24"/><rect x="184" y="32" width="24" height="24"/><rect x="32" y="184" width="24" height="24"/>' +
  '</g>' +
  '<text x="120" y="116" font-family="sans-serif" font-size="15" text-anchor="middle" fill="#2B1D24">offline mode</text>' +
  '<text x="120" y="136" font-family="sans-serif" font-size="11" text-anchor="middle" fill="#2B1D24">no QR: expand the link below</text>' +
  '</svg>';

// ---- fixtures ------------------------------------------------------------------

/**
 * Read the committed, made-up fixtures from `<offlineDir>/api/`.
 *
 * @param {string} offlineDir  absolute path of the repo's `offline/` folder
 * @returns {{ seedResults: ResultRow[], dailyMe: Record<string, unknown>, seedLeaderboard: LeaderboardSeed[] }}
 */
export function loadOfflineApiFixtures(offlineDir) {
  /** @param {string} name */
  const read = (name) => JSON.parse(readFileSync(join(offlineDir, 'api', name), 'utf-8'));
  return {
    seedResults: read('dailyResults.json'),
    dailyMe: read('dailyMe.json'),
    seedLeaderboard: read('quizLeaderboards.json'),
  };
}

// ---- in-memory stand-in for the Cosmos containers --------------------------------

function createStore() {
  /** @type {Map<Container, Map<string, Doc>>} */
  const containers = new Map(
    /** @type {Container[]} */ (Object.keys(PARTITION_KEY)).map((c) => [c, new Map()]),
  );
  /** @param {unknown} pk @param {string} id */
  const key = (pk, id) => `${JSON.stringify(pk)}\u0000${id}`;
  /** @param {Container} c */
  const bucket = (c) => /** @type {Map<string, Doc>} */ (containers.get(c));
  /** @param {Container} c @param {Doc} doc */
  const keyOf = (c, doc) => key(doc[PARTITION_KEY[c]], doc.id);

  return {
    /** Insert-only, like Cosmos create: false when (pk, id) exists. @param {Container} c @param {Doc} doc */
    insert(c, doc) {
      const k = keyOf(c, doc);
      if (bucket(c).has(k)) return false;
      bucket(c).set(k, structuredClone(doc));
      return true;
    },
    /** @param {Container} c @param {Doc} doc */
    upsert(c, doc) {
      bucket(c).set(keyOf(c, doc), structuredClone(doc));
    },
    /** @param {Container} c @param {unknown} pk @param {string} id @returns {boolean} whether it existed */
    remove(c, pk, id) {
      return bucket(c).delete(key(pk, id));
    },
    /** @param {Container} c @param {unknown} pk @param {string} id @returns {Doc | null} */
    get(c, pk, id) {
      const d = bucket(c).get(key(pk, id));
      return d ? structuredClone(d) : null;
    },
    /** @param {Container} c @param {(d: Doc) => boolean} [pred] @returns {Doc[]} */
    find(c, pred = () => true) {
      return [...bucket(c).values()].filter(pred).map((d) => structuredClone(d));
    },
  };
}

// ---- the API ----------------------------------------------------------------------

/**
 * @param {{
 *   seedResults?: ResultRow[],
 *   dailyMe?: Record<string, unknown>,
 *   seedLeaderboard?: LeaderboardSeed[],
 *   now?: () => number,
 * }} [fixtures]
 * @returns {{ handle(req: ApiRequest): ApiResponse, read(container: Container): Doc[] }}
 */
export function createOfflineApi({ seedResults = [], dailyMe = {}, seedLeaderboard = [], now = () => Date.now() } = {}) {
  const store = createStore();
  const startedAt = now();

  // Seeds are "production" rows: no `local` tag, so the dev toolbar's
  // "Clear … local rows" never removes them.
  for (const r of seedResults) {
    store.insert('dailyResults', buildDailyResultDoc({
      puzzleId: r.puzzleId, deviceId: r.deviceId, foundCodes: r.foundCodes, wrongCodes: r.wrongCodes ?? [],
      totalCount: r.totalCount, durationMs: SEED_DURATION_MS, now: startedAt,
    }));
  }
  for (const s of seedLeaderboard) {
    const at = startedAt - s.hoursAgo * HOUR_MS;
    store.upsert('dailyLeaderboards', buildDailyLeaderboardDoc({
      deviceId: s.deviceId, configKey: s.configKey, dateKey: todayDateKey(at), nickname: s.nickname,
      entry: { score: s.score, durationMs: s.durationMs }, now: at,
    }));
  }

  /** @param {string} deviceId */
  const profileOf = (deviceId) => store.get('profiles', deviceId, deviceId);
  /** @param {string} deviceId */
  const dailyRowsOf = (deviceId) => store.find('dailyResults', (d) => d.deviceId === deviceId);
  /** @param {string} deviceId */
  const nicknameOf = (deviceId) => {
    const p = profileOf(deviceId);
    return p && typeof p.nickname === 'string' ? p.nickname : null;
  };
  /** @param {unknown} token */
  const checkClaim = (token) =>
    verifyToken({ secret: OFFLINE_CLAIM_SECRET, token, now: now(), expectedScope: 'claim' });

  /**
   * Route table: `[method, pattern, handler]`. Patterns are matched against
   * the path (no query); capture groups are passed to the handler.
   *
   * @type {Array<[string, RegExp, (ctx: { params: string[], query: URLSearchParams, body?: string, origin: string }) => ApiResponse]>}
   */
  const routes = [
    ['GET', /^\/api\/health$/, () => ({ status: 200, body: { ok: true } })],

    // ---- daily puzzle ----------------------------------------------------------------

    ['GET', /^\/api\/v1\/daily\/stats\/([^/]+)$/, ({ params }) => {
      const v = validatePuzzleIdParam(params[0]);
      if (!v.ok) return bad(v.error);
      return ok(aggregate(store.find('dailyResults', (d) => d.puzzleId === v.value)));
    }],

    ['POST', /^\/api\/v1\/daily\/result$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      const v = validateResult(parsed.value);
      if (!v.ok) return bad(v.error);
      const { puzzleId, deviceId, foundCodes, wrongCodes = [], totalCount, durationMs } = parsed.value;
      const doc = buildDailyResultDoc({ puzzleId, deviceId, foundCodes, wrongCodes, totalCount, durationMs, now: now(), local: true });
      // Insert-only on id `{puzzleId}:{deviceId}`: the first attempt wins.
      if (!store.insert('dailyResults', doc)) return { status: 409, body: { error: 'already_submitted' } };
      return { status: 204 };
    }],

    ['GET', /^\/api\/v1\/daily\/me$/, ({ query }) => {
      const v = validateDeviceIdParam(query.get('deviceId'), 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      return ok(structuredClone(dailyMe));
    }],

    // The dev toolbar's "Clear Cosmos local rows": production deletes every
    // dailyResults row tagged local, which offline is this session's writes.
    ['POST', /^\/api\/v1\/dev\/clear-local-rows$/, () => {
      const rows = store.find('dailyResults', (d) => d.local === true);
      for (const d of rows) store.remove('dailyResults', d.puzzleId, d.id);
      return ok({ scanned: rows.length, deleted: rows.length, failed: [] });
    }],

    // ---- identity + profile --------------------------------------------------------------

    ['GET', /^\/api\/v1\/whoami$/, () => ok({ deviceId: null })],

    ['GET', /^\/api\/v1\/profile$/, ({ query }) => {
      const v = validateDeviceIdParam(query.get('id'), 'invalid_id');
      if (!v.ok) return bad(v.error);
      const row = profileOf(v.value);
      const nickname = row && typeof row.nickname === 'string' ? row.nickname : null;
      return ok({ deviceId: v.value, nickname, nicknameAuto: deriveNicknameAuto(row, nickname) });
    }],

    ['PUT', /^\/api\/v1\/profile$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      const v = validateProfileBody(parsed.value);
      if (!v.ok) return bad(v.error);
      const { deviceId, nickname } = v.value;
      store.upsert('profiles', buildProfileDoc({ existing: profileOf(deviceId), deviceId, nickname, now: now() }));
      return { status: 204 };
    }],

    ['POST', /^\/api\/v1\/profile\/ensure$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const v = validateDeviceIdParam(parsed.value.deviceId, 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      const created = store.insert('profiles', buildProfileDoc({ existing: null, deviceId: v.value, nickname: null, now: now() }));
      return created ? { status: 201, body: { ok: true, created: true } } : ok({ ok: true, created: false });
    }],

    ['POST', /^\/api\/v1\/profile\/sync-blob$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const v = validateDeviceIdParam(parsed.value.deviceId, 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      const blob = parsed.value.blob;
      if (!isObject(blob)) return bad('invalid_blob');
      if (JSON.stringify(blob).length > SYNC_BLOB_MAX_JSON_LEN) return { status: 413, body: { error: 'blob_too_large' } };
      const existing = profileOf(v.value);
      store.upsert('profiles', buildProfileDoc({
        existing, deviceId: v.value, nickname: nicknameOf(v.value), now: now(), syncBlob: blob,
      }));
      return { status: 204 };
    }],

    ['POST', /^\/api\/v1\/profile\/requestDeletion$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      const v = validateProfileDeletionBody(parsed.value);
      if (!v.ok) return bad(v.error);
      const existing = profileOf(v.value.deviceId);
      store.upsert('profiles', buildProfileDoc({
        existing,
        deviceId: v.value.deviceId,
        nickname: existing && typeof existing.nickname !== 'undefined' ? existing.nickname : null,
        now: now(),
        requestDeletion: true,
      }));
      return { status: 204 };
    }],

    // ---- flag quiz: personal bests + 7-day leaderboard -------------------------------------

    ['POST', /^\/api\/v1\/quiz\/record$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      const v = validateQuizRecord(parsed.value);
      if (!v.ok) return bad(v.error);
      const { deviceId, configKey, score, durationMs, lowerWins } = parsed.value;
      const t = now();
      const merge = mergeQuizRecord({
        existing: store.get('quizRecords', deviceId, deviceId),
        deviceId, configKey, entry: { score, durationMs }, lowerWins, now: t,
      });
      store.upsert('quizRecords', merge.doc);

      // Leaderboard row: PB-only per UTC day, direction derived from the
      // configKey (never from the body), nickname copied from the profile.
      const boardLowerWins = lowerWinsFromConfigKey(configKey);
      if (boardLowerWins !== null) {
        const dateKey = todayDateKey(t);
        const lb = mergeDailyLeaderboard({
          existing: store.get('dailyLeaderboards', makePk(configKey, dateKey), deviceId),
          deviceId, configKey, dateKey, nickname: nicknameOf(deviceId),
          entry: { score, durationMs }, lowerWins: boardLowerWins, now: t,
        });
        if (lb.changed) store.upsert('dailyLeaderboards', { ...lb.doc, local: true });
      }
      return { status: 204 };
    }],

    ['GET', /^\/api\/v1\/quiz\/leaderboard\/([^/]+)$/, ({ params, query }) => {
      const v = validateConfigKeyParam(decodeURIComponent(params[0]));
      if (!v.ok) return bad(v.error);
      const configKey = v.value;
      const lowerWins = lowerWinsFromConfigKey(configKey);
      if (lowerWins === null) return bad('unknown_mode');
      const dv = validateDeviceIdParam(query.get('deviceId'), 'invalid_deviceId');
      if (!dv.ok) return bad(dv.error);

      const t = now();
      const cutoff = t - LEADERBOARD_WINDOW_MS;
      const partitions = Array.from({ length: LEADERBOARD_WINDOW_DAYS }, (_, i) => makePk(configKey, dateKeyDaysAgo(t, i)));
      // Per UTC-day partition: the same WHERE + ORDER BY + TOP the real query
      // runs (local rows included, as for any localhost request).
      const merged = partitions.flatMap((pk) =>
        store
          .find('dailyLeaderboards', (d) => d.pk === pk && d.submittedAt > cutoff && (lowerWins || d.score > 0))
          .sort((a, b) => cmpEntries(a, b, lowerWins))
          .slice(0, LEADERBOARD_PER_PARTITION),
      );
      const sorted = dedupByDevice(merged, lowerWins).sort((a, b) => cmpEntries(a, b, lowerWins));
      const top = sorted.slice(0, LEADERBOARD_TOP_N);
      const mine = findMineInTop(top, dv.value) || sorted.find((r) => r.deviceId === dv.value) || null;
      const mineQualifies = mine !== null && qualifiesForLeaderboard({ score: mine.score, lowerWins });
      const ahead = mineQualifies ? (rankInSorted(sorted, dv.value) || 1) - 1 : null;
      return ok({
        configKey,
        windowMs: LEADERBOARD_WINDOW_MS,
        top: top.map((r) => ({
          deviceId: r.deviceId,
          nickname: typeof r.nickname === 'string' ? r.nickname : null,
          score: r.score,
          durationMs: r.durationMs,
          submittedAt: r.submittedAt,
        })),
        you: computeYou({ mine: mineQualifies ? mine : null, ahead }),
      });
    }],

    // ---- online tic-tac-toe head-to-head ------------------------------------------------------

    ['POST', /^\/api\/v1\/ttt\/result$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      const v = validateTttResultBody(parsed.value);
      if (!v.ok) return bad(v.error);
      const { deviceId, opponentId, mode, outcome } = v.value;
      const t = now();
      // One row per perspective: the reporter's, then the mirrored one.
      for (const [owner, other, result] of [[deviceId, opponentId, outcome], [opponentId, deviceId, mirrorOutcome(outcome)]]) {
        store.upsert('tttPairs', mergePairResult({
          existing: store.get('tttPairs', owner, `${owner}:${other}`),
          deviceId: owner, opponentId: other, mode, outcome: result, now: t,
        }));
      }
      return { status: 204 };
    }],

    ['GET', /^\/api\/v1\/ttt\/result$/, ({ query }) => {
      const dv = validateDeviceIdParam(query.get('deviceId'), 'invalid_deviceId');
      if (!dv.ok) return bad(dv.error);
      const ov = validateDeviceIdParam(query.get('opponentId'), 'invalid_opponentId');
      if (!ov.ok) return bad(ov.error);
      if (dv.value === ov.value) return bad('self_match');
      const row = store.get('tttPairs', dv.value, `${dv.value}:${ov.value}`);
      if (!row) return ok({ deviceId: dv.value, opponentId: ov.value, ...structuredClone(EMPTY_TTT_PAIR), lastPlayedAt: null });
      return ok({ deviceId: row.deviceId, opponentId: row.opponentId, m3x3: row.m3x3, lastPlayedAt: row.lastPlayedAt });
    }],

    // ---- device linking (QR claim) ---------------------------------------------------------------

    ['GET', /^\/api\/v1\/sync\/link$/, ({ query }) => {
      const v = validateDeviceIdParam(query.get('deviceId'), 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      const row = profileOf(v.value);
      const linkedAt = row && typeof row.linkedAt === 'number' ? row.linkedAt : null;
      return ok({ linked: linkedAt !== null, linkedAt });
    }],

    ['GET', /^\/api\/v1\/sync\/hydrate$/, ({ query }) => {
      const v = validateDeviceIdParam(query.get('deviceId'), 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      const daily = dailyRowsOf(v.value)
        .filter((r) => typeof r.puzzleId === 'number')
        .map((r) => ({
          puzzleId: r.puzzleId,
          foundCodes: Array.isArray(r.foundCodes) ? r.foundCodes : [],
          wrongCodes: Array.isArray(r.wrongCodes) ? r.wrongCodes : [],
          totalCount: typeof r.totalCount === 'number' ? r.totalCount : (r.foundCodes ?? []).length,
        }));
      const quiz = store.get('quizRecords', v.value, v.value);
      const profile = profileOf(v.value);
      return ok({
        daily,
        records: (quiz && isObject(quiz.records) && quiz.records) || {},
        nickname: nicknameOf(v.value),
        syncBlob: profile && isObject(profile.syncBlob) ? profile.syncBlob : null,
      });
    }],

    ['POST', /^\/api\/v1\/sync\/claim\/token$/, ({ body, origin }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const v = validateDeviceIdParam(parsed.value.deviceId, 'invalid_deviceId');
      if (!v.ok) return bad(v.error);
      const token = signToken({ secret: OFFLINE_CLAIM_SECRET, payload: { deviceId: v.value, scope: 'claim' }, now: now() });
      // Production points local requests at their own origin, too.
      const claimUrl = `${origin}/profile/sync/?claim=${encodeURIComponent(token)}`;
      return ok({ token, claimUrl, qrSvg: PLACEHOLDER_QR_SVG });
    }],

    ['POST', /^\/api\/v1\/sync\/claim\/redeem$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const claim = checkClaim(parsed.value.token);
      if (!claim.ok) return bad(claim.error);
      const targetDeviceId = claim.payload.deviceId;
      return ok({ targetDeviceId, targetNickname: nicknameOf(targetDeviceId) });
    }],

    ['POST', /^\/api\/v1\/sync\/preview$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const claim = checkClaim(parsed.value.claimToken);
      if (!claim.ok) return bad(claim.error);
      const target = claim.payload.deviceId;
      const sv = validateDeviceIdParam(parsed.value.sourceDeviceId, 'invalid_sourceDeviceId');
      if (!sv.ok) return bad(sv.error);
      const source = sv.value;
      if (source === target) return ok({ sameDevice: true, daily: null, profile: null });
      const dailyConflict = countDailyConflicts({ targetRows: dailyRowsOf(target), sourceRows: dailyRowsOf(source) });
      return ok({
        sameDevice: false,
        daily: dailyConflict.count > 0
          ? { count: dailyConflict.count, samplePuzzleIds: dailyConflict.puzzleIds.slice(0, 6) }
          : null,
        profile: detectProfileConflict({ targetRow: profileOf(target), sourceRow: profileOf(source) }),
      });
    }],

    ['POST', /^\/api\/v1\/sync\/merge$/, ({ body }) => {
      const parsed = parseJson(body);
      if (!parsed.ok) return bad('invalid_json');
      if (!isObject(parsed.value)) return bad('invalid_body');
      const claim = checkClaim(parsed.value.claimToken);
      if (!claim.ok) return bad(claim.error);
      const targetDeviceId = claim.payload.deviceId;
      const sv = validateDeviceIdParam(parsed.value.sourceDeviceId, 'invalid_sourceDeviceId');
      if (!sv.ok) return bad(sv.error);
      const sourceDeviceId = sv.value;
      if (sourceDeviceId === targetDeviceId) return ok({ merged: true, noop: true });

      const resolutions = isObject(parsed.value.resolutions) ? parsed.value.resolutions : {};
      const t = now();
      const plans = [
        planDailyMerge({
          targetRows: dailyRowsOf(targetDeviceId), sourceRows: dailyRowsOf(sourceDeviceId),
          targetDeviceId, sourceDeviceId, primary: resolutions.daily === 'source' ? 'source' : 'target',
        }),
        planQuizMerge({
          targetRow: store.get('quizRecords', targetDeviceId, targetDeviceId),
          sourceRow: store.get('quizRecords', sourceDeviceId, sourceDeviceId),
          targetDeviceId, sourceDeviceId, now: t,
        }),
        planTttMerge({
          targetRows: store.find('tttPairs', (d) => d.deviceId === targetDeviceId),
          sourceRows: store.find('tttPairs', (d) => d.deviceId === sourceDeviceId),
          targetDeviceId, sourceDeviceId,
        }),
        planProfileMerge({
          targetRow: profileOf(targetDeviceId), sourceRow: profileOf(sourceDeviceId),
          targetDeviceId, sourceDeviceId, nicknameChoice: resolutions.nickname === 'source' ? 'source' : 'target', now: t,
        }),
      ];
      // Same order as the handler: every upsert, then every delete
      // (a delete of something already gone counts as done).
      let upserts = 0;
      let deletes = 0;
      for (const plan of plans) for (const op of plan.upserts) { store.upsert(op.container, op.doc); upserts += 1; }
      for (const plan of plans) for (const op of plan.deletes) { store.remove(op.container, op.partitionKey, op.id); deletes += 1; }
      return ok({ merged: true, upserts, upsertFailures: 0, deletes, deleteFailures: 0 });
    }],
  ];

  return {
    handle({ method, url, body, origin = '' }) {
      const { pathname, searchParams } = new URL(url, 'http://offline.invalid');
      let pathMatched = false;
      for (const [m, re, handler] of routes) {
        const match = re.exec(pathname);
        if (!match) continue;
        pathMatched = true;
        if (m !== method) continue;
        return handler({ params: match.slice(1), query: searchParams, body, origin });
      }
      if (pathMatched) return { status: 405, body: { error: 'method_not_allowed' } };
      return { status: 404, body: { error: 'not_available_offline' } };
    },
    /** Copies of every document in a container — for tests and debugging. */
    read(container) {
      return store.find(container);
    },
  };
}

// ---- helpers ---------------------------------------------------------------------------

/** @param {unknown} body @returns {ApiResponse} */
function ok(body) {
  return { status: 200, body };
}

/** @param {string} error @returns {ApiResponse} */
function bad(error) {
  return { status: 400, body: { error } };
}

/** @param {unknown} x @returns {x is Record<string, any>} */
function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/**
 * @param {string | undefined} text
 * @returns {{ ok: true, value: any } | { ok: false }}
 */
function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text ?? '') };
  } catch {
    return { ok: false };
  }
}
