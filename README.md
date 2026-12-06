# gridgame

Static-site country-flag puzzles (daily, find-all, quiz, tic-tac-toe) with a small Azure Functions API for daily-puzzle stats. Lives at <https://www.yetanotherquiz.com>.

## Setup (one-time)

1. Install **Azure Functions Core Tools v4** as a system tool (npm install is unreliable on Node 20+; use winget):
   ```powershell
   winget install Microsoft.Azure.FunctionsCoreTools
   ```
   Verify in a fresh PowerShell: `func --version` should print `4.x`.
2. Install npm deps at the repo root **and** inside `api/`:
   ```powershell
   npm install
   cd api
   npm install
   cd ..
   ```
3. Create your local env file:
   ```powershell
   cp api/local.settings.json.example api/local.settings.json
   ```
   Fill in `COSMOS_CONN` from the Azure Portal → `swa-yetanotherquiz` → Environment variables (or `az staticwebapp appsettings list -n swa-yetanotherquiz -g rg-yetanotherquiz --query properties.COSMOS_CONN -o tsv`). Leave `TURNSTILE_SECRET` empty — the handler's skip-when-unset branch accepts any token locally. Keep `AzureWebJobsStorage` as the example ships it (`UseDevelopmentStorage=true`) — it points the runtime at Azurite, which `npm run dev` boots for you. `local.settings.json` is gitignored.

> **Heads up:** the local Functions runtime talks to **real prod Cosmos** by default — writes you make locally land in shared rows (they're tagged `local: true` server-side so the stats aggregator filters them out, but they still take up space). Fine for tiny traffic; see [CLAUDE.md](CLAUDE.md) for the longer trade-off. The dev reset toolbar (below) cleans them up.

## Run locally

```powershell
npm run dev
```

Opens at <http://localhost:4280/>. Boots SWA emulator + Azurite (local Azure Storage emulator) + the PartyKit dev server (`ws://localhost:1999/`, used by tic-tac-toe online) together via `concurrently`; log lines are prefixed `[swa]` / `[azurite]` / `[party]`. Ctrl+C stops all three.

Opening the HTML files via `file://` won't work — `fetch()` needs HTTP.

Narrower modes if you don't need everything:

- `npm run dev:swa` — site + API + Azurite, no PartyKit. Use this for daily/flagQuiz work; saves the partykit-dev memory.
- `npm run dev:api` — Functions only at `http://localhost:7071/api/*`. Does **not** start Azurite; run `npm run dev:azurite` in another terminal first if you want quiet logs.
- `npm run dev:party` — PartyKit only at `ws://localhost:1999/`. Use this for TTT-server-only work.

### Run offline (no Azure access)

```powershell
npm run local-start
```

Starts a dependency-free local server at <http://127.0.0.1:4290/> and opens today's daily puzzle (`/daily/`) in your browser. No Azure subscription, credentials, Functions Core Tools, Azurite or even `npm install` needed. The pages detect offline mode (the server marks them) and never touch Azure: the daily catalog comes from the committed mocks in [`offline/catalog/`](offline/README.md), `/api/*` is answered by a local mock fed from `offline/api/`, and Application Insights stays off. Options: `-- --port <n>`, `-- --no-open`.

To check the whole offline setup in headless Chromium (server, every API endpoint, every page, no traffic outside 127.0.0.1), run `npm run verify:offline` (needs `npm install` and Chrome/Edge, or `-- --browser <path>`). It exits 0 on success.

`npm run dev` and production are unaffected and keep using Azure as before. `npm test` also runs offline: without a pulled `.catalog/` it falls back to `offline/catalog/`. Details in [offline/README.md](offline/README.md).

### Dev reset toolbar

On the daily + archive pages a small yellow toolbar appears bottom-left **only when the hostname is `localhost` / `127.0.0.1` / `::1`**. Two buttons:

- **Reset browser** — clears the five daily-flow localStorage keys (`gridgame.deviceId`, `gridgame.submittedPuzzles`, `daily.scores`, `gridgame.ideas.reviewed`, `gridgame.nickname`) and reloads. Use it to replay puzzles cleanly without 409s.
- **Clear Cosmos local rows** — deletes every `dailyResults` doc tagged `local: true` from prod Cosmos. The endpoint is server-gated to localhost-only (refuses 403 elsewhere), so the button is safe.

Both are no-ops in prod — the hostname gate ensures the toolbar never renders, and the endpoint refuses even if hit directly.

For deeper notes (Azurite trade-offs, why we don't use `@azure/cosmos`, how routes register, etc.) see [CLAUDE.md → "Local development"](CLAUDE.md) and the "API / Azure Functions" section above it.

## Connect: regions

At `/connect/` the player joins two countries over land by typing the countries in between. Before the first guess they can pick a **region** from a row of pills: World, Europe, Asia, Africa, North America, South America.

- **World** (the default) deals any pair joined by land, as the game always did.
- **Any other region** deals a pair where the start, the end and every country on the shortest route are in that region (continents come from `flags/countries.json`). A pair whose shortest route leaves the region, or ties with one that does, is never dealt. The rules live in `flags/connect.js` (`puzzlePairs` / `randomPuzzle` with `within`) and `connect/regionChoice.js`.
- **Oceania has no pill.** Its only land border (Papua New Guinea and Indonesia) leads into Asia, so no Oceania puzzle exists. A hand-typed `?region=oceania` plays World.
- **The choice is in the address** (`/connect/?region=europe`), so Play again keeps it. A picked region is also **remembered** on the device (`localStorage` key `gridgame.connect.lastRegion`): opening `/connect/` without `?region=` plays it again. A `?region=` in the address always wins; with nothing saved, or a saved value that is not a region, it is World.
- **The region stays in view** once the chooser is gone: the game title reads `Europe · Portugal → Poland`, the result screen has a `Region: Europe` line and the browser tab reads `Europe · Yet Another Quiz: Connect the Countries`. All of it is in English and Polish and follows a language switch mid-game. A World game shows no region anywhere.

### Verify it

```powershell
npm install                                          # or: npm install --ignore-scripts (see below)
npm test                                             # unit tests: every possible pair of every region, exhaustively
npm run verify:connectgame                           # a real headless browser, no Azure needed
npm run verify:connectgame -- --games-per-region 10  # more games per region (default 3, up to 50)
```

`verify:connectgame` starts the offline server, plays the game in headless Chromium and stops the server again. Among its checks it clicks every region pill the chooser shows and plays a few games in each, giving each one up. For every game it checks that the start, the end and every country on the shortest route shown on the result screen are in that region, that the route is a real shortest land route, and that the title names the region. It prints one line per region, for example:

```
  ✔ Region Europe: 3 games, every start, end and shortest-route country in Europe: Denmark → Albania (7), Croatia → Vatican City (4), Poland → Switzerland (3)
  ✘ Region Asia: game 1 (China → Burundi): end Burundi (bi) is in Africa, not Asia; ...
```

It also checks the chooser itself (no Oceania pill, Play again keeps the region, Polish names), the remembered region, and the region shown in the title, the result and the tab. Exit code 0 means every check passed, 1 a check failed, 2 it could not run. It needs Chrome, Edge or Playwright's Chromium (`npx playwright-core install chromium`), or a path: `npm run verify:connectgame -- --browser <path>`. The browser games are a random sample; the exhaustive proof over every pair is the unit tests in `flags/connect.test.js` and `connect/regionChoice.test.js`. If `npm install` fails while building `keytar` (a native dependency of the Static Web Apps CLI that needs to download Node headers), `npm install --ignore-scripts` is enough for `npm test`, `npm run typecheck` and both `verify:*` scripts.
