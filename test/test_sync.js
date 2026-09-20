// Draft-room sync tests: runs the real extension content script and both bookmarklets in jsdom
// against ESPN-like DOM fixtures.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const SYNC = path.join(__dirname, '..', 'yahoo-sync');
const playersData = fs.readFileSync(path.join(SYNC, 'players_data.js'), 'utf8');
const contentJs = fs.readFileSync(path.join(SYNC, 'content.js'), 'utf8');
const bookmarkletFile = fs.readFileSync(path.join(SYNC, 'bookmarklet.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  w.__posts = [];
  w.__sockets = [];
  w.__fetchMode = 'ok';
  w.alert = () => {};
  w.confirm = () => true;
  w.fetch = (u, o) => {
    if (o && o.body) w.__posts.push(JSON.parse(o.body));
    if (typeof w.__fetchMode === 'function' ? w.__fetchMode() === 'fail' : w.__fetchMode === 'fail') return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  };
  w.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; w.__sockets.push(this); } close() {} };
  w.WebSocket.OPEN = 1; w.WebSocket.CONNECTING = 0;
  w.chrome = {
    storage: { local: { get: (k, cb) => cb({}), set() {} }, onChanged: { addListener() {} } },
    runtime: { onMessage: { addListener() {} }, sendMessage() {} }
  };
  return w;
}

function runExtension(html, stored) {
  const w = makeWindow(html);
  if (stored) w.chrome.storage.local.get = (k, cb) => cb(stored);
  w.eval(playersData);
  w.eval(contentJs);
  return w;
}

const names = (w) => w.__posts.map((p) => p.name);

(async () => {
  // 1. Wrapper + available list + toast: only the toast's player, with round/pick, and no ownership guess
  {
    const w = runExtension(WRAPPER_WITH_LIST);
    await sleep(1400);
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'Only the toast player is recorded, never the Available Players list');
    assert.strictEqual(w.__posts[0].round, 1);
    assert.strictEqual(w.__posts[0].pickInRound, 2);
    assert.strictEqual('isMine' in w.__posts[0], false, 'The extension no longer guesses ownership');
    w.close();
    console.log('✓ Extension: wrapper containing the available list records only the toast pick');
  }

  // 2. A toast-shaped element inside the player pool is ignored
  {
    const w = runExtension(`<div class="playerPool"><div>Juraj Slafkovsky / MTL, F</div><div>R1, P9</div></div>`);
    await sleep(1400);
    assert.deepStrictEqual(names(w), [], 'Anything inside the Available Players table is ignored');
    w.close();
    console.log('✓ Extension: player-pool elements ignored');
  }

  // 3. Marker before the name is not a pick
  {
    const w = runExtension(`<div class="toast"><div>R1, P4 - Team X</div><div>Nikita Kucherov / TBL, F</div></div>`);
    await sleep(1400);
    assert.deepStrictEqual(names(w), [], 'The picked player must precede the round/pick marker');
    w.close();
    console.log('✓ Extension: name-after-marker layout ignored');
  }

  // 4. A toast added later is picked up by the observer/poll
  {
    const w = runExtension('<div class="wrap"></div>');
    await sleep(400);
    const t = w.document.createElement('div');
    t.innerHTML = '<div>Connor McDavid / EDM, C</div><div>R1, P1 - Other Team</div>';
    w.document.querySelector('.wrap').appendChild(t);
    await sleep(1400);
    assert.deepStrictEqual(names(w), ['Connor McDavid']);
    w.close();
    console.log('✓ Extension: dynamically added toast is recorded');
  }

  // 5. A failed post is retried on the next scan
  {
    const w = makeWindow(WRAPPER_WITH_LIST);
    let calls = 0;
    w.__fetchMode = () => (++calls === 1 ? 'fail' : 'ok');
    w.eval(playersData);
    w.eval(contentJs);
    await sleep(2600);
    assert(w.__posts.length >= 2, 'The pick is re-sent after a network failure');
    assert(w.__posts.every((p) => p.name === 'Nathan MacKinnon'));
    w.close();
    console.log('✓ Extension: failed post is retried');
  }

  // 6. HUD renders the server evaluation; badge follows the socket state
  {
    const w = runExtension('<div></div>');
    await sleep(300);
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
    w.close();
    console.log('✓ Extension: HUD renders headline, short list and trade-off; badge follows the socket');
  }


  // 6b. Opt-in auto-draft: clicks the top available short-list player's own DRAFT button, once,
  // and only when the server AND ESPN's banner both say it is your pick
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
      await sleep(200);
      w.__sockets[0].onmessage(evalMsg(over));
      await sleep(1300);
      return w;
    };

    let w = await run('You are on the clock!', { autoDraft: true });
    assert.deepStrictEqual(w.__clicks, ['r1'], 'Drafts the top short-list player that is on screen (Werenski is not), once');
    w.close();

    w = await run('You are on the clock!', {});
    assert.deepStrictEqual(w.__clicks, [], 'Off by default');
    w.close();

    w = await run("You're on Autopick", { autoDraft: true });
    assert.deepStrictEqual(w.__clicks, [], 'No click without ESPN\'s own on-the-clock banner');
    w.close();

    w = await run('You are on the clock!', { autoDraft: true }, { onTheClock: false });
    assert.deepStrictEqual(w.__clicks, [], 'No click when the server says it is not your pick');
    w.close();
    console.log('✓ Extension: auto-draft clicks once, only when enabled and on the clock');
  }


  // 6c. ESPN's pick header corrects a drifted server counter; ESPN autopick is switched off while auto-draft is on
  {
    const room = `<div class="on-the-clock">On the Clock: Pick 87</div><button class="Button autopick-btn">DISABLE AUTOPICK</button>`;
    const send = (w, cur) => w.__sockets[0].onmessage({ data: JSON.stringify({ type: 'SETTINGS_UPDATED', state: { pickHistory: [] },
      evaluation: { onTheClock: false, draftComplete: false, currentPick: cur, shortlist: [] } }) });

    let w = runExtension(room, { autoDraft: true });
    let clicks = 0;
    w.document.querySelector('.autopick-btn').addEventListener('click', () => clicks++);
    await sleep(200);
    send(w, 90);
    await sleep(5800);
    assert.strictEqual(clicks, 1, 'Autopick is switched off once (rate limited)');
    const fix = w.__posts.filter((p) => p.currentPick !== undefined);
    assert.deepStrictEqual(fix.map((p) => p.currentPick), [87], 'Drifted server pick (90) is corrected to ESPN\'s pick (87), once');
    w.close();

    w = runExtension(room, { autoDraft: true });
    await sleep(200);
    send(w, 87);
    await sleep(5800);
    assert.strictEqual(w.__posts.filter((p) => p.currentPick !== undefined).length, 0, 'No correction when the counts agree');
    w.close();

    w = runExtension(room, {});
    let off = 0;
    w.document.querySelector('.autopick-btn').addEventListener('click', () => off++);
    await sleep(1500);
    assert.strictEqual(off, 0, 'ESPN autopick is left alone when auto-draft is off');
    w.close();
    console.log('✓ Extension: pick header corrects the server counter; autopick switched off only when auto-draft is on');
  }


  // 6d. A finished ESPN draft left open does not push its picks; a manual scan still can
  {
    const w = runExtension(`<div class="modal">Your draft is complete!</div><div class="toast"><div>Nathan MacKinnon / COL, F</div><div>R1, P2 - Some Team</div></div>`);
    await sleep(1400);
    assert.deepStrictEqual(names(w), [], 'Completed draft page pushes nothing automatically');
    w.document.getElementById('copilot-btn-scan').click();
    assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], 'Manual scan still works');
    w.close();
    console.log('✓ Extension: finished draft page does not re-upload picks');
  }

  // 7. Bookmarklet file and the bookmarklet generated by the app: same wrapper fixture
  {
    const generated = (() => {
      const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
      const tpl = app.match(/var bmCode = `([\s\S]*?)`;\n/)[1];
      return eval('`' + tpl + '`').replace(/^javascript:/, '');
    })();
    for (const [label, code] of [['bookmarklet.js', bookmarkletFile], ['generated bookmarklet', generated]]) {
      const w = makeWindow(WRAPPER_WITH_LIST);
      w.eval(code);
      await sleep(300);
      assert.deepStrictEqual(names(w), ['Nathan MacKinnon'], `${label}: only the toast pick is recorded`);
      assert.strictEqual(w.__posts[0].round, 1);
      assert.strictEqual(w.__posts[0].pickInRound, 2);
      // (window left open: its observer would otherwise fire after teardown; the run exits below)
      console.log(`✓ ${label}: parses and records only the toast pick`);
    }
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

  console.log('ALL SYNC TESTS PASSED!');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
