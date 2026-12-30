// Draft-room sync tests: runs the real extension content script and the bookmarklet in jsdom
// against ESPN-like DOM fixtures.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const SYNC = path.join(__dirname, '..', 'yahoo-sync');
const playersData = fs.readFileSync(path.join(SYNC, 'players_data.js'), 'utf8');
const contentJs = fs.readFileSync(path.join(SYNC, 'content.js'), 'utf8');
const SCAN_INTERVAL_MS = 25;

async function waitFor(predicate, { timeout = 4000, interval = 10, message } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const res = await predicate();
      if (res) return res;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, interval));
  }
  const desc = message || (typeof predicate === 'function' ? predicate.toString() : 'predicate');
  throw new Error(`Timed out after ${timeout}ms waiting for: ${desc}`);
}

const settle = (cycles = 3, intervalMs = SCAN_INTERVAL_MS) =>
  new Promise((r) => setTimeout(r, cycles * intervalMs));

function settleScans(w, n = 3) {
  const start = w.__copilotScanCount || 0;
  return waitFor(() => (w.__copilotScanCount || 0) >= start + n, {
    message: `scanner did not complete ${n} more sweep(s) (started at ${start})`
  });
}

// The wrapper holds BOTH the Available Players list and the pick toast: the layout that used to
// record the top available player (Slafkovsky) as the last pick.
const WRAPPER_WITH_LIST = `
<div id="app"><div class="wrap">
  <div class="list"><div class="row">Juraj Slafkovsky / MTL, F</div><div class="row">Connor McDavid / EDM, C</div></div>
  <div class="toast"><div>Nathan MacKinnon / COL, F</div><div>R1, P2 - Some Team</div></div>
</div></div>`;

function makeWindow(html) {
  // Page console output is expected noise (the scripts log every pick); real jsdom errors still show
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => console.error(e));
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url: 'https://fantasy.espn.com/hockey/draft', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  const w = dom.window;
  w.__COPILOT_SCAN_MS = SCAN_INTERVAL_MS;
  w.__COPILOT_RETRY_MS = SCAN_INTERVAL_MS;
  w.__posts = [];
  w.__sockets = [];
  w.__fetchMode = 'ok';
  w.__manualFetches = [];
  w.alert = () => {};
  w.confirm = () => true;
  w.fetch = (u, o) => {
    const body = o && o.body ? JSON.parse(o.body) : null;
    if (body) w.__posts.push(body);
    // 'manual' mode lets a test hold a POST unresolved to simulate a race between an
    // in-flight retry and a server message that arrives before the retry's fetch settles.
    if (w.__fetchMode === 'manual') {
      return new Promise((resolve) => { w.__manualFetches.push({ body, resolve }); });
    }
    if (typeof w.__fetchMode === 'function' ? w.__fetchMode() === 'fail' : w.__fetchMode === 'fail') return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  };
  w.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; w.__sockets.push(this); } close() {} };
  w.WebSocket.OPEN = 1; w.WebSocket.CONNECTING = 0;
  w.chrome = {
    storage: { local: { get: (k, cb) => cb({}), set() {} }, onChanged: { addListener() {} } },
    runtime: { onMessage: { addListener() {} }, sendMessage() {} }
  };
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const origSetTimeout = w.setTimeout.bind(w);
  const origClearTimeout = w.clearTimeout.bind(w);
  const origSetInterval = w.setInterval.bind(w);
  const origClearInterval = w.clearInterval.bind(w);
  w.setTimeout = (fn, delay, ...args) => {
    let id;
    id = origSetTimeout((...a) => {
      activeTimeouts.delete(id);
      return fn(...a);
    }, delay, ...args);
    activeTimeouts.add(id);
    return id;
  };
  w.clearTimeout = (id) => {
    activeTimeouts.delete(id);
    return origClearTimeout(id);
  };
  w.setInterval = (fn, delay, ...args) => {
    const id = origSetInterval(fn, delay, ...args);
    activeIntervals.add(id);
    return id;
  };
  w.clearInterval = (id) => {
    activeIntervals.delete(id);
    return origClearInterval(id);
  };
  const origClose = w.close.bind(w);
  w.close = () => {
    if (w.__copilotScanInterval) {
      origClearInterval(w.__copilotScanInterval);
      w.__copilotScanInterval = null;
    }
    if (w.__copilotWsReconnectTimer) {
      origClearTimeout(w.__copilotWsReconnectTimer);
      w.__copilotWsReconnectTimer = null;
    }
    if (w.__copilotTabRescanTimer) {
      origClearTimeout(w.__copilotTabRescanTimer);
      w.__copilotTabRescanTimer = null;
    }
    if (w.__copilotScanTimer) {
      origClearTimeout(w.__copilotScanTimer);
      w.__copilotScanTimer = null;
    }
    if (w.__copilotPendingRetryTimer) {
      origClearTimeout(w.__copilotPendingRetryTimer);
      w.__copilotPendingRetryTimer = null;
    }
    if (w.__copilotAutoDraftClearTimer) {
      origClearTimeout(w.__copilotAutoDraftClearTimer);
      w.__copilotAutoDraftClearTimer = null;
    }
    if (w.__copilotObserver) {
      w.__copilotObserver.disconnect();
      w.__copilotObserver = null;
    }
    for (const id of activeTimeouts) origClearTimeout(id);
    for (const id of activeIntervals) origClearInterval(id);
    activeTimeouts.clear();
    activeIntervals.clear();
    origClose();
  };
  return w;
}

function runExtension(html, stored, opts) {
  const w = makeWindow(html);
  if (stored) w.chrome.storage.local.get = (k, cb) => cb(stored);
  if (opts && typeof opts.clockHoldMs === 'number') w.__COPILOT_CLOCK_HOLD_MS = opts.clockHoldMs;
  w.eval(playersData);
  w.eval(contentJs);
  return w;
}

const names = (w) => w.__posts.map((p) => p.name);

process.exitCode = 1;
(async () => {
  // 1. Wrapper + available list + toast: only the toast's player, with round/pick, and no ownership guess
  {
    const w = runExtension(WRAPPER_WITH_LIST);
    await waitFor(() => w.__posts.length >= 1);
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'Only the toast player is recorded, never the Available Players list');
    assert.strictEqual(w.__posts[0].round, 1);
    assert.strictEqual(w.__posts[0].pickInRound, 2);
    assert.strictEqual('isMine' in w.__posts[0], false, 'The extension no longer guesses ownership');
    w.close();
    console.log('✓ Extension: wrapper containing the available list records only the toast pick');
  }

  // 1b. Live-data guard: a page-wide wrapper holding only the Available Players list (no toast yet)
  // must never record its top player as a pick, however many scans run; once a toast appears only it posts.
  {
    const w = runExtension(`<div id="app"><div class="wrap"><div class="list"><div class="row">Juraj Slafkovsky / MTL, F</div><div class="row">Connor McDavid / EDM, C</div></div></div></div>`);
    await waitFor(() => w.__copilotScanCount >= 3, 'scans must have run before asserting nothing was recorded'); // fixed sleeps were shorter than jsdom's first scan (false green)
    await settleScans(w, 6);
    assert.deepStrictEqual(names(w), [], 'The top available player is never recorded as a pick');
    const t = w.document.createElement('div');
    t.innerHTML = '<div>Nathan MacKinnon / COL, F</div><div>R1, P3 - Some Team</div>';
    w.document.querySelector('.wrap').appendChild(t);
    await waitFor(() => w.__posts.length >= 1);
    await settleScans(w, 6);
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'Only the toast player posts, exactly once');
    w.close();
    console.log('✓ Extension: wrapper with available list never records the top available player');
  }

  // 2. A toast-shaped element inside the player pool is ignored
  {
    const w = runExtension(`<div class="playerPool"><div>Juraj Slafkovsky / MTL, F</div><div>R1, P9</div></div>`);
    await waitFor(() => w.__copilotScanCount >= 3, 'scans must have run before asserting nothing was recorded'); // fixed sleeps were shorter than jsdom's first scan (false green)
    await settleScans(w, 3);
    assert.deepStrictEqual(names(w), [], 'Anything inside the Available Players table is ignored');
    w.close();
    console.log('✓ Extension: player-pool elements ignored');
  }

  // 3. Marker before the name is not a pick
  {
    const w = runExtension(`<div class="toast"><div>R1, P4 - Team X</div><div>Nikita Kucherov / TBL, F</div></div>`);
    await waitFor(() => w.__copilotScanCount >= 3, 'scans must have run before asserting nothing was recorded'); // fixed sleeps were shorter than jsdom's first scan (false green)
    await settleScans(w, 3);
    assert.deepStrictEqual(names(w), [], 'The picked player must precede the round/pick marker');
    w.close();
    console.log('✓ Extension: name-after-marker layout ignored');
  }

  // 4. A toast added later is picked up by the observer/poll
  {
    const w = runExtension('<div class="wrap"></div>');
    await waitFor(() => w.document.getElementById('copilot-yahoo-badge'));
    const t = w.document.createElement('div');
    t.innerHTML = '<div>Connor McDavid / EDM, C</div><div>R1, P1 - Other Team</div>';
    w.document.querySelector('.wrap').appendChild(t);
    await waitFor(() => w.__posts.length >= 1);
    assert.deepStrictEqual(names(w), ['Connor McDavid']);
    w.close();
    assert.strictEqual(w.__copilotScanTimer, null, 'Closing window clears mutation scan timer');
    console.log('✓ Extension: dynamically added toast is recorded');
  }

  // 5. A failed post is retried on the next scan
  {
    const w = makeWindow(WRAPPER_WITH_LIST);
    let calls = 0;
    w.__fetchMode = () => (++calls === 1 ? 'fail' : 'ok');
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 2);
    assert(w.__posts.length >= 2, 'The pick is re-sent after a network failure');
    assert(w.__posts.every((p) => p.name === 'Nathan MacKinnon'));
    w.close();
    console.log('✓ Extension: failed post is retried');
  }

  // 6. HUD renders the server evaluation; badge follows the socket state
  {
    const w = runExtension('<div></div>');
    await waitFor(() => w.document.getElementById('copilot-hud-card') && w.__sockets.length >= 1);
    assert(w.document.getElementById('copilot-hud-card').classList.contains('espn-layout'), 'On ESPN the HUD docks over the Picks sidebar');
    const sock = w.__sockets[0];
    assert(sock, 'The content script opens a WebSocket to the server');
    sock.onopen();
    assert.strictEqual(w.document.getElementById('copilot-yahoo-badge').className, 'connected');
    assert(!/\(\d+ms\)/.test(w.document.querySelector('.badge-title').textContent), 'No invented latency');
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Connor McDavid' }] },
      evaluation: {
        headline: 'GAME THEORY PICK: Draft Zach Werenski (D)', subtext: 'Locks in the D cliff.', alertType: 'turn', targetTurn: 12,
        shortlist: [
          { name: 'Zach Werenski', pos: 'D', team: 'CBJ', action: 'TARGET', survivalProb: 0.47, adjVorp: 178.4 },
          { name: 'Jason Robertson', pos: 'F', team: 'DAL', action: 'TARGET', survivalProb: 0.9, adjVorp: 140.1 }
        ],
        tradeoff: 'LOCK IN VALUE: Draft Zach Werenski now.'
      }
    }) });
    const d = w.document;
    assert.strictEqual(d.getElementById('hud-headline').textContent, 'GAME THEORY PICK: Draft Zach Werenski (D)');
    assert.strictEqual(d.getElementById('hud-shortlist').children.length, 2);
    assert(d.getElementById('hud-shortlist').textContent.includes('47%'));
    assert.strictEqual(d.getElementById('hud-tradeoff').textContent, 'LOCK IN VALUE: Draft Zach Werenski now.');
    assert.strictEqual(d.getElementById('hud-count').textContent, '1 synced');
    sock.onclose();
    assert.strictEqual(d.getElementById('copilot-yahoo-badge').className, 'disconnected', 'Badge goes offline when the socket closes');
    assert(w.__copilotWsReconnectTimer, 'Socket close schedules a reconnect timer');
    w.close();
    assert.strictEqual(w.__copilotWsReconnectTimer, null, 'Closing window clears reconnect timer');
    console.log('✓ Extension: HUD renders headline, short list and trade-off; badge follows the socket');
  }

  // 6b. End of draft: the final pick's toast (R22, P8) is recorded even though no
  // scan ever follows it, and the roster-complete evaluation that comes back stops
  // all recommendations instead of advertising a next turn (issue #13).
  {
    const w = runExtension(`<div id="app"><div class="wrap">
      <div class="toast"><div>Andrei Vasilevskiy / TBL, G</div><div>R22, P8 - Draft Champion</div></div>
    </div></div>`);
    await waitFor(() => w.__posts.length >= 1 && w.__sockets.length >= 1);
    assert.deepStrictEqual(names(w), ['Andrei Vasilevskiy'], 'The final pick is recorded from its toast');
    assert.strictEqual(w.__posts[0].round, 22);
    assert.strictEqual(w.__posts[0].pickInRound, 8);
    const sock = w.__sockets[0];
    sock.onopen();
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Andrei Vasilevskiy', isMine: true }] },
      evaluation: {
        headline: '✅ Your roster is complete',
        subtext: 'All 22 of your roster slots are filled. The remaining picks belong to your opponents — no action needed.',
        alertType: 'info', targetTurn: null,
        shortlist: [],
        tradeoff: ''
      }
    }) });
    const d = w.document;
    assert.strictEqual(d.getElementById('hud-headline').textContent, '✅ Your roster is complete');
    assert.strictEqual(d.getElementById('hud-shortlist').children.length, 0, 'No recommended players once the roster is full');
    assert.strictEqual(d.getElementById('hud-tradeoff').textContent, 'No trade-off flagged.', 'No trade-off advice after the roster fills');
    assert.strictEqual(d.getElementById('hud-count').textContent, '1 synced', 'The final pick is counted');
    await settleScans(w, 4);
    assert.deepStrictEqual(names(w), ['Andrei Vasilevskiy'], 'No spurious pick POSTs after the final pick');
    w.close();
    console.log('✓ Extension: final pick with no trailing scan records once and the HUD stops recommending');
  }

  // 6c. Hostile stored sync URL cannot inject an element into the HUD and falls back to http://localhost:3333
  {
    const w = makeWindow('<div></div>');
    let storageChangedCallback = null;
    w.chrome.storage.local.get = (keys, cb) => {
      cb({ syncUrl: '<img src=x onerror=alert(1)>' });
    };
    w.chrome.storage.onChanged.addListener = (fn) => {
      storageChangedCallback = fn;
    };
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.document.getElementById('copilot-hud-card'));

    const hudCard = w.document.getElementById('copilot-hud-card');
    assert(hudCard, 'HUD card should exist');
    assert.strictEqual(hudCard.querySelectorAll('img').length, 0, 'Hostile syncUrl must not inject img element');
    const srv = w.document.getElementById('hud-server');
    assert.strictEqual(srv.textContent, 'http://localhost:3333', 'Invalid syncUrl must fall back to default http://localhost:3333');

    // Also test dynamically changed hostile URL
    assert.strictEqual(typeof storageChangedCallback, 'function', 'chrome.storage.onChanged listener must be registered');
    storageChangedCallback({ syncUrl: { newValue: '"><script>alert(1)</script>' } }, 'local');
    assert.strictEqual(hudCard.querySelectorAll('script').length, 0, 'Dynamically changed hostile syncUrl must not inject script');
    assert.strictEqual(srv.textContent, 'http://localhost:3333', 'Dynamically changed invalid syncUrl falls back to default');

    storageChangedCallback({ syncUrl: { newValue: 'http://127.0.0.1:4444' } }, 'local');
    assert.strictEqual(srv.textContent, 'http://127.0.0.1:4444', 'Valid http syncUrl is accepted');

    w.close();
    console.log('✓ Extension: hostile stored sync URL cannot inject an element into the HUD');
  }

  // 5b. A pick posted while __fetchMode is 'fail' is re-sent after the mode flips to 'ok'
  // even though its toast element has been removed from the DOM
  {
    const w = makeWindow('<div class="wrap"><div class="toast"><div>Leon Draisaitl / EDM, F</div><div>R1, P3 - Team C</div></div></div>');
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 1);
    assert.strictEqual(w.__posts[0].name, 'Leon Draisaitl');
    const countBefore = w.__posts.length;

    // Remove the toast element from the DOM completely
    const toast = w.document.querySelector('.toast');
    toast.remove();
    assert.strictEqual(w.document.querySelectorAll('.toast').length, 0, 'Toast is gone from DOM');

    // Counters reflect pending
    const hudCount = w.document.getElementById('hud-count');
    await waitFor(() => hudCount.textContent.includes('pending'));
    assert(hudCount.textContent.includes('pending'), 'Pending retry is visible in HUD counter');

    // Server comes back up
    w.__fetchMode = 'ok';

    // Wait for queue flush retry
    await waitFor(() => w.__posts.length > countBefore);
    assert.strictEqual(w.__posts[w.__posts.length - 1].name, 'Leon Draisaitl');
    await waitFor(() => hudCount.textContent.includes('1 synced') && !hudCount.textContent.includes('pending'));
    assert(hudCount.textContent.includes('1 synced'), 'Pick is marked synced after retry');
    assert(!hudCount.textContent.includes('pending'), 'No pending picks remain');
    w.close();
    console.log('✓ Extension: pick whose POST fails is re-sent after server is back, even after toast element is gone');
  }

  // 5b-2. A confirmed Reset while the server is unreachable still clears local state
  // (pending retries, counters) and reports the local fallback in the HUD.
  {
    const w = makeWindow('<div class="wrap"><div class="toast"><div>Leon Draisaitl / EDM, F</div><div>R1, P3 - Team C</div></div></div>');
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 1);
    w.document.querySelector('.toast').remove();
    const hudCount = w.document.getElementById('hud-count');
    await waitFor(() => hudCount.textContent.includes('pending'));

    w.document.getElementById('copilot-btn-reset').click();
    const msgEl = w.document.getElementById('hud-status-msg');
    await waitFor(() => msgEl.textContent.includes('server unreachable'));
    assert(msgEl.textContent.includes('Reset locally (server unreachable).'), 'Offline reset reports the local fallback');
    assert(!hudCount.textContent.includes('pending'), 'Offline reset clears pending retries');
    w.close();
    console.log('✓ Extension: confirmed Reset with the server unreachable still clears local sync state');
  }

  // 5c. Recovery never produces a duplicate POST for a pick the server already recorded
  {
    const w = makeWindow('<div class="wrap"><div class="toast"><div>Cale Makar / COL, D</div><div>R1, P4 - Team D</div></div></div>');
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 1);
    const countBefore = w.__posts.length;

    const hudCount = w.document.getElementById('hud-count');
    await waitFor(() => hudCount.textContent.includes('pending'));

    // Server reports that Cale Makar was already recorded via PICK_MADE
    await waitFor(() => w.__sockets.length >= 1);
    const sock = w.__sockets[0];
    assert(sock, 'WebSocket is present');
    sock.onopen();
    sock.onmessage({ data: JSON.stringify({
      type: 'PICK_MADE',
      payload: { name: 'Cale Makar' },
      state: { pickHistory: [{ name: 'Cale Makar' }] }
    }) });

    // Mode flips to 'ok'
    w.__fetchMode = 'ok';
    await settleScans(w, 4);

    // No duplicate POST is sent
    assert.strictEqual(w.__posts.length, countBefore, 'No second POST made for pick server already recorded');
    w.close();
    console.log('✓ Extension: no second POST made for a pick the server subsequently reports via PICK_MADE');
  }

  // 6d. HUD warning row renders from an INIT_STATE evaluation carrying missing/repeated pick numbers and clears when integrity is ok
  {
    const w = runExtension('<div></div>');
    await waitFor(() => w.__sockets.length >= 1 && w.document.getElementById('hud-integrity-row'));
    const sock = w.__sockets[0];
    sock.onopen();

    // Server sends evaluation with integrity errors
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Connor McDavid', pickNumber: 1 }] },
      evaluation: {
        headline: 'Pick in progress', alertType: 'turn', shortlist: [], tradeoff: '',
        pickHistoryIntegrity: {
          checkedUpTo: 5,
          missing: [2, 3],
          repeated: [{ pickNumber: 4, count: 2, names: ['Player X', 'Player Y'] }],
          duplicateNames: [{ name: 'Player X', pickNumbers: [1, 4] }],
          ok: false
        }
      }
    }) });

    const warnRow = w.document.getElementById('hud-integrity-row');
    assert(warnRow, 'HUD integrity row exists');
    assert.strictEqual(warnRow.style.display, 'block', 'Integrity row is displayed when ok is false');
    assert(warnRow.textContent.includes('Missing pick(s): #2, #3'), 'Missing picks listed');
    assert(warnRow.textContent.includes('Repeated pick(s): #4'), 'Repeated picks listed');
    assert(warnRow.textContent.includes('Duplicate player(s): Player X'), 'Duplicate players listed');

    // Clear integrity warning when ok is true
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Connor McDavid', pickNumber: 1 }] },
      evaluation: {
        headline: 'Pick in progress', alertType: 'turn', shortlist: [], tradeoff: '',
        pickHistoryIntegrity: {
          checkedUpTo: 5,
          missing: [],
          repeated: [],
          duplicateNames: [],
          ok: true
        }
      }
    }) });

    assert.strictEqual(warnRow.style.display, 'none', 'Integrity row is hidden when ok is true');
    assert.strictEqual(warnRow.textContent, '', 'Integrity text is cleared when ok is true');
    w.close();
    console.log('✓ Extension: HUD integrity warning row renders issues and clears when integrity is ok');
  }

  // 6d2. Tab-switch rescan timer is exposed and does not stack on back-to-back Deep Scans
  {
    const html = `
      <div id="app">
        <button id="tab-hist">Pick History</button>
        <button id="tab-players">Players</button>
      </div>
    `;
    const w = runExtension(html);
    await waitFor(() => w.document.getElementById('copilot-btn-history'));
    let playersClicks = 0;
    w.document.getElementById('tab-players').addEventListener('click', () => { playersClicks++; });
    const btn = w.document.getElementById('copilot-btn-history');
    btn.click();
    const first = w.__copilotTabRescanTimer;
    assert(first, 'window.__copilotTabRescanTimer is exposed while a tab rescan is pending');
    btn.click();
    const second = w.__copilotTabRescanTimer;
    assert(second && second !== first, 'A second scan replaces the pending timer handle');
    await waitFor(() => playersClicks >= 1, { message: 'rescan fired' });
    await new Promise((r) => setTimeout(r, 400));
    assert.strictEqual(playersClicks, 1, 'Only one rescan fires: the first timer was cleared before rescheduling');
    assert.strictEqual(w.__copilotTabRescanTimer, null, 'Handle is cleared once the rescan has run');
    w.close();
    console.log('✓ Extension: tab-switch rescan timer is exposed and never stacks');
  }

  // 6e. Deep Scan reconciles: compares room players against last INIT_STATE pickHistory and reports missing players in HUD status line
  {
    const html = `
      <div id="app">
        <div class="draft-results-table">
          <table>
            <tr><td class="name">Connor McDavid</td></tr>
            <tr><td class="name">Leon Draisaitl</td></tr>
          </table>
        </div>
      </div>
    `;
    const w = runExtension(html);
    await waitFor(() => w.__sockets.length >= 1 && w.document.getElementById('copilot-btn-history'));
    const sock = w.__sockets[0];
    sock.onopen();

    // Server state only has Connor McDavid; Leon Draisaitl is missing from server history
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Connor McDavid' }] }
    }) });

    const historyBtn = w.document.getElementById('copilot-btn-history');
    assert(historyBtn, 'Deep Scan button exists');
    historyBtn.click();

    const msgEl = w.document.getElementById('hud-status-msg');
    assert(msgEl, 'HUD status line element exists');
    await waitFor(() => msgEl.textContent.includes('Leon Draisaitl'));

    assert(msgEl.textContent.includes('Leon Draisaitl'), 'Missing draft-room player Leon Draisaitl is reported');
    assert(msgEl.textContent.toLowerCase().includes('missing from server history'), 'Reconciliation status line indicates missing from server history');
    w.close();
    console.log('✓ Extension: Deep Scan reports draft-room players that are missing from server history');
  }

  // 6f. Reconciliation snapshot stays fresh across a live session: a PICK_MADE broadcast (not
  // just INIT_STATE) must update what Deep Scan compares against, or every pick made after the
  // first one falsely reports as missing from server history for the rest of the draft.
  {
    const html = `
      <div id="app">
        <div class="draft-results-table">
          <table>
            <tr><td class="name">Connor McDavid</td></tr>
            <tr><td class="name">Leon Draisaitl</td></tr>
          </table>
        </div>
      </div>
    `;
    const w = runExtension(html);
    await waitFor(() => w.__sockets.length >= 1 && w.document.getElementById('copilot-btn-history'));
    const sock = w.__sockets[0];
    sock.onopen();

    // Connect-time INIT_STATE only has McDavid
    sock.onmessage({ data: JSON.stringify({
      type: 'INIT_STATE',
      state: { pickHistory: [{ name: 'Connor McDavid' }] }
    }) });

    // A later PICK_MADE (no new INIT_STATE) records Draisaitl, as happens in any ongoing draft
    sock.onmessage({ data: JSON.stringify({
      type: 'PICK_MADE',
      payload: { name: 'Leon Draisaitl' },
      state: { pickHistory: [{ name: 'Connor McDavid' }, { name: 'Leon Draisaitl' }] }
    }) });

    const historyBtn = w.document.getElementById('copilot-btn-history');
    historyBtn.click();

    const msgEl = w.document.getElementById('hud-status-msg');
    await waitFor(() => msgEl.textContent.toLowerCase().includes('all room players match server history'));

    assert(!msgEl.textContent.includes('Leon Draisaitl'), 'Draisaitl was recorded via PICK_MADE and must not be reported missing');
    assert(msgEl.textContent.toLowerCase().includes('all room players match server history'), 'Reconciliation should find no discrepancy');
    w.close();
    console.log('✓ Extension: Deep Scan reconciliation snapshot stays current after PICK_MADE broadcasts, not just INIT_STATE');
  }

  // 5d. A pending pick's own successful retry must not silently discard an unrelated, still-
  // unsynced pending pick when the pendingQueue array is reassigned mid-await (e.g. the same
  // pick that's mid-retry gets recorded separately, such as via the app's own "+Mine" button).
  {
    const html = `<div id="app"><div class="wrap">
      <div class="toastA"><div>Connor McDavid / EDM, C</div><div>R1, P1 - Team A</div></div>
      <div class="toastB"><div>Leon Draisaitl / EDM, F</div><div>R1, P2 - Team B</div></div>
    </div></div>`;
    const w = makeWindow(html);
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);

    // Both picks fail their initial POST and land in the pending retry queue
    await waitFor(() => {
      const hudCount = w.document.getElementById('hud-count');
      return hudCount && hudCount.textContent.includes('2 pending');
    });
    assert(w.document.getElementById('hud-count').textContent.includes('2 pending'), 'Both picks are pending after initial failures');

    // Switch to manual mode and kick off a flush: the retry for McDavid (queue head) starts
    // and its fetch is held open, simulating an in-flight request
    w.__fetchMode = 'manual';
    await waitFor(() => w.__sockets.length >= 1);
    const sock = w.__sockets[0];
    sock.onopen();
    await waitFor(() => w.__manualFetches.length >= 1);
    assert.strictEqual(w.__manualFetches.length, 1, 'Retry for the first pending pick (McDavid) is in flight');
    const mcDavidFetch = w.__manualFetches[0];
    assert.strictEqual(mcDavidFetch.body.name, 'Connor McDavid');

    // While that retry is still in flight, the server reports McDavid recorded through another
    // path (e.g. the app's own "+Mine" button), which reassigns pendingQueue to drop McDavid
    sock.onmessage({ data: JSON.stringify({
      type: 'PICK_MADE',
      payload: { name: 'Connor McDavid' },
      state: { pickHistory: [{ name: 'Connor McDavid' }] }
    }) });

    // Now McDavid's own in-flight retry resolves successfully too (a race, not an error)
    mcDavidFetch.resolve({ ok: true, json: () => Promise.resolve({}) });

    // Draisaitl must still be retried, not silently dropped along with McDavid
    await waitFor(() => w.__manualFetches.length >= 2);
    assert.strictEqual(w.__manualFetches.length, 2, 'Draisaitl (unrelated pending pick) is still retried, not discarded');
    assert.strictEqual(w.__manualFetches[1].body.name, 'Leon Draisaitl');

    w.__manualFetches[1].resolve({ ok: true, json: () => Promise.resolve({}) });

    await waitFor(() => w.document.getElementById('hud-count').textContent === '2 synced');
    assert.strictEqual(w.document.getElementById('hud-count').textContent, '2 synced', 'Both picks end up synced with none silently lost');
    w.close();
    console.log('✓ Extension: durable retry queue survives a mid-flight pendingQueue reassignment without dropping an unrelated pick');
  }

  // 7. Served bookmarklet: runs against the wrapper fixture and records only the toast pick
  {
    const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    assert(!/querySelectorAll\(\s*["']div,\s*li/i.test(appSource), 'app.js must not inline the draft-page scanner');

    const bookmarkletJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'bookmarklet.js'), 'utf8');
    const nonUrlLines = bookmarkletJs.split('\n').filter(l => !l.includes('http://') && !l.includes('https://'));
    assert(!nonUrlLines.some(l => /^\s*\/\//.test(l)), 'bookmarklet.js must not contain single-line // comments');

    const w = makeWindow(WRAPPER_WITH_LIST);
    w.eval(bookmarkletJs);
    await waitFor(() => w.__posts.length >= 1);
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'bookmarklet.js: only the toast pick is recorded');
    assert.strictEqual(w.__posts[0].round, 1);
    assert.strictEqual(w.__posts[0].pickInRound, 2);
    w.clearInterval(w.__copilotScanInterval);
    w.close();
    console.log('✓ bookmarklet.js: parses and records only the toast pick');
  }

  // 7b. Accented names (Stützle, Šimon) are captured whole, not truncated at the first non-ASCII letter
  for (const [label, run] of [
    ['bookmarklet.js', (w) => w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'bookmarklet.js'), 'utf8'))],
    ['content.js', (w) => { w.eval(playersData); w.eval(contentJs); }]
  ]) {
    const w = makeWindow('<div class="toast"><div>Tim Stützle / OTT, F</div><div>R2, P3 - Some Team</div></div>');
    run(w);
    await waitFor(() => w.__posts.length >= 1);
    assert.strictEqual(w.__posts[0].name, label === 'content.js' ? 'Tim Stutzle' : 'Tim Stützle', `${label}: accented surname must not be truncated`);
    w.clearInterval(w.__copilotScanInterval);
    w.close();
    console.log(`✓ ${label}: accented player names are captured whole`);
  }

  // 8. The extension manifest is valid and ships nothing dead
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(SYNC, 'manifest.json'), 'utf8'));
    const files = manifest.content_scripts.flatMap((c) => c.js.concat(c.css || []));
    files.concat([manifest.background.service_worker, manifest.action.default_popup]).forEach((f) => {
      assert(fs.existsSync(path.join(SYNC, f)), `manifest references missing file ${f}`);
    });
    console.log('✓ Manifest references only files that exist');
  }

  // 9. The manifest's permission surface is narrowed to the fantasy draft hosts: no bare
  // espn.com/yahoo.com wildcard that would run the scraper on ESPN news/video/account pages,
  // and no redundant entries beyond the exact pinned boundary.
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(SYNC, 'manifest.json'), 'utf8'));
    const isBareWildcard = (p) =>
      p === 'https://*.espn.com/*' ||
      p === 'https://espn.com/*' ||
      p === 'https://*.yahoo.com/*' ||
      p === 'https://yahoo.com/*';

    assert(!manifest.host_permissions.some(isBareWildcard), 'host_permissions must not grant a bare espn.com/yahoo.com wildcard');
    assert(!manifest.content_scripts.some((c) => c.matches.some(isBareWildcard)), 'content_scripts.matches must not grant a bare espn.com/yahoo.com wildcard');

    assert.deepStrictEqual(
      manifest.host_permissions,
      ['https://fantasy.espn.com/*', 'https://*.fantasysports.yahoo.com/*', 'http://localhost:3333/*'],
      'host_permissions must be exactly the pinned draft-host + localhost boundary'
    );
    assert.deepStrictEqual(
      manifest.permissions,
      ['storage'],
      'permissions must be exactly ["storage"]'
    );
    manifest.content_scripts.forEach((c) => {
      assert.deepStrictEqual(
        c.matches,
        ['https://fantasy.espn.com/*', 'https://*.fantasysports.yahoo.com/*'],
        'content_scripts.matches must be exactly the pinned draft-host boundary'
      );
    });
    console.log('✓ Manifest permission surface is pinned to the exact fantasy draft host boundary');
  }

  // 10. Scan interval seam: content.js and bookmarklet.js default to 1000ms when window.__COPILOT_SCAN_MS
  // is unset, zero, negative, or non-numeric, and adopt positive numeric values.
  {
    const bookmarkletJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'bookmarklet.js'), 'utf8');

    function checkIntervalChoice(script, scanMsVal) {
      const virtualConsole = new VirtualConsole();
      const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://fantasy.espn.com/hockey/draft', runScripts: 'outside-only', virtualConsole });
      const w = dom.window;
      if (scanMsVal !== undefined) {
        w.__COPILOT_SCAN_MS = scanMsVal;
      }
      let capturedDelay = null;
      const origSetInterval = w.setInterval;
      w.setInterval = (fn, delay, ...args) => {
        if (capturedDelay === null) capturedDelay = delay;
        return origSetInterval.call(w, fn, delay, ...args);
      };
      w.alert = () => {};
      w.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      w.WebSocket = class { constructor() { this.readyState = 0; } close() {} };
      w.chrome = {
        storage: { local: { get: (k, cb) => cb({}), set() {} }, onChanged: { addListener() {} } },
        runtime: { onMessage: { addListener() {} }, sendMessage() {} }
      };
      w.eval(playersData);
      w.eval(script);
      if (w.__copilotScanInterval) w.clearInterval(w.__copilotScanInterval);
      if (w.__copilotWsReconnectTimer) w.clearTimeout(w.__copilotWsReconnectTimer);
      if (w.__copilotScanTimer) w.clearTimeout(w.__copilotScanTimer);
      if (w.__copilotObserver) w.__copilotObserver.disconnect();
      w.close();
      return capturedDelay;
    }

    const testValues = [
      { val: undefined, expected: 1000, label: 'unset' },
      { val: 0, expected: 1000, label: 'zero' },
      { val: -1, expected: 1000, label: 'negative' },
      { val: 'abc', expected: 1000, label: 'string "abc"' },
      { val: NaN, expected: 1000, label: 'NaN' },
      { val: Infinity, expected: 1000, label: 'Infinity' },
      { val: 25, expected: 25, label: 'valid 25ms' },
    ];

    for (const { val, expected, label } of testValues) {
      assert.strictEqual(
        checkIntervalChoice(contentJs, val),
        expected,
        `content.js scan interval with ${label} should be ${expected}`
      );
      assert.strictEqual(
        checkIntervalChoice(bookmarkletJs, val),
        expected,
        `bookmarklet.js scan interval with ${label} should be ${expected}`
      );
    }
    console.log('✓ content.js and bookmarklet.js scan interval seam defaults to 1000ms unless a positive finite number is given');
  }

  // 11. Coalesced scan: A burst of draft-room DOM mutations inside one 300ms window triggers
  // exactly one scanAndSyncAllPicks sweep (not N and not N+interval ticks).
  {
    const w = makeWindow('<div class="wrap"></div>');
    w.__COPILOT_SCAN_MS = 25;
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.document.getElementById('copilot-yahoo-badge'));

    // Wait until the initial heartbeat scan has executed and settled
    await waitFor(() => (w.__copilotScanCount || 0) >= 1);
    const initialScans = w.__copilotScanCount || 0;
    const initialPosts = w.__posts.length;

    // Fire a burst of 10 DOM mutations inside the wrap element within a few ms
    const wrap = w.document.querySelector('.wrap');
    for (let i = 0; i < 10; i++) {
      const el = w.document.createElement('div');
      el.className = 'timer-clock';
      el.textContent = `00:${String(i).padStart(2, '0')}`;
      wrap.appendChild(el);
    }
    // Also add one toast element representing a pick
    const toast = w.document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = '<div>Cale Makar / COL, D</div><div>R1, P3 - Team Denver</div>';
    wrap.appendChild(toast);

    // Wait for the debounced scan to trigger after 300ms, and take the sweep count the moment it
    // is first observed: per-mutation scanning (no debounce) would already show ~10+ sweeps here.
    await waitFor(() => (w.__copilotScanCount || 0) > initialScans, 'debounced scan sweep must run after the burst');
    const burstSweeps = (w.__copilotScanCount || 0) - initialScans;
    // Then wait for further heartbeat sweeps to actually run (counter-driven, not a wall-clock
    // sleep) so the no-duplicate-POST assertion below is tested against real later scans.
    await settleScans(w, 3);

    assert.strictEqual(
      burstSweeps,
      1,
      'A burst of 10+ DOM mutations inside the 300ms window triggers exactly one scan sweep'
    );
    assert.strictEqual(
      w.__posts.length - initialPosts,
      1,
      'Exactly one pick POST is recorded from the burst (later heartbeat sweeps do not repost)'
    );
    assert.strictEqual(w.__posts[w.__posts.length - 1].name, 'Cale Makar');
    w.close();
    console.log('✓ Extension: burst of DOM mutations coalesces into exactly one scan sweep');
  }

  // 12. No-mutation heartbeat: a draft page with no DOM mutations is still scanned at the
  // heartbeat cadence so that picks appearing without MutationObserver-visible changes are caught.
  {
    const w = makeWindow('<div class="wrap"></div>');
    w.__COPILOT_SCAN_MS = 30;
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => (w.__copilotScanCount || 0) >= 1);

    // Disconnect the mutation observer to simulate an unobserved DOM change
    assert(w.__copilotObserver, 'Observer exists');
    w.__copilotObserver.disconnect();

    // Directly insert a pick toast into the DOM; since observer is disconnected,
    // only the heartbeat interval can detect it.
    const toast = w.document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = '<div>Auston Matthews / TOR, C</div><div>R1, P4 - Leaf Nation</div>';
    w.document.body.appendChild(toast);

    const start = Date.now();
    await waitFor(() => w.__posts.some((p) => p.name === 'Auston Matthews'), { timeout: 500 });
    const elapsed = Date.now() - start;

    assert(
      elapsed <= 150,
      `Heartbeat scan caught the unobserved pick within ~2-3x scan interval (took ${elapsed}ms)`
    );
    assert(
      w.__posts.some((p) => p.name === 'Auston Matthews'),
      'Pick was synced via heartbeat floor without any DOM mutations'
    );
    w.close();
    console.log('✓ Extension: draft page with no DOM mutations is scanned at heartbeat cadence');
  }

  // 13. Background health check: gates network calls on draft tab presence, omits currentPick from
  // tab messages, and refreshes server status when popup requests it with no draft tab.
  {
    const vm = require('vm');
    const bgJs = fs.readFileSync(path.join(SYNC, 'background.js'), 'utf8');

    function createBackgroundHarness({ queryTabs = [], storedStatus = null, fetchResponse = null, timers = null } = {}) {
      let fetchCalls = [];
      let tabMessages = [];
      let runtimeMessages = [];
      let storage = { syncUrl: 'http://localhost:3333' };
      if (storedStatus) storage.status = storedStatus;
      let messageListeners = [];

      const fakeFetch = async (url, options) => {
        fetchCalls.push({ url, options });
        if (fetchResponse) return fetchResponse(url, options);
        return {
          ok: true,
          status: 200,
          json: async () => ({ currentPick: 7 })
        };
      };

      const fakeChrome = {
        storage: {
          local: {
            get: async (keys) => {
              if (typeof keys === 'string') return { [keys]: storage[keys] };
              if (Array.isArray(keys)) {
                const res = {};
                keys.forEach((k) => { if (k in storage) res[k] = storage[k]; });
                return res;
              }
              return { ...storage };
            },
            set: async (items) => {
              Object.assign(storage, items);
            }
          }
        },
        runtime: {
          onInstalled: { addListener() {} },
          onStartup: { addListener() {} },
          onMessage: {
            addListener(fn) {
              messageListeners.push(fn);
            }
          },
          sendMessage: async (msg) => {
            runtimeMessages.push(msg);
          }
        },
        tabs: {
          query: async (queryInfo) => {
            return typeof queryTabs === 'function' ? queryTabs(queryInfo) : queryTabs;
          },
          sendMessage: async (tabId, msg) => {
            tabMessages.push({ tabId, msg });
          }
        }
      };

      const sandbox = {
        chrome: fakeChrome,
        fetch: fakeFetch,
        setInterval: () => 12345,
        clearInterval: () => {},
        setTimeout: timers ? timers.setTimeout : setTimeout,
        clearTimeout: timers ? timers.clearTimeout : clearTimeout,
        AbortController,
        URL,
        Date,
        console: { log() {}, warn() {}, error() {} }
      };

      vm.createContext(sandbox);
      vm.runInContext(bgJs, sandbox);

      return {
        sandbox,
        fakeChrome,
        getFetchCalls: () => fetchCalls,
        clearFetchCalls: () => { fetchCalls = []; },
        getTabMessages: () => tabMessages,
        clearTabMessages: () => { tabMessages = []; },
        getRuntimeMessages: () => runtimeMessages,
        getStorage: () => storage,
        setQueryTabs: (tabs) => { queryTabs = tabs; },
        sendMessage: async (msg) => {
          let response = null;
          for (const fn of messageListeners) {
            const res = fn(msg, {}, (r) => { response = r; });
            if (res === true) {
              await waitFor(() => response !== null);
            }
          }
          return response;
        }
      };
    }

    // 13a: tabs.query -> [] produces 0 fetch calls and 0 tabs.sendMessage calls
    let activeTabs = [];
    const harness = createBackgroundHarness({ queryTabs: () => activeTabs });
    // Background health check runs in a vm sandbox with its own timers/fetch; it is not driven
    // by __copilotScanCount, so a short wall-clock sleep (not settleScans) is appropriate here.
    await settle(1, 20);

    const noTabStatus = await harness.sandbox.checkHealth();
    assert.strictEqual(harness.getFetchCalls().length, 0, 'No fetch calls when no draft tab open');
    assert.strictEqual(harness.getTabMessages().length, 0, 'No tab messages when no draft tab open');
    assert.strictEqual(noTabStatus.connected, false);
    assert.strictEqual(noTabStatus.error, 'No draft tab open');
    assert.strictEqual(harness.getStorage().status.error, 'No draft tab open');

    // 13b: tabs.query -> 1 tab produces exactly 1 fetch to /api/state and tab message omits currentPick
    activeTabs = [{ id: 101, url: 'https://fantasy.espn.com/hockey/draft' }];
    harness.clearFetchCalls();
    harness.clearTabMessages();

    const oneTabStatus = await harness.sandbox.checkHealth();
    assert.strictEqual(harness.getFetchCalls().length, 1, 'Exactly one fetch to /api/state when 1 draft tab open');
    assert(harness.getFetchCalls()[0].url.endsWith('/api/state'));
    assert.strictEqual(harness.getTabMessages().length, 1, 'Exactly one message to open draft tab');
    assert.strictEqual(harness.getTabMessages()[0].tabId, 101);

    const sentTabStatus = harness.getTabMessages()[0].msg.status;
    assert.strictEqual(sentTabStatus.connected, true);
    assert.strictEqual('currentPick' in sentTabStatus, false, 'currentPick omitted from draft-tab message');
    assert.strictEqual(oneTabStatus.currentPick, 7, 'currentPick present in returned status');
    assert.strictEqual(harness.getStorage().status.currentPick, 7, 'currentPick stored in chrome.storage.local');

    // 13c: popup getStatus stale-status refresh path retrieves accurate server status even with no draft tabs
    activeTabs = [];
    harness.clearFetchCalls();
    harness.getStorage().status = { connected: false, error: 'No draft tab open', lastChecked: Date.now() - 15000 };

    const popupStatus = await harness.sendMessage({ type: 'getStatus' });
    assert.strictEqual(harness.getFetchCalls().length, 1, 'Stale refresh path issues fetch for popup');
    assert.strictEqual(popupStatus.connected, true, 'Popup receives connected status');
    assert.strictEqual(popupStatus.currentPick, 7, 'Popup receives currentPick');
    assert(typeof popupStatus.latency === 'number', 'Popup receives latency number');

    // 13d: popup getStatus with fresh "No draft tab open" stored status still forces fresh checkHealth
    harness.clearFetchCalls();
    harness.getStorage().status = { connected: false, error: 'No draft tab open', lastChecked: Date.now() };

    const popupRecentStatus = await harness.sendMessage({ type: 'getStatus' });
    assert.strictEqual(harness.getFetchCalls().length, 1, 'Fresh "No draft tab open" triggers server fetch for popup');
    assert.strictEqual(popupRecentStatus.connected, true);
    assert.strictEqual(popupRecentStatus.currentPick, 7);

    console.log('✓ Background: health check gates on draft tabs, omits currentPick from tab fan-out, and refreshes for popup');

  // 14. Background health check clears its 3s abort timer even when fetch rejects (server down).
  {
    const live = new Set();
    let created = 0;
    const timers = {
      setTimeout: (fn, ms) => {
        const id = setTimeout(() => { live.delete(id); fn(); }, ms);
        live.add(id);
        created++;
        return id;
      },
      clearTimeout: (id) => { live.delete(id); clearTimeout(id); }
    };
    const harness = createBackgroundHarness({
      queryTabs: [{ id: 7, url: 'https://fantasy.espn.com/hockey/draft' }],
      fetchResponse: async () => { throw new TypeError('Failed to fetch'); },
      timers
    });
    // Background health check runs in a vm sandbox with its own timers/fetch; it is not driven
    // by __copilotScanCount, so a short wall-clock sleep (not settleScans) is appropriate here.
    await settle(1, 20);
    const status = await harness.sandbox.checkHealth();
    assert.strictEqual(status.connected, false);
    assert.strictEqual(status.error, 'Failed to fetch');
    assert(created >= 1, 'checkHealth created an abort timer');
    const leaked = live.size;
    live.forEach((id) => clearTimeout(id));
    assert.strictEqual(leaked, 0, 'No abort timer left pending after a rejected fetch');
    console.log('✓ Background: health check clears its abort timer when fetch rejects');
  }

  // 15. PICK_REPAIRED WS message syncs repaired player so scanner/retry does not re-POST or double-count
  {
    const w = makeWindow('<div class="wrap"><div class="toast"><div>Cale Makar / COL, D</div><div>R1, P4 - Team D</div></div></div>');
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 1);
    const countBefore = w.__posts.length;

    const hudCount = w.document.getElementById('hud-count');
    await waitFor(() => hudCount.textContent.includes('pending'));

    await waitFor(() => w.__sockets.length >= 1);
    const sock = w.__sockets[0];
    sock.onopen();
    sock.onmessage({ data: JSON.stringify({
      type: 'PICK_REPAIRED',
      payload: { pickNumber: 4, name: 'Cale Makar' },
      state: { pickHistory: [{ pickNumber: 4, name: 'Cale Makar' }] }
    }) });

    assert.strictEqual(hudCount.textContent, '1 synced', 'PICK_REPAIRED updates synced count and clears pending');
    w.__fetchMode = 'ok';
    await settleScans(w, 4);
    assert.strictEqual(w.__posts.length, countBefore, 'No duplicate POST after PICK_REPAIRED');
    w.close();
    console.log('✓ Extension: PICK_REPAIRED updates local sync state and prevents duplicate POST');
  }

  // 16. RESET during an in-flight retry fetch prevents stale fetch resolution from incrementing pickCount
  {
    const w = makeWindow('<div class="wrap"><div class="toast"><div>Leon Draisaitl / EDM, F</div><div>R1, P3 - Team C</div></div></div>');
    w.__fetchMode = 'fail';
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__posts.length >= 1);

    const hudCount = w.document.getElementById('hud-count');
    await waitFor(() => hudCount.textContent.includes('pending'));
    w.document.querySelector('.toast').remove();

    // Hold the retry fetch in-flight
    w.__fetchMode = 'manual';
    await waitFor(() => w.__manualFetches.length >= 1);
    const inFlight = w.__manualFetches[0];

    // Server broadcasts RESET while retry fetch is in-flight
    await waitFor(() => w.__sockets.length >= 1);
    const sock = w.__sockets[0];
    sock.onopen();
    sock.onmessage({ data: JSON.stringify({ type: 'RESET', payload: { resetId: 999 } }) });
    assert.strictEqual(hudCount.textContent, '0 synced');

    // Now the stale retry fetch resolves ok
    inFlight.resolve({ ok: true, json: () => Promise.resolve({}) });
    await settle(2, 20);
    assert.strictEqual(hudCount.textContent, '0 synced', 'Stale in-flight retry must not increment pickCount after RESET');
    w.close();
    console.log('✓ Extension: in-flight retry fetch after RESET does not resurrect stale pick count');
  }

  // 17. Changing syncUrl in chrome.storage.onChanged reconnects WebSocket to the new URL
  {
    const w = makeWindow('<div></div>');
    let storageChangedCallback = null;
    w.chrome.storage.onChanged.addListener = (fn) => { storageChangedCallback = fn; };
    w.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 1; this.closed = false; w.__sockets.push(this); }
      close() { this.closed = true; this.readyState = 3; }
    };
    w.WebSocket.OPEN = 1; w.WebSocket.CONNECTING = 0;
    w.eval(playersData);
    w.eval(contentJs);
    await waitFor(() => w.__sockets.length >= 1);
    assert.strictEqual(w.__sockets[0].url, 'ws://localhost:3333');

    storageChangedCallback({ syncUrl: { newValue: 'http://127.0.0.1:4444' } }, 'local');
    assert.strictEqual(w.__sockets[0].closed, true, 'Old WebSocket is closed when syncUrl changes');
    assert.strictEqual(w.__sockets.length, 2, 'New WebSocket is opened for the updated syncUrl');
    assert.strictEqual(w.__sockets[1].url, 'ws://127.0.0.1:4444');
    w.close();
    console.log('✓ Extension: changing syncUrl reconnects WebSocket to the new URL');
  }

  // 18. popup.js btnPing handles undefined status without throwing TypeError
  {
    const popupHtml = fs.readFileSync(path.join(SYNC, 'popup.html'), 'utf8');
    const popupJs = fs.readFileSync(path.join(SYNC, 'popup.js'), 'utf8');
    const dom = new JSDOM(popupHtml, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only' });
    const pw = dom.window;
    let uncaught = null;
    pw.addEventListener('error', (e) => { uncaught = e.error || e; });
    pw.chrome = {
      storage: { local: { get: async () => ({}) } },
      runtime: {
        lastError: null,
        onMessage: { addListener() {} },
        sendMessage: (msg, cb) => {
          if (msg.type === 'checkNow' && cb) cb(undefined);
        }
      }
    };
    pw.eval(popupJs);
    pw.document.dispatchEvent(new pw.Event('DOMContentLoaded'));
    await settle(1, 20);
    pw.document.getElementById('btn-ping').click();
    await settle(1, 20);
    assert.strictEqual(uncaught, null, 'btnPing must not throw when status is undefined');
    assert.strictEqual(pw.document.getElementById('feedback-msg').textContent, 'Ping failed: offline');
    pw.close();
    console.log('✓ Popup: btnPing handles undefined status gracefully');
  }

  // 19. bookmarklet.js retries a pick on the next scan if the initial POST failed
  {
    const bmJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'bookmarklet.js'), 'utf8');
    const w = makeWindow(WRAPPER_WITH_LIST);
    let calls = 0;
    w.__fetchMode = () => (++calls === 1 ? 'fail' : 'ok');
    w.eval(bmJs);
    await waitFor(() => w.__posts.length >= 2);
    assert(w.__posts.every((p) => p.name === 'Nathan MacKinnon'), 'Bookmarklet retries failed pick on next scan');
    w.close();
    console.log('✓ Bookmarklet: failed POST is retried on the next scan');
  }

  // 20. Opt-in auto-draft (ESPN): off by default, persisted in storage, clicks DRAFT once per pick
  // only when BOTH the server AND ESPN's banner say it is your pick
  {
    const ROOM = (banner) => `
      <div class="banner">${banner}</div>
      <table class="players-table">
        <tr id="r1"><td><a>Jason Robertson</a></td><td><button class="Button Button--sm Button--alt ttu Button--draft action-btn">DRAFT</button></td></tr>
        <tr id="r2"><td><a>Nathan MacKinnon</a></td><td><button class="Button Button--sm Button--alt ttu Button--draft action-btn">DRAFT</button></td></tr>
      </table>`;
    const evalMsg = (over) => ({ data: JSON.stringify({ type: 'PICK_MADE', payload: { name: 'X' }, state: { pickHistory: [] },
      evaluation: Object.assign({ onTheClock: true, draftComplete: false, currentPick: 12, shortlist: [
        { name: 'Zach Werenski', pos: 'D', survivalProb: 0.4, adjVorp: 170 }, { name: 'Jason Robertson', pos: 'F', survivalProb: 0.9, adjVorp: 140 }, { name: 'Nathan MacKinnon', pos: 'C', survivalProb: 0.5, adjVorp: 130 }] }, over) }) });
    const run = async (banner, stored, over) => {
      const w = runExtension(ROOM(banner), stored);
      w.__clicks = [];
      w.document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => w.__clicks.push(b.closest('tr').id)));
      await waitFor(() => w.__sockets.length >= 1);
      w.__sockets[0].onmessage(evalMsg(over));
      await settleScans(w, 4);
      return w;
    };

    let w = await run('You are on the clock!', { autoDraft: true });
    assert.deepStrictEqual(w.__clicks, ['r1'], 'Drafts the top short-list player that is on screen (Werenski is not), once');
    assert(w.__copilotAutoDraftClearTimer, 'Auto-draft search-clear timer is exposed on window');
    w.close();
    assert.strictEqual(w.__copilotAutoDraftClearTimer, null, 'Closing window clears auto-draft timer');

    w = await run('You are on the clock!', {});
    assert.deepStrictEqual(w.__clicks, [], 'Off by default');
    const autoBox = w.document.getElementById('copilot-autodraft');
    assert(autoBox, 'HUD has auto-draft checkbox');
    assert.strictEqual(autoBox.checked, false, 'Auto-draft checkbox is unchecked by default');
    let saved = null;
    w.chrome.storage.local.set = (obj) => { saved = obj; };
    autoBox.checked = true;
    autoBox.dispatchEvent(new w.Event('change'));
    assert.strictEqual(saved && saved.autoDraft, true, 'Toggling auto-draft persists to chrome.storage.local');
    assert.deepStrictEqual(w.__clicks, ['r1'], 'Enabling auto-draft while on the clock drafts immediately');
    w.close();

    w = await run("You're on Autopick", { autoDraft: true });
    assert.deepStrictEqual(w.__clicks, [], 'No click without ESPN\'s own on-the-clock banner');
    w.close();

    w = await run('You are on the clock!', { autoDraft: true }, { onTheClock: false });
    assert.deepStrictEqual(w.__clicks, [], 'No click when the server says it is not your pick');
    w.close();
    console.log('✓ Extension: auto-draft clicks once, only when enabled and on the clock');
  }

  // 21. ESPN clock-header pick sync and autopick-off guard
  {
    const room = `<div class="on-the-clock">On the Clock: Pick 87</div><button class="Button autopick-btn">DISABLE AUTOPICK</button>`;
    const send = (w, cur) => w.__sockets[0].onmessage({ data: JSON.stringify({ type: 'SETTINGS_UPDATED', state: { pickHistory: [] },
      evaluation: { onTheClock: false, draftComplete: false, currentPick: cur, shortlist: [] } }) });

    let w = runExtension(room, { autoDraft: true }, { clockHoldMs: 250 });
    let clicks = 0;
    w.document.querySelector('.autopick-btn').addEventListener('click', () => clicks++);
    await waitFor(() => w.__sockets.length >= 1);
    send(w, 90);
    await waitFor(() => w.__posts.some((p) => p.currentPick !== undefined));
    await settleScans(w, 3);
    assert.strictEqual(clicks, 1, 'Autopick is switched off once (rate limited)');
    const fix = w.__posts.filter((p) => p.currentPick !== undefined);
    assert.deepStrictEqual(fix.map((p) => p.currentPick), [87], 'Drifted server pick (90) is corrected to ESPN\'s pick (87), once');
    w.close();

    w = runExtension(room, { autoDraft: true }, { clockHoldMs: 250 });
    await waitFor(() => w.__sockets.length >= 1);
    send(w, 87);
    await settle(12, 25);
    assert.strictEqual(w.__posts.filter((p) => p.currentPick !== undefined).length, 0, 'No correction when the counts agree');
    w.close();

    w = runExtension(room, {}, { clockHoldMs: 60 });
    let off = 0;
    w.document.querySelector('.autopick-btn').addEventListener('click', () => off++);
    await settleScans(w, 4);
    assert.strictEqual(off, 0, 'ESPN autopick is left alone when auto-draft is off');
    w.close();
    console.log('✓ Extension: pick header corrects the server counter; autopick switched off only when auto-draft is on');
  }

  // 22. Finished ESPN draft does not re-upload picks after a server reset; manual scan still works
  {
    const w = runExtension(`<div class="modal">Your draft is complete!</div><div class="toast"><div>Nathan MacKinnon / COL, F</div><div>R1, P2 - Some Team</div></div>`);
    await waitFor(() => w.__sockets.length >= 1);
    await settleScans(w, 4);
    assert.deepStrictEqual(names(w), [], 'Completed draft page pushes nothing automatically');
    w.__sockets[0].onmessage({ data: JSON.stringify({ type: 'RESET', payload: { resetId: 42 } }) });
    await settleScans(w, 4);
    assert.deepStrictEqual(names(w), [], 'Completed draft page does not re-upload picks after a server reset');
    w.document.getElementById('copilot-btn-scan').click();
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'Manual scan still works');
    w.close();
    console.log('✓ Extension: finished draft page does not re-upload picks');
  }
  }

  console.log('ALL SYNC TESTS PASSED!');
  process.exitCode = 0;
})().catch((err) => { console.error(err); process.exit(1); });
