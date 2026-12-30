#!/usr/bin/env node
// Compares the live MoneyPuck / NHL API response shapes with the fixtures in
// test/fixtures/mcp/ (listed in manifest.json). Network access happens only here.
//   node scripts/check_upstream_shapes.js              check every manifest entry
//   node scripts/check_upstream_shapes.js --record F   re-capture fixture F from its sourceUrl
// A 4xx other than 403/429 counts as drift: the server answered and rejected the request.
// Exit: 1 if any reachable source drifted, or every source was unreachable; else 0.
const fs = require('fs');
const path = require('path');
const { shapeOf, compareShapes } = require('../mcp/lib/shapes');
const { UA, TIMEOUT_MS } = require('../mcp/lib/fetch');

const FIXTURE_DIR = path.join(__dirname, '..', 'test', 'fixtures', 'mcp');
const TRIM_N = 5;

const kindOf = (file) => (file.endsWith('.csv') ? 'csv' : 'json');
const isDrift = (d) => d.missing.length > 0 || d.typeChanged.length > 0;
// 403 and 429 may just be a blocked or throttled runner IP (#175), so they only warn.
const isRejected = (status) => status >= 400 && status < 500 && status !== 403 && status !== 429;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One attempt plus a single retry; no cache. Returns the body text or throws.
async function fetchBody(url, fetchImpl, retryDelayMs) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(retryDelayMs);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow', signal: ctl.signal });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return await res.text();
    } catch (e) {
      lastErr = e;
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

async function checkEntry(e, o) {
  let body;
  try { body = await fetchBody(e.sourceUrl, o.fetchImpl, o.retryDelayMs); } catch (err) {
    return { status: isRejected(err.status) ? 'drift' : 'unreachable', detail: err.message };
  }
  const kind = kindOf(e.file);
  let live;
  try {
    if (kind === 'csv' && /^\s*</.test(body)) throw new Error('got HTML, not CSV');
    live = shapeOf(body, kind);
  } catch (err) { return { status: 'unreachable', detail: `unparseable response: ${err.message}` }; }
  const fixture = shapeOf(fs.readFileSync(path.join(o.fixtureDir, e.file), 'utf8'), kind);
  const diff = compareShapes(fixture, live);
  return { status: isDrift(diff) ? 'drift' : 'ok', diff };
}

async function run(opts = {}) {
  const o = {
    manifest: JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'manifest.json'), 'utf8')),
    fetchImpl: (...a) => fetch(...a),
    fixtureDir: FIXTURE_DIR, retryDelayMs: 2000, log: console.log, ...opts,
  };
  const results = [];
  for (const e of o.manifest) results.push({ file: e.file, url: e.sourceUrl, ...(await checkEntry(e, o)) });
  const w = Math.max(...results.map((r) => r.file.length), 4);
  o.log(`${'file'.padEnd(w)}  status       missing  typeChanged  added`);
  for (const r of results) {
    const d = r.diff || { missing: [], typeChanged: [], added: [] };
    o.log(`${r.file.padEnd(w)}  ${r.status.padEnd(11)}  ${String(d.missing.length).padStart(7)}  ${String(d.typeChanged.length).padStart(11)}  ${String(d.added.length).padStart(5)}`);
  }
  for (const r of results) {
    if (r.status === 'unreachable') o.log(`::warning::${r.file} unreachable (${r.detail}): ${r.url}`);
    if (r.status === 'drift') {
      o.log(`DRIFT ${r.file} (${r.url})`);
      if (!r.diff) o.log(`  ${r.detail}`);
      for (const m of r.diff?.missing || []) o.log(`  missing: ${m}`);
      for (const t of r.diff?.typeChanged || []) o.log(`  type changed: ${t.path} ${t.fixture} -> ${t.live}`);
    }
    if (r.diff && r.diff.added.length) o.log(`  (info) ${r.file}: ${r.diff.added.length} new paths, e.g. ${r.diff.added.slice(0, 3).join(', ')}`);
  }
  const reachable = results.filter((r) => r.status !== 'unreachable').length;
  const drifted = results.filter((r) => r.status === 'drift').length;
  let code = 0;
  if (drifted > 0) code = 1;
  else if (reachable === 0) { code = 1; o.log('every source was unreachable'); }
  return { code, results };
}

function trimJson(v, n) {
  if (Array.isArray(v)) return v.slice(0, n).map((x) => trimJson(x, n));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimJson(x, n)]));
  return v;
}

function trimBody(body, kind, n) {
  if (kind === 'csv') {
    const lines = body.split(/\r?\n/).filter((l) => l !== '');
    return lines.slice(0, n + 1).join('\n') + '\n';
  }
  return JSON.stringify(trimJson(JSON.parse(body), n), null, 1) + '\n';
}

async function record(file, opts = {}) {
  const dir = opts.fixtureDir || FIXTURE_DIR;
  const mpath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(mpath, 'utf8'));
  const e = manifest.find((m) => m.file === file);
  if (!e) throw new Error(`${file} is not in manifest.json`);
  const body = await fetchBody(e.sourceUrl, opts.fetchImpl || ((...a) => fetch(...a)), 2000);
  const kind = kindOf(file);
  if (kind === 'csv' && /^\s*</.test(body)) throw new Error('got HTML, not CSV');
  fs.writeFileSync(path.join(dir, file), trimBody(body, kind, TRIM_N));
  e.recordedAt = new Date(opts.now ? opts.now() : Date.now()).toISOString();
  e.trim = kind === 'csv' ? `header + first ${TRIM_N} rows` : `arrays cut to first ${TRIM_N} items`;
  fs.writeFileSync(mpath, JSON.stringify(manifest, null, 2) + '\n');
  return e;
}

module.exports = { run, record, isDrift };

if (require.main === module) {
  const i = process.argv.indexOf('--record');
  const main = i >= 0
    ? record(process.argv[i + 1]).then((e) => { console.log(`recorded ${e.file} at ${e.recordedAt}`); return 0; })
    : run().then((r) => r.code);
  main.then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
