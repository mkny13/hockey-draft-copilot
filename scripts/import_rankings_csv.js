#!/usr/bin/env node
// Convert an aggregator "rankings.csv" export into your private board, draft_data.local.json.
// Usage: node scripts/import_rankings_csv.js <rankings.csv> [out.json]
// ADP: the CSV's ADP column is Yahoo ADP; ESPN/average ADP are carried over from the existing board
// (draft_data.json, refreshed by ingest_espn_adp.js) by player name.
const fs = require('fs');
const path = require('path');
const { parseCsv, parseCsvHeader } = require('../mcp/lib/csv');

const REQUIRED_COLUMNS = ['Player', 'Pos', 'Team', 'VORP'];
const OPTIONAL_COLUMNS = ['Rank', 'Tier', 'PosRank', 'Next', 'FanPts', 'FP/GP', 'GP', 'ADP', 'Mark'];

function normName(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normTeam(s) {
  return (s || '').trim().toUpperCase();
}

function num(s) {
  if (s == null) return null;
  const cleaned = String(s).trim().replace(/,/g, '');
  if (cleaned === '') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function currentSeasonLabel(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const startYear = m >= 9 ? y : y - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function convertWithReport(csvText, baseBoard, sourceName = 'rankings.csv') {
  const header = parseCsvHeader(csvText);
  if (!header.length) {
    throw new Error('CSV is empty or has no header row');
  }
  const missing = REQUIRED_COLUMNS.filter(col => !header.includes(col));
  if (missing.length) {
    throw new Error(`CSV is missing required columns: ${missing.join(', ')}`);
  }
  const missingOptional = OPTIONAL_COLUMNS.filter(col => !header.includes(col));

  const rows = parseCsv(csvText);
  const baseByNameTeam = new Map();
  const baseByName = new Map();
  for (const p of (baseBoard.players || [])) {
    const nameKey = normName(p.n);
    if (!nameKey) continue;
    const adp = p.adp || {};
    const teamKey = normTeam(p.t);
    if (teamKey) baseByNameTeam.set(`${nameKey}|${teamKey}`, adp);
    const list = baseByName.get(nameKey) || [];
    list.push(adp);
    baseByName.set(nameKey, list);
  }

  let withoutBaseAdp = 0;
  let withoutVorp = 0;
  const players = rows.map((c, id) => {
    const name = (c.Player || '').trim();
    const team = (c.Team || '').trim();
    const rawPos = (c.Pos || '').split(',').map(s => s.trim()).filter(Boolean);
    const p = rawPos.includes('D') ? ['D'] : rawPos.includes('G') ? ['G'] : rawPos.includes('C') ? ['C', 'F'] : ['F'];
    const vorp = num(c.VORP);
    if (vorp == null) withoutVorp++;

    const nameKey = normName(name);
    const teamKey = normTeam(team);
    let matchedBase = null;
    if (nameKey && teamKey && baseByNameTeam.has(`${nameKey}|${teamKey}`)) {
      matchedBase = baseByNameTeam.get(`${nameKey}|${teamKey}`);
    } else if (nameKey && baseByName.has(nameKey)) {
      const candidates = baseByName.get(nameKey);
      if (candidates.length === 1) matchedBase = candidates[0];
    }
    if (!matchedBase || Object.keys(matchedBase).length === 0) withoutBaseAdp++;

    const adp = { ...(matchedBase || {}) };
    const yahooAdp = num(c.ADP);
    if (yahooAdp != null) adp.yahoo = yahooAdp;

    return {
      id, rank: num(c.Rank), n: name, t: team, p, rawPos,
      posLabel: p.includes('C') && rawPos.length > 1 ? 'C/F' : p.includes('C') ? 'C' : p[0], tier: c.Tier, prnk: c.PosRank,
      vorp, rawVorp: vorp, adjVorp: vorp, dropoff: num(c.Next),
      fp: num(c.FanPts), fpg: num(c['FP/GP']), gp: num(c.GP), adp, mark: c.Mark,
    };
  });

  return {
    board: {
      meta: { season: currentSeasonLabel(), source: `Board export (${sourceName}) from the aggregate app; scoring incl. SHP 0.5 and GWG 0.5`, count: players.length },
      config: baseBoard.config,
      players,
    },
    report: { withoutBaseAdp, withoutVorp, missingOptional },
  };
}

function convert(csvText, baseBoard, sourceName = 'rankings.csv') {
  return convertWithReport(csvText, baseBoard, sourceName).board;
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
    const { board, report } = convertWithReport(csvText, base, path.basename(csvPath));
    fs.writeFileSync(out, JSON.stringify(board));
    console.log(`wrote ${board.players.length} players -> ${out}`);
    console.log(`  without base ADP: ${report.withoutBaseAdp}, without VORP: ${report.withoutVorp}, missing optional columns: ${report.missingOptional.length ? report.missingOptional.join(', ') : 'none'}`);
  } catch (err) {
    console.error(`import_rankings_csv.js: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { parseCsv, convert, convertWithReport };
