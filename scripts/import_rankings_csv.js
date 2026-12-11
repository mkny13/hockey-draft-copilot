#!/usr/bin/env node
// Convert an aggregator "rankings.csv" export into your private board, draft_data.local.json.
// Usage: node scripts/import_rankings_csv.js <rankings.csv> [out.json]
// ADP: the CSV's ADP column is Yahoo ADP; ESPN/average ADP are carried over from the existing board
// (draft_data.json, refreshed by ingest_espn_adp.js) by player name.
const fs = require('fs');
const path = require('path');

const REQUIRED_COLUMNS = ['Player', 'Pos', 'Team', 'VORP'];

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function convert(csvText, baseBoard, sourceName = 'rankings.csv') {
  const rows = parseCsv(csvText).filter(r => r.length > 1);
  if (!rows.length) {
    throw new Error('CSV is empty or has no header row');
  }
  const [header, ...body] = rows;
  const missing = REQUIRED_COLUMNS.filter(col => !header.includes(col));
  if (missing.length) {
    throw new Error(`CSV is missing required columns: ${missing.join(', ')}`);
  }

  const num = s => (s === '' || s == null || isNaN(Number(s))) ? null : Number(s);
  const baseAdp = new Map((baseBoard.players || []).map(p => [p.n, p.adp || {}]));

  const players = body.map((r, id) => {
    const c = Object.fromEntries(header.map((h, i) => [h, r[i]]));
    const rawPos = (c.Pos || '').split(',');
    const p = rawPos.includes('D') ? ['D'] : rawPos.includes('G') ? ['G'] : rawPos.includes('C') ? ['C', 'F'] : ['F'];
    const vorp = num(c.VORP);
    const adp = { ...(baseAdp.get(c.Player) || {}) };
    if (num(c.ADP) != null) adp.yahoo = num(c.ADP);
    return {
      id, rank: num(c.Rank), n: c.Player, t: c.Team, p, rawPos,
      posLabel: p.includes('C') && rawPos.length > 1 ? 'C/F' : p.includes('C') ? 'C' : p[0], tier: c.Tier, prnk: c.PosRank,
      vorp, rawVorp: vorp, adjVorp: vorp, dropoff: num(c.Next),
      fp: num(c.FanPts), fpg: num(c['FP/GP']), gp: num(c.GP), adp, mark: c.Mark,
    };
  });

  return {
    meta: { season: '2026-27', source: `Board export (${sourceName}) from the aggregate app; scoring incl. SHP 0.5 and GWG 0.5`, count: players.length },
    config: baseBoard.config,
    players,
  };
}

if (require.main === module) {
  const [csvPath, outArg] = process.argv.slice(2);
  if (!csvPath) {
    console.error('usage: import_rankings_csv.js <rankings.csv> [out.json]');
    process.exit(1);
  }
  const root = path.join(__dirname, '..');
  const defaultBoard = path.join(root, 'draft_data.json');
  const out = outArg || path.join(root, 'draft_data.local.json');
  if (path.resolve(out) === path.resolve(defaultBoard)) {
    console.error('import_rankings_csv.js: refusing to overwrite draft_data.json; write to draft_data.local.json or another path');
    process.exit(1);
  }
  try {
    const base = JSON.parse(fs.readFileSync(defaultBoard, 'utf8'));
    const csvText = fs.readFileSync(csvPath, 'utf8');
    const data = convert(csvText, base, path.basename(csvPath));
    fs.writeFileSync(out, JSON.stringify(data));
    console.log(`wrote ${data.players.length} players -> ${out}`);
  } catch (err) {
    console.error(`import_rankings_csv.js: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { parseCsv, convert };
