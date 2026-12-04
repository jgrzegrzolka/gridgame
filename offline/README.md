# offline/

Mock data for **offline mode**: running the site locally with no access to the Azure subscription.

```powershell
npm run local-start                    # http://127.0.0.1:4290/daily/ opens in your browser
npm run local-start -- --port 5000     # another port
npm run local-start -- --no-open       # don't launch a browser
```

Only Node is needed: no `npm install`, Azure credentials, Functions Core Tools or Azurite. Stop it with Ctrl+C.

---

## 1. At a glance: what is mocked, what is not

| System | Normally (production / `npm run dev`) | In offline mode | Status |
|---|---|---|---|
| **Azure Blob Storage**: catalog container `styetanotherquiz/catalog` | Browser fetches `puzzles.json` etc. from the blob | Browser fetches the same files from `offline/catalog/` via the local server | 🟡 **Mocked** (static files, §3) |
| **Azure Functions**: `/api/*` | SWA-managed Functions (`api/src/functions/`) | Answered by `scripts/offlineApi.mjs`, in-process in the local server | 🟡 **Mocked**: all 21 routes (§4) |
| **Azure Cosmos DB**: database `yetanotherquiz` | Read and written by the Functions | No database. An in-memory stand-in for all 5 containers, seeded with made-up data from `offline/api/` | 🟡 **Mocked** (§4.2). Using a Cosmos DB emulator instead was investigated: see [COSMOS_EMULATOR.md](COSMOS_EMULATOR.md) |
| **Azure Static Web Apps**: hosting (or the SWA CLI emulator in `npm run dev`) | Serves the repo's static files | `scripts/offlineServer.mjs` serves the same files | 🔵 **Replaced** by a local static server (§5) |
| **Azure Application Insights**: browser telemetry | SDK loaded from `js.monitor.azure.com` (not on localhost) | Never loaded | ⚫ **Disabled** (not mocked) |
| **Azurite**: `AzureWebJobsStorage` | Needed by the Functions runtime | Not needed: there is no Functions runtime | ⚫ **Not used** |
| **PartyKit**: multiplayer WebSocket server (Cloudflare, not Azure) | `wss://…partykit.dev` in production, `ws://<host>:1999` locally | Still `ws://127.0.0.1:1999`. Nothing is listening there unless you start it | 🔴 **Not mocked** (§6) |
| **Cloudflare Turnstile** | Soft-disabled in every environment (`SKIP_TURNSTILE` in `daily/page.js`) | Same | ⚫ **Not used** |

Everything else is **real and unchanged**: all front-end code, `flags/countries.json`, `flags/metrics/*.json`, flag SVGs and `i18n/`. The mock API also runs the API's **real business logic**: request validation, document builders, merge planners, leaderboard ranking, stats aggregation and claim-token signing, all from the pure modules in `api/src/lib/` (§4). Only the thin I/O layer of each Azure Function is re-implemented, so responses have the production shape. Offline mode uses no npm packages at all (enforced by a test).

I verified it in a headless browser: every page of the site loads under `local-start` without a single request leaving `127.0.0.1`.

---

Why not the Cosmos DB emulator? The official emulator can't be obtained or run in the environment this was built in. A third-party emulator was prototyped, but the decision was to keep these mocks and add no dependencies. Full findings: [COSMOS_EMULATOR.md](COSMOS_EMULATOR.md).

## 2. How the application detects offline mode

The local server injects one tag into the `<head>` of every HTML page it serves:

```html
<meta name="yaq-mode" content="offline" />
```

`offlineMode.js` → `isOfflineMode()` looks for it. Only two front-end modules change behaviour:

| Module | Change in offline mode |
|---|---|
| `daily/catalogSource.js` | `catalogUrl()` / `fetchCatalog()` return `/offline/catalog/<name>.json` instead of the blob URL |
| `analytics/index.js` | `shouldSendTelemetry()` returns `false` whatever the host, so the App Insights SDK is never loaded |

The server also rewrites the `<link rel="preload">` hints that point at the blob (in `daily/index.html`, `archive.html`, `backlog/`, `ideas/`) to `/offline/catalog/`. Source files are never modified; the rewrite happens at serve time.

`/api/*` calls are relative URLs and need no switch: under `local-start` the local server answers them.

No committed HTML file contains the marker (enforced by `offlineMode.test.js`), so production and `npm run dev` can never enter offline mode.

---

## 3. Blob Storage mock: the daily catalog

| File | Mocks blob | Content |
|---|---|---|
| `catalog/puzzles.json` | `catalog/puzzles.json` | 8 puzzles dated 2026-06-06 (launch day) to 2026-06-13: 6 filter puzzles, 1 manual (#5 Danube countries), 1 superlative (#6 10 most populous countries) |
| `catalog/ideas.json` | `catalog/ideas.json` | 2 author ideas (shown on `/daily/ideas/`) |
| `catalog/parked.json` | `catalog/parked.json` | empty |
| `catalog/policy.json` | `catalog/policy.json` | single-use tokens `motif:union-jack`, `motif:weapon` |

Differences from the real catalog:
- **"Today's puzzle" is always #8.** The page shows the newest entry whose date has passed, and the mock catalog ends on 2026-06-13. It does not move forward with the calendar.
- **No future-dated entries**, so `/daily/backlog/` shows an empty list.
- **It never changes**: the mock has no midnight publishing.

Not affected by offline mode: `authoring/pull.mjs` and `authoring/push.mjs` always talk to the real blob.

---

## 4. Azure Functions + Cosmos DB mock: `/api/*`

`scripts/offlineApi.mjs` keeps an in-memory stand-in for the five Cosmos containers. It stores the **same documents** production stores, built by the same `api/src/lib/` functions. Every route is a thin re-implementation of its Azure Function around that store.

### 4.1 Every API route

| Route | Used by | Offline behaviour (real `api/src/lib` logic used) |
|---|---|---|
| `GET /api/health` | monitoring | 🟡 `{ ok: true }` |
| `GET /api/v1/daily/stats/{n}` | daily result screen | 🟡 Community stats over seeded plus session results (`aggregate`) |
| `POST /api/v1/daily/result` | daily finish | 🟡 Validated (`validateResult`), stored (`buildDailyResultDoc`). 204 first time, 409 on a repeat from the same device |
| `GET /api/v1/daily/me` | streak, achievements, every page's boot | 🟡 Always the fixed snapshot in `api/dailyMe.json` (see §4.3) |
| `GET /api/v1/whoami` | device-id recovery | 🟡 Always `{ deviceId: null }` (no durable cookie, see §4.3) |
| `GET /api/v1/profile` | nickname lookups | 🟡 Stored nickname, `nicknameAuto` (`deriveNicknameAuto`) |
| `PUT /api/v1/profile` | set nickname (`/profile/`) | 🟡 Validated, including moderation (`validateProfileBody`); stored (`buildProfileDoc`) |
| `POST /api/v1/profile/ensure` | first interaction on daily | 🟡 201 the first time per device, then 200 (`buildProfileDoc`) |
| `POST /api/v1/profile/sync-blob` | every page's boot | 🟡 Stored on the profile, keeping the nickname (`buildProfileDoc`); 100 KB cap → 413 |
| `POST /api/v1/profile/requestDeletion` | `/privacy/` | 🟡 Stamps `deletionRequestedAt` on the profile (`buildProfileDoc`). Nothing is actually deleted, as in production |
| `GET /api/v1/sync/hydrate` | every page's boot | 🟡 The device's daily results, quiz records, nickname and sync blob |
| `GET /api/v1/sync/link` | device-linking page | 🟡 Linked once a merge stamped `linkedAt` |
| `POST /api/v1/sync/claim/token` | device-linking page (device A) | 🟡 Signed 5-minute claim token (`signToken`) and a claim link on the local server. **The QR code is a made-up placeholder image** (see §4.4) |
| `POST /api/v1/sync/claim/redeem` | device-linking page (device B) | 🟡 Token verified (`verifyToken`: tampered / expired / wrong scope rejected) |
| `POST /api/v1/sync/preview` | device-linking page (device B) | 🟡 Overlapping daily puzzles and nickname conflict (`countDailyConflicts`, `detectProfileConflict`) |
| `POST /api/v1/sync/merge` | device-linking page (device B) | 🟡 Moves B's daily results, quiz records, tic-tac-toe records and profile onto A (`planDailyMerge`, `planQuizMerge`, `planTttMerge`, `planProfileMerge`), then deletes B's |
| `POST /api/v1/quiz/record` | flag quiz finish | 🟡 Personal best + attempts (`validateQuizRecord`, `mergeQuizRecord`), plus today's leaderboard row if it is a PB (`mergeDailyLeaderboard`) |
| `GET /api/v1/quiz/leaderboard/{key}` | flag quiz result screen | 🟡 Top 10 over the rolling 7 days, your rank in `you` (`dedupByDevice`, `cmpEntries`, `computeYou`, …). Seeded with made-up players |
| `POST /api/v1/ttt/result` | online tic-tac-toe | 🟡 Both players' head-to-head rows (`mergePairResult`, `mirrorOutcome`) |
| `GET /api/v1/ttt/result` | online tic-tac-toe | 🟡 The pair's counters, or the empty record |
| `POST /api/v1/dev/clear-local-rows` | dev toolbar "Clear Cosmos local rows" | 🟡 Deletes daily results tagged `local: true`, i.e. this session's; the seeds stay |

Any other `/api/…` path answers `404 { "error": "not_available_offline" }`. A known path with the wrong method answers `405`.

### 4.2 Cosmos DB containers (in memory)

| Container | Seeded with (made-up) | Written by |
|---|---|---|
| `dailyResults` | `api/dailyResults.json`: 15 fake players' results for puzzles #6, #7, #8 | `daily/result`, `sync/merge`, `dev/clear-local-rows` |
| `profiles` | nothing | `profile` (PUT), `profile/ensure`, `profile/sync-blob`, `profile/requestDeletion`, `sync/merge` |
| `quizRecords` | nothing | `quiz/record`, `sync/merge` |
| `tttPairs` | nothing | `ttt/result`, `sync/merge` |
| `dailyLeaderboards` | `api/quizLeaderboards.json`: 14 fake players, 17 entries on the two boards the quiz shows (11 on `countries:60s`, 6 on `countries:all`) | `quiz/record` |

Like production for localhost requests, everything written during the session is tagged `local: true`; the seeds are not. Seed leaderboard entries store `hoursAgo` instead of a date, so they always fall inside the 7-day window, whatever day you run it.

### 4.3 What the mock deliberately does *not* reproduce

- **`daily/me` never changes.** It is the fixed file `api/dailyMe.json` (streak 3, 7 played, …). Playing, setting a nickname or linking devices does not change it, so achievements based on it are never newly awarded.
- **No durable `gg_did` cookie**, so `whoami` never restores a device id.
- **No release-date check.** The real `daily/result` rejects puzzles not yet released (`not_released`); the mock accepts any puzzle id.
- No rate limiting, no Turnstile check, no response caching (`?fresh=1` has no effect).
- **State is in memory only.** Restarting `local-start` gives a clean slate. Nothing is ever written to `offline/`.

The browser's own `localStorage` (device id, scores, in-progress game) *does* persist between runs. It belongs to the origin `http://127.0.0.1:4290`, separate from `npm run dev`'s `localhost:4280`. Use the dev toolbar's **Reset browser** button (bottom-left of the daily page) to clear it.

### 4.4 The QR code on the device-linking page

Production draws a real, scannable QR code with the npm package `qrcode-svg`. Offline mode takes no npm dependencies, so `sync/claim/token` returns a **made-up placeholder image** labelled "offline mode". A phone could not reach the `127.0.0.1` server anyway. To link two "devices" offline, use two browsers (or a normal and a private window, since each has its own `localStorage`): on device A open `/profile/sync/`, expand **Could not scan QR?**, and open that link in device B within 5 minutes.

---

## 5. Local server vs. Azure Static Web Apps

`scripts/offlineServer.mjs` serves the repo root the way SWA does, with these differences:

- listens on `127.0.0.1` only (not reachable from other devices);
- `Cache-Control: no-store` on everything, so edits show on reload (`staticwebapp.config.json` headers are not applied);
- `?v=__BUILD__` placeholders are left as-is and files are not minified (same as `npm run dev`);
- never serves dot-folders (`.git`, `.catalog`, …) or the `api/` sources.

---

## 6. What works on each page

Every page loads, and every API call it makes is answered by the mock.

| Page | Offline |
|---|---|
| `/daily/` | ✅ Play puzzle #8 (or `?n=1…8`); result screen with community %, average, easiest/hardest, most common mistake, streak (fixed, §4.3) |
| `/daily/archive.html` | ✅ 8 puzzles |
| `/daily/ideas/` | ✅ Shows the 2 mock ideas |
| `/daily/backlog/` | ⚠️ Loads, but the list is empty (no future-dated mocks) |
| `/flagQuiz/` | ✅ Rounds play; personal bests are saved; "Top 10: 7 days" shows the made-up players plus you |
| `/profile/` | ✅ Set, change and clear a nickname; it persists across reloads and appears on the leaderboard for later rounds |
| `/profile/sync/` | ✅ Device linking between two browsers via the claim link (placeholder QR, §4.4), including the conflict wizard |
| `/privacy/` | ✅ "Request data removal" is accepted |
| `/`, `/findFlag/`, `/flagsdata/`, `/flagQuiz/stats/`, `/connect/` | ✅ Work (`/connect/` is the land-borders game; it needs no API) |
| `/ticTacToe/offline/`, `/ticTacToe/solo/` | ✅ Same-device play, no server |
| `/ticTacToe/` (online), `/flagParty/` | ⚠️ Pages load. Multiplayer needs a PartyKit server on `ws://127.0.0.1:1999`, which offline mode does not provide or mock. `npm run dev:party` in a second terminal (requires `npm install`) starts one, but that combination has not been tested. The head-to-head API (`ttt/result`) is mocked, but it is only reached once two players are connected, so it has been tested at API level only. |

---

## 7. Verify offline mode: `npm run verify:offline`

One command checks the whole offline setup in headless Chromium and returns **0** if everything passes, **1** if a check fails, or **2** if it could not run. A report explains the result either way.

```powershell
npm install                      # once: playwright-core is an existing devDependency
npm run verify:offline           # uses installed Google Chrome, else Microsoft Edge
npm run verify:offline -- --browser "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

What it checks (`scripts/verify-offline.mjs`):

1. **The server starts.** It runs the real `local-start` CLI on a free port (your own `local-start` on 4290 is not touched), and `/daily/` must answer 200 with the offline marker.
2. **Every API endpoint answers.** The list of routes is read from the **production** Azure Functions (`api/src/functions/`), so a new production route without a mock fails here. Every route is called with a valid request and must answer 2xx (404/405 = not mocked).
3. **Every page loads.** All 19 HTML pages open in headless Chromium with no HTTP error, no uncaught exception, no console error and no failed request. Key pages must also render their content (daily game, archive tiles, previews, quiz, achievements, device-link QR).
4. **No traffic leaves 127.0.0.1.** Every browser request and WebSocket is watched. Anything to another host is listed as a failure **and blocked**, so even on a machine with internet access a regression can't reach real Azure.
5. **The server is stopped** afterwards (its port must be closed), including on Ctrl+C.

Browser: `--browser <path>` or `$VERIFY_OFFLINE_BROWSER` if given; otherwise installed Google Chrome, then Microsoft Edge, then a Chromium installed with `npx playwright-core install chromium`. If none can start, it exits with 2 and says how to fix it.

The browser-free parts (route list, probes against a real server, page discovery, traffic classification, report and exit codes, server start/stop) run in `npm test` (`scripts/verify-offline.test.mjs`). The browser part only runs via this command.

---

## 8. Unaffected by offline mode

- **Production** and **`npm run dev`**: no page carries the marker, so they use the blob, Functions, Cosmos and App Insights as before. The deploy workflow strips this folder from the artifact (`.github/workflows/deploy.yml`, enforced by `offlineMode.test.js`).
- **Authoring scripts** (`authoring/pull.mjs`, `push.mjs`, …) always use the real blob.

### The test suite uses this folder too

`npm test` reads the catalog from `.catalog/` when it has been pulled (`node authoring/pull.mjs`, as CI does). Otherwise it falls back to `offline/catalog/` (`tooling/catalogDir.js`), so tests run without Azure access. As a result, the mock catalog must satisfy the same rules as the real one: drift, primary-clean, ambiguity, refinement and so on (`flags/daily.test.js`). `daily/difficulty.test.js` also expects #1 to be *Europe · cross · no coat of arms* and #3 to be *EU members*. `offline/api/*.json` is checked against the catalog and the real validators by `scripts/offlineApi.test.mjs`.

## 9. Editing the mocks

- Keep `n` sequential and `date` contiguous in `catalog/puzzles.json`.
- Keep each filter entry's `answers` equal to what its filter resolves to today.
- Keep every row in `api/dailyResults.json` consistent with its puzzle: found ⊆ answers, wrong ∉ answers, `totalCount` = number of answers, one row per (puzzle, device).
- Keep every entry in `api/quizLeaderboards.json` valid: a known `configKey` mode, a score the real validator accepts, a nickname that passes moderation (or `null`), `0 ≤ hoursAgo < 168`, and one entry per (player, board).
- Run `npm test`, then `npm run verify:offline`.
