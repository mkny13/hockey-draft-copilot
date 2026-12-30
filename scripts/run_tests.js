#!/usr/bin/env node

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_SLOW_MS = 10000;
// How long test process groups get to act on a forwarded signal before SIGKILL.
const INTERRUPT_GRACE_MS = 500;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const BUDGET_FILE = path.resolve(__dirname, '..', 'test', 'timing_budget.json');
const LEAK_SENTINEL = '__COPILOT_RUNNER_LEAKS__';
// Resource types that are stdio plumbing, not leaks.
const IGNORED_RESOURCES = ['TTYWrap', 'PipeWrap'];

// Written into TMPDIR by Node itself (V8 compile cache, e.g. via spawned npm), not by tests.
const IGNORED_TMP_ENTRIES = ['node-compile-cache'];

// Test files allowed to exit with live handles. Each entry needs a reason; leaks are
// printed as warnings. Keys are test file basenames, values are { reason, types? }.
const HANDLE_LEAK_ALLOWLIST = {
  'test_server.js': {
    reason: 'exits with TCPSocketWrap client sockets still open after the spawned-server tests (keep-alive connections); tracked by the leak audit under #172',
    types: ['TCPSocketWrap'],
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
  // Throws on any git failure: a guard that cannot look must not report pass.
  const out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\n').filter(Boolean);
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

// Per-file state is the private TMPDIR only; git status is compared once around the whole run.
function snapshotState(tmpDir) {
  return { git: [], tmp: tmpSnapshot(tmpDir) };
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

// Discover test/test_*.js files on disk, starting longest budget first.
function discoverTestFiles(testDir = path.resolve(__dirname, '..', 'test'), budgetFile = BUDGET_FILE) {
  let budget = {};
  try {
    budget = loadBudget(budgetFile);
  } catch (_) {}
  return fs.readdirSync(testDir)
    .filter((file) => /^test_.*\.js$/.test(file))
    .sort((a, b) => ((budget[b] || 0) - (budget[a] || 0)) || a.localeCompare(b));
}

const TEST_FILES = discoverTestFiles();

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
      const allowedTypes = Array.isArray(allow.types) ? allow.types : null;
      const allowed = allowedTypes ? leaks.filter((t) => allowedTypes.includes(t)) : leaks;
      const disallowed = allowedTypes ? leaks.filter((t) => !allowedTypes.includes(t)) : [];
      if (allowed.length) {
        notes.push(`WARNING: ${file} leaks [${allowed.join(', ')}] (allowlisted: ${allow.reason})`);
      }
      if (disallowed.length) {
        notes.push(`${file} exited with disallowed live handles: ${disallowed.join(', ')}`);
        return { outcome: 'leak', notes };
      }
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

// Each test file leads its own process group (POSIX), so a negative pid reaches
// everything it spawned, short of processes that start a group of their own.
function killProcessGroup(child, signal) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch (err) {
    if (err.code === 'ESRCH') return; // group already gone
    try {
      child.kill(signal);
    } catch (_) {}
  }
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

function resolveJobs(optionJobs) {
  const raw = optionJobs !== undefined ? optionJobs : process.env.TEST_JOBS;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const parsed = parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const cpus = Array.isArray(os.cpus()) ? os.cpus().length : 1;
  return Math.min(4, Math.max(1, cpus));
}

function runTestFile(file, repoRoot, timeoutMs, slowMs, opts = {}) {
  return new Promise((resolve) => {
    const filePath = resolveTestFile(file, repoRoot);
    const fileLabel = path.basename(file);
    const startTime = Date.now();
    const bufferOutput = Boolean(opts.bufferOutput);
    let timedOut = false;
    let timer = null;
    let forceKillTimer = null;
    let settled = false;

    const privateTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-tmp-'));
    const removePrivateTmp = () => fs.rmSync(privateTmp, { recursive: true, force: true });
    const before = snapshotState(privateTmp);
    let stderrText = '';
    const stdoutChunks = [];
    const stderrVisibleChunks = [];
    const spawnArgs = opts.preloadPath ? ['--require', opts.preloadPath, filePath] : [filePath];

    const flushBufferedOutput = () => {
      if (!bufferOutput) return;
      if (stdoutChunks.length) process.stdout.write(Buffer.concat(stdoutChunks));
      if (stderrVisibleChunks.length) process.stderr.write(stderrVisibleChunks.join(''));
    };

    const child = spawn(process.execPath, spawnArgs, {
      cwd: repoRoot,
      env: { ...process.env, TMPDIR: privateTmp, TMP: privateTmp, TEMP: privateTmp },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const running = { child, tmpDir: privateTmp };
    if (opts.active) opts.active.add(running);

    child.stdout.on('data', (chunk) => {
      if (bufferOutput) {
        stdoutChunks.push(chunk);
      } else {
        process.stdout.write(chunk);
      }
    });

    child.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      stderrText += str;
      const visible = stripLeakSentinel(str);
      if (visible) {
        if (bufferOutput) {
          stderrVisibleChunks.push(visible);
        } else {
          process.stderr.write(visible);
        }
      }
    });

    timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child, 'SIGTERM');

      forceKillTimer = setTimeout(() => killProcessGroup(child, 'SIGKILL'), 1000);
      forceKillTimer.unref();

      const hardCloseTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          // A process outside the group may still hold the pipes open.
          child.stdout.destroy();
          child.stderr.destroy();
          removePrivateTmp();
          flushBufferedOutput();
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
      if (opts.active) opts.active.delete(running);
    }

    // Kill leftovers as soon as the test exits: one holding stdout would delay 'close'.
    child.on('exit', () => killProcessGroup(child, 'SIGKILL'));

    child.on('close', (code) => {
      killProcessGroup(child, 'SIGKILL');
      if (settled) return;
      settled = true;
      cleanup();

      const elapsedMs = Date.now() - startTime;
      let outcome;
      if (timedOut) {
        outcome = 'timeout';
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
        diff: diffSnapshots(before, snapshotState(privateTmp)),
        budget: opts.budget,
        budgetOff: opts.budgetOff,
        allowlist: opts.allowlist || HANDLE_LEAK_ALLOWLIST,
      });
      outcome = classified.outcome;
      removePrivateTmp();
      flushBufferedOutput();
      if (timedOut) {
        console.error(`\nTIMEOUT: ${fileLabel} exceeded ${timeoutMs}ms limit`);
      }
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
      killProcessGroup(child, 'SIGKILL');
      if (settled) return;
      settled = true;
      cleanup();
      removePrivateTmp();
      flushBufferedOutput();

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
  const repoRoot = options.repoRoot || path.resolve(__dirname, '..');
  const timeoutMs = options.timeoutMs > 0
    ? options.timeoutMs
    : (parseInt(process.env.TEST_TIMEOUT_MS, 10) > 0 ? parseInt(process.env.TEST_TIMEOUT_MS, 10) : DEFAULT_TIMEOUT_MS);
  const slowMs = (process.env.TEST_SLOW_MS && parseInt(process.env.TEST_SLOW_MS, 10) > 0)
    ? parseInt(process.env.TEST_SLOW_MS, 10)
    : DEFAULT_SLOW_MS;

  const targetFiles = (files && files.length > 0) ? files : TEST_FILES;
  const jobs = resolveJobs(options.jobs);
  const bufferOutput = jobs > 1;
  const totalStartTime = Date.now();
  const results = new Array(targetFiles.length);

  const budgetOff = options.budgetOff !== undefined ? options.budgetOff : process.env.TEST_BUDGET === 'off';
  const budget = options.budget || (budgetOff ? {} : loadBudget());
  const gitBefore = gitStatusSnapshot(repoRoot);
  const preloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-preload-'));
  const preloadPath = path.join(preloadDir, 'leak_preload.js');
  fs.writeFileSync(preloadPath, leakPreloadSource());

  // Detached test groups no longer get the terminal's Ctrl-C, so forward it.
  const active = new Set();
  let interrupted = false;
  const onSignal = (signal) => {
    if (interrupted) return;
    interrupted = true;
    for (const { child } of active) killProcessGroup(child, signal);
    setTimeout(() => {
      for (const { child, tmpDir } of active) {
        killProcessGroup(child, 'SIGKILL');
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
      fs.rmSync(preloadDir, { recursive: true, force: true });
      process.exit(128 + os.constants.signals[signal]);
    }, INTERRUPT_GRACE_MS);
  };
  for (const signal of FORWARDED_SIGNALS) process.on(signal, onSignal);

  try {
    let nextIndex = 0;
    const workerCount = Math.min(jobs, targetFiles.length);
    async function worker() {
      while (!interrupted && nextIndex < targetFiles.length) {
        const idx = nextIndex++;
        results[idx] = await runTestFile(targetFiles[idx], repoRoot, timeoutMs, slowMs, {
          preloadPath,
          budget,
          budgetOff,
          allowlist: options.allowlist,
          bufferOutput,
          active,
        });
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    // The signal handler exits the process; don't report a partial run.
    if (interrupted) await new Promise(() => {});
  } finally {
    for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, onSignal);
    fs.rmSync(preloadDir, { recursive: true, force: true });
  }

  // Whole-run comparison: with parallel workers a per-file diff would blame every overlapping file.
  const newRepoFiles = diffSnapshots({ git: gitBefore, tmp: [] }, { git: gitStatusSnapshot(repoRoot), tmp: [] }).git;
  if (newRepoFiles.length) {
    console.error(`GUARD: the test run left new repo file(s): ${newRepoFiles.join(', ')}`);
  }
  const totalElapsedMs = Date.now() - totalStartTime;

  console.log('\n--- Test Summary ---');
  for (const res of results) {
    const slowMarker = res.isSlow ? '  SLOW' : '';
    console.log(`${res.outcome.padEnd(12)} ${res.file.padEnd(22)} ${String(res.elapsedMs).padStart(6)}ms${slowMarker}`);
  }
  console.log(`Total: ${totalElapsedMs}ms`);

  const allPassed = newRepoFiles.length === 0 && results.length > 0 && results.every((r) => r.outcome === 'pass');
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
  HANDLE_LEAK_ALLOWLIST,
  LEAK_SENTINEL,
  parseLeakSentinel,
  diffSnapshots,
  evaluateBudget,
  classifyOutcome,
  loadBudget,
};
