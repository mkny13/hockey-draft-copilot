# Bug scan 2026-12: game-theory engine + app UI (#211, part of #210)

Scope: correctness bug scan of `public/js/gametheory.js` and `public/js/app.js`.
Prior-issue check: `gh issue list -R mkny13/hockey-draft-copilot --state all --search "isStaleState OR findNextAlt OR normalCDF OR rowPassesFilters OR sampleNormalNoise"` returned no duplicate issues.

All `fixed` rows below have regression tests in `test/test_gametheory.js` or `test/test_app.js` that fail when the corresponding fix is reverted and pass with the fix applied.

## Findings

| id | file:line | category | evidence | status | escape cause | test added |
|---|---|---|---|---|---|---|
| BS-1 | `public/js/gametheory.js:27`, `public/js/gametheory.js:1137` | input | `GT.normalCDF(10, NaN, 7)` and `GT.sampleNormalNoise(10, NaN, rng)` returned `NaN` because `mean` in `normalCDF` and `NaN` `std` in `sampleNormalNoise` were unguarded | fixed | Existing tests only probed `std <= 0` and `x = NaN`, never `mean = NaN`/`undefined` or `std = NaN` | `test/test_gametheory.js` (Bug scan 2026-12 #1) |
| BS-2 | `public/js/gametheory.js:607` | input | `GT.findNextAlt(rows, player)` without `excludeNames` threw `TypeError: Cannot read properties of undefined (reading 'indexOf')` | fixed | Internal callers always passed `[other.name]`; public export was never tested with 2 args | `test/test_gametheory.js` (Bug scan 2026-12 #2) |
| BS-3 | `public/js/gametheory.js:639-654` | logic | `comparePlayersGameTheory` treated `adp: null` (unranked, `999`) as `100` (`pSurviveA` ~0% at pick 150 instead of ~100%), and `adjVorp: 0` / `dropoff: 0` as falsy (`rawVorp` / `10`) | fixed | Existing comparator tests used ranked players with positive VORP and non-zero dropoff | `test/test_gametheory.js` (Bug scan 2026-12 #3) |
| BS-4 | `public/js/gametheory.js:365` | input | `evaluatePlayerRow` passed `vorp: null` straight through to `rawVorp: null`, crashing `app.js` at `p.rawVorp.toFixed(1)` | fixed | `r.vorp !== undefined` was true for `null`; tests only used numeric `vorp` or omitted it | `test/test_gametheory.js` (Bug scan 2026-12 #4) |
| BS-5 | `public/js/app.js:91-98` | error-handling | `init()` did not check `res.ok` / `stateRes.ok`; HTTP 500 with a JSON error body left `masterPlayers = []` and the UI stuck without showing `#request-error` | fixed | Network failure test rejected `fetch` rather than returning an HTTP 500 JSON response | `test/test_app.js` (Bug scan 2026-12 #1) |
| BS-6 | `public/js/app.js:387` | race | `isStaleState(s, isInit)` skipped revision check when `isInit` was true even for the same `bootId`, allowing a late `INIT_STATE` (rev 2) to roll back rev 5 | fixed | `test_app.js` only tested `INIT_STATE` on a new `bootId` (server restart), not same-`bootId` stale `INIT_STATE` | `test/test_app.js` (Bug scan 2026-12 #2) |
| BS-7 | `public/js/app.js:871` | input | `rowPassesFilters` threw `TypeError: Cannot read properties of undefined (reading 'toLowerCase')` when searching if a row lacked `name` or `team` | fixed | All test fixtures provided string `name` and `team` on every row | `test/test_app.js` (Bug scan 2026-12 #3) |

## Not confirmed

- `getRosterCounts` (`public/js/gametheory.js:1472`) / `getDiminishingMultiplier` (`public/js/gametheory.js:164`): `limits.C || 3` and `limits[p] || 4` treat `0` as the default; in hockey leagues starter counts are >= 1.
- `rankShortlist` (`public/js/gametheory.js:407`): `c.gtTradeoff.ev2 ? c.gtTradeoff.ev2 : c.adjVorp` falls back to `adjVorp` if `ev2 === 0`; only reachable when all 2-round EV terms cancel to exactly `0`.
- `buildLiveProtocol` (`public/js/gametheory.js:444-470`): when `onTheClock` is `true` and `shortlist` is empty (empty board), `headline` and `subtext` remain `""`.
- `submitRepairPick` (`public/js/app.js:604`): `r.json()` without a `.catch()` on a non-JSON 500 response jumps to `.catch()` and displays `"Network error: ..."` in `#repair-pick-error`; the error is still surfaced rather than swallowed.
- `recomputeAndRender` (`public/js/app.js:421`): returns early if `state.masterPlayers` is empty `[]`; only reachable if `draft_data.json` has zero players.

## Scanned

### `public/js/gametheory.js` (all 23 exported functions)
- `normalCDF`, `pSurvive`, `getNextSnakePick`, `getPickDetails`, `isMyTurn`, `getRosterCounts`, `getFlexUsed`, `getMustFillGroups`, `getCliffAlert`, `getDiminishingMultiplier`, `classifyAction`, `computeDynamicCliffs`, `computeTargetTradeoffs`, `getTopMatchup`, `evaluateBoard`, `comparePlayersGameTheory`, `findNextAlt`, `gradeDraft`, `mulberry32`, `gaussian`, `sampleNormalNoise`, `runMonteCarlo`, `roundSurvivalProbabilities`.

### `public/js/app.js`
- `catch` blocks: `init()` (line 101), `ws.onmessage` (line 154), `getNotificationPermission()` (line 166), `requestNotificationPermission()` (line 217), `ensureAudioContext()` (line 254), `sendAlertNotification()` (line 315), `sendRequest()` (lines 564, 582, 587), `submitRepairPick()` (line 620), `fetchAndRenderReport()` (line 1222), `runMonteCarloSimulation()` (line 1298), `setupBookmarklet()` (line 1564).
- WebSocket receive/reconnect path: `clearWsReconnectTimer()`, `setupWebSocket()`, `isStaleState()`, `applyServerState()`.
- Search and table rendering: `rowPassesFilters()`, `buildBoardRow()`, `renderBoardTable()`, `buildShortlistCard()`, `renderShortlist()`.

## Mock draft check (`node scripts/mock_draft.js --slots 1-8 --sims 12`)

Output is byte-identical before and after the `gametheory.js` fixes:

```text
Monte Carlo: 12 sims per slot, 8 teams, 22 rounds

slot | engine pts | ADP pts | edge  | edge>0 | engine rank | ADP rank | roster mix (C/F/D/G)
   1 |       5469 |    5218 |   251 |    92% |         1.0 |      3.3 | 6.2/7.0/6.8/2.0
   2 |       5446 |    5236 |   210 |    92% |         1.1 |      2.8 | 6.7/6.7/6.5/2.2
   3 |       5480 |    5213 |   267 |    92% |         1.0 |      3.1 | 6.3/6.9/6.5/2.3
   4 |       5525 |    5228 |   297 |   100% |         1.0 |      3.2 | 6.3/7.1/6.3/2.3
   5 |       5502 |    5191 |   310 |    92% |         1.0 |      3.8 | 5.8/7.3/6.7/2.3
   6 |       5505 |    5100 |   405 |   100% |         1.0 |      4.0 | 6.0/7.3/6.4/2.3
   7 |       5501 |    5055 |   446 |   100% |         1.1 |      5.3 | 5.8/7.3/6.7/2.3
   8 |       5459 |    5191 |   269 |   100% |         1.2 |      3.5 | 6.4/6.6/6.6/2.4
```
