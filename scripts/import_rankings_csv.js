#!/usr/bin/env node
// Convert an aggregator "rankings.csv" export into your private board, draft_data.local.json.
// Usage: node scripts/import_rankings_csv.js <rankings.csv> [out.json]
// ADP: the CSV's ADP column is Yahoo ADP; ESPN/average ADP are carried over from the existing board
// (draft_data.json, refreshed by ingest_espn_adp.js) by player name.
const fs = require('fs');
const path = require('path');

const [csvPath, outArg] = process.argv.slice(2);
if (!csvPath) { console.error('usage: import_rankings_csv.js <rankings.csv> [out.json]'); process.exit(1); }
const root = path.join(__dirname, '..');
const out = outArg || path.join(root, 'draft_data.local.json');
const base = JSON.parse(fs.readFileSync(path.join(root, 'draft_data.json'), 'utf8'));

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

const [header, ...body] = parseCsv(fs.readFileSync(csvPath, 'utf8')).filter(r => r.length > 1);
const num = s => (s === '' || s == null || isNaN(Number(s))) ? null : Number(s);
const baseAdp = new Map(base.players.map(p => [p.n, p.adp || {}]));

const players = body.map((r, id) => {
  const c = Object.fromEntries(header.map((h, i) => [h, r[i]]));
  const rawPos = c.Pos.split(',');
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

const data = {
  meta: { season: '2026-27', source: `Board export (${path.basename(csvPath)}) from the aggregate app; scoring incl. SHP 0.5 and GWG 0.5`, count: players.length },
  config: base.config,
  players,
};
fs.writeFileSync(out, JSON.stringify(data));
console.log(`wrote ${players.length} players -> ${out}`);
