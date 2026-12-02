# Complexity hotspots: UI and server (2026-12)

Measured with:

```bash
npx --yes eslint@9 --no-config-lookup --rule '{"complexity":["warn",15]}' public/js/app.js server.js
```

Part of #183, issue #188. Behaviour is unchanged; render output and `/api/settings` responses are covered by `test/test_app.js` and `test/test_server.js`.

## Before / after

| Function | File | Before | After | Status |
| --- | --- | --- | --- | --- |
| `renderBoardTable` | `public/js/app.js` | 30 | 5 | refactored |
| `renderShortlist` | `public/js/app.js` | 27 | 4 | refactored |
| `renderSidebar` | `public/js/app.js` | 27 | 9 | refactored |
| `POST /api/settings` handler | `server.js` | 28 | 7 | refactored |
| `getPickHistoryIntegrity` | `server.js` | 18 | 18 | out of scope |
| `POST /api/repair-pick` handler | `server.js` | 17 | 17 | out of scope |

After-scores were measured with the same command at threshold 0. The largest extracted helpers are `buildBoardRow` 12, `validateRosterLimits` 13 and `buildShortlistCard` 10, with `validateSettings` at 8; none exceeds 15.

## What changed

- `renderBoardTable`: split into `rowPassesFilters`, `buildBoardRow`, `attachBoardRowHandlers` and small cell helpers.
- `renderShortlist`: split into `buildShortlistCard`, `buildRiskBadge`, `buildGtEdgePill`, `buildGtAdviceRow`.
- `renderSidebar`: split into `renderPositionCard`, `getEvalRowMap`, `summarizeMyPicks`, `buildHistoryItem`.
- `/api/settings`: validation moved into the pure `validateSettings(body, current)` returning `{ ok, settings, error }`; the handler only applies the result. Exported for tests.
- All untrusted strings still go through `escapeHtml`; markup and class names are unchanged.

## Remaining warnings (not in scope)

Other functions still above 15 at this commit: `applyServerState` 16, `renderComparatorOptions` 18 (`app.js`), `getPickHistoryIntegrity` 18, `/api/repair-pick` handler 17 (`server.js`).

Future candidates outside `app.js`/`server.js` (figures from the issue): `yahoo-sync/content.js` `handleServerWsMessage` 17 and `scanNotificationToasts` 20, `yahoo-sync/background.js` `checkHealth` 20, `mcp/lib/tools.js` `skaterStats` 21, `playerGameLog` 21, `schedule` 22.
