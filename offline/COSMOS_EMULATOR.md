# Cosmos DB emulator: investigation report

**Question:** offline mode (`npm run local-start`) replaces Cosmos DB with a hand-written mock that only covers what the daily puzzle needs (see [README.md](README.md) §4). Can a Cosmos DB **emulator** be used in this environment instead?

**Date:** 2026-12-03. **Environment:** the sandbox this work was done in (details in §1).

> **Status / decision (after this report):** keep the hand-written mocks and add no dependencies. The mock has since been extended to all 21 API routes using the same pure `api/src/lib` modules. See [README.md](README.md) §4. The findings below are unchanged.

---

## Result in short

| | Outcome |
|---|---|
| **Official Azure Cosmos DB Emulator** (Microsoft) | ❌ **Not possible in this environment.** Its only distribution channels are blocked, and there is no container runtime or root access (§2). |
| **Azure Functions host** (`func`), needed to run the real API against any database | ❌ **Not possible here.** The npm installer downloads its binaries from a blocked Microsoft CDN (§2). Worked around in the prototype by calling the real handlers in-process. |
| **Third-party emulator `@vercel/cosmosdb-server`** (npm, MIT) | ✅ **Works, with one compatibility patch.** Unpatched: 18 of 21 API routes work, and the quiz leaderboard silently stays empty. With a ~25-line patch: all 21 routes work, and the daily puzzle, nickname and achievements work end-to-end in a browser (§3). |
| **Changes to the repository** | **None to the application.** This report is the only addition. All prototype code lives outside the repo (reproducible from the appendix). `npm run local-start` still uses the mock. |

I did **not** switch offline mode to the third-party server. It is not the Cosmos DB emulator you asked about: it needs a patch to behave like Cosmos, and it would add `npm install`, ~62 MB of dependencies and a Functions-host stand-in to a mode that currently needs only Node. The trade-off is yours to make; options are in §5.

---

## 1. Environment facts

| Check | Finding | How it was checked |
|---|---|---|
| OS / CPU / RAM | Ubuntu 24.04 VM, x86-64, 4 cores, 15 GB RAM, AVX2 | `uname`, `nproc`, `free`, `/proc/cpuinfo` |
| Privileges | non-root user, no `sudo` | `id`, `sudo -n` |
| Container runtime | none (`docker`, `podman`, `nerdctl`, `containerd` absent, no `/var/run/docker.sock`) | `which`, `ls` |
| Unprivileged user namespaces | available (`unshare -Ur` works), but `newuidmap`/`slirp4netns`/`fuse-overlayfs` are absent | `unshare`, `which` |
| Network | allow-list via DNS. **Reachable:** `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `archive.ubuntu.com`, `repo1.maven.org`. **Not resolvable:** `mcr.microsoft.com`, `registry-1.docker.io`, `aka.ms`, `packages.microsoft.com`, `download.docker.com`, `github.com`, `objects.githubusercontent.com`, `cdn.functions.azure.com`, `*.azureedge.net`, all Azure endpoints | `curl`, `getent hosts` |

---

## 2. Official Azure Cosmos DB Emulator: why it is not possible here

Microsoft ships the emulator in three forms. I could not consult Microsoft's docs from the sandbox (blocked), so the requirements below are from general knowledge. The blocking facts in the last column were verified.

| Form | Requires | Blocked by (verified here) |
|---|---|---|
| Windows installer (`aka.ms/cosmosdb-emulator`) | Windows 64-bit | Linux VM; `aka.ms` does not resolve |
| Linux container `mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:latest` | Docker (x64, ~2 CPU, ~2 GB RAM) | no container runtime, no root to install one, **`mcr.microsoft.com` does not resolve** |
| Linux container `…/azure-cosmos-emulator:vnext-preview` (new, lighter) | Docker | same: image host unreachable |

The image registry is the decisive blocker. Even if a rootless runtime were assembled (user namespaces exist; udocker/proot could be pip-installed), the image itself cannot be downloaded. No package on npm or PyPI redistributes the emulator (`npm view` / PyPI JSON API for `azure-cosmos-emulator`, `cosmosdb-emulator`, `cosmos-emulator`: all 404).

**Functions host.** The real API (`api/src/functions/*`) normally runs inside the Azure Functions host (`func`, from Azure Functions Core Tools). `npm install azure-functions-core-tools@4` fails in its postinstall:

```
attempting to GET "https://cdn.functions.azure.com/public/4.0.305552/Azure.Functions.Cli.linux-x64.4.15.1.zip"
```

which does not resolve here. So any emulator, official or not, has to be paired with a stand-in host (see §3.2).

---

## 3. Alternative tested: `@vercel/cosmosdb-server`

| | |
|---|---|
| What | "A Cosmos DB server implementation for testing your apps locally". A Node.js re-implementation of the Cosmos DB NoSQL REST API (databases, containers, items, SQL queries, UDFs). **Not made by Microsoft.** |
| Package | `@vercel/cosmosdb-server@1.0.1` (published 2026-04-02; previous 0.15.0, 2024-12-13; formerly `@zeit/cosmosdb-server`), MIT, Node ≥ 20 |
| Size | 6 direct deps, ~62 MB installed `node_modules` |
| Runs as | `cosmosdb-server -p 8081 [--no-ssl]`, or `createHttpServer()` / `createHttpsServer(opts)` in Node |
| Storage | **In memory only.** Empty on every start (verified: 0 databases after restart) |
| Footprint | starts in < 1 s, ~85 MB RSS |

Why it can work with this app: the API does not use the Azure SDK. It speaks Cosmos REST directly through `api/src/lib/cosmos.js` (HMAC master-key auth, `x-ms-*` headers, `fetch`). Any server that implements that protocol is a drop-in target; you only change the `COSMOS_CONN` connection string.

### 3.1 Experiment 1: the repo's Cosmos client against the server (HTTP)

The repo's unmodified `api/src/lib/cosmos.js` ran against the server. The database and the 5 production containers were created with their real partition keys (`dailyResults` `/puzzleId`, `profiles` `/id`, `quizRecords` `/id`, `tttPairs` `/deviceId`, `dailyLeaderboards` `/pk`).

| Operation (as used by the API) | Result |
|---|---|
| create database / containers with partition keys | ✅ |
| `insertDoc` (insert) | ✅ |
| `insertDoc` same id again → `conflict` (this is what makes `daily/result` answer 409) | ✅ |
| `insertDoc` with `upsert`, and the overwrite is read back | ✅ |
| `queryDocs` single-partition, `@param` parameters, projection | ✅ when the `WHERE` filters on the partition-key field. ❌ otherwise (see gap G1) |
| `queryDocs` cross-partition | ✅ |
| `SELECT VALUE COUNT(1)` aggregate | ✅ |
| continuation-token paging | ✅ when the client requests a page size (`x-ms-max-item-count: 100` → 3 pages, 250 unique docs). By default the server returns everything in one page (gap G3) |
| `deleteDoc`, and delete of a missing doc → `not_found` | ✅ |
| request with a **wrong signature** | ⚠️ accepted (HTTP 200): auth is not verified (gap G2) |

### 3.2 Experiment 2: every real API handler against the server

With no `func` host available, a ~50-line harness stands in for it. It loads the **real** `api/src/index.js` with the **real** `@azure/functions@4.16.0` package, captures every `app.http(...)` registration (including the repo's own `httpHandler` wrapper), and invokes the handlers with genuine `HttpRequest` / `InvocationContext` objects. A driver then called all 21 routes in a realistic sequence.

| Route | Unpatched server | Patched server (§3.3) |
|---|---|---|
| `GET /api/health` | ✅ 200 | ✅ |
| `POST /api/v1/daily/result` (first / repeat / unreleased puzzle) | ✅ 204 / 409 / 400 `not_released` | ✅ |
| `GET /api/v1/daily/stats/{n}` | ✅ real aggregate | ✅ |
| `GET /api/v1/daily/me` | ⚠️ 200 but `partial: true`: the tic-tac-toe slice fails (G1) | ✅ complete |
| `POST /api/v1/profile/ensure` | ✅ 201 then 200 | ✅ |
| `PUT /api/v1/profile` / `GET /api/v1/profile` | ✅ nickname stored and read back | ✅ |
| `POST /api/v1/profile/sync-blob` / `GET /api/v1/sync/hydrate` | ✅ round-trip | ✅ |
| `GET /api/v1/whoami` (without / with `gg_did` cookie) | ✅ `null` / restored id | ✅ |
| `POST /api/v1/quiz/record` | ✅ 204, **but the leaderboard write is silently skipped** (G1; the handler treats it as best-effort) | ✅ written |
| `GET /api/v1/quiz/leaderboard/{key}` | ⚠️ 200 with an empty board | ✅ ranked correctly (55 above 50; an improved score replaces the old one) |
| `POST /api/v1/ttt/result` | ❌ 500 (G1) | ✅ 204 |
| `GET /api/v1/ttt/result` | ❌ 500 (G1) | ✅ per-pair counters |
| `POST /api/v1/sync/claim/token` → `claim/redeem` → `sync/preview` → `sync/merge` → `GET sync/link` | ✅ full device-linking flow | ✅ |
| `POST /api/v1/dev/clear-local-rows` | ✅ deletes `local: true` rows | ✅ |
| `POST /api/v1/profile/requestDeletion` | ✅ 204 | ✅ |

The server also reproduced production behaviour that the hand-written mock skips: the **composite-index requirement**. The leaderboard's multi-field `ORDER BY` fails with HTTP 400 until the container is created with `infra/dailyLeaderboards-index-policy.json`, exactly as on real Cosmos. The API's real **rate limiter** (5 results/min/IP) and **release-date check** also applied, because the real handlers ran.

**Partition scoping verified**, not just "no error". Device X recorded 2 wins and device Z 1 loss against the same opponent. Each saw only its own counters, and `daily/me` reported `tttGamesPlayed` 2 for X and 1 for Z.

### 3.3 Compatibility gaps found

| # | Gap | Effect on this app | Workaround |
|---|---|---|---|
| **G1** | Single-partition queries **ignore the `x-ms-documentdb-partitionkey` header**. The server demands the partition-key field in the SQL `WHERE` (otherwise 400 `missing partition keys`) and never scopes results to the header's partition. Real Cosmos scopes by the header. | Every query on `tttPairs` (pk `/deviceId`, queries filter `c.id` or nothing) and the `dailyLeaderboards` read in `quizRecord` (pk `/pk`, filters `c.id`): the 2 TTT routes fail, `daily/me` is partial, leaderboard writes are silently lost. | A ~25-line runtime patch (appendix A.2) that scopes the query to the header's partition. With it, everything passes. |
| **G2** | The HMAC signature is **not verified**. | A bug in `signRequest` would go unnoticed locally. The unit tests in `api/src/lib/cosmos.test.js` remain the guard. | none needed for local use |
| **G3** | Default page size is "everything". Real Cosmos pages by default. | The client's continuation loop is only exercised when a page size is requested. | none needed; paging itself works |
| **G4** | The bundled TLS certificate **expired on 2021-01-28** and has no SAN for localhost, so default HTTPS mode fails (`CERT_HAS_EXPIRED`). | Cannot use the default HTTPS mode as shipped. | Either `--no-ssl` (plain HTTP on localhost, used in the experiments), or a freshly generated cert plus `NODE_EXTRA_CA_CERTS`. The latter was verified with TLS verification still on. `NODE_TLS_REJECT_UNAUTHORIZED=0` was **not** used. |
| **G5** | In-memory only. | Data is lost on restart; needs seeding each start. | seed on start (done in Experiment 3) |
| **G6** | Not an official product. Fidelity is only as good as its re-implementation. | Behaviour may differ from real Cosmos in untested corners (see §4). | — |

### 3.4 Experiment 3: end-to-end in a real browser

A throwaway prototype server on port 4391 sent `/api/*` to the real handlers (harness), backed by the patched server. All other requests were proxied to `npm run local-start`, so the page was still in offline mode and the **catalog still came from the blob mock**. Community results were seeded by POSTing `offline/api/dailyResults.json` through the real `daily/result` handler, so stored documents have the exact production shape. Headless Chromium then did the following:

| Step | Observed |
|---|---|
| play daily #8, 4/8 found, 1 wrong, give up | result screen: `4/8 · average: 5.2` (= 8 seeded players + this one, computed by the real aggregator from the emulator), easiest/hardest, most-common-mistake rail |
| streak line | hidden, correctly: the real `daily/me` computed streak = 1 from the stored row (the UI shows ≥ 2). The mock always says 3. |
| reload (revisit path) | result repainted from stored record plus emulator stats |
| `/profile/`: set nickname "Tester", Save | `PUT /api/v1/profile` → 204 (the mock answers 405). Document stored in `profiles`. |
| achievements | "First Daily", "Honest Attempt", "Identified" unlocked from real data. The mock's fixed snapshot can never award one. |
| emulator contents afterwards | `dailyResults`: `{ id: "8:<deviceId>", puzzleId: 8, foundCodes: […4], wrongCodes: ["at"], totalCount: 8, durationMs, submittedAt, v: 1, local: true }`. `profiles`: `{ nickname: "Tester", nicknameAuto: false, … }` |
| network / console | no request left `127.0.0.1`; no console errors |

---

## 4. What was tested, and what was not

**Tested (in this sandbox):**
- Availability of the official emulator and of `func` through every channel listed in §1–2.
- `api/src/lib/cosmos.js` against `@vercel/cosmosdb-server`: all operations in §3.1, over HTTP and over HTTPS with a trusted self-signed cert.
- All 21 API routes through the real handlers, unpatched and patched (§3.2), including conflict, release-date, rate-limit and index-policy behaviour, and partition isolation for `tttPairs`.
- Browser end-to-end for the daily puzzle (play, finish, revisit), the profile nickname, and achievements (§3.4).
- Restart behaviour (data lost), start-up time and memory.

**Not tested:**
- **The official emulator itself**, in any form (it could not be obtained here). So its compatibility with `cosmos.js` and with the `infra/` index policy is unverified. Expected to be high (it is the reference implementation), but unproven.
- **The real Azure Functions host (`func`)**. The harness mimics route registration and request/response mapping, but not host features: `host.json` settings, the `api/` route prefix configuration, cookie serialization by the host, and worker behaviour. Cookies were passed through as raw `Set-Cookie` headers.
- Browser flows for: flag-quiz rounds (record + leaderboard were tested only at API level), online tic-tac-toe (TTT routes API-level only; PartyKit not run), device linking via the UI (API-level only), the privacy deletion UI (API-level only).
- Behaviour under concurrency or load, TTL expiry (`defaultTtl` on `dailyResults`/`dailyLeaderboards`), Cosmos RU/throttling (429 from Cosmos), large documents, and ETag/optimistic concurrency.
- Whether `@vercel/cosmosdb-server` matches real Cosmos for SQL constructs beyond those the API uses.
- Azurite (the official Azure **Storage** emulator, on npm and already in `devDependencies`) for the **blob** side. Out of scope for this question and not tried. The catalog remained the static mock throughout.
- Anything on Windows or macOS.

---

## 5. Options

| Option | What it takes | Gains | Costs / risks |
|---|---|---|---|
| **A. Keep the current mock** (status quo) | nothing | zero dependencies, no `npm install`, deterministic fixtures, fully covered by tests | only daily-page routes; fixed player snapshot; no leaderboard / nickname / TTT / linking |
| **B. Add an opt-in "emulated API" mode using `@vercel/cosmosdb-server`** (e.g. `npm run local-start -- --cosmos`) | dev-dependency on the server plus `@azure/functions` in the root; the G1 patch; the handler harness (replacing `scripts/offlineApi.mjs` for that mode); a container-setup script (partition keys plus index policy; none exists in the repo today, since infra is created with `az` by hand); seeding; tests for all of it | the **real API code** runs offline: all 21 routes, real streaks/achievements/leaderboards, real validation and rate limits | `npm install` required; ~62 MB; a third-party, non-Microsoft emulator with a runtime patch that must be re-checked on upgrades; harness ≠ real `func` host |
| **C. Official emulator on a developer machine** (not here) | Windows emulator or Docker image, `func` (already a README prerequisite), `COSMOS_CONN` pointed at it, the emulator's cert trusted via `NODE_EXTRA_CA_CERTS`, the same container-setup script as B | reference-fidelity Cosmos; would replace the README's "local dev hits prod Cosmos" trade-off | can't be built or tested in this environment; heavier (Windows or Docker); separate from `local-start` |

If you choose B or C, the container-setup script (§A.1) is the shared first step and is useful either way.

---

## Appendix: reproduce the prototype

All files lived in a scratch folder outside the repo. `REPO` is the path to this repository.

```sh
mkdir cosmos-proto && cd cosmos-proto && npm init -y
npm install @vercel/cosmosdb-server@1.0.1 @azure/functions@4.16.0 qrcode-svg@1
```

### A.1 `setup-db.cjs`: database and containers as in production

```js
const REPO = process.env.REPO;
const cosmos = require(`${REPO}/api/src/lib/cosmos.js`);
// The well-known, public Cosmos emulator key (not a secret).
const KEY = 'C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEHLM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPMbIZnqyMsEcaGQy67XIw/Jw==';
const CONTAINERS = { dailyResults: '/puzzleId', quizRecords: '/id', profiles: '/id', tttPairs: '/deviceId', dailyLeaderboards: '/pk' };
async function setupDb(endpoint, db = 'yetanotherquiz') {
  const rest = async (path, body, type, link) => {
    const date = new Date().toUTCString();
    const r = await fetch(`${endpoint}${path}`, { method: 'POST', body: JSON.stringify(body), headers: {
      'content-type': 'application/json', 'x-ms-date': date, 'x-ms-version': cosmos.COSMOS_API_VERSION,
      authorization: cosmos.signRequest('POST', type, link, date, KEY) } });
    if (![201, 409].includes(r.status)) throw new Error(`${path}: HTTP ${r.status}`);
  };
  await rest('dbs', { id: db }, 'dbs', '');
  const POLICY = JSON.parse(require('fs').readFileSync(`${REPO}/infra/dailyLeaderboards-index-policy.json`, 'utf8'));
  for (const [id, p] of Object.entries(CONTAINERS)) {
    const body = { id, partitionKey: { paths: [p], kind: 'Hash' } };
    if (id === 'dailyLeaderboards') body.indexingPolicy = POLICY; // required for the leaderboard ORDER BY
    await rest(`dbs/${db}/colls`, body, 'colls', `dbs/${db}`);
  }
  return `AccountEndpoint=${endpoint};AccountKey=${KEY};`;
}
module.exports = { setupDb, KEY };
```

### A.2 `patched-server.cjs`: fix for gap G1 (honour the partition-key header)

```js
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();
const base = '@vercel/cosmosdb-server/lib';
const qd = require(`${base}/handler/query-documents`);   // must load before the router captures it
const Items = require(`${base}/account/items`).default;

const original = qd.default;
qd.default = (account, req, res, params) => {
  const header = req.headers['x-ms-documentdb-partitionkey'];
  const cross = String(req.headers['x-ms-documentdb-query-enablecrosspartition'] || '').toLowerCase() === 'true';
  if (cross || !header) return original(account, req, res, params);
  const coll = account.database(params.dbId).collection(params.collId).read() || {};
  const path = ((coll.partitionKey || {}).paths || [])[0];
  if (!path) return original(account, req, res, params);
  const value = JSON.parse(header)[0];
  req.headers['x-ms-documentdb-query-enablecrosspartition'] = 'True';        // skip the WHERE check…
  return scope.run({ path, value }, () => original(account, req, res, params)); // …and scope instead
};
const query = Items.prototype.query;
Items.prototype.query = function (params, opts) {
  const s = scope.getStore();
  if (!s) return query.call(this, params, opts);
  const segs = s.path.split('/').filter(Boolean);
  const saved = this._data;
  this._data = new Map([...saved].filter(([, item]) => segs.reduce((o, k) => (o == null ? o : o[k]), item.read()) === s.value));
  try { return query.call(this, params, opts); } finally { this._data = saved; }
};
module.exports = require(base);
// start: require('./patched-server.cjs').createHttpServer().listen(8081, '127.0.0.1')
```

### A.3 `harness.cjs`: in-process stand-in for the Functions host

```js
const { app, HttpRequest, InvocationContext } = require('@azure/functions');
function loadApi({ cosmosConn }) {
  process.env.COSMOS_CONN = cosmosConn;
  process.env.TURNSTILE_SECRET = '';                       // the handlers' documented skip branch
  process.env.PASSKEY_HMAC_SECRET ||= 'local-only-test-secret-0123456789abcdef';
  const routes = [];
  app.http = (name, options) => {                          // patched BEFORE index.js wraps it
    const names = [];
    const re = new RegExp('^/' + `api/${options.route ?? name}`.replace(/\{(\w+)\}/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
    routes.push({ name, methods: options.methods ?? ['GET'], re, names, handler: options.handler });
  };
  require(`${process.env.REPO}/api/src/index.js`);
  return routes;
}
function createDispatcher(routes) {
  return async ({ method, url, body, headers = {} }) => {
    const u = new URL(url); let pathHit = false;
    for (const r of routes) {
      const m = r.re.exec(u.pathname); if (!m) continue; pathHit = true;
      if (!r.methods.includes(method)) continue;
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
      const req = new HttpRequest({ method, url: u.href, headers, params, body: body === undefined ? undefined : { string: body } });
      try {
        const res = (await r.handler(req, new InvocationContext({ functionName: r.name, invocationId: 'local' }))) ?? { status: 204 };
        const out = { status: res.status ?? 200, headers: { ...(res.headers ?? {}) } };
        if (res.jsonBody !== undefined) { out.body = JSON.stringify(res.jsonBody); out.headers['content-type'] = 'application/json; charset=utf-8'; }
        else if (res.body !== undefined) out.body = String(res.body);
        return out;
      } catch { return { status: 500, headers: { 'content-type': 'application/json' }, body: '{"error":"server_error"}' }; } // wrapper throws on >= 500
    }
    return { status: pathHit ? 405 : 404, headers: {}, body: '' };
  };
}
module.exports = { loadApi, createDispatcher };
```

Run with `REPO=<path> NODE_PATH=$PWD/node_modules node <script>` so the repo's `api/` code resolves `@azure/functions` from the scratch folder, without installing anything into the repo. For HTTPS: generate a cert with `openssl req -x509 -newkey rsa:2048 -nodes -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" …`, pass it to `createHttpsServer({ key, cert })`, and start the client with `NODE_EXTRA_CA_CERTS=<cert>`.
