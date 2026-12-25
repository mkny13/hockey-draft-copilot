# Agent instructions — Fantasy Hockey Draft Game Theory Co-Pilot

Shared conventions for any AI tool (Claude Code, Mahler agents, etc.) working in this repo.
`CLAUDE.md` points here — keep this file as the single source of truth.

## What this is

A live, high-contrast fantasy hockey drafting co-pilot for macOS that pairs aggregate player projections (DtZ, DFO, Apples & Ginos) with real-time game theory decision analysis on the clock.
See [README.md](README.md) for full system overview.

## Build and Verify

```bash
npm install          # first run in a fresh clone or worktree; test_sync.js and test_app.js require jsdom
npm test             # full suite via scripts/run_tests.js: engine, data, server API, draft-room sync (jsdom), app UI (jsdom), mock-draft regression, docs guard (~20s)
npm run test:quick   # engine + data only
```

- Runs with a bounded worker pool via `scripts/run_tests.js` (default `TEST_JOBS` or `Math.min(4, Math.max(1, os.cpus().length))`; set `TEST_JOBS=1` for sequential live-streamed output) with Node.js built-in `assert`; `jsdom` is the only dev dependency. Supports subsets (`node scripts/run_tests.js <files>`), per-file timing, slow test warnings (`TEST_SLOW_MS`), and per-file timeouts (`TEST_TIMEOUT_MS`, default 120000ms). Full suite covers `test/test_gametheory.js`, `test/test_data.js`, `test/test_server.js`, `test/test_sync.js`, `test/test_app.js`, `test/test_mock_draft.js`, `test/test_docs.js`, `test/test_mcp.js` (the `mcp/lib/` NHL stats MCP logic, offline from `test/fixtures/mcp/`), `test/test_live_data_guard.js` (the live-data guard: server pick ingestion against a synthetic draft state — canonical-name matching, duplicate rejection, pick-number contiguity, `pickHistoryIntegrity` accuracy, and `/api/repair-pick` backfill without advancing `currentPick`; the matching draft-room fixture, a wrapper holding the Available Players list, lives in `test/test_sync.js`), and `test/test_runner.js` (the runner guards: leaked handles, leftover temp/repo files and timing-budget overruns, against throwaway fixture test files; also checks `test/timing_budget.json` covers every test file and every `HANDLE_LEAK_ALLOWLIST` entry has a reason), and `test/test_dependencies.js` (dependency vetting guard: verifies all non-baseline lockfile packages match `docs/dependency-vetting.json`, validates UTC version publication dates rather than package creation dates, and asserts zero advisories on vetted packages via programmatic `npm audit`).
- Strategy check: `node scripts/mock_draft.js --slots 1-8 --sims 12` (engine vs a pure-ADP drafter). Rerun it after any change to `gametheory.js` decision logic; `test/test_mock_draft.js` guards the basics.
- Extension smoke check (requires Chrome/Chromium, not part of `npm test`): `node scripts/smoke_extension.js` (loads `yahoo-sync/` unpacked via CDP, verifies the service worker starts, and opens `popup.html`).
- MCP server smoke check (requires `npm ci --prefix mcp`, not part of `npm test`): `npm run smoke:mcp` (`scripts/smoke_mcp.js` spawns `node mcp/server.js` over stdio and verifies registered tools match `mcp/lib/tools.js`).
- Tests never read the live `draft_state.json` (the server tests use a temp file via `DRAFT_STATE_FILE`).

## Verifying a change

- Run `npm install` first in a fresh clone or worktree; without `jsdom`, `test_sync.js` and `test_app.js` fail.
- Run the full `npm test` and check that its `--- Test Summary ---` block shows `pass` for all eleven files before calling anything done. A `TIMEOUT` / `timeout` line from `scripts/run_tests.js` is a failure, not a slow pass.
- A subset run (`node scripts/run_tests.js <file>`) is for iteration only; it is not evidence that the suite passes.
- After any `public/js/gametheory.js` decision-logic change, also rerun the strategy check above (`node scripts/mock_draft.js --slots 1-8 --sims 12`).
- `npm test` cannot prove `yahoo-sync/` works in the real draft room (jsdom is not Chrome); see Extension changes under Conventions.

## Claude Code automations

- **Live-data guard:** `.claude/hooks/block_live_data.py` (PreToolUse hook wired in `.claude/settings.json`, covering file edits and `Bash` commands) protects live draft data from edits, writes, and removals; `test/test_live_data_guard.js` plus the wrapper-with-available-list fixture in `test/test_sync.js` lock in the ingestion guards, so off-board, repeated, or gapped picks surface in `pickHistoryIntegrity` instead of slipping through.
- **`api-reviewer` subagent:** `.claude/agents/api-reviewer.md`. Run it after any change to `server.js` endpoints or `yahoo-sync/`; it checks origin enforcement on non-GET requests and WebSocket handshakes, body-size limits, `pickHistoryIntegrity` upkeep on pick/undo/repair, and that no endpoint leaks draft state to foreign origins. It is read-only and reports findings.

## Test seams

- `DRAFT_STATE_FILE` (`server.js`): `test/test_server.js` spawns the real server against a temp state file, so tests never touch the live `draft_state.json`.
- `window.__COPILOT_SCAN_MS` and `window.__copilotScanInterval` (`yahoo-sync/content.js`): let jsdom set the scan cadence and clear the scan loop so the harness can exit.
- `window.__COPILOT_RETRY_MS` (`yahoo-sync/content.js`): overrides the pending-pick queue flush and retry delay.
- `window.__COPILOT_CLOCK_HOLD_MS` (`yahoo-sync/content.js`): overrides the 4000ms clock-header disagreement hold before correcting `currentPick`.
- Timer and observer handles in `yahoo-sync/content.js`, so a harness can clear them: `window.__copilotScanTimer` (debounced scan), `window.__copilotTabRescanTimer` (rescan after switching the draft-room tab), `window.__copilotPendingRetryTimer` (pending-pick retry), `window.__copilotAutoDraftClearTimer` (auto-draft search-clear delay), `window.__copilotWsReconnectTimer` (WebSocket reconnect), and `window.__copilotObserver` (the `MutationObserver`). `window.__copilotScanCount` counts completed scans.
- `healthCheckInterval` (`yahoo-sync/background.js`): the named 5-second health `setInterval` handle, so it can be stopped. `checkHealth()` skips the network call when no ESPN or Yahoo draft tab is open.
- `__fetchMode` (the jsdom `fetch` stub in `test/test_sync.js`): `'fail'` (or a function returning it) drives failure-path tests.
- `TEST_TIMEOUT_MS` / `TEST_SLOW_MS` / `TEST_JOBS` (`scripts/run_tests.js`): per-file kill limit, slow-test warning threshold, and worker-pool concurrency (defaults to `Math.min(4, Math.max(1, os.cpus().length))`, buffering per-file output when `> 1`).
- `TEST_BUDGET` (`scripts/run_tests.js`): `TEST_BUDGET=off` disables the per-file timing ceilings in `test/timing_budget.json` (local debugging only). The runner also fails a file as `leak` (live handles at exit, unless in `HANDLE_LEAK_ALLOWLIST` with a reason), `dirty` (new `git status` entries, or anything left in the file's private per-file `TMPDIR`), or `over-budget`.
- Convention: any new timer or network call in browser-side code gets a `window.__copilot*` handle so the jsdom harnesses can control it.

## Finishing a run

- Commit on the branch you were handed and push it to its existing upstream; confirm the tracked branch with `git status -sb`. Never create a new remote branch by name-matching.
- Put `Fixes #N` in the PR body.
- A run that ends with nothing committed is a failed run.

### Mahler participation (project `hockey`)

- **Start from an issue:** file one with `mahler add hockey "title"` if none exists, then `mahler claim hockey#N` before writing code. Long work keeps the claim alive with `mahler heartbeat hockey#N`; abandoning it uses `mahler release hockey#N`.
- **Branch and worktree:** work in your own worktree on branch `mahler/<N>-short-slug`, never by switching branches in the primary checkout.
- **Verify, commit, push:** the verify command is `npm test`. Run it before every push, commit after each meaningful step, and push to the branch's upstream.
- **Hand off, never leave a PR open:** interactive sessions run `mahler ship hockey#N` once the branch is pushed (or merge it by hand); put `Fixes #N` in any PR you open. The conductor opens the PR, reviews it, watches CI, and merges on green.
- **Autonomous runs** (`MAHLER_ISSUE` set) stop at the push and end the final message with exactly one `STATUS:` line (`DONE`, `NEEDS-YOU`, `BLOCKED`, or `YIELDED`).

## Architecture & Code Map

- `server.js`: Node.js Express & WebSocket server. Reads env vars `PORT` (default `3333`), `HOST` (default `127.0.0.1`, loopback), `DRAFT_STATE_FILE` (default `draft_state.json`), and `WS_PING_MS` (default `30000`). Manages live draft state (`draft_state.json`), a loopback `Host` check (rejecting foreign or missing `Host` headers with 403 / handshake rejection to prevent DNS rebinding), a scoped origin-allowlist regex constant (`ALLOWED_ORIGIN`, defined in `server.js`, not an env var: `https://fantasy.espn.com` and `https://*.fantasysports.yahoo.com` only, plus `http(s)://localhost|127.0.0.1` on any port) that withholds CORS headers from other origins and rejects foreign-origin non-GET requests, `OPTIONS` preflights, and WebSocket handshakes (GETs are still answered; requests with no `Origin` are allowed), live `pickHistoryIntegrity` snapshot (`missing`, `repeated`, `duplicateNames`), endpoints `/api/pick`, `/api/undo`, `/api/repair-pick` (backfills missed picks without advancing `currentPick`), `/api/reset`, `/api/settings`, `/api/state`, `/api/evaluation`, `/api/report`, `/draft_data.json`, and live WS broadcast (each broadcast carries an `evaluation` snapshot for the in-room HUD; also `GET /api/evaluation`).
- `public/js/gametheory.js`: Mathematical game-theory engine implementing survival odds ($P_{survive}$ via Abramowitz & Stegun normal CDF), snake schedule turn calculations, roster counting with a UTIL/bench flex pool and must-fill starters, diminishing returns ($Adj\_VORP$), automated target trade-offs (`computeTargetTradeoffs`), top matchup selector (`getTopMatchup`), survival-weighted fallbacks (`findNextAlt`), and 2-round EVONA comparator (`comparePlayersGameTheory`), plus the post-draft grader and Monte Carlo.
- `public/js/app.js`: Client-side UI state controller, live search, reactive table rendering, automated trade-off advice cards, auto-comparator handler, and WebSocket receiver.
- `yahoo-sync/`: Complete Manifest V3 Chrome Extension (`background.js` health monitor, polling only while an ESPN or Yahoo draft tab is open, `popup.html`/`popup.js` options UI, `content.js` pick stream + HUD supporting ESPN & Yahoo, `players_data.js` hand-maintained name resolver kept in sync with `draft_data.json` and guarded by `test/test_data.js`, and `status.css`).
- `test/`: `test_gametheory.js`, `test_data.js`, `test_server.js`, `test_sync.js`, `test_app.js`, `test_mock_draft.js`, `test_docs.js`, `test_mcp.js`, `test_live_data_guard.js`, `test_dependencies.js`, `test_runner.js`.
- `mcp/`: local `nhl-stats` stdio MCP server (MoneyPuck xG + NHL API; general stats, not fantasy). Own `package.json`; only `mcp/server.js` imports the SDK, and `mcp/lib/` is Node built-ins only. Cache in `mcp/.cache/` (`NHL_MCP_CACHE_DIR`). Design: `docs/nhl-stats-mcp.md`.
- `scripts/run_tests.js`: bounded-parallel test runner (`TEST_JOBS`, default up to 4 workers) with per-file timing, per-file timeout (`TEST_TIMEOUT_MS`), slow budget warnings (`TEST_SLOW_MS`), and summary reporting.
- `scripts/ingest_espn_adp.js`: ESPN ADP updater (Hashtag Hockey only; input is a saved-HTML path argument or the `HASHTAG_HTML` env var; rejects values that are not plain one-decimal numbers).
- `scripts/mock_draft.js`: seeded mock drafts and Monte Carlo of the engine vs an ADP drafter.
- `scripts/smoke_extension.js`: real-browser Chrome DevTools Protocol smoke check for `yahoo-sync/` (loads unpacked via `Extensions.loadUnpacked`, verifies the service worker registers, and opens `popup.html` with zero uncaught exceptions).
- `start.sh`: Executable startup script that installs dependencies, runs tests, starts the server, and opens `http://localhost:3333`.

## Conventions

- **Where things run:** the Chrome extension is loaded unpacked from the **main checkout's** `yahoo-sync/`, and `npm start` runs from there. Work done in a git worktree is invisible to Chrome until it is merged into main; always sync/merge and rerun `npm test` in main.
- **Extension changes:** bump `version` in `yahoo-sync/manifest.json` with any behavioral change under `yahoo-sync/`, so a reloaded extension is distinguishable from the old one. Always list "reload the unpacked extension and run a practice draft" under "Needs a human to check", because jsdom coverage is not proof the real draft room works.
- **Board data:** `draft_data.json` is the single committed **sample** board (real names/ADP, synthetic FP/VORP) with the league settings (C2 F6 D6 UTIL1 G2 BN5, 8 teams), served to the browser through the `/draft_data.json` route. The author's real board lives in the gitignored `draft_data.local.json`, which `server.js` prefers (scripts and tests still read the sample); never rebuild VORP/FP from raw source data. Only ADP columns come from `scripts/ingest_espn_adp.js`. Roster limits are derived from `config.league.slots` in that file.
- **Pick ownership** is decided by the server from the snake schedule and the configured slot, never from the draft page's DOM. The only override is the app's own "+ Mine" / "Taken" buttons, which send `manual: true`. The draft slot is a user setting (default 8 matches the current league; change it per draft).
- **Pick-history integrity and repairs:** The server maintains a live `pickHistoryIntegrity` snapshot on draft state (verifying contiguous pick numbers below `currentPick`, detecting repeated pick numbers or duplicate player names), broadcast over WS and returned on `/api/state`. Desynced or missed picks are patched via `POST /api/repair-pick` without advancing the live `currentPick` counter.
- **Draft-page scanners** (extension, single bookmarklet whose source is `public/js/bookmarklet.js`, served to the app) must match only the innermost small element containing the player and `R#, P#`, and must skip the Available Players table; a page-wide wrapper contains the available list and will record the wrong player.
- **Dependency vetting:** `docs/dependency-vetting.json` records machine-readable vetting evidence for every dependency added or updated in `package-lock.json` beyond the initial baseline (`baselineCommit` `e97e1d6c8f56c6be66a12ffc683a98865376027b`). Each entry requires `package`, `version`, `publisher`, `repository` URL, UTC `published` date (the exact version publication date, never the package creation date), `advisories` (must be `"none"` or zero unreviewed advisories), and `registry` source (`https://registry.npmjs.org`). Every dependency update must update `docs/dependency-vetting.json` and pass `test/test_dependencies.js` (exercising programmatic `npm audit`), which the conductor gate and CI verify before shipping. Baseline advisory exceptions are accepted per GHSA ID in `test/test_dependencies.js` (`body-parser` → `GHSA-27r3-jxmh-p828`, `qs` → `GHSA-6pq8-jhm2-2vcw`), and any other advisory for a baseline package fails the guard.
- A discount must never raise a negative VORP; the shortlist must remain a strict total order.

- Keep core game-theory formulas in `public/js/gametheory.js` isomorphic (usable in both Node.js via `require()` and browser via `window.GameTheory`).
- League positions use **Center (`C`)** and **Forward (`F`)**—not separate LW/RW. Dual-eligible `C, F` players flex to open starting slots without false diminishing penalties.
- Any new decision rule, EV calculation, or formula change MUST include unit test coverage in `test/test_gametheory.js`. Server behavior belongs in `test/test_server.js`; draft-page scanning belongs in `test/test_sync.js` (reproduce the DOM layout as a fixture). App UI and escaping tests belong in `test/test_app.js`; documentation surface parity belongs in `test/test_docs.js`; dependency updates and vetting belong in `test/test_dependencies.js`.

## Security boundaries

- The server is loopback-only by default (`http://localhost:3333`); it is not exposed beyond the local machine. On loopback binds, a `Host` check rejects requests whose host is not `localhost`, `127.0.0.1`, or `[::1]` (DNS rebinding prevention).
- The extension's `host_permissions` and content-script `matches` cover only the fantasy draft hosts (`https://fantasy.espn.com/*`, `https://*.fantasysports.yahoo.com/*`) plus `http://localhost:3333/*` for the health check — never bare ESPN/Yahoo domains.
- No credentials or `.env` files are used anywhere in this project. Tracked files contain zero secrets, credentials, or private personal data, and documentation screenshots (`docs/screenshots/app.png` and `docs/screenshots/hud.png`) are non-sensitive synthetic UI assets.
- Untrusted draft-room text (player names, stored sync URLs) is escaped at render time in both the app UI and the in-room HUD.

## Finishing a task
When you finish a build or any multi-step task, end your final message with a "Manual steps for the owner" section: a numbered list of anything Mike still has to do (commit, push, deploy, decide, test), or "None".
