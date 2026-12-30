const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3333;
const HOST = process.env.HOST || '127.0.0.1';
const STATE_FILE = process.env.DRAFT_STATE_FILE || path.join(__dirname, 'draft_state.json');
const WS_PING_MS = parseInt(process.env.WS_PING_MS, 10) || 30000;
// A gitignored draft_data.local.json (your own board) takes precedence over the committed sample board unless DRAFT_DATA_FILE is set
const LOCAL_DATA_FILE = path.join(__dirname, 'draft_data.local.json');
const DATA_FILE = process.env.DRAFT_DATA_FILE || (fs.existsSync(LOCAL_DATA_FILE) ? LOCAL_DATA_FILE : path.join(__dirname, 'draft_data.json'));

// Post-draft report grader (shared engine with the browser)
const GameTheory = require('./public/js/gametheory.js');

// Lazily cached master player board for report grading
let dataCache = null;
let playerIndex = null; // normName -> player
function loadData() {
  if (!dataCache) {
    dataCache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    playerIndex = new Map();
    const players = dataCache.players || [];
    for (const player of players) {
      const key = normName(player.n || player.name);
      // Collision behavior matches .find(): first row wins
      if (key && !playerIndex.has(key)) {
        playerIndex.set(key, player);
      }
    }
  }
  return dataCache;
}
function loadPlayers() {
  return loadData().players || [];
}

// Starting-slot limits (C/F/D/G) from the league config baked into the board data
function leagueRosterLimits() {
  const slots = (loadData().config && loadData().config.league && loadData().config.league.slots) || {};
  return {
    C: slots.C || 3, F: slots.F || 5, D: slots.D || 4, G: slots.G || 2,
    UTIL: slots.UTIL || 0,
    FLEX: (slots.UTIL || 0) + (slots.BN || 0) // UTIL (skater) then bench
  };
}

// Team count from the league config baked into the board data (integer in 2..32, else 8)
function leagueTeams() {
  const raw = loadData().config && loadData().config.league && loadData().config.league.teams;
  return parseBoundedInt(raw, 2, 32) ?? 8;
}

function normName(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Master board row for a synced pick name (accent/punctuation-insensitive)
function findPlayer(name) {
  loadData();
  const key = normName(name);
  return playerIndex.get(key) || null;
}

// --- Request Validation Helpers ---
const ALLOWED_POS = new Set(['C', 'LW', 'RW', 'W', 'F', 'D', 'G']);
const KNOWN_ROSTER_KEYS = new Set(['C', 'F', 'D', 'G', 'UTIL', 'FLEX']);

function validatePickName(name) {
  if (typeof name !== 'string') return null;
  // Reject control characters (0x00-0x1F, 0x7F-0x9F) and newlines
  if (/[\x00-\x1f\x7f-\x9f]/.test(name)) return null;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80) return null;
  return trimmed;
}

function sanitizeTeam(team, fallback = '') {
  if (typeof team === 'string') {
    const trimmed = team.trim();
    if (trimmed.length >= 1 && trimmed.length <= 8) {
      return trimmed;
    }
  }
  return fallback || '';
}

function sanitizePos(pos, fallback = []) {
  const fb = Array.isArray(fallback) ? fallback : [];
  if (!Array.isArray(pos)) return fb;
  const filtered = [];
  for (const item of pos) {
    if (typeof item === 'string') {
      const p = item.trim().toUpperCase();
      if (ALLOWED_POS.has(p)) {
        filtered.push(p);
        if (filtered.length === 4) break;
      }
    }
  }
  return filtered.length > 0 ? filtered : fb;
}

function parseBoundedInt(val, min, max) {
  if (val === undefined || val === null) return null;
  const num = typeof val === 'number'
    ? val
    : (typeof val === 'string' && /^-?\d+$/.test(val.trim()) ? parseInt(val.trim(), 10) : NaN);
  if (Number.isInteger(num) && num >= min && num <= max) {
    return num;
  }
  return null;
}

function parseBoundedFloat(val, min, max) {
  if (val === undefined || val === null) return null;
  const num = typeof val === 'number'
    ? val
    : (typeof val === 'string' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(val.trim()) ? Number(val.trim()) : NaN);
  if (Number.isFinite(num) && num >= min && num <= max) {
    return num;
  }
  return null;
}

// Pure pick-history integrity report for a draft state: every pick number below
// currentPick with no recorded entry, pick numbers recorded more than once, and
// canonical player names appearing in more than one entry. Never mutates state.
function getPickHistoryIntegrity(state) {
  const history = (state && state.pickHistory) || [];
  const currentPick = Math.max(1, parseInt(state && state.currentPick, 10) || 1);
  const byNumber = new Map();
  const byName = new Map();
  for (const entry of history) {
    const num = parseInt(entry && entry.pickNumber, 10);
    if (Number.isFinite(num) && num >= 1) {
      if (!byNumber.has(num)) byNumber.set(num, []);
      byNumber.get(num).push(entry);
    }
    const name = (entry && entry.name) || '';
    if (name && Number.isFinite(num) && num >= 1) {
      if (!byName.has(name)) byName.set(name, new Set());
      byName.get(name).add(num);
    }
  }
  const missing = [];
  for (let n = 1; n < currentPick; n++) {
    if (!byNumber.has(n)) missing.push(n);
  }
  const repeated = [...byNumber.entries()]
    .filter(([, entries]) => entries.length > 1)
    .sort((a, b) => a[0] - b[0])
    .map(([pickNumber, entries]) => ({
      pickNumber,
      count: entries.length,
      names: entries.map((e) => e.name)
    }));
  const duplicateNames = [...byName.entries()]
    .filter(([, nums]) => nums.size > 1)
    .map(([name, nums]) => ({ name, pickNumbers: [...nums].sort((a, b) => a - b) }));
  return {
    checkedUpTo: currentPick,
    missing,
    repeated,
    duplicateNames,
    ok: missing.length === 0 && repeated.length === 0 && duplicateNames.length === 0
  };
}

// Keep the live integrity snapshot on the state so every API/WS consumer sees it
function refreshIntegrity() {
  draftState.pickHistoryIntegrity = getPickHistoryIntegrity(draftState);
  return draftState.pickHistoryIntegrity;
}

// Middleware: Cap request bodies to 64kb
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: true, limit: '64kb' }));

// Reject over-limit or malformed bodies
app.use((err, req, res, next) => {
  if (err && (err.status === 413 || err.type === 'entity.too.large')) {
    return res.status(413).json({ error: 'Payload too large (maximum 64kb)' });
  }
  if (err && (err instanceof SyntaxError || (err.status >= 400 && err.status < 500))) {
    // Any other body-parser client error (400 bad JSON/encoding, 415 unsupported charset, ...)
    return res.status(err instanceof SyntaxError ? 400 : err.status).json({ error: 'Invalid request body' });
  }
  next(err);
});

// Origin allowlist: localhost/127.0.0.1 any port, or the fantasy draft hosts only
// (fantasy.espn.com, *.fantasysports.yahoo.com), matching the extension's host_permissions.
const ALLOWED_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/fantasy\.espn\.com$|^https:\/\/([a-z0-9-]+\.)*fantasysports\.yahoo\.com$/i;

// Loopback Host allowlist: localhost, 127.0.0.1, [::1] (any port).
// Enforced only when bound to a loopback address (the default) to prevent DNS rebinding.
const IS_LOOPBACK_HOST = ['127.0.0.1', 'localhost', '::1'].includes(String(HOST).toLowerCase());
const ALLOWED_LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

if (IS_LOOPBACK_HOST) {
  app.use((req, res, next) => {
    const host = req.headers.host;
    if (!host || !ALLOWED_LOOPBACK_HOST.test(host)) {
      return res.status(403).json({ error: 'Host not allowed' });
    }
    next();
  });
}

// Enable scoped CORS for ESPN & Yahoo Fantasy Draft integration & companion tools
app.use((req, res, next) => {
  res.header('Vary', 'Origin');
  const origin = req.headers.origin;

  if (origin && ALLOWED_ORIGIN.test(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  }

  if (req.method === 'OPTIONS') {
    if (origin && ALLOWED_ORIGIN.test(origin)) {
      return res.sendStatus(200);
    }
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  // State-changing requests only from the app itself, localhost tools, or the draft rooms.
  // CORS alone does not stop a simple cross-site POST (e.g. /api/reset with no body).
  if (req.method !== 'GET' && origin && !ALLOWED_ORIGIN.test(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  next();
});

// The browser loads the board from here so the local override reaches the UI too
app.get('/draft_data.json', (req, res) => {
  res.set('Cache-Control', 'no-cache, must-revalidate');
  // Express 5 refuses absolute paths containing dot-directories (e.g. a .worktrees checkout); a root option avoids that
  res.sendFile(path.basename(DATA_FILE), { root: path.dirname(DATA_FILE) });
});

// Serve frontend static assets with no-cache headers to ensure immediate updates in browser
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

// State revision counter and memoized board evaluation
let stateRevision = 0;
const BOOT_ID = Date.now() + '-' + process.pid; // lets the app tell a restart from a stale message
let evaluationCache = null;
let evaluationCallCount = 0;

function bumpState() {
  stateRevision++;
  evaluationCache = null;
  // Stamp the live state so every HTTP response, broadcast and INIT_STATE carries it
  if (draftState) {
    draftState.revision = stateRevision;
    draftState.bootId = BOOT_ID;
  }
}

// Default draft state factory: produces fresh sub-objects every time
function makeDefaultState() {
  bumpState();
  const teams = leagueTeams();
  return {
    currentPick: 1,
    slot: Math.min(8, teams),
    teams,
    stdDev: 7.0,
    rosterLimits: leagueRosterLimits(),
    drafted: {}, // name -> true
    mine: {},    // name -> true
    pickHistory: [], // array of { pickNumber, name, team, pos, isMine, timestamp }
    resetId: Date.now(),
    revision: stateRevision,
    bootId: BOOT_ID
  };
}

let draftState = null;
draftState = makeDefaultState();

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Keep only the fields of a loaded state file that have the right type and range;
// anything else falls back to the default. Returns the sanitized fields and the reset names.
function sanitizeLoadedState(loaded, defaults) {
  const out = {};
  const reset = [];
  const take = (key, ok) => {
    if (loaded[key] !== undefined && ok(loaded[key])) out[key] = loaded[key];
    else if (loaded[key] !== undefined) reset.push(key);
  };
  take('drafted', isPlainObject);
  take('mine', isPlainObject);
  take('currentPick', (v) => parseBoundedInt(v, 1, 2000) === v);
  take('teams', (v) => parseBoundedInt(v, 2, 32) === v);
  take('stdDev', (v) => typeof v === 'number' && parseBoundedFloat(v, 0.1, 100) === v);
  const teams = out.teams !== undefined ? out.teams : defaults.teams;
  take('slot', (v) => parseBoundedInt(v, 1, teams) === v);
  if (loaded.pickHistory !== undefined) {
    if (Array.isArray(loaded.pickHistory)) {
      out.pickHistory = loaded.pickHistory.filter((e) => isPlainObject(e) && typeof e.name === 'string');
      if (out.pickHistory.length !== loaded.pickHistory.length) reset.push('pickHistory (some entries)');
    } else {
      reset.push('pickHistory');
    }
  }
  if (loaded.resetId !== undefined) out.resetId = loaded.resetId;
  // Never let the counter sit at or below a recorded pick number (e.g. a malformed currentPick)
  if (out.pickHistory && out.pickHistory.length) {
    let maxNum = 0;
    for (const e of out.pickHistory) {
      const n = parseBoundedInt(e.pickNumber, 1, 2000);
      if (n !== null && n > maxNum) maxNum = n;
    }
    const cur = out.currentPick !== undefined ? out.currentPick : defaults.currentPick;
    if (maxNum >= cur) out.currentPick = Math.min(maxNum + 1, 2000);
  }
  return { out, reset };
}

function loadState() {
  const defaults = makeDefaultState();
  try {
    if (fs.existsSync(STATE_FILE)) {
      const data = fs.readFileSync(STATE_FILE, 'utf8');
      const loaded = JSON.parse(data);
      if (!isPlainObject(loaded)) {
        console.error('State file is not a JSON object, using defaults.');
        draftState = defaults;
        bumpState();
        return;
      }
      const { out, reset } = sanitizeLoadedState(loaded, defaults);
      if (reset.length) console.error(`State file had invalid fields, reset to defaults: ${reset.join(', ')}`);
      // League slots always come from the board data, never from a stale saved state
      draftState = { ...defaults, ...out, rosterLimits: defaults.rosterLimits };
      bumpState();
      console.log(`Loaded state: Pick ${draftState.currentPick}, ${draftState.pickHistory.length} picks recorded.`);
    } else {
      draftState = defaults;
    }
  } catch (err) {
    console.error('Error loading state from disk, using defaults:', err);
    draftState = defaults;
    bumpState();
  }
}

function saveState() {
  const tmpFile = `${STATE_FILE}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(draftState), 'utf8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch (err) {
    console.error('Error saving state to disk:', err);
    try {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
    } catch (_) {}
  }
}

loadState();
refreshIntegrity();

// Create HTTP and WebSocket servers
const server = http.createServer(app);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`port ${PORT} is already in use — is another copy of the Co-Pilot running?`);
  } else {
    console.error('Server error:', err.message);
  }
  process.exit(1);
});

const wss = new WebSocketServer({
  server,
  verifyClient: (info, callback) => {
    if (IS_LOOPBACK_HOST) {
      const host = info.req && info.req.headers && info.req.headers.host;
      if (!host || !ALLOWED_LOOPBACK_HOST.test(host)) {
        return callback(false, 403, 'Host not allowed');
      }
    }
    const origin = info.origin || (info.req && info.req.headers && info.req.headers.origin);
    if (origin && !ALLOWED_ORIGIN.test(origin)) {
      return callback(false, 403, 'Origin not allowed');
    }
    return callback(true);
  }
});

wss.on('error', (err) => {
  console.error('WebSocket server error:', err.message);
});

const pingInterval = setInterval(() => {
  let reaped = 0;
  wss.clients.forEach((client) => {
    if (client.isAlive === false) {
      reaped++;
      client.terminate();
      return;
    }
    client.isAlive = false;
    try {
      client.ping();
    } catch (_) {}
  });
  if (reaped > 0) {
    console.log(`[WS] Terminated ${reaped} dead client(s)`);
  }
}, WS_PING_MS);
pingInterval.unref();

wss.on('close', () => {
  clearInterval(pingInterval);
});

// Live decision snapshot for the in-room HUD (headline, short list, top trade-off)
function buildEvaluation() {
  if (evaluationCache && evaluationCache.revision === stateRevision) {
    return evaluationCache.evaluation;
  }
  evaluationCallCount++;
  const res = GameTheory.evaluateBoard(loadPlayers(), {
    currentPick: draftState.currentPick,
    slot: draftState.slot,
    teams: draftState.teams,
    stdDev: draftState.stdDev,
    drafted: draftState.drafted,
    mine: draftState.mine,
    rosterCounts: GameTheory.getRosterCounts(draftState.pickHistory, draftState.rosterLimits),
    rosterLimits: draftState.rosterLimits,
    pickHistory: draftState.pickHistory
  });
  const live = res.liveProtocol || {};
  const evaluation = {
    onTheClock: res.onTheClock,
    draftComplete: res.draftComplete,
    rosterComplete: res.rosterComplete,
    currentPick: res.currentPick,
    targetTurn: res.targetTurn,
    picksUntilTurn: res.picksUntilTurn,
    headline: live.headline || '',
    subtext: live.subtext || '',
    alertType: live.alertType || 'info',
    // Nothing left to recommend once the last pick is in, or once my roster is full
    shortlist: (res.draftComplete || res.rosterComplete) ? [] : (res.shortlist || []).slice(0, 5).map((p) => ({
      name: p.name,
      pos: p.posLabel,
      team: p.team || '',
      action: p.action,
      survivalProb: p.survivalProb,
      adjVorp: p.adjVorp
    })),
    tradeoff: res.pair ? (live.subtext || '') : !res.draftComplete && !res.rosterComplete && res.topMatchup && res.topMatchup.cmp ? res.topMatchup.cmp.verdict : '',
    // Derived purely from draftState and safely memoized with the evaluation snapshot
    pickHistoryIntegrity: getPickHistoryIntegrity(draftState)
  };
  evaluationCache = { revision: stateRevision, evaluation };
  return evaluation;
}

function broadcast(type, payload) {
  let evaluation = null;
  try {
    evaluation = buildEvaluation();
  } catch (err) {
    console.error('Evaluation failed:', err);
  }
  const msg = JSON.stringify({ type, payload, state: draftState, evaluation });
  wss.clients.forEach((client) => {
    if (client.readyState === 1) { // OPEN
      try {
        client.send(msg);
      } catch (err) {
        console.error('WebSocket send error:', err.message);
      }
    }
  });
}

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('error', (err) => {
    console.error('WebSocket client error:', err.message);
  });

  const origin = req && req.headers && req.headers.origin;
  if (origin && !ALLOWED_ORIGIN.test(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }
  if (IS_LOOPBACK_HOST) {
    const host = req && req.headers && req.headers.host;
    if (!host || !ALLOWED_LOOPBACK_HOST.test(host)) {
      ws.close(1008, 'Host not allowed');
      return;
    }
  }
  let evaluation = null;
  try {
    evaluation = buildEvaluation();
  } catch (err) {
    console.error('Evaluation failed:', err);
  }
  try {
    ws.send(JSON.stringify({ type: 'INIT_STATE', state: draftState, evaluation }));
  } catch (err) {
    console.error('WebSocket send error:', err.message);
  }
});

// API Endpoints
app.get('/api/state', (req, res) => {
  res.json(draftState);
});

app.get('/api/evaluation', (req, res) => {
  try {
    const evaluation = buildEvaluation();
    res.setHeader('x-evaluation-count', String(evaluationCallCount));
    res.json(evaluation);
  } catch (err) {
    console.error('Evaluation failed:', err);
    res.status(500).json({ error: 'Evaluation failed' });
  }
});

app.post('/api/pick', (req, res) => {
  const { name, team, pos, round, pickInRound, isMine, manual } = req.body || {};

  const validName = validatePickName(name);
  if (!validName) {
    return res.status(400).json({ error: 'Player name is required (1-80 characters, no control characters)' });
  }

  // Store the board's own spelling so the player actually leaves the available list
  const master = findPlayer(validName);
  const cleanName = master ? master.n : validName;

  // If already picked, avoid duplicate
  if (Object.hasOwn(draftState.drafted, cleanName) || Object.hasOwn(draftState.mine, cleanName)) {
    return res.json({ message: 'Player already drafted', state: draftState });
  }

  // Refuse to grow pickHistory past 2000 entries
  if (draftState.pickHistory.length >= 2000) {
    return res.status(400).json({ error: 'Pick history limit reached (maximum 2000 picks)' });
  }

  // Overall pick number: exact when the draft room reports round/pick (P is
  // the pick within the round), otherwise the running counter.
  let pickNum = draftState.currentPick;
  const rnd = parseBoundedInt(round, 1, 1000);
  const pir = parseBoundedInt(pickInRound, 1, 1000);
  if (rnd !== null && pir !== null) {
    pickNum = pir > draftState.teams ? pir : (rnd - 1) * draftState.teams + pir;
  }

  // Ownership comes from the snake schedule. The page-scraped isMine flag proved
  // unreliable (class selectors match whole wrappers), so it is honored only when
  // the app itself sends it from an explicit "+ Mine" / "Taken" click.
  const isMyPick = manual === true
    ? !!isMine
    : GameTheory.getPickDetails(pickNum, draftState.teams).ownerSlot === draftState.slot;

  if (isMyPick) {
    draftState.mine[cleanName] = true;
  } else {
    draftState.drafted[cleanName] = true;
  }

  const cleanTeam = sanitizeTeam(team, master && master.t);
  const cleanPos = sanitizePos(pos, master && master.p);

  const entry = {
    pickNumber: pickNum,
    name: cleanName,
    team: cleanTeam,
    pos: cleanPos,
    isMine: isMyPick,
    timestamp: new Date().toISOString()
  };

  draftState.pickHistory.push(entry);
  draftState.currentPick = Math.max(draftState.currentPick, pickNum + 1);
  bumpState();
  refreshIntegrity();
  saveState();

  broadcast('PICK_MADE', entry);
  console.log(`[Pick #${pickNum}] ${cleanName} (${isMyPick ? 'MY TEAM' : 'Opponent'})`);

  res.json({ success: true, pick: entry, state: draftState });
});

app.post('/api/undo', (req, res) => {
  if (!draftState.pickHistory.length) {
    return res.json({ message: 'No picks to undo', state: draftState });
  }

  // Undo normally removes the latest pick, meaning the highest pick number (late
  // numbered picks are appended out of order); a pickNumber targets that exact entry,
  // e.g. to remove a mis-entered historical pick without touching the counter.
  const hist = draftState.pickHistory;
  const numOf = (e) => (Number.isFinite(e.pickNumber) ? e.pickNumber : 0);
  let highestIdx = 0;
  hist.forEach((e, i) => { if (numOf(e) >= numOf(hist[highestIdx])) highestIdx = i; });
  const supplied = req.body && req.body.pickNumber !== undefined && req.body.pickNumber !== null;
  let idx;
  if (supplied) {
    const requested = parseBoundedInt(req.body.pickNumber, 1, 2000);
    if (requested === null) {
      return res.status(400).json({ error: 'pickNumber must be an integer between 1 and 2000' });
    }
    idx = hist.findIndex((e) => e.pickNumber === requested);
    if (idx === -1) {
      return res.status(404).json({ error: `Pick #${requested} is not in the draft history` });
    }
  } else {
    idx = highestIdx;
  }

  const wasLatest = idx === highestIdx;
  const removed = hist.splice(idx, 1)[0];

  // Only clear the ownership maps when no remaining entry still records the player
  const stillRecorded = draftState.pickHistory.some((e) => e.name === removed.name);
  if (!stillRecorded) {
    delete draftState.drafted[removed.name];
    delete draftState.mine[removed.name];
  }

  // Only a removed latest pick rewinds the counter; historical repairs undo in place
  if (wasLatest) {
    const highestRemaining = hist.reduce((m, e) => Math.max(m, numOf(e)), 0);
    draftState.currentPick = Math.max(1, numOf(removed) || draftState.currentPick - 1, highestRemaining + 1);
  }
  bumpState();
  refreshIntegrity();
  saveState();

  broadcast('PICK_UNDONE', removed);
  console.log(`[UNDO] Reverted Pick #${removed.pickNumber}: ${removed.name}`);

  res.json({ success: true, undone: removed, state: draftState });
});

// Repair a pick that the draft room never reported (e.g. a missed toast): file the
// player at an exact historical number without moving the live counter. Ownership
// always comes from the snake schedule, like every other recorded pick.
app.post('/api/repair-pick', (req, res) => {
  const { pickNumber, name } = req.body || {};
  const num = parseBoundedInt(pickNumber, 1, 2000);
  if (num === null) {
    return res.status(400).json({ error: 'A positive pickNumber is required' });
  }
  const validName = validatePickName(name);
  if (!validName) {
    return res.status(400).json({ error: 'Player name is required (1-80 characters, no control characters)' });
  }
  if (draftState.pickHistory.length >= 2000) {
    return res.status(400).json({ error: 'Pick history limit reached (maximum 2000 picks)' });
  }
  if (num >= draftState.currentPick) {
    return res.status(400).json({ error: `Pick #${num} is not below the current pick (${draftState.currentPick}); live picks go through /api/pick` });
  }
  if (draftState.pickHistory.some((e) => e.pickNumber === num)) {
    return res.status(400).json({ error: `Pick #${num} is already recorded` });
  }

  // Store the board's own spelling so the repaired player leaves the available list
  const master = findPlayer(validName);
  const cleanName = master ? master.n : validName;
  if (Object.hasOwn(draftState.drafted, cleanName) || Object.hasOwn(draftState.mine, cleanName)) {
    return res.status(400).json({ error: `${cleanName} is already recorded in the draft history` });
  }

  const isMyPick = GameTheory.getPickDetails(num, draftState.teams).ownerSlot === draftState.slot;
  const entry = {
    pickNumber: num,
    name: cleanName,
    team: (master && master.t) || '',
    pos: (master && master.p) || [],
    isMine: isMyPick,
    repaired: true,
    timestamp: new Date().toISOString()
  };

  // Insert in pick-number order so the history reads like the draft board
  const idx = draftState.pickHistory.findIndex((e) => e.pickNumber > num);
  if (idx === -1) draftState.pickHistory.push(entry);
  else draftState.pickHistory.splice(idx, 0, entry);

  if (isMyPick) draftState.mine[cleanName] = true;
  else draftState.drafted[cleanName] = true;

  // The counter never moves: this pick was on the clock long ago
  bumpState();
  refreshIntegrity();
  saveState();

  broadcast('PICK_REPAIRED', entry);
  console.log(`[REPAIR] Pick #${num} filed as ${cleanName} (${isMyPick ? 'MY TEAM' : 'Opponent'}), counter unchanged at ${draftState.currentPick}`);

  res.json({ success: true, pick: entry, state: draftState });
});

app.post('/api/reset', (req, res) => {
  draftState.currentPick = 1;
  draftState.drafted = {};
  draftState.mine = {};
  draftState.pickHistory = [];
  draftState.resetId = Date.now();
  bumpState();
  refreshIntegrity();
  saveState();

  broadcast('RESET', { resetId: draftState.resetId });
  console.log(`[RESET] Draft board cleared (Reset ID: ${draftState.resetId}).`);

  res.json({ success: true, state: draftState });
});

// Post-draft report: graded surplus value recap from current draft state
app.get('/api/report', (req, res) => {
  try {
    const players = loadPlayers();
    const report = GameTheory.gradeDraft(draftState.pickHistory, players, {
      rosterLimits: draftState.rosterLimits,
      slot: draftState.slot,
      teams: draftState.teams
    });
    res.json({
      success: true,
      report: report,
      meta: {
        slot: draftState.slot,
        teams: draftState.teams,
        totalPicks: draftState.pickHistory.length,
        generatedAt: new Date().toISOString()
      }
    });
  } catch (err) {
    console.error('Error generating post-draft report:', err);
    res.status(500).json({ error: 'Failed to generate post-draft report' });
  }
});

// Validate one optional bounded numeric setting. Returns { value } (undefined when absent) or { error }.
function validateBoundedSetting(raw, parse, min, max, message) {
  if (raw === undefined) return { value: undefined };
  const v = parse(raw, min, max);
  return v === null ? { error: message } : { value: v };
}

// Keep known roster keys with integer values; non-integers and unknown keys are ignored.
function validateRosterLimits(rosterLimits) {
  if (rosterLimits === undefined) return { value: undefined };
  if (typeof rosterLimits !== 'object' || rosterLimits === null || Array.isArray(rosterLimits)) {
    return { error: 'rosterLimits must be an object' };
  }
  const filtered = {};
  for (const [key, rawVal] of Object.entries(rosterLimits)) {
    if (!KNOWN_ROSTER_KEYS.has(key)) continue;
    const val = typeof rawVal === 'number'
      ? rawVal
      : (typeof rawVal === 'string' && /^-?\d+$/.test(rawVal.trim()) ? parseInt(rawVal.trim(), 10) : NaN);
    if (!Number.isInteger(val)) continue;
    if (val < 0 || val > 50) {
      return { error: `rosterLimits.${key} must be an integer between 0 and 50` };
    }
    filtered[key] = val;
  }
  return { value: filtered };
}

// Pure: validates a /api/settings body against the current state (reads current.teams only).
// Returns { ok: true, settings } with only the supplied fields, or { ok: false, error }.
function validateSettings(body, current) {
  const { slot, teams, stdDev, currentPick, rosterLimits } = body || {};
  const t = validateBoundedSetting(teams, parseBoundedInt, 2, 32, 'teams must be an integer between 2 and 32');
  if (t.error) return { ok: false, error: t.error };
  const effectiveTeams = t.value !== undefined ? t.value : current.teams;
  const s = validateBoundedSetting(slot, parseBoundedInt, 1, effectiveTeams, `slot must be an integer between 1 and ${effectiveTeams}`);
  if (s.error) return { ok: false, error: s.error };
  const sd = validateBoundedSetting(stdDev, parseBoundedFloat, 0.1, 100, 'stdDev must be a number between 0.1 and 100');
  if (sd.error) return { ok: false, error: sd.error };
  const cp = validateBoundedSetting(currentPick, parseBoundedInt, 1, 2000, 'currentPick must be an integer between 1 and 2000');
  if (cp.error) return { ok: false, error: cp.error };
  const rl = validateRosterLimits(rosterLimits);
  if (rl.error) return { ok: false, error: rl.error };
  return {
    ok: true,
    settings: { teams: t.value, slot: s.value, stdDev: sd.value, currentPick: cp.value, rosterLimits: rl.value }
  };
}

app.post('/api/settings', (req, res) => {
  const v = validateSettings(req.body, draftState);
  if (!v.ok) {
    return res.status(400).json({ error: v.error });
  }
  const { teams: newTeams, slot: newSlot, stdDev: newStdDev, currentPick: newCurrentPick, rosterLimits: filteredRosterLimits } = v.settings;

  if (newTeams !== undefined) draftState.teams = newTeams;
  if (newSlot !== undefined) draftState.slot = newSlot;
  else draftState.slot = Math.min(Math.max(1, draftState.slot), draftState.teams);
  if (newStdDev !== undefined) draftState.stdDev = newStdDev;
  if (newCurrentPick !== undefined) draftState.currentPick = newCurrentPick;
  if (filteredRosterLimits !== undefined) {
    draftState.rosterLimits = { ...draftState.rosterLimits, ...filteredRosterLimits };
  }

  // A manual counter jump can open or close gaps below it
  bumpState();
  refreshIntegrity();
  saveState();
  broadcast('SETTINGS_UPDATED', draftState);
  res.json({ success: true, state: draftState });
});

// Start Server when run directly
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`====================================================`);
    console.log(`  🏒 FANTASY HOCKEY GAME THEORY CO-PILOT IS LIVE!   `);
    console.log(`  Host:          ${HOST}`);
    console.log(`  Web App:       http://${HOST}:${PORT}           `);
    console.log(`  Live Sync API: http://${HOST}:${PORT}/api/pick  `);
    console.log(`====================================================`);
  });

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

// Graceful shutdown
let isShuttingDown = false;
function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Shutting down (${signal})...`);
  saveState();

  const fallbackTimer = setTimeout(() => {
    process.exit(0);
  }, 2000);
  fallbackTimer.unref();

  wss.clients.forEach((client) => {
    try {
      client.close(1001, 'Server shutting down');
    } catch (_) {}
  });

  let wssClosed = false;
  let serverClosed = false;

  function checkDone() {
    if (wssClosed && serverClosed) {
      clearTimeout(fallbackTimer);
      process.exit(0);
    }
  }

  wss.close(() => {
    wssClosed = true;
    checkDone();
  });

  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }

  server.close(() => {
    serverClosed = true;
    checkDone();
  });
}

module.exports = {
  app,
  server,
  wss,
  buildEvaluation,
  findPlayer,
  bumpState,
  validateSettings,
  getEvaluationCount: () => evaluationCallCount
};
