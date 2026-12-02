# Drift audit 2026-12: server + Chrome extension vs README/AGENTS

Second pass (issue #197, part of #196). Scope: `server.js` and `yahoo-sync/*` against `README.md` and `AGENTS.md`. `DESIGN.md` / `ARCHITECTURE.md` / `ROADMAP.md` do not exist; README and AGENTS stand in (decided on #128). Code wins, except safety rules (origin allowlist, loopback bind, `Host` check, body limits, pick ownership, Available Players skip), which are written up and not changed. The first-pass report `server-extension.md` is left as is.

## Claim audit

### Rows re-checked from `server-extension.md`

| Claim | Doc location | Code location | Verdict | Action |
|---|---|---|---|---|
| Env vars `PORT`, `HOST`, `DRAFT_STATE_FILE`, `WS_PING_MS`, defaults 3333 / 127.0.0.1 / draft_state.json / 30000 | README.md, AGENTS.md | server.js:8-11 | match | none |
| Endpoint list (`/api/pick`, `/api/undo`, `/api/repair-pick`, `/api/reset`, `/api/settings`, `/api/state`, `/api/evaluation`, `/api/report`, `/draft_data.json`) | AGENTS.md | server.js `app.get/app.post` | match (also enforced by test_docs.js) | none |
| `ALLOWED_ORIGIN` hosts and 4 enforcement rules | AGENTS.md, README.md | server.js:191, 209-230, 397 | match | none |
| 64kb body limit | AGENTS.md | server.js:174-175 | match | none |
| `pickHistoryIntegrity` fields `missing`, `repeated`, `duplicateNames` | AGENTS.md, README.md | server.js `refreshIntegrity` | match | none |
| `draft_data.local.json` preferred over sample board | README.md, AGENTS.md | server.js `loadData` | match | none |
| background.js 5s health check, no network without a draft tab | AGENTS.md, README.md | background.js `setInterval(checkHealth, 5000)` | match | none |
| manifest host_permissions / content matches | AGENTS.md | manifest.json | match | none |
| `__COPILOT_SCAN_MS` / `__copilotScanInterval` seams | AGENTS.md Test seams | content.js:904-907 | match, but list incomplete (see below) | extended |

### New rows

| Claim | Doc location | Code location | Verdict | Action |
|---|---|---|---|---|
| Loopback `Host` check accepts `localhost`, `127.0.0.1`, `[::1]`; 403 for HTTP, handshake rejection for WS when foreign or missing | README.md Security boundaries, AGENTS.md | server.js:193-205 (HTTP), 391-396 (`verifyClient`), 509-513 (post-connect close) | match. Note: only enforced when `HOST` is a loopback address (README says "on loopback binds") | none; safety rule, no behaviour change |
| `/api/repair-pick` backfills a pick without advancing `currentPick` | README.md, AGENTS.md | server.js:667-722 (rejects `pickNumber >= currentPick`, counter untouched) | match | none |
| Every WS broadcast carries an `evaluation` snapshot | README.md "Live HUD" | server.js `broadcast()` (also `INIT_STATE` and `GET /api/evaluation`) | match | none |
| README "Packaged Hands-Free" bullets: popup shows `● Connected` + ms latency or `● Disconnected / Offline` | README.md:98-100 | popup.js:28-34 (text "Connected"/"Disconnected", latency `Nms` or error/"Offline"); the dot is a CSS `.dot` span | match | none |
| 5s health checks measure latency and broadcast to popup and draft tabs | README.md:96-97 | background.js:110-130 | match | none |
| In-room badge `#copilot-yahoo-badge`, green dot, synced pick count | README.md:101-103 | content.js:272-283, 189; status.css `.badge-dot` | match | none |
| `players_data.js` resolver kept in sync with `draft_data.json` and guarded by `test/test_data.js` | AGENTS.md | test/test_data.js:67-71 (every board name resolves to itself; no stale names) | match | none |
| Test seams list names the `window.__copilot*` handles in `yahoo-sync/` | AGENTS.md Test seams | content.js (9 handles), background.js `healthCheckInterval` | **doc-drift**: only `__COPILOT_SCAN_MS` and `__copilotScanInterval` were listed. Missing: `__COPILOT_RETRY_MS`, `__copilotScanTimer`, `__copilotTabRescanTimer` (#194), `__copilotPendingRetryTimer`, `__copilotWsReconnectTimer`, `__copilotObserver`, `__copilotScanCount`, and the named `healthCheckInterval` (#194) | AGENTS.md extended; `test/test_docs.js` check 9 fails if a handle is added undocumented |

No `code-drift` rows.

## Zombie code

Method: a script listed every top-level `function`/`const`/`let`/`var` in `server.js` and `yahoo-sync/{background,content,popup}.js` and counted word-matches in the defining file and across the repo (`grep -rlw`, tests included, `node_modules`/`.git`/`docs` excluded). Routes were checked against README/AGENTS and tests; `chrome.runtime` message types (`getStatus`, `checkNow`, `updateSyncUrl`, `statusUpdate`) each have a sender and a handler.

| Candidate | Evidence | Verdict |
|---|---|---|
| `healthCheckInterval` (background.js:151) | one occurrence, never read | kept: the handle was added deliberately in #194 (`docs/codebase-health/leaks-2026-12.md`) so the interval can be stopped, and it is now documented in AGENTS.md Test seams. Deleting it would undo that. |
| Other names with 2 occurrences (`leagueRosterLimits`, `sanitizeLoadedState`, `getSyncUrl`, `statLastChecked`, `handleServerWsMessage`, `renderEvaluation`, `deepScanPickHistory`, `checkSessionUrlChange`, ...) | each is defined once and called once in its own file | kept: has a caller |
| Routes and message types | all referenced | kept |

No zombie was deleted, so `yahoo-sync/` is unchanged and the manifest `version` is not bumped. `api-reviewer` was not run: neither `server.js` nor `yahoo-sync/` changed.

## Changes

- `AGENTS.md`: Test seams section now lists every `window.__copilot*` / `__COPILOT_*` handle in `yahoo-sync/` and `healthCheckInterval`.
- `test/test_docs.js`: new check 9 (handles and the background interval must be named in AGENTS.md Test seams).
