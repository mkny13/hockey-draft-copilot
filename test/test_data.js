// Board data integrity: guards against corrupt ADP, bad rows, and ensures the board exists in exactly one place.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const data = JSON.parse(read('draft_data.json'));
const players = data.players;

assert(!fs.existsSync(path.join(__dirname, '..', 'public', 'draft_data.json')), 'the board must exist in exactly one place');

// League config drives every roster limit
const slots = data.config.league.slots;
assert.strictEqual(data.config.league.teams, 8);
assert.deepStrictEqual(
  { C: slots.C, F: slots.F, D: slots.D, G: slots.G, UTIL: slots.UTIL, BN: slots.BN },
  { C: 2, F: 6, D: 6, G: 2, UTIL: 1, BN: 5 },
  'League slots must match the real league (C2 F6 D6 G2 UTIL1 BN5)'
);
assert.strictEqual(data.config.scoring.SHP, 0.5, 'Scoring SHP must be 0.5');
assert.strictEqual(data.config.scoring.GWG, 0.5, 'Scoring GWG must be 0.5');
console.log('✓ League config');

// Row integrity
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const seen = new Set();
const seenIds = new Set();
players.forEach((p) => {
  assert(p.n && typeof p.n === 'string', 'player has a name');
  assert(!seen.has(norm(p.n)), `duplicate player after normalisation: ${p.n}`);
  seen.add(norm(p.n));
  assert(!seenIds.has(p.id), `duplicate id ${p.id}`);
  seenIds.add(p.id);
  assert(Array.isArray(p.p) && p.p.length && p.p.every((x) => ['C', 'F', 'D', 'G'].includes(x)), `${p.n}: positions must be C/F/D/G`);
  ['vorp', 'fp', 'dropoff', 'rank'].forEach((k) => assert(Number.isFinite(p[k]), `${p.n}: ${k} must be a finite number`));
  assert(p.posLabel, `${p.n}: posLabel`);
});
assert.strictEqual(players.length, 820);
console.log('✓ 820 unique players with valid positions and numbers');

// C-eligible skaters always carry F too (they flex into forward slots)
players.filter((p) => p.p.includes('C')).forEach((p) => assert(p.p.includes('F'), `${p.n}: C must also be F-eligible`));

// ADP columns: plain numbers with at most one decimal (a mis-split parse produced values like 7.02016)
const KINDS = ['espn', 'yahoo', 'average'];
players.forEach((p) => KINDS.forEach((k) => {
  const v = p.adp && p.adp[k];
  if (v === undefined) return;
  assert(Number.isFinite(v) && v > 0, `${p.n}: ${k} ADP must be a positive number`);
  assert(Math.abs(Math.round(v * 10) / 10 - v) < 1e-9, `${p.n}: ${k} ADP ${v} has more than one decimal (corrupt parse)`);
}));
// A fringe player can never have a top-of-draft ADP
players.filter((p) => p.rank > 150 && p.adp && p.adp.espn).forEach((p) => assert(p.adp.espn >= 60, `${p.n} (rank ${p.rank}) has implausible ESPN ADP ${p.adp.espn}`));
// ESPN vs average should broadly agree for anyone who matters
players.filter((p) => p.rank <= 300 && p.adp && p.adp.espn && p.adp.average).forEach((p) => {
  assert(Math.abs(p.adp.espn - p.adp.average) < 150, `${p.n}: ESPN ADP ${p.adp.espn} vs average ${p.adp.average} disagree wildly`);
});
console.log('✓ ADP values are clean and plausible');

// Everyone in the top 200 has some ADP so survival odds are meaningful
players.filter((p) => p.rank < 200).forEach((p) => {
  assert(p.adp && (p.adp.espn || p.adp.average || p.adp.yahoo), `${p.n} (rank ${p.rank}) has no ADP at all`);
});
console.log('✓ Top-200 players all have ADP');

// The extension's name lookup must resolve every board name to itself
const vm = require('vm');
const sandbox = { window: {} };
vm.runInNewContext(read('yahoo-sync/players_data.js'), sandbox);
const bad = players.filter((p) => sandbox.window.resolveCopilotPlayer(p.n) !== p.n).map((p) => p.n);
assert.strictEqual(bad.length, 0, `players_data.js must resolve every board name to itself; failing: ${bad.slice(0, 5)}`);
const stale = sandbox.window.COPILOT_PLAYER_LIST.filter((n) => !seen.has(norm(n)));
assert.strictEqual(stale.length, 0, `players_data.js must not list players missing from the board: ${stale.slice(0, 5)}`);
console.log('✓ Extension name lookup matches the board');

// Bug scan #213: scripts must fail loudly on bad input instead of silently wiping or printing NaN.
{
  const { spawnSync } = require('child_process');
  const os = require('os');
  const boardPath = path.join(__dirname, '..', 'draft_data.json');
  const before = fs.readFileSync(boardPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-'));
  try {
    const ingest = path.join(__dirname, '..', 'scripts', 'ingest_espn_adp.js');
    const empty = path.join(tmp, 'empty.html');
    fs.writeFileSync(empty, '<html></html>');
    for (const arg of [path.join(tmp, 'missing.html'), empty]) {
      const r = spawnSync(process.execPath, [ingest, arg], { encoding: 'utf8', env: { ...process.env, HASHTAG_HTML: '' } });
      assert.notStrictEqual(r.status, 0, `ingest must fail for ${path.basename(arg)}`);
      assert(fs.readFileSync(boardPath).equals(before), 'draft_data.json must be left unchanged');
    }
  } finally {
    fs.writeFileSync(boardPath, before);
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Bug #284: ingest_espn_adp must not wipe ESPN ADP on partial pages or leak ADP across <tr> rows.
  const tmp284 = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-284-'));
  try {
    const ingest = path.join(__dirname, '..', 'scripts', 'ingest_espn_adp.js');

    // (1) 1-row partial HTML page must refuse to write, print counts, and leave board byte-identical.
    const tmpBoard1 = path.join(tmp284, 'board1.json');
    fs.copyFileSync(boardPath, tmpBoard1);
    const board1Before = fs.readFileSync(tmpBoard1);
    const oneRowHtml = path.join(tmp284, 'one_row.html');
    fs.writeFileSync(
      oneRowHtml,
      `<table><tr data-madp='1.5' data-yadp='1.2' data-eadp='2.0'><td><span class="d-none d-sm-inline">Connor McDavid</span></td></tr></table>`
    );
    const r1 = spawnSync(process.execPath, [ingest, oneRowHtml], {
      encoding: 'utf8',
      env: { ...process.env, HASHTAG_HTML: '', DRAFT_DATA_FILE: tmpBoard1 }
    });
    assert.strictEqual(r1.status, 1, `1-row partial page must exit 1 (got ${r1.status})`);
    assert(/\d+.*\b1\b/.test(r1.stderr), `stderr must print before/after counts: ${r1.stderr}`);
    assert(fs.readFileSync(tmpBoard1).equals(board1Before), '1-row partial page must leave board byte-identical');

    // (2) Nameless <tr> with ADP 150.0 before Connor McDavid's row must be skipped; McDavid keeps his own ADP.
    const mcdOrig = data.players.find((p) => p.n === 'Connor McDavid');
    assert(mcdOrig, 'Connor McDavid must exist on sample board');
    const tmpBoard2 = path.join(tmp284, 'board2.json');
    fs.writeFileSync(tmpBoard2, JSON.stringify({ ...data, players: [structuredClone(mcdOrig)] }, null, 2));
    const namelessRowHtml = path.join(tmp284, 'nameless_row.html');
    fs.writeFileSync(
      namelessRowHtml,
      `<table>
        <tr data-madp='150.0' data-yadp='150.0' data-eadp='150.0'><td>No player span</td></tr>
        <tr data-madp='1.5' data-yadp='1.2' data-eadp='2.0'><td><span class="d-none d-sm-inline">Connor McDavid</span></td></tr>
      </table>`
    );
    const r2 = spawnSync(process.execPath, [ingest, namelessRowHtml], {
      encoding: 'utf8',
      env: { ...process.env, HASHTAG_HTML: '', DRAFT_DATA_FILE: tmpBoard2 }
    });
    assert.strictEqual(r2.status, 0, `nameless-row page with valid McDavid row should exit 0: ${r2.stderr}`);
    const updated2 = JSON.parse(fs.readFileSync(tmpBoard2, 'utf8'));
    assert.strictEqual(updated2.players[0].adp.espn, 2.0, 'McDavid must get his own ESPN ADP, not 150.0');
    assert.strictEqual(updated2.players[0].adp.average, 1.5, 'McDavid must get his own average ADP, not 150.0');
  } finally {
    fs.rmSync(tmp284, { recursive: true, force: true });
  }
  const mock = path.join(__dirname, '..', 'scripts', 'mock_draft.js');
  for (const a of [['--slots', '8-1'], ['--slots', '5'], ['--slots', '0-3'], ['--slots', '1-9'], ['--slot', '9'], ['--sims', '0', '--slots', '1-2']]) {
    const r = spawnSync(process.execPath, [mock, ...a], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, `mock_draft ${a.join(' ')} must exit non-zero`);
    assert(/mock_draft:/.test(r.stderr), `mock_draft ${a.join(' ')} explains the bad argument`);
  }
  console.log('✓ Script input guards (ingest_espn_adp, mock_draft)');

  // rankings.csv importer: parseCsv, convert(), and required-column guard
  const { parseCsv, convert } = require(path.join(__dirname, '..', 'scripts', 'import_rankings_csv.js'));
  const fixtureCsv = read('test/fixtures/rankings_sample.csv');
  const parsed = parseCsv(fixtureCsv);
  assert.strictEqual(parsed.length, 4, 'parseCsv returns 4 object rows');
  assert.strictEqual(parsed[0].Pos, 'C,LW', 'parseCsv handles quoted comma in Pos');
  assert.strictEqual(parsed[0].Mark, 'PP1, C1', 'parseCsv handles quoted comma in Mark');
  assert.strictEqual(parsed[3].Player, 'Skater, Wing', 'parseCsv handles quoted comma in Player');

  const converted = convert(fixtureCsv, data, 'rankings_sample.csv');
  assert.strictEqual(converted.players.length, 4);
  assert.strictEqual(converted.config, data.config);

  const [mcd, makar, shest, wing] = converted.players;
  assert.deepStrictEqual(mcd.p, ['C', 'F'], 'C,LW maps to C/F');
  assert.strictEqual(mcd.posLabel, 'C/F');
  assert.strictEqual(mcd.rank, 1);
  assert.strictEqual(mcd.vorp, 120.5);
  assert.strictEqual(mcd.fp, 350);
  assert.strictEqual(mcd.gp, 82);
  assert.strictEqual(mcd.adp.yahoo, 1.5, 'CSV ADP sets yahoo ADP');
  assert.strictEqual(mcd.adp.espn, 2.2, 'ESPN ADP carried over from base board');
  assert.strictEqual(mcd.adp.average, 1.9, 'average ADP carried over from base board');

  assert.deepStrictEqual(makar.p, ['D'], 'D maps to D');
  assert.strictEqual(makar.posLabel, 'D');

  assert.deepStrictEqual(shest.p, ['G'], 'G maps to G');
  assert.strictEqual(shest.posLabel, 'G');
  assert.strictEqual(shest.adp.yahoo, 83.7, 'blank CSV ADP preserves base yahoo ADP');
  assert.strictEqual(shest.adp.espn, 101.4, 'blank CSV ADP preserves base espn ADP');

  assert.deepStrictEqual(wing.p, ['F'], 'LW wing maps to F');
  assert.strictEqual(wing.posLabel, 'F');
  assert.strictEqual(wing.n, 'Skater, Wing');
  assert.strictEqual(wing.adp.yahoo, 55.4);

  // UTF-8 BOM, accent/whitespace normalization, same-named players on different teams, comma-formatted numbers
  const bomCsv = '\uFEFFRank,Player,Team,Pos,VORP,FanPts,ADP\n1,"Tim Stutzle ",OTT,C,"1,050.2","1,204.5",44.0\n';
  const accentBase = {
    config: data.config,
    players: [
      { n: 'Tim Stützle', t: 'OTT', adp: { espn: 53.8, average: 50.9, yahoo: 42.0 } },
      { n: 'Sebastian Aho', t: 'CAR', adp: { espn: 64.9, average: 70.8 } },
      { n: 'Sebastian Aho', t: 'NYI', adp: { espn: 210.5, average: 225.0 } },
    ],
  };
  const bomConverted = convert(bomCsv, accentBase, 'bom.csv');
  assert.strictEqual(bomConverted.players[0].rank, 1, 'UTF-8 BOM CSV keeps rank');
  assert.strictEqual(bomConverted.players[0].n, 'Tim Stutzle', 'trims whitespace from player name');
  assert.strictEqual(bomConverted.players[0].vorp, 1050.2, 'parses comma-formatted VORP');
  assert.strictEqual(bomConverted.players[0].fp, 1204.5, 'parses comma-formatted FanPts');
  assert.strictEqual(bomConverted.players[0].adp.espn, 53.8, 'Stutzle matches Tim Stützle base ESPN ADP');
  assert.strictEqual(bomConverted.players[0].adp.average, 50.9, 'Stutzle matches Tim Stützle base average ADP');
  assert.strictEqual(bomConverted.players[0].adp.yahoo, 44.0, 'CSV ADP overrides yahoo ADP');

  const dupCsv = 'Rank,Player,Team,Pos,VORP\n1,Sebastian Aho,CAR,C,80.0\n2,Sebastian Aho,NYI,D,15.0\n';
  const dupConverted = convert(dupCsv, accentBase, 'dup.csv');
  assert.strictEqual(dupConverted.players[0].adp.espn, 64.9, 'CAR Sebastian Aho keeps CAR ESPN ADP');
  assert.strictEqual(dupConverted.players[1].adp.espn, 210.5, 'NYI Sebastian Aho keeps NYI ESPN ADP');

  const uniqueFallbackCsv = 'Rank,Player,Team,Pos,VORP\n1,Tim Stutzle,VGK,C,70.0\n';
  const uniqueFallbackConverted = convert(uniqueFallbackCsv, accentBase, 'fallback.csv');
  assert.strictEqual(uniqueFallbackConverted.players[0].adp.espn, 53.8, 'unique normName falls back when team differs');

  const ambigCsv = 'Rank,Player,Team,Pos,VORP\n1,Sebastian Aho,VAN,C,10.0\n';
  const ambigConverted = convert(ambigCsv, accentBase, 'ambig.csv');
  assert.strictEqual(ambigConverted.players[0].adp.espn, undefined, 'ambiguous normName without team match does not pick wrong player ADP');

  assert.throws(
    () => parseCsv('Rank,Player,Team,Pos,VORP\n1,"Connor McDavid,EDM,C,120.5\n2,Cale Makar,COL,D,95.0\n'),
    /unterminated/i,
    'parseCsv throws on unterminated quoted field'
  );

  assert.throws(
    () => convert('Rank,Player,Team,Pos\n1,A,EDM,C\n', data),
    /VORP/,
    'convert() throws when required column VORP is missing'
  );

  const impTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'import-csv-'));
  try {
    const importer = path.join(__dirname, '..', 'scripts', 'import_rankings_csv.js');
    const badCsv = path.join(impTmp, 'bad.csv');
    fs.writeFileSync(badCsv, 'Rank,Player,Team\n1,Connor McDavid,EDM\n');
    const r = spawnSync(process.execPath, [importer, badCsv, path.join(impTmp, 'out.json')], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, 'import_rankings_csv must exit non-zero on missing required columns');
    assert(/Pos.*VORP|VORP.*Pos|missing required/i.test(r.stderr), `importer explains missing columns: ${r.stderr}`);
    assert(!fs.existsSync(path.join(impTmp, 'out.json')), 'importer must not write output on invalid CSV');

    const unterminatedCsv = path.join(impTmp, 'unterminated.csv');
    fs.writeFileSync(unterminatedCsv, 'Rank,Player,Team,Pos,VORP\n1,"Connor McDavid,EDM,C,120.5\n2,Cale Makar,COL,D,95.0\n');
    const rUnterm = spawnSync(process.execPath, [importer, unterminatedCsv, path.join(impTmp, 'unterm.json')], { encoding: 'utf8' });
    assert.notStrictEqual(rUnterm.status, 0, 'import_rankings_csv must exit non-zero on unterminated quote');
    assert(/unterminated/i.test(rUnterm.stderr), `importer explains unterminated quote: ${rUnterm.stderr}`);
    assert(!fs.existsSync(path.join(impTmp, 'unterm.json')), 'importer must not write output on unterminated quote');

    const warnCsv = path.join(impTmp, 'warn.csv');
    fs.writeFileSync(warnCsv, 'Player,Team,Pos,VORP\nUnknown Skater,EDM,F,\n');
    const warnOut = path.join(impTmp, 'warn.json');
    const rWarn = spawnSync(process.execPath, [importer, warnCsv, warnOut], { encoding: 'utf8' });
    assert.strictEqual(rWarn.status, 0, `importer succeeds with missing optional columns: ${rWarn.stderr}`);
    const warnOutput = `${rWarn.stdout}\n${rWarn.stderr}`;
    assert(/without base ADP/i.test(warnOutput), `importer prints without base ADP count: ${warnOutput}`);
    assert(/without VORP/i.test(warnOutput), `importer prints without VORP count: ${warnOutput}`);
    assert(/missing optional columns/i.test(warnOutput), `importer prints missing optional columns: ${warnOutput}`);

    const rRoot = spawnSync(process.execPath, [importer, path.join(__dirname, 'fixtures', 'rankings_sample.csv'), boardPath], { encoding: 'utf8' });
    assert.notStrictEqual(rRoot.status, 0, 'import_rankings_csv must refuse to overwrite draft_data.json');
  } finally {
    fs.rmSync(impTmp, { recursive: true, force: true });
  }
  console.log('✓ rankings.csv importer (parseCsv, convert, guards)');
}

console.log('ALL DATA TESTS PASSED!');
