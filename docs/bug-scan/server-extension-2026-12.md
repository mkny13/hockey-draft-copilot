# Bug scan 2026-12: server + Chrome extension + bookmarklet

Issue #212 (part of #210). Scope: `server.js`, `yahoo-sync/*.js`, and `public/js/bookmarklet.js`.

Duplicate check (`gh issue list -R mkny13/hockey-draft-copilot --state all --search ...`): searched for `PICK_REPAIRED`, `popup`, `syncUrl`, `parseBoundedFloat`, `bookmarklet`, `flushPendingQueue`. No existing open or closed issues matched the confirmed defects below.

## Findings

Each `fixed` row below has a regression test in `test/test_server.js` or `test/test_sync.js` that fails when the fix is reverted and passes with the fix applied.

| id | file:line | category | evidence | status | escape cause | test added |
|---|---|---|---|---|---|---|
| BS-1 | `server.js:116` | input | `POST /api/settings` with `{ stdDev: "7.5abc" }` returned HTTP 200 (`stdDev: 7.5`) because `parseFloat("7.5abc")` ignored trailing characters | fixed | `test/test_server.js` tested valid floats and non-numeric strings, not mixed numeric-prefix strings | `test/test_server.js`: `parseBoundedFloat rejects trailing non-numeric characters` |
| BS-2 | `server.js:557,690` | boundary | `POST /api/pick` (`{ name: "toString" }`) and `POST /api/repair-pick` (`{ pickNumber: 1, name: "constructor" }`) hit inherited `Object.prototype` properties on `draftState.drafted` / `draftState.mine` | fixed | Tests only used real player names, never `Object.prototype` property names | `test/test_server.js`: `Pick and repair-pick do not collide with Object.prototype keys` |
| BS-3 | `server.js:138-140` | input | `getPickHistoryIntegrity` added `NaN` to `byName` when a `pickHistory` entry lacked a valid `pickNumber`, producing `null` in JSON `duplicateNames[].pickNumbers` | fixed | Tests only constructed valid `pickNumber` integers in `pickHistory` | `test/test_server.js`: `getPickHistoryIntegrity ignores invalid pickNumbers in duplicateNames` |
| BS-4 | `yahoo-sync/content.js:122-135` | logic | `handleServerWsMessage` ignored `PICK_REPAIRED` broadcasts, leaving repaired players in `pendingQueue` and `sent` stale so subsequent scans/retries could re-POST and double-count | fixed | `test/test_sync.js` tested `INIT_STATE`, `PICK_MADE`, and `RESET`, but not `PICK_REPAIRED` | `test/test_sync.js`: `Extension: PICK_REPAIRED updates local sync state and prevents duplicate POST` |
| BS-5 | `yahoo-sync/content.js:545-565` | race | When `RESET` arrived while `flushPendingQueue` had a `fetch` in-flight, the resolved `fetch` still called `onPickSuccess`, resurrecting `pickCount` to `1` after reset | fixed | `test/test_sync.js` tested `pendingQueue` reassignment mid-flight, not `RESET` mid-flight | `test/test_sync.js`: `Extension: in-flight retry fetch after RESET does not resurrect stale pick count` |
| BS-6 | `yahoo-sync/content.js:450-464` | logic | `chrome.storage.onChanged` updated `syncWsUrl` and called `connectWebSocket()`, which returned early if `wsClient` was already `OPEN`/`CONNECTING` to the old URL | fixed | `test/test_sync.js` tested `hud-server` text on `syncUrl` change, not `wsClient` reconnection | `test/test_sync.js`: `Extension: changing syncUrl reconnects WebSocket to the new URL` |
| BS-7 | `yahoo-sync/popup.js:127` | error-handling | `btnPing` click handler dereferenced `status.error` without checking `status`, throwing `TypeError` when `sendResponse` returned `undefined` | fixed | `test/test_sync.js` had no DOM harness for `popup.js` | `test/test_sync.js`: `Popup: btnPing handles undefined status gracefully` |
| BS-8 | `public/js/bookmarklet.js:63-80` | error-handling | `notifySync` added the player to `sentPlayers` and incremented `pickCount` before `fetch`, and never rolled back on `!r.ok` or network failure, permanently blocking retries | fixed | `test/test_sync.js` only tested happy-path `fetch` for `bookmarklet.js` | `test/test_sync.js`: `Bookmarklet: failed POST is retried on the next scan` |

## Not confirmed

- `server.js` concurrent `/api/pick` or pick+undo race, and WS `broadcast` during `saveState`: all state mutations, `bumpState()`, `refreshIntegrity()`, `saveState()` (`writeFileSync` + `renameSync`), and `broadcast()` execute synchronously in a single turn with no `await`, so requests and broadcasts cannot interleave mid-mutation.
- `server.js` empty `catch (_) {}` blocks (lines 368, 419, 869): all three are best-effort cleanup/teardown guards (removing `.tmp` after `saveState` already logged the primary error, pinging a closing WS client before the next reap tick, and closing WS clients during `shutdown`).
- `server.js` `POST /api/pick` `currentPick` > 2000 when `round=1000, pickInRound=32` (`pickNum = 32000`): theoretical upper bound above any real draft; on restart `sanitizeLoadedState` clamps `currentPick` back to `2000`.
- `yahoo-sync/background.js` `validateSyncUrl`: `.replace(/\/$/, "")` strips a single trailing slash rather than multiple (`http://localhost:3333///`); no real failure reproduced.
- `yahoo-sync/content.js` `PICK_UNDONE`: `lastSyncedPick` is not updated to the previous pick when an undo arrives; minor UI staleness only.

## Scanned

### `server.js`
- Routes: `/draft_data.json`, `/api/state`, `/api/evaluation`, `/api/pick`, `/api/undo`, `/api/repair-pick`, `/api/reset`, `/api/report`, `/api/settings`
- Helpers & loops: `findPlayer`, `validatePickName`, `parseBoundedInt`, `parseBoundedFloat`, `getPickHistoryIntegrity`, `sanitizeLoadedState`, `loadState`, `saveState`, `broadcast`, `validateRosterLimits`, `validateSettings`, `shutdown`, WS ping/reap loop

### `yahoo-sync/` & `public/js/bookmarklet.js`
- `yahoo-sync/content.js`: `enqueuePending`, `removeFromPending`, `dropRecordedFromPending`, `dropRecordedFromState`, `flushPendingQueue`, `pushPick`, `connectWebSocket`, `scheduleWsReconnect`, `handleServerWsMessage`, `syncFromServerState`, `resetLocalSyncState`, `isAvailablePlayersElement`, `scanNotificationToasts`, `scanBoardAndHistory`, `deepScanPickHistory`, `checkSessionUrlChange`
- `yahoo-sync/background.js`: `validateSyncUrl`, `checkHealth`, `chrome.runtime.onMessage` handlers, `catch` blocks
- `yahoo-sync/popup.js`: `btnSave` / `btnPing` handlers, `catch` blocks
- `public/js/bookmarklet.js`: `isAvailablePlayer`, `notifySync`, `scanDraftBoard`

## API reviewer result

Passed with no findings (`api-reviewer` read-only review of `server.js` and `yahoo-sync/`):
- `server.js`: input validation across all 9 routes, `ALLOWED_ORIGIN` enforcement, 64kb body limits, WebSocket handshake & loopback binding, server-side snake-schedule ownership, `refreshIntegrity()` on every state mutation, `/api/repair-pick` counter preservation, and `DRAFT_STATE_FILE` usage all verified.
- `yahoo-sync/`: innermost toast scanner and `isAvailablePlayersElement` guard, `host_permissions` / `content_scripts.matches` boundaries, `manifest.json` `version` bump (`1.12` -> `1.13`), render-time `.textContent`/`.title` escaping, `popup.js:127` null guard, and `window.__copilot*` test seams all verified.
