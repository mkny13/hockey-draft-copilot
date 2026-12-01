#!/usr/bin/env node

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_FILES = [
  'test_gametheory.js',
  'test_data.js',
  'test_server.js',
  'test_sync.js',
  'test_app.js',
  'test_mock_draft.js',
  'test_docs.js',
  'test_mcp.js',
  'test_live_data_guard.js',
  'test_dependencies.js',
  'test_runner.js',
];

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_SLOW_MS = 10000;

const BUDGET_FILE = path.resolve(__dirname, '..', 'test', 'timing_budget.json');
const LEAK_SENTINEL = '__COPILOT_RUNNER_LEAKS__';
// Resource types that are stdio plumbing, not leaks.
const IGNORED_RESOURCES = ['TTYWrap', 'PipeWrap', 'FSReqCallback'];

// Written into TMPDIR by Node itself (V8 compile cache, e.g. via spawned npm), not by tests.
const IGNORED_TMP_ENTRIES = ['node-compile-cache'];

// Test files allowed to exit with live handles. Each entry needs a reason; leaks are
// printed as warnings. Keys are test file basenames, values are { reason, types? }.
const HANDLE_LEAK_ALLOWLIST = {
  'test_server.js': {
    reason: 'exits with TCPSocketWrap client sockets still open after the spawned-server tests (keep-alive connections); tracked by the leak audit under #172',
  },
};

// Preload for each test file: on exit, report live handles (e.g. a setInterval left
// running before process.exit(0)) on stderr with a sentinel prefix.
function leakPreloadSource() {
  return [
    `process.on('exit', function () {`,
    `  try {`,
    `    var ignored = ${JSON.stringify(IGNORED_RESOURCES.concat(['TTYWrap']))};`,
    `    var res = process.getActiveResourcesInfo().filter(function (r) { return ignored.indexOf(r) === -1; });`,
    `    if (res.length) process._rawDebug(${JSON.stringify(LEAK_SENTINEL)} + ' ' + JSON.stringify(res));`,
    `  } catch (_) {}`,
    `});`,
    ``,
  ].join('\n');
}

// Returns the leaked resource types reported in a test file's stderr (or []).
function parseLeakSentinel(stderrText) {
  const leaks = [];
  for (const line of String(stderrText || '').split('\n')) {
    const idx = line.indexOf(LEAK_SENTINEL + ' ');
    if (idx === -1) continue;
    try {
      const parsed = JSON.parse(line.slice(idx + LEAK_SENTINEL.length + 1));
      if (Array.isArray(parsed)) leaks.push(...parsed.map(String));
    } catch (_) {}
  }
  return leaks;
}

function stripLeakSentinel(text) {
  return text.split('\n').filter((l) => !l.includes(LEAK_SENTINEL + ' ')).join('\n');
}

function gitStatusSnapshot(repoRoot) {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').filter(Boolean);
  } catch (_) {
    return [];
  }
}

// Lists every entry in the per-file private TMPDIR (nothing else can write there).
function tmpSnapshot(dir) {
  if (!dir) return [];
  try {
    return fs.readdirSync(dir).filter((n) => !IGNORED_TMP_ENTRIES.includes(n)).map((n) => path.join(dir, n));
  } catch (_) {
    return [];
  }
}

function snapshotState(repoRoot, tmpDir) {
  return { git: gitStatusSnapshot(repoRoot), tmp: tmpSnapshot(tmpDir) };
}

// Entries present in `after` but not in `before`.
function diffSnapshots(before, after) {
  const g = new Set(before.git);
  const t = new Set(before.tmp);
  return {
    git: after.git.filter((x) => !g.has(x)),
    tmp: after.tmp.filter((x) => !t.has(x)),
  };
}

function loadBudget(file = BUDGET_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Returns null when fine, else { outcome, message }.
function evaluateBudget(file, elapsedMs, budget, off) {
  if (off) return null;
  const limit = budget && budget[file];
  if (typeof limit !== 'number' || !(limit > 0)) {
    return { outcome: 'over-budget', message: `${file} has no entry in test/timing_budget.json; add a ceiling in ms (max(3x median of 3 runs, 5000))` };
  }
  if (elapsedMs > limit) {
    return { outcome: 'over-budget', message: `${file} took ${elapsedMs}ms, over its ${limit}ms budget in test/timing_budget.json` };
  }
  return null;
}

// Combines the raw outcome with the guard results into the final status.
function classifyOutcome({ file, rawOutcome, elapsedMs, leaks, diff, budget, budgetOff, allowlist }) {
  if (rawOutcome !== 'pass') return { outcome: rawOutcome, notes: [] };
  const notes = [];
  const allow = (allowlist || {})[file];
  if (leaks && leaks.length) {
    if (allow && allow.reason) {
      notes.push(`WARNING: ${file} leaks [${leaks.join(', ')}] (allowlisted: ${allow.reason})`);
    } else {
      notes.push(`${file} exited with live handles: ${leaks.join(', ')}`);
      return { outcome: 'leak', notes };
    }
  }
  if (diff && (diff.git.length || diff.tmp.length)) {
    if (diff.git.length) notes.push(`${file} left new repo file(s): ${diff.git.join(', ')}`);
    if (diff.tmp.length) notes.push(`${file} left new temp entr(ies) in its private TMPDIR: ${diff.tmp.join(', ')}`);
    return { outcome: 'dirty', notes };
  }
  const over = evaluateBudget(file, elapsedMs, budget, budgetOff);
  if (over) {
    notes.push(over.message);
    return { outcome: over.outcome, notes };
  }
  return { outcome: 'pass', notes };
}

function resolveTestFile(file, repoRoot) {
  if (path.isAbsolute(file) && fs.existsSync(file)) {
    return file;
  }
  const fromCwd = path.resolve(process.cwd(), file);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  const fromRepo = path.resolve(repoRoot, file);
  if (fs.existsSync(fromRepo)) {
    return fromRepo;
  }
  const inTest = path.resolve(repoRoot, 'test', path.basename(file));
  if (fs.existsSync(inTest)) {
    return inTest;
  }
  return path.resolve(repoRoot, 'test', file);
}

function runTestFile(file, repoRoot, timeoutMs, slowMs, opts = {}) {
  return new Promise((resolve) => {
    const filePath = resolveTestFile(file, repoRoot);
    const fileLabel = path.basename(file);
    const startTime = Date.now();
    let timedOut = false;
    let timer = null;
    let forceKillTimer = null;
    let settled = false;

    const privateTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-tmp-'));
    const removePrivateTmp = () => fs.rmSync(privateTmp, { recursive: true, force: true });
    const before = snapshotState(repoRoot, privateTmp);
    let stderrText = '';
    const spawnArgs = opts.preloadPath ? ['--require', opts.preloadPath, filePath] : [filePath];

    const child = spawn(process.execPath, spawnArgs, {
      cwd: repoRoot,
      env: { ...process.env, TMPDIR: privateTmp, TMP: privateTmp, TEMP: privateTmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
    });

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString();
      const visible = stripLeakSentinel(chunk.toString());
      if (visible) process.stderr.write(visible);
    });

    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch (_) {}

      forceKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch (_) {}
      }, 1000);
      forceKillTimer.unref();

      const hardCloseTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          removePrivateTmp();
          const elapsedMs = Date.now() - startTime;
          console.error(`\nTIMEOUT: ${fileLabel} exceeded ${timeoutMs}ms limit`);
          resolve({
            file: fileLabel,
            outcome: 'timeout',
            elapsedMs,
            isSlow: elapsedMs > slowMs,
          });
        }
      }, 3000);
      hardCloseTimer.unref();
    }, timeoutMs);

    function cleanup() {
      if (timer) clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
    }

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      const elapsedMs = Date.now() - startTime;
      let outcome;
      if (timedOut) {
        outcome = 'timeout';
        console.error(`\nTIMEOUT: ${fileLabel} exceeded ${timeoutMs}ms limit`);
      } else if (code === 0) {
        outcome = 'pass';
      } else {
        outcome = 'fail';
      }

      const classified = classifyOutcome({
        file: fileLabel,
        rawOutcome: outcome,
        elapsedMs,
        leaks: parseLeakSentinel(stderrText),
        diff: diffSnapshots(before, snapshotState(repoRoot, privateTmp)),
        budget: opts.budget,
        budgetOff: opts.budgetOff,
        allowlist: opts.allowlist || HANDLE_LEAK_ALLOWLIST,
      });
      outcome = classified.outcome;
      removePrivateTmp();
      for (const note of classified.notes) {
        console.error(`${note.startsWith('WARNING') ? '' : 'GUARD: '}${note}`);
      }

      resolve({
        file: fileLabel,
        outcome,
        elapsedMs,
        isSlow: elapsedMs > slowMs,
      });
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      removePrivateTmp();

      const elapsedMs = Date.now() - startTime;
      console.error(`Failed to start ${fileLabel}: ${err.message}`);
      resolve({
        file: fileLabel,
        outcome: 'fail',
        elapsedMs,
        isSlow: elapsedMs > slowMs,
      });
    });
  });
}

async function runTests(files, options = {}) {
  const repoRoot = path.resolve(__dirname, '..');
  const timeoutMs = (process.env.TEST_TIMEOUT_MS && parseInt(process.env.TEST_TIMEOUT_MS, 10) > 0)
    ? parseInt(process.env.TEST_TIMEOUT_MS, 10)
    : DEFAULT_TIMEOUT_MS;
  const slowMs = (process.env.TEST_SLOW_MS && parseInt(process.env.TEST_SLOW_MS, 10) > 0)
    ? parseInt(process.env.TEST_SLOW_MS, 10)
    : DEFAULT_SLOW_MS;

  const targetFiles = (files && files.length > 0) ? files : TEST_FILES;
  const totalStartTime = Date.now();
  const results = [];

  const budgetOff = options.budgetOff !== undefined ? options.budgetOff : process.env.TEST_BUDGET === 'off';
  const budget = options.budget || (budgetOff ? {} : loadBudget());
  const preloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-preload-'));
  const preloadPath = path.join(preloadDir, 'leak_preload.js');
  fs.writeFileSync(preloadPath, leakPreloadSource());

  try {
    for (const file of targetFiles) {
      const res = await runTestFile(file, repoRoot, timeoutMs, slowMs, {
        preloadPath,
        budget,
        budgetOff,
        allowlist: options.allowlist,
      });
      results.push(res);
    }
  } finally {
    fs.rmSync(preloadDir, { recursive: true, force: true });
  }

  const totalElapsedMs = Date.now() - totalStartTime;

  console.log('\n--- Test Summary ---');
  for (const res of results) {
    const slowMarker = res.isSlow ? '  SLOW' : '';
    console.log(`${res.outcome.padEnd(12)} ${res.file.padEnd(22)} ${String(res.elapsedMs).padStart(6)}ms${slowMarker}`);
  }
  console.log(`Total: ${totalElapsedMs}ms`);

  const allPassed = results.length > 0 && results.every((r) => r.outcome === 'pass');
  return { allPassed, results, totalElapsedMs };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const filesToRun = args.length > 0 ? args : TEST_FILES;
  runTests(filesToRun)
    .then(({ allPassed }) => {
      process.exitCode = allPassed ? 0 : 1;
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = {
  TEST_FILES,
  runTests,
  runTestFile,
  HANDLE_LEAK_ALLOWLIST,
  LEAK_SENTINEL,
  leakPreloadSource,
  parseLeakSentinel,
  snapshotState,
  diffSnapshots,
  evaluateBudget,
  classifyOutcome,
  loadBudget,
};
