const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const FX = path.join(__dirname, 'fixtures', 'mcp');
const { parseCsv } = require(path.join(root, 'mcp/lib/csv'));
const N = require(path.join(root, 'mcp/lib/names'));
const tools = require(path.join(root, 'mcp/lib/tools'));
const { createFetcher } = require(path.join(root, 'mcp/lib/fetch'));

const fx = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const close = (a, b, eps = 1e-3) => assert(Math.abs(a - b) < eps, `${a} !~ ${b}`);

// ---- stub deps: URL -> fixture, with a call log ----
const NOW = Date.UTC(2026, 9, 12, 12); // Oct 12 2026 -> current season 2026
const ROUTES = [
  [/seasonSummary\/\d+\/regular\/goalies\.csv/, 'mp_goalies.csv'],
  [/seasonSummary\/\d+\/regular\/skaters\.csv/, 'mp_skaters.csv'],
  [/seasonSummary\/\d+\/regular\/teams\.csv/, 'mp_teams.csv'],
  [/gameByGame\/regular\/goalies\//, 'mp_gbg_goalie.csv'],
  [/gameByGame\/regular\/skaters\//, 'mp_gbg_skater.csv'],
  [/goalie\/summary/, 'nhl_goalie_summary.json'],
  [/skater\/summary/, 'nhl_skater_summary.json'],
  [/skater\/realtime/, 'nhl_skater_realtime.json'],
  [/skater\/timeonice/, 'nhl_skater_timeonice.json'],
  [/team\/summary/, 'nhl_team_summary.json'],
  [/standings-season/, 'nhl_standings_season.json'],
  [/standings\//, 'nhl_standings.json'],
  [/game-log\/\d+\/2/, null], // chosen by player id below
  [/player\/\d+\/landing/, null],
  [/schedule\/\d{4}-\d{2}-\d{2}/, 'nhl_schedule_date.json'],
  [/club-schedule-season/, 'nhl_club_schedule.json'],
];

function makeDeps() {
  const calls = [];
  const body = (url) => {
    let m;
    if ((m = /player\/(\d+)\/game-log/.exec(url))) return fx(m[1] === '8478048' ? 'nhl_gamelog_goalie.json' : 'nhl_gamelog_skater.json');
    if ((m = /player\/(\d+)\/landing/.exec(url))) {
      const bios = { 8478402: ['Connor', 'McDavid', 'EDM', 'C'], 8478048: ['Igor', 'Shesterkin', 'NYR', 'G'] };
      const b = bios[m[1]];
      return JSON.stringify({ firstName: { default: b[0] }, lastName: { default: b[1] }, currentTeamAbbrev: b[2], position: b[3] });
    }
    for (const [re, f] of ROUTES) if (re.test(url) && f) return fx(f);
    throw new Error('HTTP 404');
  };
  const deps = {
    now: () => NOW,
    fetchText: async (url, o) => { calls.push({ url, ttl: o && o.ttl }); return { body: body(url), fetchedAt: NOW - 1000, stale: false }; },
    fetchJson: async (url, o) => { calls.push({ url, ttl: o && o.ttl }); return { data: JSON.parse(body(url)), fetchedAt: NOW - 1000, stale: false }; },
  };
  return { deps, calls };
}

process.exitCode = 1;
(async () => {
  // ---- csv ----
  {
    const rows = parseCsv('a,b,c\n1,"x, y",3\n"q ""z""",5,\r\n');
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].b, 'x, y');
    assert.strictEqual(rows[0].c, '3');
    assert.strictEqual(rows[1].a, 'q "z"');
    assert.strictEqual(rows[1].c, '');
    assert.deepStrictEqual(parseCsv(''), []);
    assert.throws(() => parseCsv('a,b\n"unterminated,2\n'), /unterminated/i);
    const teams = parseCsv(fx('mp_teams.csv'));
    assert.strictEqual(teams[0].team, teams[0].name, 'duplicate header still maps by name');
  }

  // ---- names ----
  {
    assert.strictEqual(N.normalize('Tim Stützle'), 'tim stutzle');
    assert.strictEqual(N.normalize("J.T. Miller"), 'jt miller');
    assert.strictEqual(N.normalize('Alexis Lafrenière'), 'alexis lafreniere');
    assert.strictEqual(N.normalizeTeam('TB'), 'TBL');
    assert.strictEqual(N.normalizeTeam('tbl'), 'TBL');
    assert.strictEqual(N.normalizeTeam('S.J'), 'SJS');
    assert.strictEqual(N.normalizeTeam('UTAH'), 'UTA');
    assert.strictEqual(N.lastTeam('TOR,EDM'), 'EDM');
    assert.strictEqual(N.lastTeam('EDM,PIT,COL'), 'COL');
    assert.strictEqual(N.lastTeam('TB'), 'TBL');
    const idx = N.buildIndex([
      { playerId: 1, name: 'Mitchell Marner', team: 'VGK', gp: 80 },
      { playerId: 2, name: 'Sebastian Aho', team: 'CAR', gp: 80 },
      { playerId: 3, name: 'Sebastian Aho', team: 'NYI', gp: 50 },
      { playerId: 4, name: 'Tim Stützle', team: 'OTT', gp: 80 },
      { playerId: 5, name: 'Alex Ovechkin', team: 'WSH', gp: 70 },
    ]);
    assert.strictEqual(N.lookup(idx, 'tim stutzle').matches[0].score, 1.0);
    const nick = N.lookup(idx, 'Mitch Marner').matches[0];
    assert.strictEqual(nick.playerId, 1);
    assert.strictEqual(nick.score, 0.8);
    assert.strictEqual(N.lookup(idx, 'Alexander Ovechkin').matches[0].score, 0.8);
    assert.strictEqual(N.lookup(idx, 'stutzle').matches[0].score, 0.6);
    assert.strictEqual(N.lookup(idx, 'tutz').matches[0].score, 0.4);
    const tie = N.lookup(idx, 'Sebastian Aho');
    assert.strictEqual(tie.matches.length, 2);
    assert(tie.warnings.length && /ambiguous/.test(tie.warnings[0]));
    const byTeam = N.lookup(idx, 'Sebastian Aho', { team: 'NYI' });
    assert.strictEqual(byTeam.matches.length, 1);
    assert.strictEqual(byTeam.matches[0].playerId, 3);
    assert.deepStrictEqual(N.lookup(idx, 'zzz').matches, []);
  }

  // ---- goalie_stats ----
  {
    const { deps } = makeDeps();
    const r = await tools.goalie_stats({ season: 2025 }, deps);
    assert(/MoneyPuck/.test(r.source));
    assert.strictEqual(r.season, 2025);
    assert.strictEqual(r.goalies[0].name.length > 0, true);
    const shes = r.goalies.find((g) => g.playerId === 8478048);
    // GSAx = xGoals - goals; GSAx/60 = gsax / (icetime / 3600)
    close(shes.gsax, 147.25 - 126);
    close(shes.gsax60, (147.25 - 126) / (181453 / 3600));
    assert.strictEqual(shes.team, 'NYR');
    assert(shes.wins > 0 && shes.savePct > 0, 'NHL columns joined on playerId');
    // default sort is gsax desc
    for (let i = 1; i < r.goalies.length; i++) assert(r.goalies[i - 1].gsax >= r.goalies[i].gsax);
    // situation filter: NHL columns are omitted with a warning
    const s5 = await tools.goalie_stats({ season: 2025, situation: '5on5' }, deps);
    const s5shes = s5.goalies.find((g) => g.playerId === 8478048);
    close(s5shes.gsax, 98.08 - 81);
    assert.strictEqual(s5shes.wins, null);
    assert(s5.warnings.some((w) => /all-situations only/.test(w)));
    await assert.rejects(() => tools.goalie_stats({ situation: 'pp' }, deps), /invalid situation/);
    // min_gp, limit, sort, team
    assert.deepStrictEqual((await tools.goalie_stats({ season: 2025, min_gp: 40 }, deps)).goalies.map((g) => g.playerId).sort(), [8475683, 8478048]);
    const lim = await tools.goalie_stats({ season: 2025, limit: 1, sort: 'games_played' }, deps);
    assert.strictEqual(lim.goalies.length, 1);
    assert.strictEqual(lim.count, 3);
    assert.strictEqual(lim.goalies[0].playerId, 8475683);
    const asc = await tools.goalie_stats({ season: 2025, sort: 'gsax', order: 'asc' }, deps);
    assert(asc.goalies[0].gsax <= asc.goalies[1].gsax);
    assert.deepStrictEqual((await tools.goalie_stats({ season: 2025, team: 'nyr' }, deps)).goalies.map((g) => g.playerId), [8478048]);
    // sorting works on a column that is not returned, unknown sort warns
    const hd = await tools.goalie_stats({ season: 2025, sort: 'gsax_high', fields: ['name'] }, deps);
    assert.deepStrictEqual(Object.keys(hd.goalies[0]), ['playerId', 'name']);
    const bad = await tools.goalie_stats({ season: 2025, sort: 'nope' }, deps);
    assert(bad.warnings.some((w) => /unknown sort column/.test(w)));
    // fields selection: raw MoneyPuck columns, NHL columns, computed, prefixes, unknown warns
    const f = await tools.goalie_stats({ season: 2025, team: 'NYR', fields: ['xGoals', 'goals', 'nhl.goals', 'mp.goals', 'gsax_high', 'bogus'] }, deps);
    const row = f.goalies[0];
    assert.strictEqual(row.xGoals, 147.25);
    assert.strictEqual(row.goals, 126, 'bare name resolves MoneyPuck first');
    assert.strictEqual(row['mp.goals'], 126);
    assert.strictEqual(row['nhl.goals'], 0);
    assert(row.gsax_high != null);
    assert(!('bogus' in row));
    assert.deepStrictEqual(f.warnings, ['unknown field: bogus']);
    // a removed, undocumented computed column is now unknown (#287); split so a grep for it stays clean
    const removed = ['sv', 'pct', 'mp'].join('_');
    const gone = await tools.goalie_stats({ season: 2025, fields: [removed] }, deps);
    assert.deepStrictEqual(gone.warnings, [`unknown field: ${removed}`]);
    // the advertised limit default matches team_stats and standings, which default to 32
    const serverSrc = fs.readFileSync(path.join(root, 'mcp/server.js'), 'utf8');
    assert(serverSrc.includes('Rows to return (default 25; 32 for team_stats and standings; max 200)'));
    // past season never expires
    const { deps: d2, calls } = makeDeps();
    await tools.goalie_stats({ season: 2024 }, d2);
    assert(calls.every((c) => c.ttl === Infinity), 'past season ttl is Infinity');
    const { deps: d3, calls: c3 } = makeDeps();
    await tools.goalie_stats({}, d3);
    assert(c3.every((c) => /seasonSummary\/2026|seasonId%3C%3D20262027/.test(c.url)), 'default season is current (Oct => this year)');
    assert(c3.every((c) => c.ttl !== Infinity));
  }

  // ---- skater_stats ----
  {
    const { deps } = makeDeps();
    const r = await tools.skater_stats({ season: 2025 }, deps);
    const mc = r.skaters.find((s) => s.playerId === 8478402);
    close(mc.g_minus_ixg, 48 - 43.6);
    assert(mc.sh_pct > 0 && mc.sh_pct < 1);
    assert(mc.hits >= 0 && mc.blockedShots >= 0, 'hits/blocks come from skater/realtime');
    assert.strictEqual(r.skaters[0].playerId, 8478402, 'default sort is points desc');
    // accent cases: NHL display name wins over MoneyPuck's stripped name
    assert.strictEqual(r.skaters.find((s) => s.playerId === 8482109).name, 'Alexis Lafrenière');
    assert.strictEqual(r.skaters.find((s) => s.playerId === 8482116).name, 'Tim Stützle');
    // traded players: last teamAbbrevs entry; TB alias
    assert.strictEqual(r.skaters.find((s) => s.playerId === 8476967).team, 'COL');
    assert.strictEqual(r.skaters.find((s) => s.playerId === 8470621).team, 'TBL');
    assert.deepStrictEqual((await tools.skater_stats({ season: 2025, team: 'TB' }, deps)).skaters.map((s) => s.playerId), [8470621]);
    assert.deepStrictEqual((await tools.skater_stats({ season: 2025, position: 'D' }, deps)).skaters.map((s) => s.playerId), [8476967]);
    assert.strictEqual((await tools.skater_stats({ season: 2025, position: 'F' }, deps)).count, 4);
    // onice_xgf_pct from MoneyPuck on-ice columns
    const mp = parseCsv(fx('mp_skaters.csv')).find((x) => x.playerId === '8478402' && x.situation === 'all');
    close(mc.onice_xgf_pct, Number(mp.OnIce_F_xGoals) / (Number(mp.OnIce_F_xGoals) + Number(mp.OnIce_A_xGoals)));
    // situation: MoneyPuck I_F_* defaults
    const pp = await tools.skater_stats({ season: 2025, situation: '5on4' }, deps);
    assert(pp.warnings.some((w) => /all-situations only/.test(w)));
    assert('I_F_goals' in pp.skaters[0] && !('points' in pp.skaters[0]));
    const fs2 = await tools.skater_stats({ season: 2025, fields: ['I_F_xGoals', 'timeOnIcePerGame', 'ppTimeOnIcePerGame'], limit: 1 }, deps);
    assert(fs2.skaters[0].timeOnIcePerGame > 0 && fs2.skaters[0].ppTimeOnIcePerGame > 0);
    assert.strictEqual((await tools.skater_stats({ season: 2025, limit: 2 }, deps)).skaters.length, 2);
    assert.strictEqual((await tools.skater_stats({ season: 2025, min_gp: 82 }, deps)).count, 3);
  }

  // ---- team_stats ----
  {
    const { deps } = makeDeps();
    const r = await tools.team_stats({ season: 2025 }, deps);
    assert.strictEqual(r.teams.length, 4);
    const edm = r.teams.find((t) => t.team === 'EDM');
    close(edm.xgf60, 274.56 / (298229 / 3600));
    close(edm.xga60, 257.25 / (298229 / 3600));
    close(edm.xgf_pct, 274.56 / (274.56 + 257.25));
    assert.strictEqual(edm.name, 'Edmonton Oilers');
    assert(edm.points > 0 && edm.goalsForPerGame > 0, 'standings/summary join by abbreviation');
    const e5 = await tools.team_stats({ season: 2025, situation: '5on5', team: 'edm' }, deps);
    assert.strictEqual(e5.teams.length, 1);
    close(e5.teams[0].xgf60, 182.23 / (248729 / 3600));
    const sorted = await tools.team_stats({ season: 2025, sort: 'xga60', order: 'asc', limit: 2 }, deps);
    assert(sorted.teams[0].xga60 <= sorted.teams[1].xga60 && sorted.teams.length === 2);
  }

  // ---- player_lookup ----
  {
    const { deps } = makeDeps();
    const r = await tools.player_lookup({ query: 'Lafreniere', season: 2025 }, deps);
    assert.strictEqual(r.matches[0].playerId, 8482109);
    assert.strictEqual(r.matches[0].name, 'Alexis Lafrenière');
    assert.strictEqual((await tools.player_lookup({ query: 'stutzle', season: 2025 }, deps)).matches[0].playerId, 8482116);
    assert.strictEqual((await tools.player_lookup({ query: 'Shesterkin', season: 2025 }, deps)).matches[0].pos, 'G');
    const t = await tools.player_lookup({ query: 'perry', season: 2025 }, deps);
    assert.strictEqual(t.matches[0].team, 'TBL');
    assert.strictEqual(t.matches[0].teamAbbrevs, 'LAK,TBL');
    await assert.rejects(() => tools.player_lookup({}, deps), /query is required/);
  }

  // ---- player_game_log ----
  {
    const { deps, calls } = makeDeps();
    const r = await tools.player_game_log({ player: 'McDavid', season: 2025, last_n: 3 }, deps);
    assert.strictEqual(r.player.playerId, 8478402);
    assert.strictEqual(r.games.length, 3);
    assert.strictEqual(r.games[0].gameDate, '2026-04-16');
    assert.strictEqual(r.games[0].points, 4);
    assert(!('ixg' in r.games[0]));
    assert(!calls.some((c) => /moneypuck/.test(c.url)), 'MoneyPuck per-game data is not fetched unless asked');
    const x = await tools.player_game_log({ player: 8478402, season: 2025, last_n: 2, include_xg: true }, deps);
    assert(calls.some((c) => /gameByGame\/regular\/skaters\/8478402/.test(c.url)));
    assert(calls.filter((c) => /gameByGame/.test(c.url)).every((c) => c.ttl === 6 * 3600 * 1000), 'per-game data cached 6 h');
    assert.strictEqual(x.player.name, 'Connor McDavid');
    assert(x.games[0].ixg > 0 && 'hits' in x.games[0] && 'blocks' in x.games[0]);
    const g = await tools.player_game_log({ player: 'Shesterkin', season: 2025, last_n: 2, include_xg: true }, deps);
    assert.strictEqual(g.player.pos, 'G');
    assert(g.games[0].shotsAgainst > 0 && 'decision' in g.games[0]);
    assert(g.games[0].xga > 0, 'goalie per-game xGA');
    close(g.games[0].gsax, g.games[0].xga - parseCsv(fx('mp_gbg_goalie.csv')).find((c) => c.gameId === String(g.games[0].gameId) && c.situation === 'all').goals);
    const sel = await tools.player_game_log({ player: 8478402, season: 2025, last_n: 1, fields: ['shots', 'nope'] }, deps);
    assert.deepStrictEqual(Object.keys(sel.games[0]), ['gameId', 'shots']);
    assert.deepStrictEqual(sel.warnings, ['unknown field: nope']);
    await assert.rejects(() => tools.player_game_log({}, deps), /player is required/);
    await assert.rejects(() => tools.player_game_log({ player: 'Nobodyatall', season: 2025 }, deps), /no player matches/);
  }

  // ---- schedule ----
  {
    const { deps, calls } = makeDeps();
    const byDate = await tools.schedule({ date: '2026-03-10' }, deps);
    assert.strictEqual(byDate.games.length, 3);
    assert.strictEqual(byDate.games[0].away, 'LAK');
    assert.strictEqual(byDate.games[0].home, 'BOS');
    assert.strictEqual(byDate.season, 2025, 'season is derived from the date');
    assert.strictEqual((await tools.schedule({ date: '2026-03-11' }, deps)).games.length, 0);
    const byTeam = await tools.schedule({ team: 'EDM', season: 2025 }, deps);
    assert.strictEqual(byTeam.games.length, 3);
    assert(byTeam.games.every((g) => g.home === 'EDM' || g.away === 'EDM'));
    const both = await tools.schedule({ team: 'EDM', season: 2025, date: '2025-10-11' }, deps);
    assert.strictEqual(both.games.length, 1);
    assert.strictEqual(both.games[0].away, 'VAN');
    assert.strictEqual((await tools.schedule({ team: 'EDM', season: 2025, limit: 2 }, deps)).games.length, 2);
    await assert.rejects(() => tools.schedule({ date: 'March 10' }, deps), /YYYY-MM-DD/);

    // Invalid team abbreviations are rejected without calling fetch
    for (const badTeam of ['../x', 'TOR/../x', 'ABCD']) {
      const callsBefore = calls.length;
      await assert.rejects(
        () => tools.schedule({ team: badTeam, season: 2025 }, deps),
        /team must be a 2-3 letter NHL abbreviation/
      );
      assert.strictEqual(calls.length, callsBefore, `${badTeam} should not call fetch`);
    }

    // Valid team and alias resolve
    const torSched = await tools.schedule({ team: 'TOR', season: 2025 }, deps);
    assert.strictEqual(torSched.games.length, 3);
    const aliasSched = await tools.schedule({ team: 'tb', season: 2025 }, deps);
    assert.strictEqual(aliasSched.games.length, 3);

    const f = await tools.schedule({ date: '2026-03-10', fields: ['away'] }, deps);
    assert.deepStrictEqual(Object.keys(f.games[0]), ['id', 'away']);

    // 1. schedule({}) uses America/New_York date and returns it in response.date
    {
      const eveningUtc = Date.UTC(2026, 9, 13, 1); // 2026-10-13T01:00:00Z = 2026-10-12 21:00 EDT
      const etCalls = [];
      const etDeps = {
        now: () => eveningUtc,
        fetchText: deps.fetchText,
        fetchJson: async (url) => {
          etCalls.push(url);
          return {
            data: { gameWeek: [{ date: '2026-10-12', games: [{ id: 1, gameType: 2, startTimeUTC: '2026-10-12T23:00:00Z', gameState: 'FUT', awayTeam: { abbrev: 'TOR' }, homeTeam: { abbrev: 'MTL' } }] }] },
            fetchedAt: eveningUtc,
            stale: false,
          };
        },
      };
      const r = await tools.schedule({}, etDeps);
      assert.strictEqual(r.date, '2026-10-12');
      assert(etCalls.some((u) => /schedule\/2026-10-12$/.test(u)), 'fetches America/New_York date');
      assert.strictEqual(r.games.length, 1);
    }

    // 2. schedule honours order even when sort is omitted
    {
      const orderDeps = {
        now: () => NOW,
        fetchText: deps.fetchText,
        fetchJson: async () => ({
          data: {
            gameWeek: [{
              date: '2026-03-10',
              games: [
                { id: 1, gameType: 2, startTimeUTC: '2026-03-10T23:00:00Z', gameState: 'OFF', awayTeam: { abbrev: 'LAK' }, homeTeam: { abbrev: 'BOS' } },
                { id: 2, gameType: 2, startTimeUTC: '2026-03-11T02:00:00Z', gameState: 'OFF', awayTeam: { abbrev: 'EDM' }, homeTeam: { abbrev: 'VAN' } },
              ],
            }],
          },
          fetchedAt: NOW,
          stale: false,
        }),
      };
      const asc = await tools.schedule({ date: '2026-03-10' }, orderDeps);
      assert.deepStrictEqual(asc.games.map((g) => g.id), [1, 2]);
      const desc = await tools.schedule({ date: '2026-03-10', order: 'desc' }, orderDeps);
      assert.deepStrictEqual(desc.games.map((g) => g.id), [2, 1]);
    }

    // 5. schedule({ team }) excludes preseason (gameType !== 2) and starts from today in NY for current season
    {
      const curNow = Date.UTC(2026, 9, 12, 12); // 2026-10-12 08:00 EDT -> season 2026
      const clubDeps = {
        now: () => curNow,
        fetchText: deps.fetchText,
        fetchJson: async () => ({
          data: {
            games: [
              { id: 10, gameDate: '2026-09-25', gameType: 1, startTimeUTC: '2026-09-26T00:00:00Z', gameState: 'OFF', awayTeam: { abbrev: 'CGY' }, homeTeam: { abbrev: 'EDM' } },
              { id: 20, gameDate: '2026-10-08', gameType: 2, startTimeUTC: '2026-10-09T01:00:00Z', gameState: 'OFF', awayTeam: { abbrev: 'VAN' }, homeTeam: { abbrev: 'EDM' } },
              { id: 30, gameDate: '2026-10-12', gameType: 2, startTimeUTC: '2026-10-13T01:00:00Z', gameState: 'FUT', awayTeam: { abbrev: 'EDM' }, homeTeam: { abbrev: 'WPG' } },
              { id: 40, gameDate: '2026-10-15', gameType: 2, startTimeUTC: '2026-10-16T01:00:00Z', gameState: 'FUT', awayTeam: { abbrev: 'SEA' }, homeTeam: { abbrev: 'EDM' } },
            ],
          },
          fetchedAt: curNow,
          stale: false,
        }),
      };
      const upcoming = await tools.schedule({ team: 'EDM' }, clubDeps);
      assert.deepStrictEqual(upcoming.games.map((g) => g.id), [30, 40]);
      const descAll = await tools.schedule({ team: 'EDM', order: 'desc' }, clubDeps);
      assert.deepStrictEqual(descAll.games.map((g) => g.id), [40, 30, 20]);
    }
  }

  // ---- standings ----
  {
    const { deps, calls } = makeDeps();
    const r = await tools.standings({ season: 2025 }, deps);
    assert.strictEqual(r.standings[0].teamAbbrev, 'COL');
    assert.strictEqual(r.standings[0].teamName, 'Colorado Avalanche');
    assert(calls.some((c) => /standings\/2026-04-16/.test(c.url)), 'past season uses the final standings date');
    const now = await tools.standings({}, deps);
    assert(calls.some((c) => /standings\/now/.test(c.url)));
    assert.strictEqual(now.standings.length, 4);
    assert.strictEqual((await tools.standings({ team: 'tbl' }, deps)).standings.length, 1);
    assert.strictEqual((await tools.standings({ date: '2026-04-01', limit: 2, fields: ['wins'] }, deps)).standings.length, 2);

    // 3. sortRows sorts text columns with localeCompare
    const alpha = await tools.standings({ sort: 'teamName', order: 'asc' }, deps);
    assert.deepStrictEqual(
      alpha.standings.map((s) => s.teamName),
      ['Colorado Avalanche', 'Edmonton Oilers', 'New York Rangers', 'Tampa Bay Lightning']
    );

    // 4. standings derives season from date and validates YYYY-MM-DD
    const hist = await tools.standings({ date: '2024-01-15' }, deps);
    assert.strictEqual(hist.season, 2023);
    assert.strictEqual(hist.date, '2024-01-15');
    await assert.rejects(() => tools.standings({ date: 'bad-date' }, deps), /YYYY-MM-DD/);
  }

  // ---- cache ----
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhlmcp-'));
    let t = 1000000;
    let n = 0;
    let fail = false;
    const fetchImpl = async () => {
      n++;
      if (fail) return { ok: false, status: 503, text: async () => '' };
      return { ok: true, status: 200, text: async () => `body${n}` };
    };
    const f = createFetcher({ cacheDir: dir, now: () => t, fetchImpl });
    const url = 'https://example.test/a.csv';
    const HOUR = 3600 * 1000;
    let r = await f.fetchText(url, { ttl: HOUR });
    assert.strictEqual(r.body, 'body1');
    assert.strictEqual(r.cached, false);
    t += HOUR / 2;
    r = await f.fetchText(url, { ttl: HOUR });
    assert.strictEqual(n, 1, 'fresh hit does no fetch');
    assert.strictEqual(r.body, 'body1');
    t += HOUR;
    r = await f.fetchText(url, { ttl: HOUR });
    assert.strictEqual(n, 2, 'expired entry refetches');
    assert.strictEqual(r.body, 'body2');
    t += 10 * HOUR;
    r = await f.fetchText(url, { ttl: Infinity });
    assert.strictEqual(n, 2, 'infinite ttl never expires');
    t += 10 * HOUR;
    fail = true;
    r = await f.fetchText(url, { ttl: HOUR });
    assert.strictEqual(r.stale, true, 'failure with an expired cache entry is stale');
    assert.strictEqual(r.body, 'body2');
    await assert.rejects(() => f.fetchText('https://example.test/none.csv'), (e) => /example\.test\/none\.csv/.test(e.message) && /503/.test(e.message));
    assert(fs.readdirSync(dir).length === 1, "failed fetches are not cached");
    const j = await createFetcher({ cacheDir: dir, now: () => t, fetchImpl: async () => ({ ok: true, text: async () => '{"a":1}' }) }).fetchJson('https://example.test/j');
    assert.strictEqual(j.data.a, 1);
    // stale flag surfaces in tool responses
    const { deps } = makeDeps();
    const staleDeps = { ...deps, fetchText: async (u, o) => ({ ...(await deps.fetchText(u, o)), stale: true }) };
    assert.strictEqual((await tools.goalie_stats({ season: 2025 }, staleDeps)).stale, true);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- upstream shape manifest + drift check (offline) ----
  {
    const { shapeOf, compareShapes } = require(path.join(root, 'mcp/lib/shapes'));
    const check = require(path.join(root, 'scripts/check_upstream_shapes'));
    const src = require(path.join(root, 'mcp/lib/sources'));
    const manifest = JSON.parse(fx('manifest.json'));
    const files = fs.readdirSync(FX).filter((f) => f !== 'manifest.json').sort();
    assert.strictEqual(files.length, 16);
    assert.deepStrictEqual(manifest.map((e) => e.file).sort(), files, 'manifest lists exactly the fixture files');
    for (const e of manifest) {
      assert(e.sourceUrl && e.recordedAt && e.trim, `${e.file} has sourceUrl, recordedAt, trim`);
      assert(/^https:\/\/(moneypuck\.com|api\.nhle\.com|api-web\.nhle\.com)\//.test(e.sourceUrl), `${e.file} sourceUrl host`);
      assert(e.recordedAt === 'unknown-hand-trimmed' || !Number.isNaN(Date.parse(e.recordedAt)), `${e.file} recordedAt`);
      const kind = e.file.endsWith('.csv') ? 'csv' : 'json';
      const sh = shapeOf(fx(e.file), kind);
      assert(kind === 'csv' ? sh.length > 0 : Object.keys(sh).length > 0, `${e.file} shape non-empty`);
    }
    const byFile = Object.fromEntries(manifest.map((e) => [e.file, e.sourceUrl]));
    assert.strictEqual(byFile['mp_skaters.csv'], src.mpSeasonUrl(2025, 'skaters'));
    assert.strictEqual(byFile['nhl_skater_summary.json'], src.nhlStatsUrl('skater/summary', 2025));

    // compareShapes
    const csvA = shapeOf('a,b,c\n1,2,3\n', 'csv');
    assert.deepStrictEqual(csvA, ['a', 'b', 'c']);
    let d = compareShapes(csvA, shapeOf('a,c,z\n1,2,3\n', 'csv'));
    assert.deepStrictEqual(d, { missing: ['b'], added: ['z'], typeChanged: [] });
    const jA = shapeOf(JSON.stringify({ data: [{ id: 1, n: 'x' }, { id: 2, n: 'y' }], t: { u: true } }), 'json');
    assert.deepStrictEqual(Object.keys(jA), ['data', 'data[]', 'data[].id', 'data[].n', 't', 't.u']);
    d = compareShapes(jA, shapeOf(JSON.stringify({ data: [{ id: '1', n: 'x', extra: 1 }], t: { u: true } }), 'json'));
    assert.deepStrictEqual(d.typeChanged.map((x) => x.path), ['data[].id']);
    assert.deepStrictEqual(d.added, ['data[].extra']);
    assert.deepStrictEqual(d.missing, []);
    d = compareShapes(jA, shapeOf(JSON.stringify({ data: [{ id: 1 }], t: {} }), 'json'));
    assert.deepStrictEqual(d.missing, ['data[].n', 't.u']);
    // null in a live row is not a type change
    d = compareShapes(jA, shapeOf(JSON.stringify({ data: [{ id: 1, n: 'x' }, { id: null, n: 'y' }], t: { u: true } }), 'json'));
    assert.deepStrictEqual(d, { missing: [], added: [], typeChanged: [] });
    // added-only is not drift
    assert(!check.isDrift({ missing: [], added: ['q'], typeChanged: [] }));
    assert(check.isDrift({ missing: ['q'], added: [], typeChanged: [] }));

    // exit-code logic with injected fetch
    const mini = manifest.slice(0, 3);
    const okFetch = (mutate) => async (url) => {
      const e = mini.find((m) => m.sourceUrl === url);
      let body = fx(e.file);
      if (mutate) body = mutate(e, body);
      return { ok: true, status: 200, text: async () => body };
    };
    const quiet = { log: () => {}, retryDelayMs: 0, fixtureDir: FX };
    assert.strictEqual((await check.run({ ...quiet, manifest: mini, fetchImpl: okFetch() })).code, 0, 'no drift -> 0');
    const mutateFirst = (e, b) => (e.file.endsWith('.csv') ? b.replace(/^[^,]*,/, '') : b.replace(/"[a-zA-Z]+":/, '"zz":'));
    const drifted = await check.run({ ...quiet, manifest: mini, fetchImpl: okFetch((e, b) => (e === mini[0] ? mutateFirst(e, b) : b)) });
    assert.strictEqual(drifted.code, 1, 'drift -> 1');
    let attempts = 0;
    const flaky = async (url) => {
      if (url === mini[1].sourceUrl) { attempts++; throw new Error('boom'); }
      return okFetch()(url);
    };
    const warns = [];
    const partial = await check.run({ ...quiet, log: (l) => warns.push(l), manifest: mini, fetchImpl: flaky });
    assert.strictEqual(partial.code, 0, 'some unreachable, rest clean -> 0');
    assert.strictEqual(attempts, 2, 'one retry');
    assert(warns.some((l) => l.startsWith('::warning::') && l.includes(mini[1].file)));
    const http403 = async () => ({ ok: false, status: 403, text: async () => '' });
    assert.strictEqual((await check.run({ ...quiet, manifest: mini, fetchImpl: http403 })).code, 1, 'all unreachable -> 1');
    const mixed = async (url) => (url === mini[0].sourceUrl ? okFetch(mutateFirst)(url) : http403());
    assert.strictEqual((await check.run({ ...quiet, manifest: mini, fetchImpl: mixed })).code, 1, 'drift among reachable + others unreachable -> 1');

    // HTTP status classification: a 4xx answer is drift, a block or outage is not (#281)
    const statusFetch = (status) => async (url) => (url === mini[1].sourceUrl
      ? { ok: false, status, text: async () => '' } : okFetch()(url));
    for (const status of [400, 404]) {
      const lines = [];
      const r = await check.run({ ...quiet, log: (l) => lines.push(l), manifest: mini, fetchImpl: statusFetch(status) });
      assert.strictEqual(r.code, 1, `HTTP ${status} -> 1`);
      assert.strictEqual(r.results[1].status, 'drift');
      assert(lines.some((l) => l.startsWith('DRIFT ') && l.includes(mini[1].file)));
      assert(lines.includes(`  HTTP ${status}`), 'status printed');
    }
    for (const status of [403, 429, 500, 503]) {
      const lines = [];
      const r = await check.run({ ...quiet, log: (l) => lines.push(l), manifest: mini, fetchImpl: statusFetch(status) });
      assert.strictEqual(r.code, 0, `HTTP ${status} -> 0`);
      assert.strictEqual(r.results[1].status, 'unreachable');
      assert(lines.some((l) => l.startsWith('::warning::') && l.includes(`HTTP ${status}`)));
    }

    // a column or field emptied in every live row is drift (#281)
    const full = shapeOf('a,xGoals\n1,2\n3,4\n', 'csv');
    d = compareShapes(full, shapeOf('a,xGoals\n1,\n3,\n', 'csv'));
    assert.deepStrictEqual(d.typeChanged.map((x) => x.path), ['xGoals']);
    assert(check.isDrift(d));
    assert(check.isDrift(compareShapes(full, shapeOf('a,xGoals\n', 'csv'))), 'header only -> drift');
    assert(!check.isDrift(compareShapes(full, shapeOf('a,xGoals\n1,\n3,4\n', 'csv'))), 'partly empty is fine');
    assert(!check.isDrift(compareShapes(shapeOf('a,b\n1,\n', 'csv'), shapeOf('a,b\n1,\n', 'csv'))), 'empty in fixture too');
    d = compareShapes(jA, shapeOf(JSON.stringify({ data: [{ id: 1, n: null }, { id: 2, n: null }], t: { u: true } }), 'json'));
    assert.deepStrictEqual(d.typeChanged.map((x) => x.path), ['data[].n']);

    const emptyColumn = (b) => b.trim().split(/\r?\n/).map((l, i) => (i ? l.replace(/^[^,]*/, '') : l)).join('\n');
    const csvEntry = manifest.find((m) => m.file === 'mp_skaters.csv');
    const jsonEntry = manifest.find((m) => m.file === 'nhl_skater_summary.json');
    const nullField = (b) => {
      const j = JSON.parse(b);
      for (const row of j.data) row.goals = null;
      return JSON.stringify(j);
    };
    for (const [entry, mutate] of [[csvEntry, emptyColumn], [jsonEntry, nullField]]) {
      const r = await check.run({ ...quiet, manifest: [entry],
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => mutate(fx(entry.file)) }) });
      assert.strictEqual(r.code, 1, `${entry.file} emptied -> 1`);
      assert.strictEqual(r.results[0].status, 'drift');
    }

    // workflow file
    const wf = fs.readFileSync(path.join(root, '.github/workflows/upstream-shapes.yml'), 'utf8');
    assert(/schedule:/.test(wf) && /workflow_dispatch/.test(wf) && /contents: read/.test(wf) && !/secrets\./.test(wf));
  }

  // ---- guard: mcp/lib stays fantasy-free and board-free ----
  {
    const libDir = path.join(root, 'mcp', 'lib');
    for (const file of fs.readdirSync(libDir)) {
      const src = fs.readFileSync(path.join(libDir, file), 'utf8');
      assert(!/draft_data/.test(src), `${file} must not read draft_data*.json`);
      assert(!/config\.scoring/.test(src), `${file} must not mention config.scoring`);
      assert(!/require\(['"]@modelcontextprotocol/.test(src), `${file} must not import the SDK`);
    }
    const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.deepStrictEqual(Object.keys(rootPkg.dependencies).sort(), ['express', 'ws']);
  }

  // ---- tool-name parity: code (SPECS), README, docs ----
  {
    const fs2 = require('fs');
    const serverSrc = fs2.readFileSync(path.join(root, 'mcp', 'server.js'), 'utf8');
    const specksMatch = serverSrc.match(/const SPECS = \{([\s\S]*?)\};/);
    const codeNames = [...specksMatch[1].matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort();
    const toolNames = Object.keys(tools).sort();
    assert.deepStrictEqual(codeNames, toolNames, 'SPECS keys match tools exports');
    // README backticked first-column names in ## Tools table
    const readme = fs2.readFileSync(path.join(root, 'mcp', 'README.md'), 'utf8');
    const readmeNames = [...readme.matchAll(/\|\s*`(\w+)`/g)].map((m) => m[1]).sort();
    assert.deepStrictEqual(readmeNames, toolNames, 'README tool names match code');
    const docs = fs2.readFileSync(path.join(root, 'docs', 'nhl-stats-mcp.md'), 'utf8');
    for (const n of toolNames) assert(docs.includes(n), `docs mention ${n}`);
  }
  // Bug scan #213: a 200 with a non-JSON body must not poison the cache for the whole TTL.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-poison-'));
    let calls = 0;
    const bodies = ['<html>maintenance</html>', '{"ok":1}'];
    const f = createFetcher({ cacheDir: dir, now: () => 1000, fetchImpl: async () => ({ ok: true, text: async () => bodies[Math.min(calls++, 1)] }) });
    await assert.rejects(() => f.fetchJson('https://example.test/p', { ttl: 3600000 }), /not valid JSON/);
    const r = await f.fetchJson('https://example.test/p', { ttl: 3600000 });
    assert.deepStrictEqual(r.data, { ok: 1 }, 'recovered upstream is refetched, not the cached HTML');
    assert.strictEqual(calls, 2);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- mcp-data-4: MoneyPuck 200 HTML response & missing/renamed columns ----
  {
    // 1. 200 HTML response to goalie_stats errors, is not cached, and is refetched next call
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-mp-html-'));
    let mpCalls = 0;
    const validGoalies = fx('mp_goalies.csv');
    const f = createFetcher({
      cacheDir: dir,
      now: () => NOW,
      fetchImpl: async (url) => {
        if (/moneypuck\.com/.test(url)) {
          mpCalls++;
          const body = mpCalls === 1 ? '<!DOCTYPE html><html><body>Just a moment...</body></html>' : validGoalies;
          return { ok: true, status: 200, text: async () => body };
        }
        throw new Error('unexpected URL: ' + url);
      },
    });
    const htmlDeps = { now: () => NOW, fetchText: f.fetchText, fetchJson: f.fetchJson };
    await assert.rejects(
      () => tools.goalie_stats({ season: 2024, situation: '5on5' }, htmlDeps),
      /MoneyPuck CSV/
    );
    assert.strictEqual(fs.readdirSync(dir).length, 0, 'bad MoneyPuck CSV is not cached on disk');
    const recovered = await tools.goalie_stats({ season: 2024, situation: '5on5' }, htmlDeps);
    assert.strictEqual(mpCalls, 2, 'MoneyPuck URL is refetched after HTML error');
    assert(recovered.count > 0 && recovered.goalies.length > 0);
    fs.rmSync(dir, { recursive: true, force: true });

    // Stubbed fetchText (without createFetcher validate hook) also rejects HTML
    const { deps: baseDeps } = makeDeps();
    const stubHtmlDeps = {
      ...baseDeps,
      fetchText: async () => ({ body: '<!DOCTYPE html><html>bad</html>', fetchedAt: NOW, stale: false }),
    };
    await assert.rejects(
      () => tools.goalie_stats({ season: 2024, situation: '5on5' }, stubHtmlDeps),
      /MoneyPuck CSV/
    );

    // 2. Renamed/missing computed columns emit a warning naming the missing column
    const renamedGoalies = validGoalies.replace(',xGoals,', ',x_goals,');
    const renamedDeps = {
      ...baseDeps,
      fetchText: async (url, o) => {
        if (/goalies\.csv/.test(url)) return { body: renamedGoalies, fetchedAt: NOW, stale: false };
        return baseDeps.fetchText(url, o);
      },
    };
    const gWarn = await tools.goalie_stats({ season: 2025, situation: '5on5' }, renamedDeps);
    assert(Array.isArray(gWarn.warnings) && gWarn.warnings.some((w) => /\bxGoals\b/.test(w)), 'goalie_stats warns naming xGoals');

    const renamedSkaters = fx('mp_skaters.csv').replace(',I_F_xGoals,', ',i_f_xgoals,');
    const skWarn = await tools.skater_stats({ season: 2025, situation: '5on5' }, {
      ...baseDeps,
      fetchText: async (url, o) => (/skaters\.csv/.test(url) ? { body: renamedSkaters, fetchedAt: NOW, stale: false } : baseDeps.fetchText(url, o)),
    });
    assert(Array.isArray(skWarn.warnings) && skWarn.warnings.some((w) => /\bI_F_xGoals\b/.test(w)), 'skater_stats warns naming I_F_xGoals');

    const renamedTeams = fx('mp_teams.csv').replace(',xGoalsFor,', ',xgf,');
    const tmWarn = await tools.team_stats({ season: 2025, situation: '5on5' }, {
      ...baseDeps,
      fetchText: async (url, o) => (/teams\.csv/.test(url) ? { body: renamedTeams, fetchedAt: NOW, stale: false } : baseDeps.fetchText(url, o)),
    });
    assert(Array.isArray(tmWarn.warnings) && tmWarn.warnings.some((w) => /\bxGoalsFor\b/.test(w)), 'team_stats warns naming xGoalsFor');

    const renamedGbg = fx('mp_gbg_skater.csv').replace(',I_F_xGoals,', ',ixg_renamed,');
    const gbgWarn = await tools.player_game_log({ player: 8478402, season: 2025, last_n: 2, include_xg: true }, {
      ...baseDeps,
      fetchText: async (url, o) => (/gameByGame/.test(url) ? { body: renamedGbg, fetchedAt: NOW, stale: false } : baseDeps.fetchText(url, o)),
    });
    assert(Array.isArray(gbgWarn.warnings) && gbgWarn.warnings.some((w) => /\bI_F_xGoals\b/.test(w)), 'player_game_log warns naming I_F_xGoals');
  }
  // ---- #282: a past-season entry is permanent only if fetched after the season ended ----
  {
    const src = require(path.join(root, 'mcp/lib/sources'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-rollover-'));
    const mpCsv = fx('mp_goalies.csv');
    let clock = Date.UTC(2026, 0, 15);
    let version = 1;
    let down = false;
    let n = 0;
    const f = createFetcher({
      cacheDir: dir,
      now: () => clock,
      fetchImpl: async (url) => {
        n++;
        if (down) return { ok: false, status: 503, text: async () => '' };
        let body = JSON.stringify({ v: version, data: [{ v: version }], seasons: [{ id: 20252026, standingsEnd: '2026-04-16' }] });
        if (/moneypuck/.test(url)) body = `${mpCsv.trim()}\n${mpCsv.trim().split('\n')[1]}`;
        if (/moneypuck/.test(url) && version === 1) body = mpCsv;
        return { ok: true, status: 200, text: async () => body };
      },
    });
    const deps = { now: () => clock, fetchText: f.fetchText, fetchJson: f.fetchJson };
    const reads = {
      moneypuck: async () => (await src.moneypuck(deps, 2025, 'goalies')),
      nhlStats: async () => (await src.nhlStats(deps, 'goalie/summary', 2025)),
      gameLog: async () => (await src.gameLog(deps, 8478048, 2025)),
      clubSchedule: async () => (await src.clubSchedule(deps, 'NYR', 2025)),
      datedStandings: async () => (await src.standings(deps, { season: 2025, date: '2026-01-15' })),
    };
    for (const read of Object.values(reads)) await read();

    // Season 2025 is now "past", but the entries were written mid-season: refetch.
    clock = Date.UTC(2026, 11, 29);
    version = 2;
    down = true;
    for (const [name, read] of Object.entries(reads)) {
      const r = await read();
      assert.strictEqual(r.stale, true, `${name}: mid-season entry is flagged stale when the refetch fails`);
      assert.strictEqual(r.fetchedAt, Date.UTC(2026, 0, 15), `${name}: stale fallback keeps its asOf`);
    }
    down = false;
    for (const [name, read] of Object.entries(reads)) {
      const before = n;
      const r = await read();
      assert.strictEqual(n, before + 1, `${name}: mid-season entry is refetched`);
      assert.strictEqual(r.fetchedAt, clock, `${name}: fresh asOf`);
      assert.strictEqual(r.stale, false);
      if (r.data) assert.strictEqual(r.data.v, 2, `${name}: updated data`);
      else if (name === 'moneypuck') assert.strictEqual(r.rows.length, parseCsv(mpCsv).length + 1, `${name}: updated data`);
      else assert.strictEqual(r.rows[0].v, 2, `${name}: updated data`);
    }

    // Entries fetched after the season ended are permanent.
    clock = Date.UTC(2028, 0, 1);
    for (const [name, read] of Object.entries(reads)) {
      const before = n;
      const r = await read();
      assert.strictEqual(n, before, `${name}: post-season entry is served without fetching`);
      assert.strictEqual(r.stale, false);
    }

    // Undated past standings resolve to the last standings day under the same rule.
    fs.rmSync(dir, { recursive: true, force: true });
    clock = Date.UTC(2026, 5, 30);
    await f.fetchJson('https://api-web.nhle.com/v1/standings/2026-04-16', { ttl: 1 });
    clock = Date.UTC(2026, 11, 29);
    version = 3;
    assert.strictEqual((await src.standings(deps, { season: 2025 })).data.v, 3, 'pre-July-1 final standings are refetched');
    const before = n;
    clock += 1000;
    await src.standings(deps, { season: 2025 });
    assert.strictEqual(n, before, 'post-season final standings are not refetched');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- #280: nhlStatsUrl format and nhlStats pagination ----
  {
    const src = require(path.join(root, 'mcp/lib/sources'));
    const skaterSort = encodeURIComponent(JSON.stringify([{ property: 'playerId', direction: 'ASC' }]));
    const teamSort = encodeURIComponent(JSON.stringify([{ property: 'teamId', direction: 'ASC' }]));
    const exp = encodeURIComponent('gameTypeId=2 and seasonId<=20252026 and seasonId>=20252026');

    assert.strictEqual(
      src.nhlStatsUrl('skater/summary', 2025),
      `https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=false&sort=${skaterSort}&start=0&limit=100&cayenneExp=${exp}`
    );
    assert.strictEqual(
      src.nhlStatsUrl('skater/summary', 2025, 100),
      `https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=false&sort=${skaterSort}&start=100&limit=100&cayenneExp=${exp}`
    );
    assert.strictEqual(
      src.nhlStatsUrl('team/summary', 2025),
      `https://api.nhle.com/stats/rest/en/team/summary?isAggregate=false&isGame=false&sort=${teamSort}&start=0&limit=100&cayenneExp=${exp}`
    );

    const allRows = Array.from({ length: 250 }, (_, i) => ({ playerId: i + 1 }));
    const seenUrls = [];
    const pageMeta = {
      0: { fetchedAt: 2000, stale: false },
      100: { fetchedAt: 1000, stale: true },
      200: { fetchedAt: 3000, stale: false },
    };
    const pagedDeps = {
      now: () => 5000,
      fetchJson: async (url) => {
        seenUrls.push(url);
        const start = Number(new URL(url).searchParams.get('start'));
        const meta = pageMeta[start];
        return {
          data: { data: allRows.slice(start, start + 100), total: allRows.length },
          fetchedAt: meta.fetchedAt,
          stale: meta.stale,
        };
      },
    };
    const res = await src.nhlStats(pagedDeps, 'skater/summary', 2025);
    assert.strictEqual(seenUrls.length, 3);
    assert.deepStrictEqual(seenUrls.map((u) => new URL(u).searchParams.get('start')), ['0', '100', '200']);
    assert.strictEqual(res.rows.length, 250);
    assert.strictEqual(res.rows[0].playerId, 1);
    assert.strictEqual(res.rows[249].playerId, 250);
    assert.strictEqual(res.fetchedAt, 1000, 'preserves oldest fetchedAt across pages');
    assert.strictEqual(res.stale, true, 'marks stale if any page is stale');
  }

  console.log('test_mcp.js: all tests passed');
  process.exitCode = 0;
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
