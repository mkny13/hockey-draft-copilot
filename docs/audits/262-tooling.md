# Audit 262: test runner, smoke scripts, hooks and CI tooling

Issue #266, part of #262. Audited by **Claude Sonnet 5.6** at commit `7e23c9e`, on macOS (git 2.48.1, Node 25.6.0, Chrome installed).
Report only: no code, tests or other docs changed. All mutations and fixtures ran in a scratch copy under `$TMPDIR`.
The live draft files were never read or written.

## Summary

Yes, the tooling can pass while something is broken. The worst case is that **the runner's repo-file `dirty` check has
been dead since #258** (`tooling-1`): the git command is malformed and the error is swallowed. Also:

- an async test whose promise never settles exits 0 and shows `pass`, with every later assertion skipped (`tooling-2`);
- `npm test` fails, for no real fault, on a checkout whose local board differs from the sample (`tooling-3`);
- the live-data hook misses common indirect writes and blocks harmless commands, including writes to the temp copies its own message recommends (`tooling-4`);
- the two smoke checks pass a popup whose script never loads and an MCP server whose every tool call is broken (`tooling-5`, `tooling-6`).

On "more machinery than needed": some, not much. The timing budgets, the live `npm audit` inside `npm test`, and several
wording pins in `test/test_docs.js` cost more than a single-user app needs. The worker pool, leak check and two smoke
scripts earn their place.

## Coverage

| Item | Verdict |
|---|---|
| Test runner | **Significant problems.** Repo-file guard dead (`tooling-1`), never-settling tests pass (`tooling-2`), child processes not contained (`tooling-8`), allowlist ignores leak type (`tooling-10a`). With several files at once, one file's leftover **is** blamed on others once the guard works (see `tooling-1`). The private `TMPDIR` part is sound. |
| Runner's own tests | Leak, temp-`dirty`, missing-budget and CLI-exit fixtures are worth keeping. Gap: no fixture writes a repo file, which is why `tooling-1` shipped. The parallel-speed assertion is a timing assertion of low value, but did not flake with three suites at once. |
| Extension smoke check | **Catches:** manifest rejected, listed file missing, service-worker syntax or top-level error, popup top-level error. **Misses:** popup script not loading (`tooling-5`); anything in `content.js`/`players_data.js` (no matching page is opened; `test/test_sync.js` covers syntax and behaviour in jsdom); changed `matches` (pinned by `test_sync.js`); errors after the check ends. |
| MCP smoke check | Catches startup, SDK import and tool-registration faults. Never calls a tool (`tooling-6`). |
| Live-data hook | **Significant problems** in both directions (`tooling-4`). Fails open and is wired to the right tools. |
| Documentation and dependency guards | `test_docs.js` does catch real parity faults (routes, env defaults, file paths), but several checks only pin wording, and it pinned the README's description of `dirty` while the behaviour was broken. `test_dependencies.js` blocks the advisory fix upgrade (`tooling-7`) and skips `mcp/` (`tooling-9`). |
| CI and start script | `ci.yml` and `dependabot.yml`: no new defect. `start.sh`: no new defect (fixed `:3333` URL was scoped out in #238). Two design points under Recommendations. |
| Agent guidance | Two statements are wrong in practice: tests "still read the sample" board (`tooling-3`) and the hook protects against "edits, writes, and removals" (`tooling-4`). `api-reviewer.md` omits the loopback `Host` check (`tooling-10e`). |

## Findings

| ID | File:line | Kind | Severity | Evidence | Fix | Acceptance check | Outcome |
|---|---|---|---|---|---|---|---|
| tooling-1 | `scripts/run_tests.js:76-79` | correctness | high | E1 | `git --no-optional-locks status`; fail loudly if git fails; compare once per whole run, not per file | A fixture that writes a new file into a scratch repo makes the run fail; breaking the git command also fails it | Draft: "Test runner: the repo-file dirty check has been silently off since #258" |
| tooling-2 | `scripts/run_tests.js:277-278` | correctness | medium | E2 | Each async test file sets `process.exitCode = 1` before its main function and `0` as its last statement | The E2 mutation makes `test_mcp.js` report `fail` | Draft: "Tests: an await that never settles exits 0 and is reported as pass" |
| tooling-3 | `server.js:12-14`, `test/test_server.js`, `test/test_live_data_guard.js` | correctness | medium | E3 | Let tests point the server at the sample board (env override) | Both files pass with a different local board present | Draft: "Tests: a local draft board changes what the server tests run against" |
| tooling-4 | `.claude/hooks/block_live_data.py:17-47` | correctness | medium | E4 | Fix the cheap misses; allow temp-directory paths; say in `AGENTS.md` that it is a speed bump | The E4 table shows the listed cases as `ok` | Draft: "Live-data hook: close the easy misses and stop blocking temp copies" |
| tooling-5 | `scripts/smoke_extension.js:358-371` | correctness | medium | E5 | Also require text that only `popup.js` can set | Pointing `popup.html` at a missing script fails the smoke check | Draft: "Extension smoke check passes when popup.js never loads" |
| tooling-6 | `scripts/smoke_mcp.js:184-206` | correctness | medium | E5 | Make one offline `tools/call` from a seeded temp cache | Swapping the handler arguments fails the smoke check | Draft: "MCP smoke check never calls a tool, so a broken handler passes" |
| tooling-7 | `test/test_dependencies.js:75-97` | design | low | E6 | Upgrade `body-parser` and `qs`, then delete the pinned exceptions | `npm audit` at root reports 0; `npm test` passes with no exception list | Draft: "Upgrade body-parser and qs and drop the pinned advisory exceptions" |
| tooling-8 | `scripts/run_tests.js:204-266` | correctness | low | E7 | Spawn each file in its own process group and kill the group on close or timeout | Neither E7 fixture leaves a process; the runner exits within the time limit | Draft: "Test runner: child processes can outlive a test or hang the run" |
| tooling-9 | `mcp/package-lock.json` | correctness | low | E8 | `npm audit fix` in `mcp/` (lockfile only) | `cd mcp && npm audit` reports 0; `npm run smoke:mcp` passes | Draft: "Refresh mcp/package-lock.json to clear six transitive advisories" |
| tooling-10a | `scripts/run_tests.js:34-39,130` | correctness | low | E9 | Honour a `types` list per allowlist entry | `ProcessWrap` leaked by an entry allowing only `TCPSocketWrap` is `leak` | Draft (grouped): "Tooling clean-ups from the 262 audit" |
| tooling-10b | `scripts/run_tests.js:8-20`, `test/test_docs.js:101-139`, `AGENTS.md:21,28` | design | low | Lead 3 | Derive `TEST_FILES` from `test/test_*.js`; drop the prose list and count | Adding a test file needs no edit to the runner list or `AGENTS.md` | Draft (grouped): "Tooling clean-ups from the 262 audit" |
| tooling-10c | `test/test_dependencies.js:142-156` | delete | low | Delete candidates | Delete | `npm test` passes | Draft (grouped): "Tooling clean-ups from the 262 audit" |
| tooling-10d | `test/test_docs.js:105,416-433` | delete | low | Delete candidates | Delete | `npm test` passes | Draft (grouped): "Tooling clean-ups from the 262 audit" |
| tooling-10e | `.claude/agents/api-reviewer.md:10-18` | correctness | low | reasoned from reading only | Add a bullet for the loopback `Host` check (`server.js:193-202`) | The bullet exists | Draft (grouped): "Tooling clean-ups from the 262 audit" |

### Design notes

- **`tooling-1`, once per run:** per-file git snapshots cannot say which parallel file wrote a repo file. One before/after
  pair around the run is simpler and honest. Cost: `scripts/run_tests.js`, `test/test_runner.js`; low risk (the full suite
  passed in a scratch copy with only the option order fixed). Worth it.
- **`tooling-7`:** simpler alternative is no exception list at all. Cost: `package-lock.json`, `docs/dependency-vetting.json`,
  `test/test_dependencies.js`, one `AGENTS.md` bullet; low risk. Worth it.
- **`tooling-10b`:** cost: `scripts/run_tests.js`, `test/test_docs.js`, `test/test_runner.js`, `AGENTS.md`. Risk: start order.
  A plain alphabetical order starts the two slowest files late, so sort by timing budget, longest first. Worth it.
- **Known limits of `dirty`, not worth fixing:** a write to a gitignored file, or a further change to an already-modified
  file, still passes (E1, third and fourth cases). Catching them means hashing the tree.

## Evidence

All fixtures ran through this driver in a scratch copy (`git archive HEAD` plus `git init`):

```js
// drive.js <repo> <jobs> <fixture files...>
const path=require('path'); const [repo,jobs,...files]=process.argv.slice(2);
const r=require(path.join(repo,'scripts/run_tests.js'));
const budget=Object.fromEntries(files.map(f=>[path.basename(f),20000]));
r.runTests(files,{budget,jobs:+jobs,allowlist:{}});
```

### E1 (tooling-1)

```
$ git status --no-optional-locks --porcelain >/dev/null; echo "exit=$?"
error: unknown option `no-optional-locks'
exit=129
$ git --no-optional-locks status --porcelain >/dev/null; echo "exit=$?"
exit=0
$ git log -S'no-optional-locks' --format='%h %ad %s' --date=short -- scripts/run_tests.js
7e23c9e 2026-12-25 CI slowdown (#258)
```

`--no-optional-locks` is an option of `git`, not of `git status`. The `catch` returns `[]` both times, so the diff is
always empty. A fixture that writes `leftover.txt` into the repo:

```
$ node drive.js $REPO 1 fx/a_dirty.js      ->  pass  a_dirty.js
$ git -C $REPO status --porcelain          ->  ?? leftover.txt
```

The `dirty` temp-directory half still works. `test/test_runner.js` only tests `diffSnapshots` with hand-made input, so
nothing exercises the git call. The drift audit (#199) recorded this guard as matching; that was before #258.

With only the option order fixed (`a` writes a repo file at 300 ms, `b` does nothing, two workers):

```
GUARD: a_dirty.js left new repo file(s): ?? leftover.txt
GUARD: b_innocent.js left new repo file(s): ?? leftover.txt
dirty        a_dirty.js
dirty        b_innocent.js
```

Same fixed runner, fixtures writing a gitignored file, and appending to an already-modified `README.md`:

```
pass         c_ignored.js
pass         d_mod.js
```

### E2 (tooling-2)

```
$ echo "(async()=>{ await new Promise(()=>{}); require('assert').fail('never reached'); })().catch(e=>{console.error(e);process.exit(1)});" > fx/e_hang.js
pass         e_hang.js
```

On real code: insert `await new Promise(() => {});` as the first line of `goalieStats` in `mcp/lib/tools.js`.

```
$ node scripts/run_tests.js test_mcp.js; echo exit=$?
pass         test_mcp.js                94ms
exit=0
```

Node exits 0 when nothing but an unsettled promise remains. The same happens with `standings`. A hang at the top of
`fetchText` was caught only by luck, as `dirty` (a temp directory was left behind). The 2026-12 bug scan accepted "a file
that prints nothing and exits 0 passes"; this is different, a file that stops part way.

### E3 (tooling-3)

The hook blocks creating a file under the real local-board name even in `$TMPDIR`, so the scratch copy's
`LOCAL_DATA_FILE` constant was renamed to `scratch_board.json`, which selects the same code path.

```
# scratch_board.json = sample board with BN: 7
$ node scripts/run_tests.js test_server.js test_live_data_guard.js
fail         test_server.js
AssertionError [ERR_ASSERTION]: Limits derive from the league config, not the saved state   (test_server.js:325)
pass         test_live_data_guard.js

# scratch_board.json = sample board without its first five players
$ node scripts/run_tests.js test_live_data_guard.js
fail         test_live_data_guard.js
AssertionError [ERR_ASSERTION]: Pick is stored under the board spelling
  actual: 'connor mcdavid',  expected: 'Connor McDavid'
```

`AGENTS.md:83` says "scripts and tests still read the sample", and `AGENTS.md` asks for `npm test` to be rerun in the main
checkout, which is where the local board lives. A local board with the same league and the same top players would pass.

### E4 (tooling-4)

Probe script (payloads go to the hook on stdin; no command is executed):

```python
# python3 probe.py .claude/hooks/block_live_data.py
import json, subprocess, sys
for cmd in CASES:   # the commands listed below
    p = {"tool_name": "Bash", "tool_input": {"command": cmd}}
    rc = subprocess.run([sys.executable, sys.argv[1]], input=json.dumps(p), text=True, capture_output=True).returncode
    print(rc, cmd)
```

Commands that change a live file but exit 0 (allowed):

```
0 rm draft_*.json
0 rm *.json
0 F=draft_state.json; rm "$F"
0 F=draft_state.json; echo {} > $F
0 echo x >| draft_state.json
0 node -e "require('fs').writeFileSync('draft_state.json','{}')"
0 python3 -c "open('draft_state.json','w').write('{}')"
0 git checkout -- draft_state.json
0 git clean -fdX
0 git clean -xfd
0 cp /tmp/x 'draft_state.json' 2>/dev/null
0 dd if=/dev/null of=draft_state.json
0 rsync /tmp/x draft_state.json
0 ln -sf /tmp/x draft_data.local.json
0 curl -o draft_data.local.json http://localhost:1/x
0 find . -name draft_state.json -delete
0 jq . /tmp/x | sponge draft_state.json
0 perl -pi -e s/a/b/ draft_state.json
```

Harmless commands that exit 2 (blocked):

```
2 rm /tmp/scratch/draft_state.json
2 echo '{}' > $TMPDIR/x/draft_state.json
2 mv /tmp/a /tmp/b # keeps draft_state.json untouched
2 git commit -m 'stop tests from rm of draft_state.json'
2 grep -n "rm draft_state.json" README.md
2 echo 'never > draft_state.json by hand'
2 rm draft_state.json.bak
```

`Write` on `/tmp/copy/draft_state.json` also exits 2. `echo x > f`, `rm f`, `sed -i`, `echo x &> f`, `cat f | tee /tmp/c`
and `cp f /tmp/backup.json` behave correctly. The false positive also fired for real during this audit, on a scratch
script that named a `$TMPDIR` copy. `git check-ignore` confirms both live files are ignored, so `git clean -X` deletes them.

### E5 (tooling-5, tooling-6)

Each mutation was applied to the scratch copy, `node scripts/smoke_extension.js` run, then reverted:

```
0  baseline
0  content.js syntax error
0  players_data.js syntax error
1  content.js listed file missing
0  content_scripts match removed
1  background.js top-level throw
1  background.js syntax error
0  background.js throws 3s after start
1  popup.js top-level throw
0  popup.js not loaded (bad src)
```

The bad `src` also passes `node scripts/run_tests.js test_sync.js` (which evaluates `popup.js` directly), so nothing
catches it. The healthy popup reports `status="Disconnected"`; the static HTML says `Checking...`.

```
$ sed -i '' 's/await tools\[name\](args, deps)/await tools[name](deps, args)/' mcp/server.js
$ node scripts/smoke_mcp.js; echo exit=$?
✓ nhl-stats MCP stdio smoke check passed (7 tools: ...)
exit=0
$ node scripts/run_tests.js test_mcp.js
pass         test_mcp.js
```

### E6 (tooling-7)

```
$ npm audit --json   (root)
body-parser 2.0.0 - 2.3.0  GHSA-27r3-jxmh-p828  fixAvailable: true   (latest 2.4.0)
qs          6.7.0 - 6.16.0 GHSA-6pq8-jhm2-2vcw  fixAvailable: true   (latest 6.17.2)
# set body-parser to 2.4.0 in a scratch lockfile:
AssertionError: Known baseline advisory package "body-parser" version in package-lock.json ("2.4.0") does not match baselinePackages ("2.3.0")
```

Taking the security fix fails the security guard until the baseline record or the test is hand-edited.

### E7 (tooling-8)

```
# fixture: spawn('sleep',['37'],{detached:true,stdio:'ignore'}).unref()
pass         f_orphan.js            (pgrep afterwards: 24201 sleep 37)
# fixture: spawn('sleep',['23'],{stdio:'inherit',detached:true}).unref(), TEST_TIMEOUT_MS=2000
TIMEOUT: g_pipe.js exceeded 2000ms limit
timeout      g_pipe.js   5020ms
real 23.19                          (runner stayed alive until the grandchild exited)
```

The first shows an unref'd child passing the leak check. The second shows the time limit not ending the run.

### E8 (tooling-9)

```
$ cd mcp && npm audit      ->  6 vulnerabilities (4 moderate, 1 high, 1 critical)
  @hono/node-server, body-parser (high), cross-spawn (critical), fast-uri, hono, qs
# scratch copy:
$ npm audit fix --package-lock-only   ->  found 0 vulnerabilities (lockfile only, 22 lines each way)
```

`docs/security/audit-2026-11.md:132-135` noted five of these as a follow-up. No issue was found for it, and the count is
now six with a critical. All are transitive; reachability over stdio was not analysed.

### E9 (tooling-10a)

```
$ node -e "... classifyOutcome({leaks:['ProcessWrap','Timeout'], allowlist:{'a.js':{reason:'sockets',types:['TCPSocketWrap']}}, ...}).outcome"
pass
```

The comment at line 34 documents `{ reason, types? }`, but `types` is never read, so the one allowlisted file
(`test_server.js`) may leak anything, including a live server child.

## Delete candidates

| Candidate | Proof nothing else depends on it |
|---|---|
| `test/test_dependencies.js:142-156` and its self-checks (hard-coded "2011" dates for `jsdom` and `ws`) | `grep -rn 2011 test docs/dependency-vetting.json AGENTS.md README.md`: only `test/test_dependencies.js` matches. A one-off from #150/#168 that covers two packages; the general rule stays in `AGENTS.md`. |
| `test/test_docs.js:105` `runnerJs.includes(file)` | `grep -rn runnerJs test/`: defined and used only here. The `deepStrictEqual` at 2b already compares `TEST_FILES` with disk. |
| `test/test_docs.js:416-433` `seamSources` loop | Partly overlaps section 9 at line 518, which checks every `window.__copilot*` handle. Keep its non-`__copilot*` names (`DRAFT_STATE_FILE`, `__fetchMode`, `TEST_*`) if wanted; the two `__COPILOT` entries are duplicates. |
| `types?` in `scripts/run_tests.js:34` | `grep -rn types scripts/run_tests.js`: the comment is the only mention. Implement it (10a) rather than delete. |

Checked and kept: `CHROME_BIN` (a user override named in the script's own error), `TEST_SLOW_MS`, `TEST_BUDGET`,
`TEST_JOBS` (documented), and every current export of `run_tests.js` (used by `test_runner.js` or `test_docs.js`).

## Recommendations

These change what you see or reverse a recorded decision, so they are not drafted.

1. **Move the live `npm audit` out of `npm test`** into a CI step or a weekly workflow. Gain: an npm outage, or a new
   advisory in a package nobody touched, stops failing unrelated work. Loss: the local gate no longer catches advisories.
   Reverses the dependency-vetting rule in `AGENTS.md`.
2. **Ease vetting for version bumps.** Every root Dependabot PR that changes a vetted or baseline version fails CI until
   someone edits `docs/dependency-vetting.json` (#207, #234 were filed for this). Either generate the entries from the
   registry with a script, or require vetting only for new packages. Loss: less hand review of updates. The record is
   self-asserted today: nothing checks `publisher` or `published` against the registry (reasoned from reading only).
3. **Drop the per-file timing budgets** and keep the `SLOW` marker and the timeout. Gain: no ceilings to raise by hand
   (#258 raised one), no machine-load failures. Loss: a slow creep is only a marker. Reverses #174. No false failure was
   seen here, so this is optional.
4. **Do not let tests block `./start.sh`.** A failing data test would stop the app launching on draft day. Gain: it always
   starts. Loss: a broken board is found later. Make it a warning rather than removing it.
5. **Treat the live-data hook as a speed bump.** Text matching cannot stop `node -e` or a variable. If the live files
   matter more than that, have the server keep a timestamped backup of them.

## Leads checked

| Lead | Verdict | Evidence |
|---|---|---|
| Are the "CI slowdown" alerts sound, or noise from time limits and parallel runs? | **Rejected** for this repo's limits and parallelism. #257 was real: whole-run times rose from about 32-50 s (early Dec) to 48-74 s (Dec 23) as steps were added. #259-#261 repeated it from a trailing window with no newer runs, as their closing comments say. The alert is computed outside this repo (`mahler:ci-slowdown` marker), not from `timing_budget.json`. | `gh run list --workflow ci.yml --limit 100`; run 51862607694 `npm test` total 18.4 s. Three full suites at once on 8 CPUs all passed (`test_mock_draft.js` 12.7 s of 15 s, `test_gametheory.js` 9.3 s of 12 s: thin but not exceeded). |
| Can an outage, or a new advisory in an unchanged package, fail an unrelated change? | **Confirmed**, both. By design; see Recommendation 1. | `npm_config_registry=http://127.0.0.1:9 npm_config_fetch_retries=0 node test/test_dependencies.js` → `Error: npm audit reported error`. Replacing the accepted `qs` GHSA ID in a scratch copy (standing in for a new advisory) → `npm audit found unreviewed vulnerabilities`. |
| `AGENTS.md` repeats the test list, and tests check the prose. Simpler single source? | **Confirmed.** A new file needs the runner list, `timing_budget.json`, the `AGENTS.md` list, its count word and a README row. | `test/test_docs.js:101-139`; fix in `tooling-10b`. |
| The hook matches command text. Do indirect writes get through? | **Confirmed.** `node -e`, `python3 -c`, `git checkout`, `git clean` and a variable all pass. | E4. |

## Prior work read

`docs/test-health/audit-2026-12.md`, `docs/gate-coverage/audit-2026-12.md`, `docs/bug-scan/tooling-mcp-2026-12.md`,
`docs/drift-audit/tooling-mcp-2026-12.md`, `docs/codebase-health/leaks-2026-12.md`, the dependency rows of
`docs/security/audit-2026-10.md` and `-11.md`, and issues #46, #109, #174, #178, #182, #237, #238, #240, #257, #259, #260,
#261 and #234. Existing issues were searched for each finding; no open or closed duplicate was found.

Known items not raised again: `test_server.js` socket leak allowlist (test-health F6), fixed-sleep assertions (F2),
Node 24 only in CI (gate coverage), `start.sh`'s fixed browser URL (scoped out in #238), and the bug scan's
"Not confirmed" list.
