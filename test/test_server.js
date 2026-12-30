// Server API tests: spawns the real server on a free port with a throwaway state file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');

const activeChildren = new Set();
const activeProcessGroups = new Set();

function killAllActiveChildren() {
  for (const c of activeChildren) {
    try { c.kill('SIGKILL'); } catch (_) {}
  }
  activeChildren.clear();
  for (const pid of activeProcessGroups) {
    try { process.kill(-pid, 'SIGKILL'); } catch (_) {}
  }
  activeProcessGroups.clear();
}

process.on('exit', killAllActiveChildren);
process.on('SIGINT', () => { killAllActiveChildren(); process.exit(130); });
process.on('SIGTERM', () => { killAllActiveChildren(); process.exit(143); });
process.on('uncaughtException', (err) => {
  killAllActiveChildren();
  console.error(err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  killAllActiveChildren();
  console.error(err);
  process.exit(1);
});

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function terminate(child) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(), 1000);
    child.on('exit', () => { clearTimeout(t); resolve(); });
    try { child.kill('SIGKILL'); } catch (_) { clearTimeout(t); resolve(); }
  });
}

function terminateProcessGroup(child) {
  if (!child || !child.pid) return Promise.resolve();
  activeProcessGroups.delete(child.pid);
  if (child.exitCode !== null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {}
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(), 1000);
    child.on('exit', () => { clearTimeout(t); resolve(); });
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { clearTimeout(t); resolve(); }
  });
}

async function startServer(stateFile, envOverrides = {}, maxAttempts = 3, getPort = freePort) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const port = await getPort();
    const env = Object.assign({}, process.env, {
      PORT: String(port),
      DRAFT_STATE_FILE: stateFile,
      DRAFT_DATA_FILE: path.join(ROOT, 'draft_data.json')
    }, envOverrides);
    if (!('HOST' in envOverrides)) {
      delete env.HOST;
    }
    let stdout = '';
    let stderr = '';
    let childExited = false;
    let exitCode = null;

    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChildren.add(child);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('exit', (code) => {
      childExited = true;
      exitCode = code;
      activeChildren.delete(child);
    });

    const base = `http://localhost:${port}`;
    let started = false;
    for (let i = 0; i < 50; i++) {
      if (childExited) {
        await new Promise((r) => setImmediate(r));
        break;
      }
      try {
        const res = await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(200) });
        if (res.ok) {
          started = true;
          return {
            child,
            base,
            port,
            getStdout: () => stdout,
            getStderr: () => stderr
          };
        }
      } catch (e) {
        // Not ready yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    try { child.kill('SIGKILL'); } catch (_) {}
    activeChildren.delete(child);

    const combinedOutput = stdout + stderr;
    const isAddrInUse = exitCode !== null && (
      combinedOutput.includes('is already in use') ||
      combinedOutput.includes('EADDRINUSE')
    );

    lastError = new Error(
      `server did not start (exit code: ${exitCode !== null ? exitCode : child.exitCode}):\nstdout: ${stdout}\nstderr: ${stderr}`
    );

    if (isAddrInUse && attempt < maxAttempts) {
      continue;
    }

    throw lastError;
  }
  throw lastError || new Error('server did not start');
}

const post = (base, url, body, headers) => fetch(base + url, {
  method: 'POST',
  headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
  body: body === undefined ? undefined : JSON.stringify(body)
});
const json = async (p) => (await p).json();
const httpGet = (port, pathName, headers = {}, host = '127.0.0.1') => new Promise((resolve, reject) => {
  const req = http.request({
    host,
    port,
    path: pathName,
    method: 'GET',
    headers
  }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});

const PUBLIC_DIR = path.join(ROOT, 'public');

function parseLocalAssetPaths(html) {
  const paths = new Set();
  const tagPattern = /<(link|script)\b[^>]*>/gi;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const tag = match[0];
    const name = match[1].toLowerCase();
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag);
    const src = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (name === 'script') {
      if (src) paths.add(src[1]);
      continue;
    }
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (rel && /\bstylesheet\b/i.test(rel[1]) && href) paths.add(href[1]);
  }
  return paths;
}

function normalizeAssetPath(raw) {
  if (!raw) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) return null;
  if (/^(?:data|javascript|mailto|blob):/i.test(raw)) return null;
  if (raw.startsWith('#')) return null;
  try {
    const url = new URL(raw, 'http://localhost/');
    if (url.origin !== 'http://localhost') return null;
    return decodeURIComponent(url.pathname);
  } catch (_) {
    return null;
  }
}

process.exitCode = 1;
(async () => {
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-'));
    const stateFile = path.join(tmp, 'state.json');
    // A stale saved state with the old hardcoded limits must not win over the league config
    fs.writeFileSync(stateFile, JSON.stringify({ slot: 5, teams: 8, rosterLimits: { C: 3, F: 5, D: 4, G: 2 }, pickHistory: [], drafted: {}, mine: {}, currentPick: 1 }));

    const { child, base, port, getStdout } = await startServer(stateFile);
    try {
      // Host binding: 127.0.0.1 default, custom HOST opt-in
      assert(getStdout().includes('Host:          127.0.0.1'), 'Startup banner logs default host 127.0.0.1');
      const resLoopback = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.strictEqual(resLoopback.status, 200, 'Server bound to loopback responds on 127.0.0.1');

      const ifaces = os.networkInterfaces();
      let nonLoopbackIp = null;
      for (const addrs of Object.values(ifaces)) {
        for (const addr of addrs) {
          if (addr.family === 'IPv4' && !addr.internal) {
            nonLoopbackIp = addr.address;
            break;
          }
        }
        if (nonLoopbackIp) break;
      }
      if (nonLoopbackIp) {
        await new Promise((resolve) => {
          const sock = net.connect({ host: nonLoopbackIp, port }, () => {
            sock.destroy();
            assert.fail('Default server bound to loopback should not be reachable via non-loopback IP');
          });
          sock.on('error', (err) => {
            assert(err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT');
            resolve();
          });
        });
      } else {
        console.log('SKIPPED: no non-loopback IPv4 on this host');
      }

      // Verify HOST override (e.g. HOST=0.0.0.0)
      const tmpHost = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-host-'));
      const hostStateFile = path.join(tmpHost, 'state.json');
      const hostSrv = await startServer(hostStateFile, { HOST: '0.0.0.0' });
      try {
        assert(hostSrv.getStdout().includes('Host:          0.0.0.0'), 'Startup banner logs HOST=0.0.0.0');
        const res0 = await fetch(`http://127.0.0.1:${hostSrv.port}/api/state`);
        assert.strictEqual(res0.status, 200);
        const resForeign = await httpGet(hostSrv.port, '/api/state', { Host: `evil.example:${hostSrv.port}` });
        assert.strictEqual(resForeign.status, 200, 'Non-loopback HOST skips Host header check');
        if (nonLoopbackIp) {
          await new Promise((resolve, reject) => {
            const sock = net.connect({ host: nonLoopbackIp, port: hostSrv.port }, () => {
              sock.destroy();
              resolve();
            });
            sock.on('error', reject);
          });
        } else {
          console.log('SKIPPED: no non-loopback IPv4 on this host');
        }
      } finally {
        await terminate(hostSrv.child);
        fs.rmSync(tmpHost, { recursive: true, force: true });
      }
      console.log('✓ Host binding: listens on 127.0.0.1 by default and on HOST when set');

    // Static asset gate: every local CSS/JS reference in the served index.html must be served by the
    // real server from public/ with 200, a correct content type, and a byte-identical body.
    {
      const indexFile = path.join(PUBLIC_DIR, 'index.html');
      const indexBuffer = fs.readFileSync(indexFile);

      const pageRes = await fetch(`${base}/`);
      assert.strictEqual(pageRes.status, 200, 'GET / returns 200');
      assert.match(pageRes.headers.get('content-type') || '', /^text\/html/i, 'GET / returns text/html');
      const pageBuffer = Buffer.from(await pageRes.arrayBuffer());
      assert.strictEqual(Buffer.compare(pageBuffer, indexBuffer), 0, 'GET / body is byte-identical to public/index.html');

      const localAssets = new Set();
      for (const raw of parseLocalAssetPaths(pageBuffer.toString('utf8'))) {
        const assetPath = normalizeAssetPath(raw);
        if (assetPath) localAssets.add(assetPath);
      }

      const referenced = [...localAssets].sort();
      assert(referenced.includes('/css/style.css'), 'index.html must reference /css/style.css');
      assert(referenced.includes('/js/gametheory.js'), 'index.html must reference /js/gametheory.js');
      assert(referenced.includes('/js/app.js'), 'index.html must reference /js/app.js');

      const assetPaths = [...new Set(['/js/bookmarklet.js', ...referenced])].sort();
      assert(assetPaths.includes('/js/bookmarklet.js'), 'the asset list must include /js/bookmarklet.js');

      for (const assetPath of assetPaths) {
        const filePath = path.resolve(PUBLIC_DIR, `.${assetPath}`);
        assert(filePath.startsWith(PUBLIC_DIR + path.sep), `Served asset ${assetPath} stays under public/`);
        assert(fs.existsSync(filePath), `Served asset ${assetPath} exists under public/`);
        const fileBuffer = fs.readFileSync(filePath);

        const assetRes = await fetch(`${base}${assetPath}`);
        assert.strictEqual(assetRes.status, 200, `GET ${assetPath} returns 200`);
        const contentType = assetRes.headers.get('content-type') || '';
        if (assetPath.endsWith('.css')) {
          assert.match(contentType, /^text\/css/i, `GET ${assetPath} returns text/css (got ${contentType})`);
        } else if (assetPath.endsWith('.js')) {
          assert.match(contentType, /javascript/i, `GET ${assetPath} returns a JavaScript content type (got ${contentType})`);
        } else {
          assert.fail(`Unexpected asset extension for ${assetPath}`);
        }
        assert.strictEqual(
          Buffer.compare(Buffer.from(await assetRes.arrayBuffer()), fileBuffer),
          0,
          `GET ${assetPath} body is byte-identical to ${path.relative(ROOT, filePath)}`
        );
      }

      console.log(`✓ Static asset gate: GET / plus ${assetPaths.length} local asset(s) served with 200, correct content type, and public/ bodies`);
    }

    // League limits come from draft_data.json config
    let st = await json(fetch(`${base}/api/state`));
    assert.deepStrictEqual(st.rosterLimits, { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 }, 'Limits derive from the league config, not the saved state');
    console.log('✓ Roster limits derive from the league config (stale saved limits ignored)');

    // Prebuilt name index: findPlayer resolves accented, punctuated, and unknown names
    process.env.DRAFT_DATA_FILE = path.join(ROOT, 'draft_data.json');
    const srvModule = require('../server.js');
    const pStutzle = srvModule.findPlayer('Tim Stützle');
    assert(pStutzle && pStutzle.n === 'Tim Stutzle' && pStutzle.t === 'OTT', 'findPlayer resolves accented name through prebuilt Map');
    const pLaf = srvModule.findPlayer('Alexis Lafrenière');
    assert(pLaf && pLaf.n === 'Alexis Lafreniere', 'findPlayer resolves name with French accents');
    assert.strictEqual(srvModule.findPlayer('Nonexistent Fantasy Player 99'), null, 'findPlayer resolves unknown name to null');
    assert.strictEqual(srvModule.findPlayer(''), null, 'Empty string resolves to null');
    assert.strictEqual(srvModule.findPlayer(null), null, 'Null resolves to null');

    // Pick posted with accents and punctuation resolves to same master row
    r = await json(post(base, '/api/pick', { name: 'Alexis Lafrenière' }));
    assert.strictEqual(r.pick.name, 'Alexis Lafreniere');
    assert.strictEqual(r.pick.team, 'NYR');
    r = await json(post(base, '/api/pick', { name: 'Unknown Mystery Player' }));
    assert.strictEqual(r.pick.name, 'Unknown Mystery Player');
    assert.strictEqual(r.pick.team, '');
    assert.deepStrictEqual(r.pick.pos, []);
    console.log('✓ findPlayer resolves through a prebuilt name index, with identical results for accented, punctuated, and unknown names');

    // Ownership: snake schedule only. Slot 5, 8 teams: pick 5 is mine, pick 6 is not, whatever the page says.
    await post(base, '/api/pick', { name: 'Connor McDavid', isMine: true, round: 1, pickInRound: 2 });
    await post(base, '/api/pick', { name: 'Nathan MacKinnon', round: 1, pickInRound: 3 });
    await post(base, '/api/pick', { name: 'Nikita Kucherov', round: 1, pickInRound: 4 });
    r = await json(post(base, '/api/pick', { name: 'Cale Makar', round: 1, pickInRound: 5 }));
    assert.strictEqual(r.pick.isMine, true, 'Pick 5 belongs to slot 5');
    r = await json(post(base, '/api/pick', { name: 'Quinn Hughes', isMine: true, round: 1, pickInRound: 6 }));
    assert.strictEqual(r.pick.isMine, false, 'A scraped isMine flag never overrides the snake schedule');
    // Round 2 reverses: slot 5 picks 12th overall (round 2, pick-in-round 4)
    r = await json(post(base, '/api/pick', { name: 'Macklin Celebrini', round: 2, pickInRound: 4 }));
    assert.strictEqual(r.pick.pickNumber, 12);
    assert.strictEqual(r.pick.isMine, true, 'Snake reversal: slot 5 also picks 12th');
    console.log('✓ Ownership follows the snake schedule; scraped isMine is ignored');

    // The app's explicit buttons are the one override
    r = await json(post(base, '/api/pick', { name: 'Leon Draisaitl', isMine: true, manual: true }));
    assert.strictEqual(r.pick.isMine, true, 'Manual "+ Mine" is honored');
    r = await json(post(base, '/api/pick', { name: 'Evan Bouchard', isMine: false, manual: true, round: 1, pickInRound: 5 }));
    assert.strictEqual(r.pick.isMine, false, 'Manual "Taken" is honored even on my own pick number');
    console.log('✓ Manual +Mine / Taken override works');

    // Pick numbering: currentPick moves past the highest pick seen
    // 12 (Celebrini) + un-numbered Draisaitl takes #13; the earlier-numbered Bouchard must not pull it back
    st = await json(fetch(`${base}/api/state`));
    assert.strictEqual(st.currentPick, 14, 'currentPick only ever moves forward past the highest pick seen');
    r = await json(post(base, '/api/pick', { name: 'Zach Werenski', round: 1, pickInRound: 20 }));
    assert.strictEqual(r.pick.pickNumber, 20, 'A pick-in-round above the team count is an overall pick number');
    console.log('✓ Pick numbering from round/pick');

    // Undo restores the undone pick's number
    r = await json(post(base, '/api/undo'));
    assert.strictEqual(r.undone.name, 'Zach Werenski');
    assert.strictEqual(r.state.currentPick, 20, 'Undo makes the undone pick the current pick again');
    assert.strictEqual(r.state.drafted['Zach Werenski'], undefined);
    console.log('✓ Undo restores the pick number');

    // Late numbered pick, plain undo, and strict pickNumber parsing
    const missingBefore = (await json(fetch(`${base}/api/state`))).pickHistoryIntegrity.missing;
    r = await json(post(base, '/api/pick', { name: 'Late Pick Probe', round: 1, pickInRound: 3 }));
    st = await json(fetch(`${base}/api/state`));
    assert.deepStrictEqual(st.pickHistoryIntegrity.missing, missingBefore.filter((n) => n !== 3), 'A late numbered pick opens no new gap');
    assert.strictEqual(st.currentPick, 20, 'A numbered pick below the counter leaves it unchanged');
    r = await json(post(base, '/api/undo'));
    assert.notStrictEqual(r.undone.name, 'Late Pick Probe', 'Plain undo removes the highest-numbered pick, not the last appended');
    assert.ok(r.state.currentPick > Math.max(...r.state.pickHistory.map((e) => e.pickNumber)), 'Counter stays above every recorded pick');
    for (const bad of ['12abc', 12.7]) {
      assert.strictEqual((await post(base, '/api/undo', { pickNumber: bad })).status, 400, `undo rejects ${bad}`);
      assert.strictEqual((await post(base, '/api/repair-pick', { pickNumber: bad, name: 'X Y' })).status, 400, `repair rejects ${bad}`);
    }
    console.log('✓ Late picks, undo of highest pick, strict pickNumber parsing');

    // Targeted undo with duplicate pickNumbers disambiguates by name and keeps pickNumber-only working
    const dupTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hockey-dup-undo-'));
    const dupFile = path.join(dupTmp, 'state.json');
    const dupSrv = await startServer(dupFile);
    try {
      await post(dupSrv.base, '/api/pick', { name: 'Connor McDavid' });
      await post(dupSrv.base, '/api/settings', { currentPick: 1 });
      await post(dupSrv.base, '/api/pick', { name: 'Nathan MacKinnon' });

      // Remove second duplicate by { pickNumber, name }
      let ur = await json(await post(dupSrv.base, '/api/undo', { pickNumber: 1, name: 'Nathan MacKinnon' }));
      assert.strictEqual(ur.undone.name, 'Nathan MacKinnon', 'Targeted undo removes the named second duplicate');
      assert.deepStrictEqual(ur.state.pickHistory.map((e) => e.name), ['Connor McDavid'], 'First duplicate remains in history');
      assert.strictEqual(ur.state.drafted['Nathan MacKinnon'], undefined, 'Removed duplicate is cleared from drafted');
      assert.strictEqual(ur.state.drafted['Connor McDavid'], true, 'Remaining duplicate stays in drafted');

      // Re-add duplicate at #1 and remove the first duplicate by { pickNumber, name }
      await post(dupSrv.base, '/api/settings', { currentPick: 1 });
      await post(dupSrv.base, '/api/pick', { name: 'Nathan MacKinnon' });
      ur = await json(await post(dupSrv.base, '/api/undo', { pickNumber: 1, name: 'Connor McDavid' }));
      assert.strictEqual(ur.undone.name, 'Connor McDavid', 'Targeted undo removes the named first duplicate');
      assert.deepStrictEqual(ur.state.pickHistory.map((e) => e.name), ['Nathan MacKinnon'], 'Second duplicate remains in history');
      assert.strictEqual(ur.state.drafted['Connor McDavid'], undefined, 'Removed first duplicate is cleared from drafted');
      assert.strictEqual(ur.state.drafted['Nathan MacKinnon'], true, 'Remaining second duplicate stays in drafted');

      // Backward compatibility: { pickNumber } alone removes the first matching entry
      await post(dupSrv.base, '/api/settings', { currentPick: 1 });
      await post(dupSrv.base, '/api/pick', { name: 'Connor McDavid' });
      ur = await json(await post(dupSrv.base, '/api/undo', { pickNumber: 1 }));
      assert.strictEqual(ur.undone.name, 'Nathan MacKinnon', 'pickNumber-only undo still removes the first matching entry');
      assert.deepStrictEqual(ur.state.pickHistory.map((e) => e.name), ['Connor McDavid']);

      // Unmatched or invalid name returns 404 / 400
      assert.strictEqual((await post(dupSrv.base, '/api/undo', { pickNumber: 1, name: 'Leon Draisaitl' })).status, 404, 'undo with unmatched name returns 404');
      assert.strictEqual((await post(dupSrv.base, '/api/undo', { pickNumber: 1, name: '' })).status, 400, 'undo with empty name returns 400');
      assert.strictEqual((await post(dupSrv.base, '/api/undo', { pickNumber: 1, name: 'Bad\nName' })).status, 400, 'undo with control-char name returns 400');
      console.log('✓ Targeted undo disambiguates duplicate pickNumbers by name');
    } finally {
      await terminate(dupSrv.child);
      fs.rmSync(dupTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    // Malformed state file loads with bad fields defaulted
    const badTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hockey-bad-'));
    const badFile = path.join(badTmp, 'state.json');
    fs.writeFileSync(badFile, JSON.stringify({ drafted: null, pickHistory: {}, currentPick: 'x', slot: 5 }));
    const badSrv = await startServer(badFile);
    try {
      const pr = await post(badSrv.base, '/api/pick', { name: 'Connor McDavid' });
      assert.strictEqual(pr.status, 200, '/api/pick works against a malformed state file');
    } finally {
      await terminate(badSrv.child);
      fs.rmSync(badTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    // Malformed counter with valid history: counter derives from the history
    const badTmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hockey-bad-'));
    const badFile2 = path.join(badTmp2, 'state.json');
    fs.writeFileSync(badFile2, JSON.stringify({
      drafted: { 'Connor McDavid': true }, currentPick: 'x', slot: 5,
      pickHistory: [{ pickNumber: 1, name: 'Connor McDavid', team: 1, pos: 'C', isMine: false }, { pickNumber: 2, name: 'Nathan MacKinnon', team: 2, pos: 'C', isMine: false }],
    }));
    const badSrv2 = await startServer(badFile2);
    try {
      const st2 = await json(fetch(`${badSrv2.base}/api/state`));
      assert.strictEqual(st2.currentPick, 3, 'Malformed currentPick derives from retained history');
      const pr2 = await post(badSrv2.base, '/api/pick', { name: 'Auston Matthews' });
      assert.strictEqual(pr2.status, 200);
      const st3 = await json(fetch(`${badSrv2.base}/api/state`));
      assert.strictEqual(st3.pickHistory.filter((e) => e.pickNumber === 1).length, 1, 'No duplicate pick #1');
    } finally {
      await terminate(badSrv2.child);
      fs.rmSync(badTmp2, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    console.log('✓ Malformed state file fields fall back to defaults');

    // Settings validation: out-of-range values return 400 and leave state unchanged
    const prevSettings = await json(fetch(`${base}/api/state`));

    // teams: 2-32
    let resBad = await post(base, '/api/settings', { teams: 1 });
    assert.strictEqual(resBad.status, 400, 'teams < 2 returns 400');
    resBad = await post(base, '/api/settings', { teams: 33 });
    assert.strictEqual(resBad.status, 400, 'teams > 32 returns 400');

    // slot: 1-teams (current teams is 8)
    resBad = await post(base, '/api/settings', { slot: 0 });
    assert.strictEqual(resBad.status, 400, 'slot < 1 returns 400');
    resBad = await post(base, '/api/settings', { slot: 9 });
    assert.strictEqual(resBad.status, 400, 'slot > teams returns 400');
    resBad = await post(base, '/api/settings', { slot: 99, teams: 6 });
    assert.strictEqual(resBad.status, 400, 'slot > new teams returns 400');

    // stdDev: 0.1-100
    resBad = await post(base, '/api/settings', { stdDev: 0.05 });
    assert.strictEqual(resBad.status, 400, 'stdDev < 0.1 returns 400');
    resBad = await post(base, '/api/settings', { stdDev: 100.1 });
    assert.strictEqual(resBad.status, 400, 'stdDev > 100 returns 400');

    // currentPick: 1-2000
    resBad = await post(base, '/api/settings', { currentPick: 0 });
    assert.strictEqual(resBad.status, 400, 'currentPick < 1 returns 400');
    resBad = await post(base, '/api/settings', { currentPick: 2001 });
    assert.strictEqual(resBad.status, 400, 'currentPick > 2000 returns 400');

    // State is completely unchanged after failed settings
    let afterBad = await json(fetch(`${base}/api/state`));
    assert.strictEqual(afterBad.teams, prevSettings.teams);
    assert.strictEqual(afterBad.slot, prevSettings.slot);
    assert.strictEqual(afterBad.stdDev, prevSettings.stdDev);
    assert.strictEqual(afterBad.currentPick, prevSettings.currentPick);
    assert.deepStrictEqual(afterBad.rosterLimits, prevSettings.rosterLimits);

    // Valid settings update state; a posted rosterLimits is ignored (limits come from the board config)
    const okSettings = await json(post(base, '/api/settings', {
      slot: 6,
      teams: 6,
      stdDev: 8.5,
      currentPick: 25,
      rosterLimits: { C: 4, D: 5 }
    }));
    assert.strictEqual(okSettings.state.teams, 6);
    assert.strictEqual(okSettings.state.slot, 6);
    assert.strictEqual(okSettings.state.stdDev, 8.5);
    assert.strictEqual(okSettings.state.currentPick, 25);
    assert.deepStrictEqual(okSettings.state.rosterLimits, prevSettings.rosterLimits, 'posted rosterLimits ignored');
    for (const ignored of [[1], { C: 51 }, { C: -1 }]) {
      const res = await post(base, '/api/settings', { rosterLimits: ignored });
      assert.strictEqual(res.status, 200, 'ignored rosterLimits is not validated');
      assert.deepStrictEqual((await res.json()).state.rosterLimits, prevSettings.rosterLimits);
    }

    // Partial / empty / malformed bodies: only supplied fields change, response shape is stable
    const partial = await post(base, '/api/settings', { stdDev: 9 });
    assert.strictEqual(partial.status, 200, 'partial body returns 200');
    const partialBody = await partial.json();
    assert.strictEqual(partialBody.success, true);
    assert.strictEqual(partialBody.state.stdDev, 9);
    assert.strictEqual(partialBody.state.teams, 6, 'unsupplied teams unchanged');
    assert.strictEqual(partialBody.state.currentPick, 25, 'unsupplied currentPick unchanged');
    const emptyBody = await post(base, '/api/settings', {});
    assert.strictEqual(emptyBody.status, 200, 'empty body returns 200');
    const badTeams = await post(base, '/api/settings', { teams: 'abc' });
    assert.strictEqual(badTeams.status, 400);
    assert.deepStrictEqual(await badTeams.json(), { error: 'teams must be an integer between 2 and 32' });
    const badSlot = await post(base, '/api/settings', { slot: 7 });
    assert.deepStrictEqual(await badSlot.json(), { error: 'slot must be an integer between 1 and 6' });

    // validateSettings is pure: { ok, settings, error }
    const { validateSettings } = srvModule;
    assert.deepStrictEqual(validateSettings({ slot: 3 }, { teams: 8 }), {
      ok: true,
      settings: { teams: undefined, slot: 3, stdDev: undefined, currentPick: undefined }
    });
    assert.deepStrictEqual(validateSettings({ teams: 4, slot: 5 }, { teams: 8 }), {
      ok: false, error: 'slot must be an integer between 1 and 4'
    });
    assert.strictEqual(validateSettings(undefined, { teams: 8 }).ok, true);
    assert.strictEqual('rosterLimits' in validateSettings({ rosterLimits: { C: 3 } }, { teams: 8 }).settings, false);

    // Restore standard settings for subsequent tests
    await post(base, '/api/settings', { slot: 5, teams: 8, stdDev: 7.0, currentPick: 20 });
    console.log('✓ Settings validation passes and rosterLimits is ignored');

    // Pick name validation: >80 chars, empty/whitespace, control chars return 400 and are not recorded
    const tooLongName = 'A'.repeat(81);
    let pBad = await post(base, '/api/pick', { name: tooLongName });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { name: '' });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { name: '   \t  ' });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { name: 'Player\nName' });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { name: 'Player\r\nName' });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { name: 'Player\x00Name' });
    assert.strictEqual(pBad.status, 400);

    pBad = await post(base, '/api/pick', { nope: 1 });
    assert.strictEqual(pBad.status, 400);

    // Verify none of these bad names were recorded
    st = await json(fetch(`${base}/api/state`));
    assert.strictEqual(st.drafted[tooLongName], undefined);
    assert.strictEqual(st.drafted['Player\nName'], undefined);

    // Repair pick validation: name > 80 chars, control chars return 400
    const repBad = await post(base, '/api/repair-pick', { pickNumber: 2, name: 'Bad\nRepair' });
    assert.strictEqual(repBad.status, 400);

    // Pos and team validation on /api/pick:
    // 1. Non-array pos falls back to board positions
    // 2. Team > 8 chars falls back to board team
    let pFallback = await json(post(base, '/api/pick', {
      name: 'Auston Matthews',
      pos: 'not-an-array',
      team: 'TORONTO_MAPLE_LEAFS'
    }));
    assert.strictEqual(pFallback.pick.name, 'Auston Matthews');
    assert.deepStrictEqual(pFallback.pick.pos, ['C', 'F'], 'Non-array pos falls back to board position');
    assert.strictEqual(pFallback.pick.team, 'TOR', 'Long team string falls back to board team');

    // 3. Array with unknown entries falls back to board positions
    pFallback = await json(post(base, '/api/pick', {
      name: 'Mikko Rantanen',
      pos: ['GARBAGE_POS', 'JUNK']
    }));
    assert.strictEqual(pFallback.pick.name, 'Mikko Rantanen');
    assert.deepStrictEqual(pFallback.pick.pos, ['F'], 'Array with only unknown entries falls back to board positions');

    // 4. Array with unknown entries drops unknown entries; caps at 4 entries
    pFallback = await json(post(base, '/api/pick', {
      name: 'David Pastrnak',
      pos: ['F', 'INVALID_POS'],
      team: 'BOS'
    }));
    assert.strictEqual(pFallback.pick.name, 'David Pastrnak');
    assert.deepStrictEqual(pFallback.pick.pos, ['F'], 'Unknown pos entry is dropped');
    assert.strictEqual(pFallback.pick.team, 'BOS', 'Valid team is preserved');

    // 5. Capping pos at 4 entries
    pFallback = await json(post(base, '/api/pick', {
      name: 'Kirill Kaprizov',
      pos: ['C', 'LW', 'RW', 'W', 'F']
    }));
    assert.strictEqual(pFallback.pick.name, 'Kirill Kaprizov');
    assert.deepStrictEqual(pFallback.pick.pos, ['C', 'LW', 'RW', 'W'], 'Pos is capped at 4 entries');

    // 6. round / pickInRound: integers outside 1..1000 or non-integers are treated as absent
    const curBefore = (await json(fetch(`${base}/api/state`))).currentPick;
    pFallback = await json(post(base, '/api/pick', {
      name: 'Artemi Panarin',
      round: 1001,
      pickInRound: 1
    }));
    assert.strictEqual(pFallback.pick.pickNumber, curBefore, 'Out-of-range round is treated as absent');

    console.log('✓ Pick field validation (name, team, pos, round/pickInRound) pass');

    // Over-limit request body (>64kb) is rejected with 413 rather than parsed
    const hugeBody = JSON.stringify({ name: 'Huge Player', junk: 'X'.repeat(70 * 1024) });
    const hugeRes = await fetch(`${base}/api/pick`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: hugeBody
    });
    assert.strictEqual(hugeRes.status, 413, 'Payload > 64kb returns 413 Payload Too Large');
    console.log('✓ Over-limit request body rejected with 413');

    // Express 5 leaves req.body undefined without a JSON body: no POST endpoint may 500
    for (const route of ['/api/pick', '/api/repair-pick']) {
      assert.strictEqual((await fetch(base + route, { method: 'POST' })).status, 400, `${route} with no body returns 400`);
      assert.strictEqual((await fetch(base + route, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' })).status, 400, `${route} with non-JSON body returns 400`);
    }
    for (const route of ['/api/undo', '/api/settings']) {
      const r = await fetch(base + route, { method: 'POST' });
      assert.ok(r.status < 500, `${route} with no body must not 500 (got ${r.status})`);
    }
    const malformed = await fetch(`${base}/api/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    assert.strictEqual(malformed.status, 400, 'malformed JSON returns 400');
    const badCharset = await fetch(`${base}/api/pick`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'compress' }, body: '{}' });
    assert.strictEqual(badCharset.status, 415, 'unsupported content-encoding keeps its 4xx status');
    assert.deepStrictEqual(await badCharset.json(), { error: 'Invalid request body' }, 'other body-parser 4xx errors get the JSON error body');
    console.log('✓ POST endpoints survive missing/non-JSON/malformed bodies without a 500');

    // Refuse to grow pickHistory past 2000 entries
    const tmp2000 = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-2000-'));
    const state2000File = path.join(tmp2000, 'state.json');
    const dummyHistory = Array.from({ length: 2000 }, (_, i) => ({
      pickNumber: i + 1,
      name: `Dummy Player ${i + 1}`,
      team: 'EDM',
      pos: ['C'],
      isMine: false,
      timestamp: new Date().toISOString()
    }));
    fs.writeFileSync(state2000File, JSON.stringify({
      slot: 5,
      teams: 8,
      currentPick: 2001,
      pickHistory: dummyHistory,
      drafted: {},
      mine: {}
    }));
    const srv2000 = await startServer(state2000File);
    try {
      const resOver = await post(srv2000.base, '/api/pick', { name: 'Player 2001' });
      assert.strictEqual(resOver.status, 400, '2001st pick returns 400');
      const bodyOver = await resOver.json();
      assert(bodyOver.error && bodyOver.error.includes('2000'), 'Error message mentions 2000 limit');

      const repOver = await post(srv2000.base, '/api/repair-pick', { pickNumber: 50, name: 'Repair Player' });
      assert.strictEqual(repOver.status, 400, 'Repair at 2000 limit returns 400');
      const repBody = await repOver.json();
      assert(repBody.error && repBody.error.includes('2000'), 'Repair error mentions 2000 limit');
    } finally {
      await terminate(srv2000.child);
      fs.rmSync(tmp2000, { recursive: true, force: true });
    }
    console.log('✓ Refuses to grow pickHistory past 2000 entries');

    // Cross-origin protection
    const evil = await post(base, '/api/reset', undefined, { Origin: 'https://evil.example' });
    assert.strictEqual(evil.status, 403, 'Foreign origin cannot reset the draft');
    const lookalike = await post(base, '/api/reset', undefined, { Origin: 'https://espn.com.evil.io' });
    assert.strictEqual(lookalike.status, 403, 'Look-alike domain is rejected');
    // Non-fantasy ESPN/Yahoo pages are outside the allowlist: no reset, no CORS read of state.
    for (const origin of ['https://www.espn.com', 'https://sports.yahoo.com', 'https://fantasy.espn.com.evil.io']) {
      const denied = await post(base, '/api/reset', undefined, { Origin: origin });
      assert.strictEqual(denied.status, 403, `${origin} cannot reset the draft`);
      const read = await fetch(`${base}/api/state`, { headers: { Origin: origin } });
      assert.strictEqual(read.headers.get('access-control-allow-origin'), null, `${origin} gets no ACAO on /api/state`);
    }
    for (const origin of ['https://fantasy.espn.com', 'https://draft.fantasysports.yahoo.com', `http://localhost:${port}`]) {
      const ok = await post(base, '/api/settings', { slot: 5 }, { Origin: origin });
      assert.strictEqual(ok.status, 200, `${origin} is allowed`);
    }
    st = await json(fetch(`${base}/api/state`));
    assert(st.pickHistory.length > 0, 'The rejected reset did not clear the draft');
    console.log('✓ Origin check: foreign and non-fantasy ESPN/Yahoo origins blocked, fantasy hosts/localhost allowed');

    // Reset with no body (req.body undefined on Express 5) must not 500; last, since it clears the draft
    const resetNoBody = await fetch(`${base}/api/reset`, { method: 'POST' });
    assert.ok(resetNoBody.status < 500, `/api/reset with no body must not 500 (got ${resetNoBody.status})`);
    st = await json(fetch(`${base}/api/state`));
    assert.strictEqual(st.pickHistory.length, 0, 'reset with no body clears the draft');

    // Scoped CORS for GET endpoints: /api/state, /api/report, /draft_data.json
    const getRoutes = ['/api/state', '/api/report', '/draft_data.json'];
    const allowedOrigins = ['https://fantasy.espn.com', 'https://draft.fantasysports.yahoo.com', `http://localhost:${port}`];
    for (const route of getRoutes) {
      // Foreign origin returns no ACAO header, but includes Vary: Origin
      const evilRes = await fetch(`${base}${route}`, { headers: { Origin: 'https://evil.example' } });
      assert.strictEqual(evilRes.status, 200, `${route} should return 200 for foreign origin`);
      assert.strictEqual(evilRes.headers.get('access-control-allow-origin'), null, `${route} must not set ACAO for foreign origin`);
      assert.strictEqual(evilRes.headers.get('vary'), 'Origin', `${route} must send Vary: Origin`);

      // Allowed origins receive echoed ACAO and Vary: Origin
      for (const origin of allowedOrigins) {
        const okRes = await fetch(`${base}${route}`, { headers: { Origin: origin } });
        assert.strictEqual(okRes.status, 200, `${route} should return 200 for allowed origin ${origin}`);
        assert.strictEqual(okRes.headers.get('access-control-allow-origin'), origin, `${route} must echo ACAO for ${origin}`);
        assert.strictEqual(okRes.headers.get('vary'), 'Origin', `${route} must send Vary: Origin`);
      }

      // No origin header: succeeds, no ACAO, Vary: Origin present
      const noOriginRes = await fetch(`${base}${route}`);
      assert.strictEqual(noOriginRes.status, 200, `${route} succeeds without Origin`);
      assert.strictEqual(noOriginRes.headers.get('access-control-allow-origin'), null, `${route} no ACAO without Origin`);
      assert.strictEqual(noOriginRes.headers.get('vary'), 'Origin', `${route} must send Vary: Origin`);
    }
    console.log('✓ Scoped CORS: GET endpoints echo allowed origins and omit ACAO for foreign origins');

    // Preflight OPTIONS: 200 for allowed origin, 403 for foreign or missing origin
    for (const route of ['/api/pick', '/api/reset', '/api/state', '/draft_data.json']) {
      for (const origin of allowedOrigins) {
        const optOk = await fetch(`${base}${route}`, { method: 'OPTIONS', headers: { Origin: origin } });
        assert.strictEqual(optOk.status, 200, `OPTIONS ${route} must return 200 for allowed origin`);
        assert.strictEqual(optOk.headers.get('access-control-allow-origin'), origin);
        assert.strictEqual(optOk.headers.get('vary'), 'Origin');
      }

      const optEvil = await fetch(`${base}${route}`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
      assert.strictEqual(optEvil.status, 403, `OPTIONS ${route} must return 403 for foreign origin`);
      assert.strictEqual(optEvil.headers.get('access-control-allow-origin'), null);

      const optNone = await fetch(`${base}${route}`, { method: 'OPTIONS' });
      assert.strictEqual(optNone.status, 403, `OPTIONS ${route} must return 403 with no origin`);
    }
    console.log('✓ Preflight OPTIONS returns 200 for allowed origins and 403 for foreign/missing origins');

    // Loopback Host header protection (DNS rebinding prevention)
    // 1. Foreign host header on GET /draft_data.json and /api/state is rejected with 403
    for (const route of ['/draft_data.json', '/api/state']) {
      const evilHostRes = await httpGet(port, route, { Host: `evil.example:${port}` });
      assert.strictEqual(evilHostRes.status, 403, `GET ${route} with foreign Host must return 403`);
    }

    // 2. Loopback host variations are served
    for (const hostHeader of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]) {
      const okState = await httpGet(port, '/api/state', { Host: hostHeader });
      assert.strictEqual(okState.status, 200, `GET /api/state with Host: ${hostHeader} must return 200`);
      const okData = await httpGet(port, '/draft_data.json', { Host: hostHeader });
      assert.strictEqual(okData.status, 200, `GET /draft_data.json with Host: ${hostHeader} must return 200`);
    }

    // 3. Missing host header (HTTP/1.0 without Host) is refused with 403
    const missingHostRes = await new Promise((resolve, reject) => {
      const client = net.connect({ host: '127.0.0.1', port }, () => {
        client.write('GET /api/state HTTP/1.0\r\n\r\n');
      });
      let data = '';
      client.on('data', (c) => { data += c; });
      client.on('end', () => {
        const statusLine = data.split('\r\n')[0] || '';
        const match = statusLine.match(/HTTP\/\d\.\d\s+(\d+)/);
        resolve(match ? parseInt(match[1], 10) : null);
      });
      client.on('error', reject);
    });
    assert.strictEqual(missingHostRes, 403, 'Request without Host header must return 403');
    console.log('✓ Host check: foreign Host rejected with 403, loopback variations served');

    // Board caching: GET /draft_data.json returns an ETag and Cache-Control: no-cache; 304 on match, 200 on change
    const boardRes1 = await fetch(`${base}/draft_data.json`);
    assert.strictEqual(boardRes1.status, 200);
    const boardEtag = boardRes1.headers.get('etag');
    const boardCc = boardRes1.headers.get('cache-control');
    assert(boardEtag, 'GET /draft_data.json must return an ETag');
    assert(boardCc && boardCc.includes('no-cache') && boardCc.includes('must-revalidate'), `Expected Cache-Control: no-cache, must-revalidate, got: ${boardCc}`);

    // Follow-up request with If-None-Match set to that ETag returns 304 with an empty body
    const boardRes2 = await fetch(`${base}/draft_data.json`, {
      headers: { 'If-None-Match': boardEtag, 'cache-control': 'max-age=0' }
    });
    assert.strictEqual(boardRes2.status, 304, 'Conditional request with matching ETag returns 304');
    const boardBody2 = await boardRes2.text();
    assert.strictEqual(boardBody2.length, 0, '304 response has empty body');

    // Revalidation after file modification: server answers 200 with full body
    const tmpBoardDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-board-'));
    const tempBoardFile = path.join(tmpBoardDir, 'draft_data.json');
    fs.copyFileSync(path.join(ROOT, 'draft_data.json'), tempBoardFile);
    const srvBoard = await startServer(path.join(tmpBoardDir, 'state.json'), { DRAFT_DATA_FILE: tempBoardFile });
    try {
      const bRes1 = await fetch(`${srvBoard.base}/draft_data.json`);
      assert.strictEqual(bRes1.status, 200);
      const bEtag1 = bRes1.headers.get('etag');
      assert(bEtag1, 'Initial ETag exists');

      const bResCond1 = await fetch(`${srvBoard.base}/draft_data.json`, {
        headers: { 'If-None-Match': bEtag1, 'cache-control': 'max-age=0' }
      });
      assert.strictEqual(bResCond1.status, 304, 'Answers 304 before change');

      // Modify the board file
      await new Promise((r) => setTimeout(r, 150));
      const sampleBoard = JSON.parse(fs.readFileSync(tempBoardFile, 'utf8'));
      sampleBoard._testTimestamp = Date.now();
      fs.writeFileSync(tempBoardFile, JSON.stringify(sampleBoard));

      const bResCond2 = await fetch(`${srvBoard.base}/draft_data.json`, {
        headers: { 'If-None-Match': bEtag1, 'cache-control': 'max-age=0' }
      });
      assert.strictEqual(bResCond2.status, 200, 'Answers 200 after board file changes');
      const bText2 = await bResCond2.text();
      assert(bText2.includes('_testTimestamp'), 'Contains modified content in body');
    } finally {
      await terminate(srvBoard.child);
      fs.rmSync(tmpBoardDir, { recursive: true, force: true });
    }
    console.log('✓ GET /draft_data.json answers 304 to matching ETag and 200 with full body after file changes');

    // DRAFT_DATA_FILE override takes precedence for both league config and player lookup
    const tmpOverrideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-override-'));
    const overrideBoardFile = path.join(tmpOverrideDir, 'override_board.json');
    fs.writeFileSync(overrideBoardFile, JSON.stringify({
      config: { league: { teams: 8, slots: { C: 2, F: 6, D: 6, G: 2, UTIL: 1, BN: 3 } } },
      players: [{ n: 'Scratch Override Player', t: 'TOR', p: ['C'], adp: 1, fp: 300, vorp: 100 }]
    }));
    const srvOverride = await startServer(path.join(tmpOverrideDir, 'state.json'), { DRAFT_DATA_FILE: overrideBoardFile });
    try {
      const ovState = await json(fetch(`${srvOverride.base}/api/state`));
      assert.strictEqual(ovState.rosterLimits.FLEX, 4, 'DRAFT_DATA_FILE overrides league BN/FLEX limits');
      const ovPick = await json(post(srvOverride.base, '/api/pick', { name: 'Scratch Override Player' }));
      assert.strictEqual(ovPick.pick.team, 'TOR', 'DRAFT_DATA_FILE overrides player board lookup');
      assert.deepStrictEqual(ovPick.pick.pos, ['C']);
    } finally {
      await terminate(srvOverride.child);
      fs.rmSync(tmpOverrideDir, { recursive: true, force: true });
    }
    console.log('✓ DRAFT_DATA_FILE overrides board config and player lookup');

    // Zero-slot and LW/RW/W-slot boards preserve 0 and fold wings into F (#290)
    for (const tc of [
      {
        label: 'C0/F8/D6/G2/UTIL1/BN5',
        slots: { C: 0, F: 8, D: 6, G: 2, UTIL: 1, BN: 5 },
        expected: { C: 0, F: 8, D: 6, G: 2, UTIL: 1, FLEX: 6 },
        total: 22
      },
      {
        label: 'C2/LW2/RW2/F0/D4/G2/BN4',
        slots: { C: 2, LW: 2, RW: 2, F: 0, D: 4, G: 2, BN: 4 },
        expected: { C: 2, F: 4, D: 4, G: 2, UTIL: 0, FLEX: 4 },
        total: 16
      }
    ]) {
      const tmpSlotsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-slots-'));
      const slotsBoardFile = path.join(tmpSlotsDir, 'board.json');
      fs.writeFileSync(slotsBoardFile, JSON.stringify({
        config: { league: { teams: 8, slots: tc.slots } },
        players: [{ n: 'Slot Test Player', t: 'TOR', p: ['F'], adp: 1, fp: 300, vorp: 100 }]
      }));
      const srvSlots = await startServer(path.join(tmpSlotsDir, 'state.json'), { DRAFT_DATA_FILE: slotsBoardFile });
      try {
        const st = await json(fetch(`${srvSlots.base}/api/state`));
        assert.deepStrictEqual(st.rosterLimits, tc.expected, `${tc.label}: rosterLimits matches expected`);
        const sum = st.rosterLimits.C + st.rosterLimits.F + st.rosterLimits.D + st.rosterLimits.G + st.rosterLimits.FLEX;
        assert.strictEqual(sum, tc.total, `${tc.label}: roster size equals ${tc.total}`);
      } finally {
        await terminate(srvSlots.child);
        fs.rmSync(tmpSlotsDir, { recursive: true, force: true });
      }
    }
    console.log('✓ Server preserves 0 slots and folds LW/RW/W into F (#290)');

    // Evaluation snapshot for the HUD
    let ev = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(typeof ev.headline, 'string');
    assert(ev.shortlist.length > 0 && ev.shortlist.length <= 5);
    assert(ev.shortlist.every((p) => p.name && typeof p.survivalProb === 'number'));
    assert.strictEqual(typeof ev.tradeoff, 'string');
    assert.strictEqual(ev.draftComplete, false);
    ev = (await json(post(base, '/api/settings', { currentPick: 177 }))).state;
    ev = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(ev.draftComplete, true, '8 teams x 22 rounds = 176 picks');
    assert.strictEqual(ev.onTheClock, false);
    assert(ev.headline.includes('Draft complete'));
    assert.deepStrictEqual(ev.shortlist, [], 'No short list once the draft is over');
    assert.strictEqual(ev.tradeoff, '');
    console.log('✓ Evaluation snapshot and draft-complete state');

    // Restore currentPick to 25 to test memoization during an active draft
    await post(base, '/api/settings', { currentPick: 25, slot: 5, teams: 8 });

    // Evaluation memoization: GET /api/evaluation twice with no state change runs evaluateBoard only once
    const evalRes1 = await fetch(`${base}/api/evaluation`);
    const evalBody1 = await evalRes1.json();
    const evalCount1 = parseInt(evalRes1.headers.get('x-evaluation-count'), 10);
    assert(!isNaN(evalCount1), 'x-evaluation-count header present');

    const evalRes2 = await fetch(`${base}/api/evaluation`);
    const evalBody2 = await evalRes2.json();
    const evalCount2 = parseInt(evalRes2.headers.get('x-evaluation-count'), 10);

    assert.deepStrictEqual(evalBody1, evalBody2, 'Consecutive calls without mutation return deep-equal bodies');
    assert.strictEqual(evalCount1, evalCount2, 'Consecutive calls without mutation recompute only once');

    // A POST /api/pick between the two calls must force a recompute and a changed body
    await post(base, '/api/pick', { name: 'William Nylander', manual: true, isMine: false });
    const evalRes3 = await fetch(`${base}/api/evaluation`);
    const evalBody3 = await evalRes3.json();
    const evalCount3 = parseInt(evalRes3.headers.get('x-evaluation-count'), 10);

    assert.strictEqual(evalCount3, evalCount2 + 1, 'POST /api/pick forces exactly one recompute');
    assert.notDeepStrictEqual(evalBody2, evalBody3, 'Evaluation body changes after pick');
    assert.strictEqual(evalBody3.currentPick, 26);
    console.log('✓ Two consecutive /api/evaluation calls with no state change run evaluateBoard exactly once');

    // In-process memoization verification by wrapping GameTheory.evaluateBoard export and exported counter
    const GameTheory = require('../public/js/gametheory.js');
    let wrappedCalls = 0;
    const origEvaluateBoard = GameTheory.evaluateBoard;
    GameTheory.evaluateBoard = function(...args) {
      wrappedCalls++;
      return origEvaluateBoard.apply(this, args);
    };
    try {
      const initialWrapped = wrappedCalls;
      const initialExportCount = srvModule.getEvaluationCount();
      srvModule.buildEvaluation();
      assert.strictEqual(wrappedCalls, initialWrapped + 1, 'First in-process call runs evaluateBoard');
      assert.strictEqual(srvModule.getEvaluationCount(), initialExportCount + 1, 'Exported counter incremented on compute');
      srvModule.buildEvaluation();
      assert.strictEqual(wrappedCalls, initialWrapped + 1, 'Second in-process call hits memo cache');
      assert.strictEqual(srvModule.getEvaluationCount(), initialExportCount + 1, 'Exported counter unchanged on cache hit');
      srvModule.bumpState();
      srvModule.buildEvaluation();
      assert.strictEqual(wrappedCalls, initialWrapped + 2, 'bumpState invalidates memo cache');
      assert.strictEqual(srvModule.getEvaluationCount(), initialExportCount + 2, 'Exported counter incremented on recompute');
    } finally {
      GameTheory.evaluateBoard = origEvaluateBoard;
    }
    console.log('✓ In-process evaluation memoization via GameTheory wrapper and exported counter pass');

    // Memo correctness: each mutating endpoint invalidates cache and /api/evaluation reflects new state
    // 1. /api/pick
    const beforePick = await json(fetch(`${base}/api/evaluation`));
    await post(base, '/api/pick', { name: 'Brady Tkachuk', manual: true, isMine: false });
    const afterPick = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(afterPick.currentPick, beforePick.currentPick + 1, '/api/pick invalidates evaluation cache');
    assert(afterPick.shortlist.every((p) => p.name !== 'Brady Tkachuk'), 'Drafted player is removed from shortlist');

    // 2. /api/undo
    await post(base, '/api/undo');
    const afterUndo = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(afterUndo.currentPick, beforePick.currentPick, '/api/undo invalidates evaluation cache');

    // 3. /api/repair-pick
    // Advance currentPick to allow a historical repair below it
    await post(base, '/api/settings', { currentPick: 30 });
    const beforeRepair = await json(fetch(`${base}/api/evaluation`));
    await post(base, '/api/repair-pick', { pickNumber: 28, name: 'Sebastian Aho' });
    const afterRepair = await json(fetch(`${base}/api/evaluation`));
    assert.notDeepStrictEqual(beforeRepair.pickHistoryIntegrity, afterRepair.pickHistoryIntegrity, '/api/repair-pick updates integrity snapshot in evaluation');
    assert(afterRepair.shortlist.every((p) => p.name !== 'Sebastian Aho'), 'Repaired player is marked drafted in evaluation');

    // 4. /api/settings
    const beforeSettings = await json(fetch(`${base}/api/evaluation`));
    await post(base, '/api/settings', { slot: 3, teams: 10 });
    const afterSettings = await json(fetch(`${base}/api/evaluation`));
    assert.notDeepStrictEqual(beforeSettings, afterSettings, '/api/settings invalidates evaluation cache');
    assert.strictEqual(afterSettings.targetTurn !== undefined, true, 'Settings update reflects in evaluation');

    // 5. /api/reset
    await post(base, '/api/reset');
    const afterReset = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(afterReset.currentPick, 1, '/api/reset invalidates evaluation cache to pick 1');
    assert.strictEqual(afterReset.draftComplete, false);
    assert(afterReset.shortlist.length > 0, 'Shortlist restored after reset');
    console.log('✓ Every mutating endpoint invalidates the evaluation cache, never stale');

    // Post-draft report with the extended limits
    const rep = await json(fetch(`${base}/api/report`));
    assert.strictEqual(rep.success, true);
    assert.deepStrictEqual(Object.keys(rep).sort(), ['report', 'success']);
    console.log('✓ Report endpoint');

    // Roster complete: a full "My Team" stops recommendations before the draft ends
    // (the missing final pick must not keep the app advising)
    await post(base, '/api/reset');
    for (let i = 1; i <= 22; i++) {
      await post(base, '/api/pick', { name: `Roster Filler ${i}`, manual: true, isMine: true });
    }
    ev = await json(fetch(`${base}/api/evaluation`));
    assert.strictEqual(ev.draftComplete, false, 'Only 22 picks are in: the draft is not over');
    assert.strictEqual(ev.rosterComplete, true, '22 of my picks fill the 22-slot roster');
    assert.strictEqual(ev.onTheClock, false);
    assert.deepStrictEqual(ev.shortlist, [], 'No short list once my roster is full');
    assert.strictEqual(ev.tradeoff, '');
    assert(ev.headline.includes('roster is complete'));
    console.log('✓ Roster-complete flag and empty shortlist in the evaluation snapshot');

    // WebSocket: INIT_STATE and broadcasts carry an evaluation
    await post(base, '/api/reset');
    const msgs = [];
    const ws = new WebSocket(`ws://localhost:${port}`);
    ws.on('message', (m) => msgs.push(JSON.parse(m)));
    await new Promise((resolve) => ws.on('open', resolve));
    let initReceived = false;
    for (let i = 0; i < 40; i++) {
      if (msgs.length > 0 && msgs[0].type === 'INIT_STATE') {
        initReceived = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(initReceived, 'INIT_STATE message received on WebSocket connection');
    assert.strictEqual(msgs[0].type, 'INIT_STATE');
    assert.strictEqual(typeof msgs[0].evaluation.headline, 'string');
    await post(base, '/api/pick', { name: 'Connor McDavid' });
    let made = null;
    for (let i = 0; i < 40; i++) {
      made = msgs.find((m) => m.type === 'PICK_MADE');
      if (made) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(made && made.evaluation && made.evaluation.shortlist.length > 0, 'PICK_MADE carries a fresh evaluation');
    assert(!made.evaluation.shortlist.some((p) => p.name === 'Connor McDavid'), 'The drafted player left the short list');
    ws.close();
    console.log('✓ WebSocket INIT_STATE and PICK_MADE carry the evaluation');

    // revision/bootId on every state the server sends; revision strictly increases per mutation
    {
      assert.strictEqual(typeof msgs[0].state.revision, 'number', 'INIT_STATE state has revision');
      assert.strictEqual(typeof msgs[0].state.bootId, 'string', 'INIT_STATE state has bootId');
      assert(made.state.revision > msgs[0].state.revision, 'PICK_MADE broadcast revision increased');
      const stGet = await json(fetch(`${base}/api/state`));
      assert.strictEqual(stGet.revision, made.state.revision, '/api/state carries the current revision');
      assert.strictEqual(stGet.bootId, msgs[0].state.bootId, 'bootId is stable within one process');
      const revs = [stGet.revision];
      const pk = await json(await post(base, '/api/pick', { name: 'Auston Matthews' }));
      revs.push(pk.state.revision);
      const un = await json(await post(base, '/api/undo'));
      revs.push(un.state.revision);
      const se = await json(await post(base, '/api/settings', { slot: 3 }));
      revs.push(se.state.revision);
      for (let i = 1; i < revs.length; i++) assert(revs[i] > revs[i - 1], `revision strictly increases (${revs.join(',')})`);
      assert.strictEqual(se.state.bootId, stGet.bootId);
      console.log('✓ revision strictly increases across pick, undo, settings; bootId present everywhere');
    }

    // WebSocket origin verification: foreign origin rejected; allowed origin and no-origin receive INIT_STATE
    // 1. Foreign origin is rejected
    await new Promise((resolve, reject) => {
      const wsEvil = new WebSocket(`ws://localhost:${port}`, { headers: { Origin: 'https://evil.example' } });
      let rejected = false;
      wsEvil.on('error', (err) => {
        rejected = true;
      });
      wsEvil.on('open', () => {
        wsEvil.close();
        reject(new Error('WebSocket with foreign origin should not open'));
      });
      wsEvil.on('close', (code) => {
        assert(rejected || code === 1008, 'WebSocket connection with foreign origin must be rejected');
        resolve();
      });
    });

    // 1b. Non-fantasy ESPN origin is rejected
    await new Promise((resolve, reject) => {
      const wsEspn = new WebSocket(`ws://localhost:${port}`, { headers: { Origin: 'https://www.espn.com' } });
      let rejected = false;
      wsEspn.on('error', () => {
        rejected = true;
      });
      wsEspn.on('open', () => {
        wsEspn.close();
        reject(new Error('WebSocket from https://www.espn.com should not open'));
      });
      wsEspn.on('close', (code) => {
        assert(rejected || code === 1008, 'WebSocket connection from https://www.espn.com must be rejected');
        resolve();
      });
    });

    // 2. Allowed origin receives INIT_STATE
    await new Promise((resolve, reject) => {
      const wsAllowed = new WebSocket(`ws://localhost:${port}`, { headers: { Origin: 'https://fantasy.espn.com' } });
      wsAllowed.on('error', reject);
      wsAllowed.on('message', (raw) => {
        const msg = JSON.parse(raw);
        assert.strictEqual(msg.type, 'INIT_STATE');
        assert(msg.state && msg.evaluation);
        wsAllowed.close();
        resolve();
      });
    });

    // 3. Client with no origin receives INIT_STATE
    await new Promise((resolve, reject) => {
      const wsNoOrigin = new WebSocket(`ws://localhost:${port}`);
      wsNoOrigin.on('error', reject);
      wsNoOrigin.on('message', (raw) => {
        const msg = JSON.parse(raw);
        assert.strictEqual(msg.type, 'INIT_STATE');
        assert(msg.state && msg.evaluation);
        wsNoOrigin.close();
        resolve();
      });
    });
    console.log('✓ WebSocket origin check: foreign origin rejected, allowed and no-origin receive INIT_STATE');

    // WebSocket foreign Host rejection
    await new Promise((resolve, reject) => {
      const wsEvil = new WebSocket(`ws://localhost:${port}`, { headers: { Host: 'evil.example' } });
      let rejected = false;
      wsEvil.on('error', () => {
        rejected = true;
      });
      wsEvil.on('open', () => {
        wsEvil.close();
        reject(new Error('WebSocket with Host: evil.example should not open'));
      });
      wsEvil.on('close', (code) => {
        assert(rejected || code === 1008, 'WebSocket connection with foreign Host must be rejected');
        resolve();
      });
    });
    console.log('✓ WebSocket host check: foreign Host handshake rejected');

    // Reset broadcasts RESET and clears the board
    await post(base, '/api/pick', { name: 'Reset Probe', manual: true, isMine: true });
    const wsReset = new WebSocket(`ws://localhost:${port}`);
    const resetMsg = new Promise((resolve, reject) => {
      wsReset.on('error', reject);
      wsReset.on('message', (data) => {
        const msg = JSON.parse(data);
        if (msg.type === 'RESET') resolve(msg);
      });
    });
    await new Promise((resolve) => wsReset.on('open', resolve));
    const resetRes = await json(post(base, '/api/reset'));
    const msg = await resetMsg;
    wsReset.close();
    assert.deepStrictEqual(msg.state.pickHistory, []);
    assert.strictEqual(msg.state.currentPick, 1);
    assert.deepStrictEqual(msg.state.drafted, {});
    assert.deepStrictEqual(msg.state.mine, {});
    assert.strictEqual(resetRes.state.resetId, undefined, 'resetId is gone');
    console.log('✓ Reset broadcasts RESET and clears the board');

    // WebSocket client whose TCP socket is destroyed does not crash the server
    const wsCrashTest = new WebSocket(`ws://localhost:${port}`);
    await new Promise((resolve) => wsCrashTest.on('open', resolve));
    wsCrashTest._socket.destroy();
    let clientClosed = false;
    for (let i = 0; i < 40; i++) {
      if (wsCrashTest.readyState === WebSocket.CLOSED) {
        clientClosed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(clientClosed, 'Client socket should reach CLOSED state after destruction');
    await post(base, '/api/pick', { name: 'Elias Pettersson', manual: true, isMine: false });
    const resAfterCrash = await fetch(`${base}/api/state`);
    assert.strictEqual(resAfterCrash.status, 200, 'Server still answers 200 after client socket destroyed');
    console.log('✓ WebSocket client socket destruction does not crash server; GET /api/state answers 200');

    // Dead-client reaping: client that stops responding to pings is terminated within two intervals
    const tmpPing = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-ping-'));
    const pingState = path.join(tmpPing, 'state.json');
    const srvPing = await startServer(pingState, { WS_PING_MS: '50' });
    try {
      const wsDead = new WebSocket(`ws://localhost:${srvPing.port}`);
      await new Promise((resolve) => wsDead.on('open', resolve));
      // Suppress pongs to simulate a client that stops responding to pings
      wsDead.pong = () => {};

      let reaped = false;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (srvPing.getStdout().includes('[WS] Terminated 1 dead client(s)')) {
          reaped = true;
          break;
        }
      }
      assert(reaped, 'Captured stdout must report the dead client was terminated');
      wsDead._socket.destroy();
    } finally {
      await terminate(srvPing.child);
      fs.rmSync(tmpPing, { recursive: true, force: true });
    }
    console.log('✓ Dead client reaping terminates unresponsive client within two intervals and logs reap');

    // Atomic saveState: after a burst of picks, draft_state.json parses, is written compact, and no .tmp file survives
    for (let i = 1; i <= 5; i++) {
      await post(base, '/api/pick', { name: `Burst Player ${i}`, manual: true, isMine: false });
    }
    assert(!fs.existsSync(`${stateFile}.tmp`), 'draft_state.json.tmp must not exist after successful saves');
    const rawDisk = fs.readFileSync(stateFile, 'utf8');
    assert(!rawDisk.includes('\n  '), 'draft_state.json must not contain newline-plus-two-space indentation');
    assert(!rawDisk.includes('\n'), 'draft_state.json is written compact on a single line');
    const diskParsed = JSON.parse(rawDisk);
    assert(diskParsed.pickHistory.some((p) => p.name === 'Burst Player 5'), 'State file on disk contains latest pick');

    // Verify compact state file round-trips through loadState()
    const tmpRoundTrip = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-rt-'));
    const rtStateFile = path.join(tmpRoundTrip, 'state.json');
    fs.writeFileSync(rtStateFile, rawDisk, 'utf8');
    const srvRt = await startServer(rtStateFile);
    try {
      const rtSt = await json(fetch(`${srvRt.base}/api/state`));
      assert.strictEqual(rtSt.pickHistory.length, diskParsed.pickHistory.length, 'Compact state round-trips through loadState');
      assert.strictEqual(rtSt.currentPick, diskParsed.currentPick);
    } finally {
      await terminate(srvRt.child);
      fs.rmSync(tmpRoundTrip, { recursive: true, force: true });
    }
    console.log('✓ draft_state.json is written compact, round-trips through loadState, and replaced by atomic rename');

    // Graceful shutdown on SIGTERM: saves state, closes both servers, exits 0, no double banner on repeated signals
    const tmpShut = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-shut-'));
    const shutState = path.join(tmpShut, 'state.json');
    const srvShut = await startServer(shutState);
    try {
      await post(srvShut.base, '/api/pick', { name: 'Shutdown Star', manual: true, isMine: true });
      // Send SIGTERM, then immediately SIGINT to test idempotency
      srvShut.child.kill('SIGTERM');
      srvShut.child.kill('SIGINT');

      const exitCode = await new Promise((resolve) => {
        const timeout = setTimeout(() => resolve('TIMEOUT'), 3000);
        srvShut.child.on('exit', (code) => {
          clearTimeout(timeout);
          resolve(code);
        });
      });
      assert.strictEqual(exitCode, 0, 'Server exited 0 on SIGTERM within 2s');

      const diskState = JSON.parse(fs.readFileSync(shutState, 'utf8'));
      assert(diskState.pickHistory.some((p) => p.name === 'Shutdown Star'), 'State file on disk contains last pick before shutdown');

      const bannerMatches = (srvShut.getStdout().match(/Shutting down/g) || []).length;
      assert.strictEqual(bannerMatches, 1, 'Shutdown banner printed exactly once despite repeated signals');
    } finally {
      await terminate(srvShut.child);
      fs.rmSync(tmpShut, { recursive: true, force: true });
    }
    console.log('✓ SIGINT/SIGTERM saves state, closes servers, exits 0, and avoids double-banner on repeated signals');

    // Starting a second server on a busy port prints readable message and exits non-zero without stack trace
    const busyChild = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, {
        PORT: String(port),
        DRAFT_STATE_FILE: path.join(tmp, 'busy.json'),
        DRAFT_DATA_FILE: path.join(ROOT, 'draft_data.json')
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChildren.add(busyChild);
    busyChild.on('exit', () => activeChildren.delete(busyChild));
    let busyOut = '';
    let busyErr = '';
    busyChild.stdout.on('data', (d) => { busyOut += d.toString(); });
    busyChild.stderr.on('data', (d) => { busyErr += d.toString(); });
    const busyCode = await new Promise((resolve) => busyChild.on('exit', (code) => resolve(code)));
    assert.notStrictEqual(busyCode, 0, 'Second server must exit with non-zero code');
    const combinedOutput = busyOut + busyErr;
    assert(
      combinedOutput.includes(`port ${port} is already in use — is another copy of the Co-Pilot running?`),
      `Expected readable EADDRINUSE message, got: ${combinedOutput}`
    );
    assert(!combinedOutput.includes('Error: listen EADDRINUSE'), 'Must not dump raw stack trace');
    console.log('✓ Starting a second server on a busy port prints readable message and exits non-zero');

    // startServer retries on EADDRINUSE (bounded at 3 attempts) and reports stdout/stderr/exit-code on failure
    const tmpRetry = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-retry-'));
    const retryState = path.join(tmpRetry, 'state.json');
    const occupiedSrv = net.createServer((sock) => sock.destroy());
    const occupiedPort = await freePort();
    await new Promise((resolve) => occupiedSrv.listen(occupiedPort, '127.0.0.1', resolve));
    try {
      let callCount = 0;
      const fakeFreePort = async () => {
        callCount++;
        if (callCount === 1) return occupiedPort;
        return freePort();
      };
      const retrySrv = await startServer(retryState, {}, 3, fakeFreePort);
      try {
        assert.strictEqual(callCount, 2, 'startServer retried after initial EADDRINUSE');
        assert.notStrictEqual(retrySrv.port, occupiedPort, 'Retried server bound to new port');
      } finally {
        await terminate(retrySrv.child);
      }

      // Verify diagnostics on startup failure (max attempts exhausted)
      let threw = false;
      try {
        await startServer(retryState, {}, 2, async () => occupiedPort);
      } catch (err) {
        threw = true;
        assert(err.message.includes('server did not start (exit code: 1):'), 'Error message contains exit code');
        assert(err.message.includes('is already in use'), 'Error message contains child stderr');
      }
      assert(threw, 'startServer should throw when all attempts fail');
    } finally {
      await new Promise((resolve) => occupiedSrv.close(resolve));
      fs.rmSync(tmpRetry, { recursive: true, force: true });
    }
    console.log('✓ startServer retries on EADDRINUSE and reports stdout/stderr/exit-code on failure');

    // No two draft states share a mutable sub-object: pick, reset, restart on same file
    const tmpIso = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-iso-'));
    const isoState = path.join(tmpIso, 'state.json');
    let srvIso = await startServer(isoState);
    try {
      await post(srvIso.base, '/api/pick', { name: 'Sidney Crosby', manual: true, isMine: true });
      let stBefore = await json(fetch(`${srvIso.base}/api/state`));
      assert.strictEqual(stBefore.pickHistory.length, 1);
      assert(stBefore.mine['Sidney Crosby']);

      await post(srvIso.base, '/api/reset');
      let stAfter = await json(fetch(`${srvIso.base}/api/state`));
      assert.strictEqual(stAfter.pickHistory.length, 0);
      assert.deepStrictEqual(stAfter.drafted, {});
      assert.deepStrictEqual(stAfter.mine, {});

      await terminate(srvIso.child);
      srvIso = await startServer(isoState);
      let stRestart = await json(fetch(`${srvIso.base}/api/state`));
      assert.strictEqual(stRestart.pickHistory.length, 0, 'pickHistory is empty after restart');
      assert.deepStrictEqual(stRestart.drafted, {}, 'drafted has no keys after restart');
      assert.deepStrictEqual(stRestart.mine, {}, 'mine has no keys after restart');
    } finally {
      await terminate(srvIso.child);
      fs.rmSync(tmpIso, { recursive: true, force: true });
    }
    console.log('✓ No two draft states share a mutable sub-object; reset survives server restart');

    // Bug-scan regression tests:
    // 1. parseBoundedFloat rejects trailing non-numeric characters (e.g. "7.5abc")
    {
      const badFloatRes = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stdDev: '7.5abc' })
      });
      assert.strictEqual(badFloatRes.status, 400, 'parseBoundedFloat must reject trailing non-numeric characters');
      console.log('✓ parseBoundedFloat rejects trailing non-numeric characters');
    }

    // 2. Object.prototype property names ("toString", "constructor") are not treated as already drafted
    {
      await post(base, '/api/reset');
      const protoPick = await json(post(base, '/api/pick', { name: 'toString', manual: true, isMine: false }));
      assert.strictEqual(protoPick.success, true, 'toString must not collide with Object.prototype in drafted');
      await post(base, '/api/undo');
      await post(base, '/api/settings', { currentPick: 2 });
      const protoRepair = await json(post(base, '/api/repair-pick', { pickNumber: 1, name: 'constructor' }));
      assert.strictEqual(protoRepair.success, true, 'constructor must not collide with Object.prototype in repair-pick');
      await post(base, '/api/reset');
      console.log('✓ Pick and repair-pick do not collide with Object.prototype keys');
    }

    // 3. getPickHistoryIntegrity ignores non-numeric pickNumbers in duplicateNames
    {
      const tmpNan = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-nan-'));
      const nanStateFile = path.join(tmpNan, 'state.json');
      fs.writeFileSync(nanStateFile, JSON.stringify({
        currentPick: 3,
        pickHistory: [
          { pickNumber: 1, name: 'Connor McDavid' },
          { name: 'Connor McDavid' }
        ]
      }));
      const srvNan = await startServer(nanStateFile);
      try {
        const evNan = await json(fetch(`${srvNan.base}/api/evaluation`));
        for (const dup of evNan.pickHistoryIntegrity.duplicateNames) {
          assert(dup.pickNumbers.every((n) => typeof n === 'number' && Number.isFinite(n)),
            `duplicateNames.pickNumbers must only contain finite numbers, got ${JSON.stringify(dup.pickNumbers)}`);
        }
      } finally {
        await terminate(srvNan.child);
        fs.rmSync(tmpNan, { recursive: true, force: true });
      }
      console.log('✓ getPickHistoryIntegrity ignores invalid pickNumbers in duplicateNames');
    }

    // 4. Fresh server defaults slot to 8
    {
      const tmpFresh = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-fresh-'));
      const freshStateFile = path.join(tmpFresh, 'state.json');
      const srvFresh = await startServer(freshStateFile);
      try {
        const stFresh = await json(fetch(`${srvFresh.base}/api/state`));
        assert.strictEqual(stFresh.slot, 8, 'Fresh server default slot must be 8');
      } finally {
        await terminate(srvFresh.child);
        fs.rmSync(tmpFresh, { recursive: true, force: true });
      }
      console.log('✓ Fresh server default slot is 8');
    }

    // 4b. Fresh server defaults teams from config.league.teams (2-32, else 8) and clamps default slot
    {
      const tmpBoards = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-teams-'));
      try {
        const baseBoard = JSON.parse(fs.readFileSync(path.join(ROOT, 'draft_data.json'), 'utf8'));
        const writeBoard = (name, teamsVal) => {
          const copy = JSON.parse(JSON.stringify(baseBoard));
          copy.config = copy.config || {};
          copy.config.league = copy.config.league || {};
          copy.config.league.teams = teamsVal;
          const p = path.join(tmpBoards, name);
          fs.writeFileSync(p, JSON.stringify(copy));
          return p;
        };

        // 12-team board -> teams: 12, slot: 8, round 2 pick 3 -> #15
        const board12 = writeBoard('board-12.json', 12);
        const srv12 = await startServer(path.join(tmpBoards, 'state-12.json'), { DRAFT_DATA_FILE: board12 });
        try {
          const st12 = await json(fetch(`${srv12.base}/api/state`));
          assert.strictEqual(st12.teams, 12, '12-team board must default teams to 12');
          assert.strictEqual(st12.slot, 8, '12-team board must keep default slot 8');
          const pickRes = await post(srv12.base, '/api/pick', { name: 'Connor McDavid', round: 2, pickInRound: 3 });
          assert.strictEqual(pickRes.status, 200);
          const pickBody = await pickRes.json();
          assert.strictEqual(pickBody.pick.pickNumber, 15, 'R2 P3 in a 12-team league must be pick #15');
        } finally {
          await terminate(srv12.child);
        }

        // 6-team board -> teams: 6, slot <= 6 (clamped to 6)
        const board6 = writeBoard('board-6.json', 6);
        const srv6 = await startServer(path.join(tmpBoards, 'state-6.json'), { DRAFT_DATA_FILE: board6 });
        try {
          const st6 = await json(fetch(`${srv6.base}/api/state`));
          assert.strictEqual(st6.teams, 6, '6-team board must default teams to 6');
          assert(st6.slot >= 1 && st6.slot <= 6, `6-team board must clamp default slot <= 6 (got ${st6.slot})`);
        } finally {
          await terminate(srv6.child);
        }

        // Out-of-range board -> fallback to teams: 8, slot: 8
        const boardOob = writeBoard('board-oob.json', 99);
        const srvOob = await startServer(path.join(tmpBoards, 'state-oob.json'), { DRAFT_DATA_FILE: boardOob });
        try {
          const stOob = await json(fetch(`${srvOob.base}/api/state`));
          assert.strictEqual(stOob.teams, 8, 'Out-of-range config.league.teams must fall back to 8');
          assert.strictEqual(stOob.slot, 8, 'Fallback teams 8 keeps default slot 8');
        } finally {
          await terminate(srvOob.child);
        }

        // Saved state overrides board default
        const savedStateFile = path.join(tmpBoards, 'state-saved.json');
        fs.writeFileSync(savedStateFile, JSON.stringify({ teams: 10, slot: 4, currentPick: 1, drafted: {}, mine: {}, pickHistory: [] }));
        const srvSaved = await startServer(savedStateFile, { DRAFT_DATA_FILE: board12 });
        try {
          const stSaved = await json(fetch(`${srvSaved.base}/api/state`));
          assert.strictEqual(stSaved.teams, 10, 'Saved state teams must override board default');
          assert.strictEqual(stSaved.slot, 4, 'Saved state slot must override board default');
        } finally {
          await terminate(srvSaved.child);
        }
      } finally {
        fs.rmSync(tmpBoards, { recursive: true, force: true });
      }
      console.log('✓ Fresh server defaults teams from config.league.teams and clamps default slot');
    }

    // 5. start.sh launcher smoke test (with PATH-stubbed open, free PORT, temp DRAFT_STATE_FILE)
    {
      const tmpStart = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-startsh-'));
      const startStateFile = path.join(tmpStart, 'state.json');
      const openRecordFile = path.join(tmpStart, 'open-url.txt');
      const openStubPath = path.join(tmpStart, 'open');
      fs.writeFileSync(
        openStubPath,
        `#!/usr/bin/env sh\nprintf '%s\\n' "$1" > "${openRecordFile}.part" && mv "${openRecordFile}.part" "${openRecordFile}"\n`,
        { mode: 0o755 }
      );
      fs.chmodSync(openStubPath, 0o755);

      const startPort = await freePort();
      const startEnv = Object.assign({}, process.env, {
        PORT: String(startPort),
        DRAFT_STATE_FILE: startStateFile,
        DRAFT_DATA_FILE: path.join(ROOT, 'draft_data.json'),
        PATH: `${tmpStart}${path.delimiter}${process.env.PATH || ''}`
      });
      delete startEnv.HOST;

      let startStdout = '';
      let startStderr = '';
      let startExited = false;
      let startExitCode = null;
      const startChild = spawn(path.join(ROOT, 'start.sh'), [], {
        cwd: ROOT,
        env: startEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      activeProcessGroups.add(startChild.pid);
      startChild.stdout.on('data', (d) => { startStdout += d.toString(); });
      startChild.stderr.on('data', (d) => { startStderr += d.toString(); });
      startChild.on('exit', (code) => {
        startExited = true;
        startExitCode = code;
      });

      try {
        const startBase = `http://localhost:${startPort}`;
        const serverDeadline = Date.now() + 20000;
        let serverReady = false;
        while (Date.now() < serverDeadline) {
          if (startExited) {
            throw new Error(
              `start.sh exited prematurely (code: ${startExitCode}):\nstdout: ${startStdout}\nstderr: ${startStderr}`
            );
          }
          try {
            const res = await fetch(`${startBase}/api/state`, { signal: AbortSignal.timeout(250) });
            if (res.status === 200) {
              const st = await res.json();
              assert.strictEqual(st.slot, 8, 'start.sh server returned expected initial state');
              serverReady = true;
              break;
            }
          } catch (_) {
            // Still running test:quick or starting server.js
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        assert(serverReady, `start.sh server did not answer 200 within 20s:\nstdout: ${startStdout}\nstderr: ${startStderr}`);

        const openDeadline = Date.now() + 5000;
        let recordedUrl = null;
        while (Date.now() < openDeadline) {
          if (fs.existsSync(openRecordFile)) {
            recordedUrl = fs.readFileSync(openRecordFile, 'utf8').trim();
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        assert.strictEqual(recordedUrl, 'http://localhost:3333', 'open stub must be called with http://localhost:3333');
      } finally {
        await terminateProcessGroup(startChild);
        fs.rmSync(tmpStart, { recursive: true, force: true });
      }
      console.log('✓ start.sh launches server (200 /api/state) and invokes open stub');
    }
  } finally {
    await terminate(child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('ALL SERVER TESTS PASSED!');
} finally {
  killAllActiveChildren();
}
  process.exitCode = 0;
})().catch((err) => {
  killAllActiveChildren();
  console.error(err);
  process.exit(1);
});
