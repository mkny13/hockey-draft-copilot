const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const runner = require(path.join(repoRoot, 'scripts', 'run_tests.js'));
const {
  TEST_FILES, HANDLE_LEAK_ALLOWLIST, LEAK_SENTINEL, parseLeakSentinel, diffSnapshots,
  evaluateBudget, classifyOutcome, runTests, loadBudget,
} = runner;

const tmpDirs = [];
function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

// Node exits 0 when only an unsettled promise remains, so an async test file must
// start out failing and clear the exit code as the last thing it does.
function asyncExitGuardProblem(source) {
  const lines = source.split('\n').map((l) => l.trimEnd());
  const start = lines.findIndex((l) => /^(?:;|void |await )?\(\s*async\b|^async function main\b/.test(l));
  if (start === -1) return null;
  if (!lines.slice(0, start).includes('process.exitCode = 1;')) {
    return 'needs a top-level `process.exitCode = 1;` before the async IIFE';
  }
  const end = lines.findIndex((l, i) => i > start && /^\}\)\(\)/.test(l));
  if (end === -1) return 'async runner must be a top-level `(async () => { ... })()` IIFE';
  const last = lines.slice(start + 1, end).filter((l) => l.trim()).pop() || '';
  if (last.trim() !== 'process.exitCode = 0;') {
    return '`process.exitCode = 0;` must be the last statement of the async IIFE';
  }
  return null;
}

// --- process cleanup helpers ---
const pidFiles = [];
const readPid = (file) => parseInt(fs.readFileSync(file, 'utf8'), 10);
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err.code === 'ESRCH') return false;
    throw err;
  }
};
async function assertDead(pidFile, message) {
  const pid = readPid(pidFile);
  const t = Date.now();
  while (isAlive(pid) && Date.now() - t < 1000) await new Promise((r) => setTimeout(r, 20));
  assert(!isAlive(pid), `${message} (pid ${pid} still alive)`);
}
// Source for a fixture that starts a long-lived (but self-expiring) child and records its pid.
const spawnerSource = (pidFile, { stdio = 'ignore', detached = false, hang = false } = {}) => {
  pidFiles.push(pidFile);
  return [
    `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], ${JSON.stringify({ stdio, detached })});`,
    `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`,
    `c.unref();`,
    hang ? `setTimeout(() => {}, 15000);` : '',
    '',
  ].join('\n');
};
// Runs the runner CLI on one fixture without blocking, with its own TMPDIR.
function startCli(file, env) {
  const startTime = Date.now();
  const tmp = mkTmp('runner-cli-tmp-');
  const child = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'run_tests.js'), file], {
    cwd: repoRoot,
    env: { ...process.env, TMPDIR: tmp, TEST_BUDGET: 'off', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const done = new Promise((resolve) => {
    child.on('close', (status) => resolve({ status, output, elapsedMs: Date.now() - startTime, tmp }));
  });
  return { child, done };
}

process.exitCode = 1;
(async () => {
  try {
    // A grandchild that escapes the process group (detached) and holds stdout must not keep
    // the runner alive. Takes ~4s, so it runs alongside the tests below.
    const escDir = mkTmp('runner-escape-');
    const escFile = path.join(escDir, 'fix_escape.js');
    fs.writeFileSync(escFile, spawnerSource(path.join(escDir, 'pid'), { stdio: 'inherit', detached: true, hang: true }));
    const escaped = startCli(escFile, { TEST_TIMEOUT_MS: '1000' });
    // --- async exit-code guard ---
    const guarded = 'process.exitCode = 1;\n(async () => {\n  await x;\n  process.exitCode = 0;\n})().catch(f);\n';
    assert.strictEqual(asyncExitGuardProblem(guarded), null);
    assert.strictEqual(asyncExitGuardProblem('const a = 1;\n'), null, 'synchronous files need no guard');
    assert(asyncExitGuardProblem(guarded.replace('process.exitCode = 1;\n', '')), 'missing initial exitCode = 1');
    assert(asyncExitGuardProblem(guarded.replace('  process.exitCode = 0;\n', '')), 'missing final exitCode = 0');
    assert(asyncExitGuardProblem(guarded.replace('  await x;\n  process.exitCode = 0;', '  process.exitCode = 0;\n  await x;')), 'exitCode = 0 must be last');
    assert(asyncExitGuardProblem('async function main() {}\nmain();\n'), 'unguarded async main');
    for (const f of fs.readdirSync(__dirname).filter((n) => /^test_.*\.js$/.test(n))) {
      const problem = asyncExitGuardProblem(fs.readFileSync(path.join(__dirname, f), 'utf8'));
      assert.strictEqual(problem, null, `test/${f}: ${problem}`);
    }

    // --- pure helpers ---
    assert.deepStrictEqual(parseLeakSentinel(`noise\n${LEAK_SENTINEL} ["Timeout","TCPServerWrap"]\n`), ['Timeout', 'TCPServerWrap']);
    assert.deepStrictEqual(parseLeakSentinel('nothing here'), []);
    assert.deepStrictEqual(parseLeakSentinel(`${LEAK_SENTINEL} not-json`), []);

    assert.deepStrictEqual(
      diffSnapshots({ git: [' M a'], tmp: ['/t/copilot-1'] }, { git: [' M a', '?? b'], tmp: ['/t/copilot-1', '/t/hockey-2'] }),
      { git: ['?? b'], tmp: ['/t/hockey-2'] }
    );

    assert.strictEqual(evaluateBudget('a.js', 100, { 'a.js': 200 }, false), null);
    assert.strictEqual(evaluateBudget('a.js', 300, { 'a.js': 200 }, false).outcome, 'over-budget');
    const missing = evaluateBudget('b.js', 1, { 'a.js': 200 }, false);
    assert.strictEqual(missing.outcome, 'over-budget');
    assert(/timing_budget\.json/.test(missing.message), 'missing-budget message must tell the author where to add it');
    assert.strictEqual(evaluateBudget('a.js', 300, {}, true), null, 'TEST_BUDGET=off disables the check');

    const base = { file: 'a.js', rawOutcome: 'pass', elapsedMs: 1, leaks: [], diff: { git: [], tmp: [] }, budget: { 'a.js': 100 }, allowlist: {} };
    assert.strictEqual(classifyOutcome(base).outcome, 'pass');
    assert.strictEqual(classifyOutcome({ ...base, leaks: ['Timeout'] }).outcome, 'leak');
    assert.strictEqual(classifyOutcome({ ...base, leaks: ['Timeout'], allowlist: { 'a.js': { reason: 'known' } } }).outcome, 'pass');
    assert.strictEqual(
      classifyOutcome({ ...base, leaks: ['TCPSocketWrap'], allowlist: { 'a.js': { reason: 'known', types: ['TCPSocketWrap'] } } }).outcome,
      'pass',
      'allowlisted handle type in allow.types must pass'
    );
    const disallowedLeak = classifyOutcome({
      ...base,
      leaks: ['TCPSocketWrap', 'ProcessWrap'],
      allowlist: { 'a.js': { reason: 'known', types: ['TCPSocketWrap'] } },
    });
    assert.strictEqual(disallowedLeak.outcome, 'leak', 'disallowed handle type not in allow.types must fail as leak');
    assert(
      disallowedLeak.notes.some((n) => n.includes('ProcessWrap')),
      `disallowed leak note should name ProcessWrap: ${disallowedLeak.notes.join('; ')}`
    );
    assert.strictEqual(classifyOutcome({ ...base, diff: { git: [], tmp: ['/t/copilot-x'] } }).outcome, 'dirty');
    assert.strictEqual(classifyOutcome({ ...base, rawOutcome: 'fail', leaks: ['Timeout'] }).outcome, 'fail');

    // --- budget file + allowlist integrity ---
    const budget = loadBudget();
    for (const f of TEST_FILES) {
      assert(Number.isFinite(budget[f]) && budget[f] >= 5000, `test/timing_budget.json needs an entry >= 5000ms for ${f}`);
    }
    for (const f of Object.keys(budget)) {
      assert(TEST_FILES.includes(f), `test/timing_budget.json has an entry for unknown file ${f}`);
    }
    for (const [f, entry] of Object.entries(HANDLE_LEAK_ALLOWLIST)) {
      assert(TEST_FILES.includes(f), `HANDLE_LEAK_ALLOWLIST names unknown file ${f}`);
      assert(entry && typeof entry.reason === 'string' && entry.reason.trim(), `HANDLE_LEAK_ALLOWLIST entry ${f} needs a non-empty reason`);
    }
    assert.deepStrictEqual(
      HANDLE_LEAK_ALLOWLIST['test_server.js'].types,
      ['TCPSocketWrap'],
      "HANDLE_LEAK_ALLOWLIST['test_server.js'].types must be ['TCPSocketWrap']"
    );
    for (let i = 1; i < TEST_FILES.length; i++) {
      const prevBudget = budget[TEST_FILES[i - 1]] || 0;
      const currBudget = budget[TEST_FILES[i]] || 0;
      assert(
        prevBudget >= currBudget,
        `TEST_FILES must be ordered longest-budget-first: ${TEST_FILES[i - 1]} (${prevBudget}ms) came before ${TEST_FILES[i]} (${currBudget}ms)`
      );
    }

    // --- real runner against throwaway fixtures ---
    const fixDir = mkTmp('runner-fixtures-');
    const leakFile = path.join(fixDir, 'fix_leak.js');
    const dirtyFile = path.join(fixDir, 'fix_dirty.js');
    const dirtyDirFile = path.join(fixDir, 'dirty-dir.txt');
    const slowFile = path.join(fixDir, 'fix_slow.js');
    const okFile = path.join(fixDir, 'fix_ok.js');
    fs.writeFileSync(leakFile, "setInterval(() => {}, 1000); process.exit(0);\n");
    fs.writeFileSync(dirtyFile, `require('fs').writeFileSync(${JSON.stringify(dirtyDirFile)}, require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'copilot-fixture-')));\n`);
    const fsLeakFile = path.join(fixDir, 'fix_fsleak.js');
    fs.writeFileSync(fsLeakFile, "require('fs').readFile(__filename, () => {}); process.exit(0);\n");
    fs.writeFileSync(slowFile, "setTimeout(() => {}, 400);\n");
    fs.writeFileSync(okFile, "// nothing\n");

    const errLines = [];
    const quiet = (fn) => {
      const o = console.log, e = console.error;
      console.log = () => {}; console.error = (...a) => { errLines.push(a.join(' ')); };
      return fn().finally(() => { console.log = o; console.error = e; });
    };
    const runnerTmpEntries = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('runner-tmp-'));
    const budgetAll = { 'fix_leak.js': 5000, 'fix_dirty.js': 5000, 'fix_slow.js': 100, 'fix_ok.js': 5000, 'fix_fsleak.js': 5000 };
    const runnerTmpBefore = new Set(runnerTmpEntries());
    const { results } = await quiet(() => runTests([leakFile, dirtyFile, slowFile, okFile, fsLeakFile], { budget: budgetAll, budgetOff: false, allowlist: {} }));
    const status = Object.fromEntries(results.map((r) => [r.file, r.outcome]));
    const dirtyDir = fs.readFileSync(dirtyDirFile, 'utf8');
    assert.notStrictEqual(path.dirname(dirtyDir), os.tmpdir(), 'child os.tmpdir() must be a private dir, not the shared one');
    assert(path.basename(path.dirname(dirtyDir)).startsWith('runner-tmp-'), `child TMPDIR should be runner-tmp-*: ${dirtyDir}`);
    assert(!fs.existsSync(path.dirname(dirtyDir)), 'runner must remove the private TMPDIR afterward');
    assert(!fs.existsSync(dirtyDir), 'dirty fixture directory must go with the private TMPDIR');
    assert.deepStrictEqual(runnerTmpEntries().filter((n) => !runnerTmpBefore.has(n)), [], 'no runner-tmp-* may remain');
    assert.strictEqual(status['fix_leak.js'], 'leak');
    assert.strictEqual(status['fix_fsleak.js'], 'leak', 'an unfinished fs request at exit must be reported as a leak');
    assert.strictEqual(status['fix_dirty.js'], 'dirty');
    assert.strictEqual(status['fix_slow.js'], 'over-budget');
    assert.strictEqual(status['fix_ok.js'], 'pass');
    assert(errLines.some((l) => /fix_dirty\.js/.test(l) && /temp entr/.test(l) && /copilot-fixture-/.test(l)), `dirty message should name the temp artifact:\n${errLines.join('\n')}`);
    assert(classifyOutcome({ ...base, diff: { git: ['?? x'], tmp: [] } }).notes.join('\n').includes('new repo file'), 'repo-file note names its kind');

    // an unrelated actor creating copilot-* in the shared tmpdir mid-run must not make a file dirty
    const goFile = path.join(fixDir, 'go.flag');
    const waitFile = path.join(fixDir, 'fix_wait.js');
    fs.writeFileSync(waitFile, `const fs = require('fs'); const t = Date.now(); (function w() { if (fs.existsSync(${JSON.stringify(goFile)}) || Date.now() - t > 8000) return; setTimeout(w, 20); })();\n`);
    let unrelated = null;
    const racing = quiet(() => runTests([waitFile], { budget: { 'fix_wait.js': 20000 }, budgetOff: false, allowlist: {} }));
    await new Promise((r) => setTimeout(r, 500));
    unrelated = mkTmp('copilot-unrelated-');
    fs.writeFileSync(goFile, 'go');
    const raced = await racing;
    assert.strictEqual(raced.results[0].outcome, 'pass', 'unrelated copilot-* dir in shared tmpdir must not cause dirty');
    assert(fs.existsSync(unrelated), 'runner must not touch unrelated temp dirs');

    // missing budget entry fails; TEST_BUDGET=off lets it pass
    const noBudget = await quiet(() => runTests([okFile], { budget: {}, budgetOff: false, allowlist: {} }));
    assert.strictEqual(noBudget.results[0].outcome, 'over-budget');
    const off = await quiet(() => runTests([okFile], { budget: {}, budgetOff: true, allowlist: {} }));
    assert.strictEqual(off.results[0].outcome, 'pass');

    // the CLI (what `npm test` runs) exits non-zero for the leaking fixture
    const cli = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'run_tests.js'), leakFile], {
      cwd: repoRoot, encoding: 'utf8', env: { ...process.env, TEST_BUDGET: 'off' },
    });
    assert.notStrictEqual(cli.status, 0, 'npm test must exit non-zero for a leaking test file');
    assert(/^leak\s+fix_leak\.js/m.test(cli.stdout), `summary should show leak:\n${cli.stdout}`);

    // an await that never settles must be reported as fail, not pass
    const hangFile = path.join(fixDir, 'fix_unsettled.js');
    fs.writeFileSync(hangFile, 'process.exitCode = 1;\n(async () => {\n  await new Promise(() => {});\n  process.exitCode = 0;\n})();\n');
    const hung = await quiet(() => runTests([hangFile], { budget: { 'fix_unsettled.js': 5000 }, budgetOff: false, allowlist: {} }));
    assert.strictEqual(hung.results[0].outcome, 'fail', 'unsettled await must fail');
    assert.strictEqual(hung.allPassed, false);

    // parallel execution with jobs > 1 finishes faster than sequential (jobs=1) and preserves file order
    const parA = path.join(fixDir, 'fix_par_a.js');
    const parB = path.join(fixDir, 'fix_par_b.js');
    fs.writeFileSync(parA, "setTimeout(() => console.log('par-a-done'), 600);\n");
    fs.writeFileSync(parB, "setTimeout(() => console.log('par-b-done'), 600);\n");
    const parOpts = {
      budget: { 'fix_par_a.js': 5000, 'fix_par_b.js': 5000 },
      budgetOff: false,
      allowlist: {},
    };
    const seqRes = await quiet(() => runTests([parA, parB], { ...parOpts, jobs: 1 }));
    const parRes = await quiet(() => runTests([parA, parB], { ...parOpts, jobs: 2 }));
    assert.strictEqual(seqRes.allPassed, true);
    assert.strictEqual(parRes.allPassed, true);
    assert.deepStrictEqual(parRes.results.map((r) => r.file), ['fix_par_a.js', 'fix_par_b.js'], 'parallel results must preserve input order');
    assert(
      parRes.totalElapsedMs < seqRes.totalElapsedMs * 0.85,
      `expected parallel run (jobs=2) to beat sequential baseline (jobs=1) by >=15%, got par=${parRes.totalElapsedMs}ms vs seq=${seqRes.totalElapsedMs}ms`
    );

    // a file left in the repo fails the run (scratch git repo, never the real one)
    const scratch = mkTmp('runner-scratch-repo-');
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: scratch, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    const scratchOpts = { repoRoot: scratch, budgetOff: true, allowlist: {} };
    const clean = await quiet(() => runTests([okFile], scratchOpts));
    assert.strictEqual(clean.allPassed, true, 'clean fixture in scratch repo must pass');
    const writerFile = path.join(fixDir, 'fix_repo_write.js');
    fs.writeFileSync(writerFile, `require('fs').writeFileSync(${JSON.stringify(path.join(scratch, 'leftover.txt'))}, 'x');\n`);
    errLines.length = 0;
    const left = await quiet(() => runTests([writerFile, okFile], { ...scratchOpts, jobs: 2 }));
    assert.strictEqual(left.allPassed, false, 'a new repo file must fail the run');
    assert(left.results.every((r) => r.outcome === 'pass'), 'a repo file is blamed on the run, not on overlapping files');
    assert(errLines.some((l) => /GUARD:.*new repo file.*leftover\.txt/.test(l)), `guard should name the leftover file:\n${errLines.join('\n')}`);

    // a git failure fails the run
    await assert.rejects(
      quiet(() => runTests([okFile], { ...scratchOpts, repoRoot: mkTmp('runner-not-a-repo-') })),
      /git/
    );

    // no process a test leaves in its group survives it, whether or not it holds stdout
    for (const stdio of ['ignore', 'inherit']) {
      const name = `fix_orphan_${stdio}.js`;
      const file = path.join(fixDir, name);
      const pidFile = path.join(fixDir, `orphan_${stdio}.pid`);
      fs.writeFileSync(file, spawnerSource(pidFile, { stdio }));
      const res = await quiet(() => runTests([file], { budget: { [name]: 5000 }, budgetOff: false, allowlist: {} }));
      assert.strictEqual(res.results[0].outcome, 'pass', `${name} should pass`);
      await assertDead(pidFile, `${name}: child of a passing test must be killed`);
    }

    // timeout with a grandchild inheriting stdout: exits near the limit and leaves nothing running
    const timeoutHangFile = path.join(fixDir, 'fix_timeout_hang.js');
    const hangPid = path.join(fixDir, 'hang.pid');
    fs.writeFileSync(timeoutHangFile, spawnerSource(hangPid, { stdio: 'inherit', hang: true }));
    const hungTimeout = await startCli(timeoutHangFile, { TEST_TIMEOUT_MS: '1000' }).done;
    assert.notStrictEqual(hungTimeout.status, 0);
    assert(/^timeout\s+fix_timeout_hang\.js/m.test(hungTimeout.output), `summary should show timeout:\n${hungTimeout.output}`);
    assert(hungTimeout.elapsedMs < 6000, `runner should exit soon after the 1000ms limit, took ${hungTimeout.elapsedMs}ms`);
    await assertDead(hangPid, 'grandchild of a timed-out test must be killed');

    // Ctrl-C: SIGINT to the runner reaches the test's process group
    const intFile = path.join(fixDir, 'fix_int.js');
    const intPid = path.join(fixDir, 'int.pid');
    fs.writeFileSync(intFile, spawnerSource(intPid, { stdio: 'inherit', hang: true }));
    const interrupted = startCli(intFile, {});
    const waitStart = Date.now();
    while (!(fs.existsSync(intPid) && fs.readFileSync(intPid, 'utf8'))) {
      assert(Date.now() - waitStart < 5000, 'fix_int.js never started');
      await new Promise((r) => setTimeout(r, 20));
    }
    interrupted.child.kill('SIGINT');
    const intRes = await interrupted.done;
    assert.strictEqual(intRes.status, 130, `interrupted runner should exit 130:\n${intRes.output}`);
    await assertDead(intPid, 'SIGINT must reach the test process group');
    assert.deepStrictEqual(fs.readdirSync(intRes.tmp).filter((n) => n.startsWith('runner-')), [], 'interrupted runner must remove its temp dirs');

    const esc = await escaped.done;
    assert(/^timeout\s+fix_escape\.js/m.test(esc.output), `summary should show timeout:\n${esc.output}`);
    assert(esc.elapsedMs < 8000, `an escaped pipe holder must not keep the runner alive, took ${esc.elapsedMs}ms`);

    console.log('✓ runner guards: leak, dirty, over-budget, missing-budget, allowlist, budget file, parallel execution, process cleanup');
  } finally {
    for (const f of pidFiles) {
      try { process.kill(readPid(f), 'SIGKILL'); } catch (_) {}
    }
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  }
  process.exitCode = 0;
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
