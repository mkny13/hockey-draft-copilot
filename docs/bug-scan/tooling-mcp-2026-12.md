# Bug scan 2026-12: scripts and NHL-stats MCP library (#213, part of #210)

Scope: `scripts/*.js`, `mcp/lib/*.js`. Method: close reading plus offline probes (injected fetch, temp cache dirs, spawned scripts). Read first: `docs/drift-audit/tooling-mcp-2026-12.md`, `docs/nhl-stats-mcp.md`. `gh issue list --state all` for each keyword: no duplicates known when sorted (#210 was the only open issue).

## Findings

| id | file:line | category | evidence | status | escape cause | test added |
|---|---|---|---|---|---|---|
| B1 | mcp/lib/fetch.js `fetchJson` (cached body, was line ~64) | error-handling | a 200 with an HTML body is written to the cache by `fetchText`, then `JSON.parse` throws; the next call within the TTL (1 h NHL) serves the same cached HTML and throws again, even after upstream recovers. Probe: fetch returns `<html>` then `{"ok":1}`; second `fetchJson` still throws with `calls === 1` | fixed (bad entry removed, error names the URL) | tests only covered valid JSON and HTTP errors | `test/test_mcp.js` "a 200 with a non-JSON body must not poison the cache" |
| B2 | scripts/ingest_espn_adp.js `run` | input | `node scripts/ingest_espn_adp.js missing.html` (or an HTML file with no rows, or no argument) skipped parsing, then deleted `adp.espn`/`adp.yahoo` for every player and rewrote `draft_data.json`, exit 0 | fixed (exit 1 before any write) | no test ran the script; only `cleanAdp`-style data checks | `test/test_data.js` "Script input guards" (also asserts `draft_data.json` bytes unchanged) |
| B3 | scripts/mock_draft.js `args` | boundary | `--slots 8-1` and `--slots 5` print a header and an empty table, exit 0; `--sims 0` prints `NaN`; `--slot 9` / `--slots 0-3` crash with a TypeError on `players[...]`/`teams[-1]` | fixed (validated range, clear message, exit 1) | `test_mock_draft.js` calls `runDraft` only, never the CLI | `test/test_data.js` "Script input guards" (6 argument cases) |

Each test fails with its fix reverted (checked by stashing `scripts/` and `mcp/lib/` changes: `test_mcp.js` fails with the `SyntaxError`, `test_data.js` fails the ingest assertion; `draft_data.json` is restored by the test either way).

No `deferred` rows.

## Not confirmed (code unchanged)

- `names.lookup` with `limit` negative drops the last match (`slice(0, -1)`), `0`/`NaN` return no matches. Not reachable: `playerLookup` clamps to 1..200 and `mcp/server.js` validates `limit` as `z.number().int()`. Only a direct caller of `lookup` could hit it.
- `playerLookup` with a non-numeric `limit` (NaN) returns no matches. Same reason: the zod schema rejects it before the handler.
- `tools.coerce` turns whitespace-only cells (`" "`) and hex-looking strings into numbers. No real upstream cell has these.
- `csv.parseRows`: a final single-column `""` row is dropped. Harmless (blank rows are filtered anyway). Quoted commas/newlines, CRLF, bare CR, trailing newline, empty input and duplicate headers behave as documented.
- `fetch.js`: the 20 s abort timer is cleared before `res.text()`, so a stalled body is not covered by the timeout; a cache file truncated by a concurrent write parses as corrupt and is refetched. No repro of a wrong result.
- `sources.currentSeason` uses local time (`getMonth`), so the rollover day depends on the host timezone by at most a day; September is far from the real season start. Not a defect in practice.
- `check_upstream_shapes.js` `catch` near line 30 (`fetchBody`): keeps only the last error and always reports `unreachable`, as documented; the timer is cleared in `finally`. `Math.max(...[])` on an empty manifest cannot occur (manifest is committed and tested).
- `run_tests.js`: SIGKILL/signal exits (code `null`) classify as `fail`; timeouts resolve through `close` or the hard-close timer; a file that prints nothing and exits 0 passes with an empty log, as intended; a missing file exits 1 (`fail`).
- `shapes.js` `shapeOf`/`compareShapes`: null-only leaves and empty arrays are ignored by design; no mismatch found.

## Scanned

- `mcp/lib/csv.js` (`parseRows`, `parseCsv`), `mcp/lib/fetch.js` (`createFetcher`, `fetchText`, `fetchJson`), `mcp/lib/names.js` (`normalize`, `normalizeTeam`, `lastTeam`, `lookup`), `mcp/lib/shapes.js` (`shapeOf`, `compareShapes`), `mcp/lib/sources.js` (`currentSeason`, `resolveSeason`, `ttlFor`, `standings`), `mcp/lib/tools.js` (`coerce`, `clampLimit`, `checkSituation`, `shapeRows`, `sortRows`, `playerLookup`).
- `scripts/ingest_espn_adp.js` (`parseHashtagHockey`, `cleanAdp`, `run`), `scripts/mock_draft.js` (`args`, `runDraft`), `scripts/check_upstream_shapes.js` (`fetchBody`, `checkEntry`, `run`, `record`), `scripts/run_tests.js` (`runTestFile`, `runTests`, `classifyOutcome`).
