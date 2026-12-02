# Drift audit 2026-12: test runner, tooling, `.claude/` automations, CI, MCP

Second pass (see #199, part of #196). Earlier reports (`mcp.md` etc.) are unchanged. Code wins over
docs, except safety rules; no safety-rule gaps were found.

## Re-check of `mcp.md` rows

| claim | doc location | code location | verdict | action |
|---|---|---|---|---|
| Seven tools: goalie_stats, skater_stats, team_stats, player_game_log, player_lookup, schedule, standings | docs/nhl-stats-mcp.md §2; mcp/README.md ## Tools | mcp/server.js SPECS; mcp/lib/tools.js exports | match | none |
| MoneyPuck season summary URL pattern | docs §3.1 | mcp/lib/sources.js MP_BASE, mpSeasonUrl | match | none |
| NHL stats REST base | docs §3.2 | mcp/lib/sources.js NHL_STATS | match | none |
| Cache in mcp/.cache/, `NHL_MCP_CACHE_DIR` override | docs §6; mcp/README Cache | mcp/lib/fetch.js defaultCacheDir | match | none |
| Only mcp/server.js imports the SDK | AGENTS.md; docs §4 | `grep require mcp/lib scripts` | holds | none |
| mcp/lib uses Node built-ins only | docs §4 | mcp/lib/*.js requires (crypto, fs, path, local) | holds | none |
| Previously removed exports (TTL, UA-as-unused, TEAM_ALIASES, NICKNAMES, coerce, flatten, SITUATIONS) stay gone | mcp.md Zombie code | mcp/lib exports | holds (`UA` is exported again and now used by scripts/check_upstream_shapes.js) | none |

## Test runner and guards

| claim | doc location | code location | verdict | action |
|---|---|---|---|---|
| `npm test` runs eleven files, list in AGENTS.md "Build and Verify" | AGENTS.md "Build and Verify", "Verifying a change" | scripts/run_tests.js TEST_FILES (11) | match | new test_docs check: list == TEST_FILES == test/test_*.js, and the count word |
| README "Running Tests" file table covers every test file | README.md | test/test_*.js | match (already guarded) | none |
| `TEST_TIMEOUT_MS` default 120000 | AGENTS.md, README | run_tests.js DEFAULT_TIMEOUT_MS | match | none |
| `TEST_SLOW_MS` (default 10000 in README) | AGENTS.md, README | run_tests.js DEFAULT_SLOW_MS | match | none |
| `TEST_BUDGET=off` disables ceilings | AGENTS.md Test seams, README | run_tests.js `budgetOff` | match | none |
| `leak` (live handles at exit, unless allowlisted with a reason) | AGENTS.md, README | classifyOutcome, HANDLE_LEAK_ALLOWLIST | match | none |
| `dirty` = new `git status` entries or anything left in the per-file private TMPDIR | AGENTS.md | classifyOutcome, snapshotState | AGENTS match; README said "new repo or `copilot-*`/`hockey-*` temp files" | doc-drift: README fixed; test_docs guards the wording |
| `over-budget` | AGENTS.md, README | evaluateBudget | match | none |
| Per-file private `TMPDIR` | AGENTS.md | runTestFile (mkdtemp, TMPDIR/TMP/TEMP) | match | none |
| README test_runner row: "leftover `copilot-*` temp dir is `dirty`" | README.md | test/test_runner.js fixture | imprecise (any leftover in private TMPDIR counts) | doc-drift: README reworded |
| Every `HANDLE_LEAK_ALLOWLIST` entry has a reason | AGENTS.md | run_tests.js; test_runner.js check | match | none |
| `test/timing_budget.json` covers every test file | AGENTS.md | timing_budget.json (11 keys); test_runner.js | match | none |
| `npm run test:quick` = engine + data only; `start.sh` runs it | AGENTS.md, README | package.json; start.sh | match | none |

## `.claude/`, dependency vetting, CI

| claim | doc location | code location | verdict | action |
|---|---|---|---|---|
| block_live_data.py wired for file edits and Bash | AGENTS.md "Claude Code automations" | .claude/settings.json matcher `Edit\|Write\|MultiEdit\|NotebookEdit\|Bash` | match | none |
| Hook protects draft_state.json / draft_data.local.json from edit, write, removal | AGENTS.md | block_live_data.py (redirects, rm/mv/tee/truncate, sed -i, cp dest) | match | none |
| api-reviewer checks origin enforcement, WS handshakes, body limits, pickHistoryIntegrity, no leaks to foreign origins; read-only | AGENTS.md | .claude/agents/api-reviewer.md (tools Read, Grep, Glob, Bash) | match | none |
| `baselineCommit` e97e1d6c… | AGENTS.md | docs/dependency-vetting.json; commit exists in history | match | none |
| Required entry fields package, version, publisher, repository, published, advisories, registry | AGENTS.md | test_dependencies.js REQUIRED_FIELDS | match | none |
| Two baseline GHSA exceptions (body-parser, qs) | AGENTS.md | test_dependencies.js KNOWN_BASELINE_ADVISORIES | match | none |
| ci.yml runs `npm test` on PRs (Node 24) | AGENTS.md ("CI verify") | .github/workflows/ci.yml | match | none |
| upstream-shapes.yml runs Mondays 12:00 UTC + workflow_dispatch; `contents: read` | docs/nhl-stats-mcp.md §8 | .github/workflows/upstream-shapes.yml | match | none |
| check_upstream_shapes: 20 s timeout, one retry, same UA, exit codes | docs §8 | scripts/check_upstream_shapes.js fetchBody, run | match | none |
| "A failed run emails the repo owner" | docs §8 | GitHub behaviour, not repo code | unverifiable here | none |

## Zombie code

Evidence: `grep -rnw <name> . --exclude-dir={node_modules,docs,.git,.cache}` counting hits outside the defining file.

| candidate | evidence | action |
|---|---|---|
| run_tests.js `runTestFile` (export) | 0 external hits | export removed; function still used by `runTests` |
| run_tests.js `leakPreloadSource` (export) | 0 external hits | export removed; used internally |
| run_tests.js `snapshotState` (export) | 0 external hits | export removed; used internally |
| check_upstream_shapes.js `trimBody` (export) | 0 external hits | export removed; used by `record` |
| sources.js `currentSeason` (export) | 0 external hits (only a fixture JSON key) | export removed; used internally |
| sources.js `seasonId` (export) | 0 external hits (fixture JSON keys only) | export removed; used internally |
| run_tests.js `TEST_FILES, runTests, HANDLE_LEAK_ALLOWLIST, LEAK_SENTINEL, parseLeakSentinel, diffSnapshots, evaluateBudget, classifyOutcome, loadBudget` | used by test/test_docs.js and test/test_runner.js | keep |
| check_upstream_shapes.js `run`, `record`, `isDrift` | used by test/test_mcp.js | keep |
| fetch.js `UA`, `TIMEOUT_MS`, `createFetcher`; shapes.js `shapeOf`, `compareShapes`; csv.js `parseCsv`; sources.js `mpSeasonUrl`, `nhlStatsUrl`, others | used by server.js, tools.js, check_upstream_shapes.js, test_mcp.js | keep |
| names.js, tools.js exports | all used (tools.js by server.js; names.js by tools.js) | keep |

No function was dead in its own file, so only the unused exports were removed (same approach as `mcp.md`).
