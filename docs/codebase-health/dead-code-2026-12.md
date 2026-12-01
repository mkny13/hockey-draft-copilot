# Dead code / orphaned helper audit (2026-12, issue #186)

Scope: `server.js`, `public/js/gametheory.js`, `public/js/app.js`, `yahoo-sync/content.js`,
`yahoo-sync/background.js`, `yahoo-sync/popup.js`, `mcp/lib/tools.js`, `mcp/lib/names.js`,
`mcp/lib/sources.js`, `scripts/mock_draft.js`.

Method: listed every top-level function/const and every export (`module.exports`, `window.GameTheory`),
then counted word-boundary references in non-test code (`server.js public yahoo-sync mcp scripts`) and
in `test/`. Only `test-only` and `dead` symbols are listed. `live` symbols are omitted.

## Dead (removed)

| Symbol | Location (before) | Decision |
|---|---|---|
| `gameLogUrl` | `mcp/lib/sources.js:47` | removed (defined and exported, never called) |
| `standingsUrl` | `mcp/lib/sources.js:48` | removed (same) |
| `scheduleUrl` | `mcp/lib/sources.js:49` | removed (same) |
| `clubScheduleUrl` | `mcp/lib/sources.js:50` | removed (same) |
| `webUrl` export | `mcp/lib/sources.js:98` | export removed; function stays (used internally) |
| `mpGameByGameUrl` export | `mcp/lib/sources.js:98` | export removed; function stays (used internally) |
| `getSyncUrl` export | `yahoo-sync/background.js:197` | export removed; function stays (used internally). Extension version bumped to 1.11 |
| `lineupPoints` export | `scripts/mock_draft.js:130` | export removed; function stays (used internally) |
| `loadData`, `loadPlayers`, `loadState`, `saveState`, `makeDefaultState`, `shutdown` exports | `server.js:906-922` | exports removed; functions stay (used internally); no test references them |
| `getStateRevision`, `getDraftState`, `setDraftState` exports | `server.js:918-920` | removed (accessor lambdas with no callers) |

## Test-only (kept)

| Symbol | Location | Decision |
|---|---|---|
| `findPlayer`, `buildEvaluation`, `bumpState`, `getEvaluationCount` | `server.js` exports | keep (test seam, used by `test/test_server.js`) |
| `app`, `server`, `wss` | `server.js` exports | keep (reason: module surface for the server object; harmless) |
| `normalCDF`, `pSurvive`, `getNextSnakePick`, `isMyTurn`, `getMustFillGroups`, `getCliffAlert`, `getDiminishingMultiplier`, `classifyAction`, `computeDynamicCliffs`, `computeTargetTradeoffs`, `getTopMatchup`, `findNextAlt`, `sampleNormalNoise`, `runMonteCarlo` | `public/js/gametheory.js` `window.GameTheory` | keep (test seam: each is also called internally by the engine and unit-tested in `test/test_gametheory.js`) |
| `runDraft` | `scripts/mock_draft.js` export | keep (test seam, `test/test_mock_draft.js`) |
| `checkHealth`, `validateSyncUrl` | `yahoo-sync/background.js` exports | keep (test seam, `test/test_sync.js`) |
| `currentSeason`, `seasonId`, `mpSeasonUrl`, `nhlStatsUrl` | `mcp/lib/sources.js` exports | keep (test seam, `test/test_mcp.js`; also used internally) |

## No findings

`public/js/app.js`, `yahoo-sync/content.js`, `yahoo-sync/popup.js`, `mcp/lib/tools.js`, `mcp/lib/names.js`:
every top-level function/const is referenced at least once beyond its definition, and the exports of
`names.js` are all used by `tools.js`. `window.__copilot*` seams were not touched.
