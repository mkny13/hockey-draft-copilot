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

    // --- real runner against throwaway fixtures ---
    const fixDir = mkTmp('runner-fixtures-');
    const leakFile = path.join(fixDir, 'fix_leak.js');
    const dirtyFile = path.join(fixDir, 'fix_dirty.js');
    const dirtyDirFile = path.join(fixDir, 'dirty-dir.txt');
    const slowFile = path.join(fixDir, 'fix_slow.js');
    const okFile = path.join(fixDir, 'fix_ok.js');
    const preExistingDir = mkTmp('copilot-fixture-');
    fs.writeFileSync(leakFile, "setInterval(() => {}, 1000); process.exit(0);\n");
    fs.writeFileSync(dirtyFile, `require('fs').writeFileSync(${JSON.stringify(dirtyDirFile)}, require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'copilot-fixture-')));\n`);
    fs.writeFileSync(slowFile, "setTimeout(() => {}, 400);\n");
    fs.writeFileSync(okFile, "// nothing\n");

    const quiet = (fn) => {
      const o = console.log, e = console.error;
      console.log = () => {}; console.error = () => {};
      return fn().finally(() => { console.log = o; console.error = e; });
    };
    const budgetAll = { 'fix_leak.js': 5000, 'fix_dirty.js': 5000, 'fix_slow.js': 100, 'fix_ok.js': 5000 };
    const before = new Set(fs.readdirSync(os.tmpdir()));
    const { results } = await quiet(() => runTests([leakFile, dirtyFile, slowFile, okFile], { budget: budgetAll, budgetOff: false, allowlist: {} }));
    const status = Object.fromEntries(results.map((r) => [r.file, r.outcome]));
    const concurrentDir = mkTmp('copilot-fixture-');
    const dirtyDir = fs.readFileSync(dirtyDirFile, 'utf8');
    assert.strictEqual(path.dirname(dirtyDir), os.tmpdir());
    assert(path.basename(dirtyDir).startsWith('copilot-fixture-'));
    assert(!before.has(path.basename(dirtyDir)), 'dirty fixture directory must be new');
    fs.rmSync(dirtyDir, { recursive: true, force: true });
    assert(fs.existsSync(preExistingDir), 'cleanup must preserve pre-existing fixture directories');
    assert(fs.existsSync(concurrentDir), 'cleanup must preserve directories created by another process during the run');
    assert(!fs.existsSync(dirtyDir), 'cleanup must remove the dirty fixture directory');
    assert.strictEqual(status['fix_leak.js'], 'leak');
    assert.strictEqual(status['fix_dirty.js'], 'dirty');
    assert.strictEqual(status['fix_slow.js'], 'over-budget');
    assert.strictEqual(status['fix_ok.js'], 'pass');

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

    console.log('✓ runner guards: leak, dirty, over-budget, missing-budget, allowlist, budget file');
  } finally {
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
