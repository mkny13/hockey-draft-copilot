const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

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

(async () => {
  try {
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

    console.log('✓ runner guards: leak, dirty, over-budget, missing-budget, allowlist, budget file, parallel execution');
  } finally {
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
