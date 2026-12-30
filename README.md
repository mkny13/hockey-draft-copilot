# Fantasy Hockey Draft Game Theory Co-Pilot

A live drafting co-pilot for fantasy hockey. It pairs aggregate player projections (DtZ, DFO, Apples & Ginos) with real-time game theory: on every pick it tells you who to take, who you can safely let slide, and why.

Built and tested for an 8-team ESPN league (**C2 · F6 · D6 · UTIL1 · G2 · BN5**, 22 rounds), but the roster limits are read from `draft_data.json`, so other league shapes are a config change away. A Chrome extension can stream picks from the ESPN or Yahoo draft room so you never type a pick by hand.

![The Co-Pilot on the clock at pick 5](docs/screenshots/app.png)

## How it helps

- **Short list on the clock**: ranked targets with survival odds (will he still be there at my next turn?), VORP, 2-round expected value, and a one-line reason.
- **Trade-off comparator**: "take the center now and gamble on the defenseman, or the reverse?" with the expected-value edge spelled out.
- **Safe sleepers**: players likely to slide, so you can let them go.
- **Live roster and history**: slot counts, total VORP, and every pick so far.
- **Post-draft report and Monte Carlo**: graded surplus value, plus simulated survival odds.

## Quick Start

Requires [Node.js](https://nodejs.org) 22.22+, 24.15+ or 26+ (the `jsdom` dev dependency used by `npm test` needs it; `package.json` declares it in `engines`).

```bash
git clone https://github.com/mkny13/hockey-draft-copilot.git
cd hockey-draft-copilot
./start.sh          # macOS only: installs deps, runs quick tests, starts the server, opens the browser
```

`start.sh` opens the browser with macOS `open` and always opens port 3333. On any other OS, or to use a different `PORT`, run `npm install && npm start` and open `http://localhost:<PORT>` (your configured port; `http://localhost:3333` by default) yourself. The server binds to loopback (`127.0.0.1`) by default; set `HOST=0.0.0.0` if you need to access it over your local network. Server configuration is controlled by environment variables: `PORT` (default `3333`), `HOST` (default `127.0.0.1`), `DRAFT_STATE_FILE` (draft state file path, default `draft_state.json`), `DRAFT_DATA_FILE` (player board JSON path, default `draft_data.json`; prefers `draft_data.local.json` when present and `DRAFT_DATA_FILE` is unset), and `WS_PING_MS` (WebSocket keepalive ping interval in milliseconds, default `30000`).

### Using it in a draft

1. Set **My Slot** (your draft position) and **Teams** in the header. The default slot is 8 (the current league); change it for each draft.
2. Open your ESPN or Yahoo draft room and connect it (below), or enter picks by hand with the **+ Mine** / **Taken** buttons.
3. When the banner says **ON THE CLOCK**, read the headline and short list. **Undo Pick** and **Reset** fix mistakes.

### Connect the draft room (Chrome extension)

1. Go to `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select this repo's `yahoo-sync/` folder.
3. Open the draft room. A green **Co-Pilot: Live** badge appears top-right; click it for the in-room HUD with the same short list and verdict.

<img src="docs/screenshots/hud.png" alt="In-room HUD on an ESPN practice draft" width="320">

**Auto-draft (ESPN, opt-in):** the HUD has a "🤖 Auto-draft my picks" checkbox (off by default, remembered). When on, it clicks DRAFT for the top available short-list player, but only when the server says it is your pick **and** ESPN's banner says "You are on the clock", so set your slot in the app first. ESPN's own autopick (fed by your pre-draft rankings) remains the fallback.

After pulling new code, click **Reload** on the extension and refresh the draft tab. A bookmarklet (`public/js/bookmarklet.js`, served in the app's ESPN Sync dialog) is an alternative. The server must be running on `localhost:3333`.

**Data note:** the bundled `draft_data.json` is a **sample board**: real names, teams, positions and ESPN ADP, but synthetic FP/VORP/tier values, so recommendations are illustrative. To get real recommendations, save your own board export (same format, including `config.league.slots`) as `draft_data.local.json` in the repo root. It is gitignored and the server prefers it over the sample. ESPN ADP is refreshable with `node scripts/ingest_espn_adp.js <saved-hashtag-hockey.html>`; the path can instead come from the `HASHTAG_HTML` environment variable.

The `config.scoring`, `config.weights` and `config.model` blocks in `draft_data.json` record how the sample values were made; they are not settings, and nothing reads them.

---

# For developers

## Features and Engine

### 1. Automated Game Theory Decision Engine (EVONA)
- **Closed-Form 2-Round Expected Value ($\Delta EV$)**:
  Calculates the expected point gain of drafting any target $B$ compared to the board's top VORP anchor $A$:
  $$\Delta EV(B \text{ over } A) = (1 - S(B)) \cdot \text{Cliff}(B) - (1 - S(A)) \cdot \text{Cliff}(A) $$
  - Measures the **Expected Cliff Loss** saved by drafting $B$ immediately versus letting them slide to your next snake turn ($T_{next}$).
  - Automatically identifies whether taking an urgent cliff target (e.g. Leon Draisaitl at Pick 5) yields higher net portfolio value than taking a high-survival anchor (e.g. Quinn Hughes at 65% survival).
- **Survival-weighted fallbacks**: every comparison asks "what do I get if I miss him?" The fallback is the survival-weighted expected best remaining player at that position, never the other side of the matchup (two centers are not each other's fallback), and never assumed to survive when he won't.
- **Strict shortlist ordering**: decisive 2-round edge first, then composite score (EV2 + expected cliff loss), then VORP, then name. "Safe" (high-survival) players stay off the list unless one is worth more than every urgent option, so a team cannot defer its goalies forever.
- **Automated Trade-Off Advice on Every Shortlist Card**:
  - Displays **`⚡ +X.X EV Edge`** for game-theory winners and **`🛡️ SAFE TO WAIT`** for safe anchors.
  - Renders **2-Round Expected Value (`2-Rnd EV`)** alongside single-round `VORP`.
  - Includes a crisp, 1-line plain-English strategic reason (e.g. *"Locks in +53.9 C/F cliff. Quinn Hughes (65% surv) is likely to slide to Turn #12 (+41.4 net EV advantage over drafting Quinn Hughes now)."*).
- **Live Direction Banner**:
  - Automatically switches headline to **`🎯 GAME THEORY PICK`** whenever multi-round EV diverges from raw single-round VORP.
- **Auto-Populated Comparator with `⚡ Auto ON`**:
  - Automatically loads and analyzes the primary dilemma on the board by default with zero manual clicks required.
  - Toggle button allows drafters to switch between automatic dilemma tracking and custom manual pairings.

### 2. Post-Draft Report, Monte Carlo & Alerts
- **📊 Draft Report** (`GET /api/report`): graded surplus-value recap and positional balance of the finished draft.
- **🎲 Monte Carlo**: round-by-round survival odds for chosen targets from simulated drafts.
- **Alerts**: optional audio chime and desktop notification when you are ON THE CLOCK or a critical cliff appears (header **Enable Alerts** button).

### 3. League Roster & Multi-Position Rules
- **Center (`C`) & Forward (`F`) League Mapping**:
  - Skaters are mapped to Center (`C`) and Forward (`F`) positions (all LW, RW, and W players map to `F`).
  - Dual-eligible players (`C, F`) receive multi-position optionality and are never penalized if either starting slot is open.
- **Roster limits** come from the league config: starters `C2 F6 D6 G2`, plus a shared flex pool of `UTIL 1 + BN 5`. Pure centers spill into `F` once `C` is full; once `C` is full and `F` is open, any `C`-eligible skater is priced against forward replacement rather than center replacement.
- **Diminishing returns** ($\text{Adj\_VORP} = \text{VORP} \times m$, never applied to negative VORP):
  - Open starter slot at any eligible position: **100%**
  - Overflow into the `UTIL` slot (one skater; goalies cannot use it): **100%**
  - Overflow into bench (`BENCH_VALUE`): **30%**. Bench players never score; they are injury cover
  - Beyond the whole roster: **35%**
  - Leagues with no flex info fall back to the older graded curve: 85% / 65% / 35% by overflow count.
- **Must-fill starters**: once remaining picks equal the number of unfilled starter slots, only players who fill an open starter slot are worth anything (multiplier 5% for the rest). This is the safety net that guarantees a full lineup.

### 4. Packaged Hands-Free Live Draft Room Sync (ESPN & Yahoo MV3)
Located in [`yahoo-sync/`](yahoo-sync/):
- **ESPN & Yahoo Compatibility**:
  - Automatically matches and observes ESPN Fantasy Hockey draft rooms (`https://fantasy.espn.com/*`) as well as Yahoo draft rooms.
  - Reads ESPN pick toasts (`Name / TEAM, POS` + `R#, P#`), the draft board, and history feeds. A toast is recognised only as the **innermost small element** holding both the player and the round/pick marker, and anything inside the Available Players table is ignored, so the top available player can never be recorded as a pick.
  - The extension sends the round and pick number with each pick. **Ownership is decided by the server from the snake schedule and your slot**, not from page CSS; the page's own "mine" flag is ignored because it proved unreliable. The app's own **+ Mine** / **Taken** buttons are the one manual override.
- **Background Health Service Worker (`background.js`)**:
  - Runs periodic 5-second health checks against `http://localhost:3333/api/state` while an ESPN or Yahoo draft tab is open; otherwise the interval still fires but skips the network request.
  - Measures latency and broadcasts status updates to the popup and open ESPN/Yahoo Draft tabs.
- **Extension Options Popup (`popup.html` / `popup.js`)**:
  - Displays live server status (`● Connected` with millisecond latency or `● Disconnected / Offline`).
  - Persists configurable server URL in `chrome.storage.local` with on-demand ping verification.
- **In-Room Live Connection Badge (`status.css` / `content.js`)**:
  - Injects a high-contrast badge pinned to the top-right corner of the ESPN / Yahoo draft room DOM (`#copilot-yahoo-badge`).
  - Green glowing dot indicates live synchronization; tracks synced pick counts.
  - Watches draft table rows with a `MutationObserver` and streaming fallback to push picks hands-free to `/api/pick`.
- **Live-verified on ESPN** (practice draft, 8 teams, slot 5): all 176 picks synced contiguously with no duplicates; the 22 picks marked mine sat exactly on the snake numbers; ESPN's own roster matched. ESPN renders each pick as `Name / TEAM POS` + `R#, P# - Team` in the right-hand Picks feed, which is what the scanner reads. ESPN's pick clock is ~30s and auto-enables Autopick when it lapses, so drive your own picks quickly (or queue them).
- **Live HUD (click the badge)**: connection status, pick counts, scan/reset controls, quick-add, and the decision panel: current headline and subtext, the top-5 short list with survival odds, and the game-theory trade-off verdict. On ESPN it docks over the Picks sidebar (`espn-layout`, right-aligned, 276px wide). The server attaches an `evaluation` snapshot to every WebSocket broadcast.
- **Server-side pick handling**: names are canonicalised to the board's spelling (accents/case/punctuation), positions and team are filled from the board, duplicates are rejected, and undo restores the undone pick's number.
- **Pick-history integrity and repairs**: the server continuously maintains a live `pickHistoryIntegrity` snapshot (recording `missing` pick numbers below `currentPick`, `repeated` picks, and `duplicateNames`), exposed on `/api/state` and included in every WebSocket broadcast. When a draft room misses a toast or desyncs, the UI displays an integrity warning banner; drafters can backfill missed picks via `POST /api/repair-pick` (with `pickNumber` and `name`) without advancing `currentPick`, or remove specific historical entries via targeted undo.
- **Bookmarklet**: alternative to the extension (`public/js/bookmarklet.js`, served to the app's sync modal).

**Security boundaries**: the Co-Pilot server binds to loopback (`127.0.0.1`) by default (`HOST=0.0.0.0` is an opt-in for LAN access); on loopback binds, a `Host` header check enforces that HTTP requests and WebSocket handshakes match `localhost`, `127.0.0.1`, or `[::1]` (preventing DNS rebinding; foreign or missing `Host` headers receive 403 or handshake rejection). The `ALLOWED_ORIGIN` allowlist in `server.js` accepts only the fantasy draft hosts (`https://fantasy.espn.com` and `https://*.fantasysports.yahoo.com`) plus `http(s)://localhost` or `127.0.0.1` on any port. It is enforced as follows: CORS headers are only sent to allowed origins (so a foreign page's browser cannot read GET responses such as `/api/state`, `/api/report`, or `/draft_data.json`; the server itself still answers those GETs), every non-GET request from a foreign origin gets 403, `OPTIONS` preflights from foreign or missing origins get 403, and WebSocket handshakes from foreign origins are rejected. Requests with no `Origin` header (curl, scripts) are allowed; the extension's `host_permissions` reach only the fantasy draft hosts (`fantasy.espn.com`, `*.fantasysports.yahoo.com`) and `localhost:3333`, not ESPN/Yahoo at large. No credentials or `.env` files are used anywhere. Untrusted draft-room text (player names, sync URLs) is escaped at render time before it reaches the DOM.

---

## In-season stats (MCP)

`mcp/` is a separate local MCP server, `nhl-stats`, that gives Claude Code raw NHL stats on demand (MoneyPuck xG plus the NHL API): goalie/skater/team stats, game logs, player lookup, schedule and standings, for any season MoneyPuck covers. It does not touch the draft board. Setup and tools: [mcp/README.md](mcp/README.md).

---

## Running Tests

```bash
npm test          # full suite via scripts/run_tests.js (~20s)
npm run test:quick  # engine + data only (what ./start.sh runs before launching)
```
Plain Node `assert` executed in parallel via a bounded worker pool in `scripts/run_tests.js` (configured by `TEST_JOBS`, defaulting to `Math.min(4, Math.max(1, os.cpus().length))`; set `TEST_JOBS=1` for sequential live-streamed output), reporting per-file timing in `TEST_FILES` order, slow test warnings (`TEST_SLOW_MS`, default 10000ms), per-file timeouts (`TEST_TIMEOUT_MS`, default 120000ms), and mechanical guards that fail a file as `leak` (live handles at exit), `dirty` (anything left in the file's private per-file `TMPDIR`) or `over-budget` (ceilings in `test/timing_budget.json`; `TEST_BUDGET=off` disables that check for local debugging). The whole run also fails if it leaves new `git status` entries in the repo, or if `git status` itself fails. Subsets can be run with `node scripts/run_tests.js <file>...`. `jsdom` (dev dependency) simulates the draft-room DOM.

| File | Covers |
|---|---|
| `test/test_gametheory.js` | Normal CDF and $P_{survive}$, snake scheduling, cliff alerts, C/F rules, EVONA comparator, survival-weighted fallbacks (`findNextAlt`), UTIL / bench / must-fill logic, negative-VORP guard, strict shortlist order (input-order independent), draft-complete state, roster counting, post-draft grader, Monte Carlo |
| `test/test_data.js` | Board integrity: 820 unique players, league config, clean one-decimal ADP (guards the old corrupt-parse bug), top-200 ADP coverage, single `draft_data.json` board guarded (no `public/` duplicate), extension name lookup matches the board |
| `test/test_server.js` | Spawns the real server (temp state file via `DRAFT_STATE_FILE`, sample board via `DRAFT_DATA_FILE`): league limits, canonical names, snake-schedule ownership, manual override, pick numbering and strict `pickNumber` parsing, late picks, undo, malformed state-file fallback, `POST /api/repair-pick` and the `pickHistoryIntegrity` snapshot, settings clamp, pick/body size limits, origin check and scoped CORS, `/api/evaluation` snapshot and caching, WebSocket broadcasts, host binding, graceful shutdown, reset |
| `test/test_sync.js` | Runs the real extension content script and the bookmarklet in jsdom: wrapper-with-available-list layout (the "top available player recorded as a pick" bug), player-pool guard, marker order, dynamic toasts, retry after network failure, HUD rendering, badge state, accented names, manifest permission surface, background health check |
| `test/test_app.js` | App UI in jsdom: untrusted text escaping / XSS protection across board, shortlist, comparator, reports, and Monte Carlo; live pick-history integrity banner, repair-pick control, and targeted undo; rejected requests surface an error, and stale HTTP state never rolls back newer WebSocket state |
| `test/test_docs.js` | Documentation surface guard: asserts all server routes, test files, and environment variables are documented across README.md, AGENTS.md, and package.json; README Node version matches `engines`; README relative links and `#anchors` resolve; every `mock_draft.js` flag is documented |
| `test/test_mcp.js` | NHL stats MCP server logic (`mcp/lib/`) offline from fixtures: CSV parsing, name/team normalization, each of the seven tools (GSAx math, filters, field selection, past seasons), `include_xg` only when asked, disk cache TTL and stale-on-error, and a guard that nothing reads the draft board |
| `test/test_live_data_guard.js` | Live-data guard against the real server on a synthetic draft state: canonical-name matching, duplicate rejection, pick-number contiguity, `pickHistoryIntegrity` accuracy, and `/api/repair-pick` backfill without advancing `currentPick` |
| `test/test_dependencies.js` | Dependency vetting and security guard: asserts all non-baseline dependencies in `package-lock.json` are recorded in `docs/dependency-vetting.json` with required publisher, repository, UTC version publication date, and registry source, rejects package creation dates, and validates zero advisories via programmatic `npm audit` |
| `test/test_runner.js` | Runner guards against throwaway fixture test files: a leaked `setInterval` before `process.exit(0)` is `leak`, a temp dir left in its private `TMPDIR` is `dirty`, a slow file is `over-budget`, a file missing from `test/timing_budget.json` fails, and every leak-allowlist entry has a reason |
| `test/test_mock_draft.js` | Strategy regression: the engine beats a pure-ADP drafter, fills 2 goalies and a full lineup, the highest-`adjVorp` baseline fills a 22-man roster, and drafts are deterministic |

---

## Mock Drafts & Strategy Simulation

```bash
node scripts/mock_draft.js --slot 5 --verbose        # one draft, the engine picks for slot 5
node scripts/mock_draft.js --slots 1-8 --sims 20     # Monte Carlo across draft slots
```
`--seed N` (default `1`) changes the random seed; runs with the same seed are deterministic.

The Co-Pilot's recommended pick drives one team; the other seven draft from ESPN ADP with per-team noise (±7) and fill their starting slots like real teams. Each sim is also run with two baselines at the same slot and opponent noise: a noise-free pure-ADP drafter (which never sees projections) and a greedy highest-`adjVorp` ("value") drafter (which takes the top `adjVorp` player from the same `evaluateBoard` output), isolating both the value of projections over ADP and what the engine's ranking adds or costs relative to `adjVorp` alone. Results on the bundled sample board (measured 2026-12-30 with `--slots 1-8 --sims 12`, seed 1, with the live app's room calibration active): the engine averages a 1.0-1.3 finish in every slot, beats the ADP drafter by roughly +238 to +411 lineup points per slot, and trails the highest-`adjVorp` baseline by roughly 75 to 184 lineup points per slot (-184 to -75). Rerun the command after engine changes; these numbers will drift. Caveat: the opponents' ±7 noise matches the engine's own survival model, and the sample board's values are derived from ADP, so real drafters and real projections will behave differently.

---

## Architecture & Code Map

- `server.js`: Node.js Express & WebSocket server (`PORT=3333`, loopback default `HOST=127.0.0.1`, LAN opt-in `HOST=0.0.0.0`, `WS_PING_MS=30000` keepalive). Manages live draft state (`draft_state.json`, overrideable via `DRAFT_STATE_FILE`) and player board (`draft_data.json` or `draft_data.local.json`, overrideable via `DRAFT_DATA_FILE`), live `pickHistoryIntegrity` snapshot, scoped origin allowlist, `/api/pick`, `/api/undo`, `/api/repair-pick`, `/api/reset`, `/api/settings`, `/api/state`, `/api/evaluation`, `/api/report`, `/draft_data.json`, and live WS broadcast (with origin verification and an `evaluation` snapshot for the HUD). League roster limits are derived from `draft_data.json` on every load.
- `public/js/gametheory.js`: Mathematical game-theory engine (isomorphic): survival odds ($P_{survive}$), snake schedule, roster counting and flex/must-fill logic, diminishing returns, target trade-offs (`computeTargetTradeoffs`), top matchup (`getTopMatchup`), 2-round EVONA comparator (`comparePlayersGameTheory`, `findNextAlt`), post-draft grader, and Monte Carlo.
- `public/js/app.js`: Client-side UI controller, search, reactive table rendering, shortlisted cards with trade-off callouts, auto-comparator handler, and WebSocket receiver.
- `public/css/style.css`: High-contrast dark theme optimized for drafting under time pressure.
- `draft_data.json`: the 820-player board with league config, C/F eligibility, and ESPN ADP, served to the browser through the `/draft_data.json` route. The committed file is a synthetic sample; a real deployment adds its own export as the gitignored `draft_data.local.json`, which the server prefers. Do not recompute VORP from raw source data; only the ADP columns are regenerated by the ingest script.
- `scripts/run_tests.js`: bounded-parallel test runner (`TEST_JOBS`, default up to 4 workers) with per-file timing, per-file timeout (`TEST_TIMEOUT_MS`), slow budget (`TEST_SLOW_MS`), and summary reporting.
- `scripts/ingest_espn_adp.js`: merges ESPN ADP from Hashtag Hockey only into `draft_data.json` (input: a saved HTML path argument or the `HASHTAG_HTML` env var). Values must be plain numbers with at most one decimal; Daily Faceoff's text has columns glued together and produced corrupt values, so it is no longer used.
- `scripts/mock_draft.js`: seeded mock-draft / Monte Carlo simulator (see above).
- `mcp/`: local `nhl-stats` MCP server (own `package.json`; `mcp/lib/` is Node built-ins only and covered by `test/test_mcp.js`). See [mcp/README.md](mcp/README.md).
- `docs/screenshots/`: images used by this README.
- `yahoo-sync/`: Manifest V3 extension (version 1.8) for `fantasy.espn.com` and `*.fantasysports.yahoo.com`.

---

## Credits and data sources

This is a personal project. It was built on top of an export from [Fantasy Hockey Aggregate Draft Tool](https://github.com/ryanyeung1/FantasyHockeyAggregateDraftTool) ([live site](https://fantasy-hockey-aggregate.pages.dev/)) by [ryanyeung1](https://github.com/ryanyeung1), which blends projections from DatsyukToZetterberg (DtZ), Daily Faceoff and Apples & Ginos (the original board also folded in The Athletic), with ESPN ADP added from Hashtag Hockey. Thanks to ryanyeung1 and to those projection authors; the game-theory layer here would have nothing to work with without their valuations.

This repo does not include or redistribute their projections, and it is not affiliated with or endorsed by the aggregator. The bundled `draft_data.json` is a sample with synthetic values (see the **Data note** under [Connect the draft room](#connect-the-draft-room-chrome-extension)). To use the Co-Pilot for a real draft you will need to adapt it to your own league and valuations:

- set your league's roster slots and team count in `config.league` of your board file;
- supply your own board (FP, VORP, positions, ADP) as `draft_data.local.json`, built from whatever rankings or projections you trust and are licensed to use;
- set your draft slot in the app.

The Co-Pilot's tuning (survival model, diminishing returns, mock-draft results) was developed against one 8-team ESPN league, so expect to re-check it for yours.

## License

[MIT](LICENSE)
