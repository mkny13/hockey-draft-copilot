// One function per upstream. All take `deps` ({ fetchText, fetchJson, now }) so tests
// can inject fixtures. Only Node built-ins are used.
const { parseCsv, parseCsvHeader } = require('./csv');

const MP_BASE = 'https://moneypuck.com/moneypuck/playerData';
const NHL_STATS = 'https://api.nhle.com/stats/rest/en';
const NHL_WEB = 'https://api-web.nhle.com/v1';
const HOUR = 3600 * 1000;
const MP_TTL = 6 * HOUR;
const NHL_TTL = 1 * HOUR;

const SOURCE = 'MoneyPuck.com (xG), NHL.com (official stats)';

// `season` is the start year; the default is this year from September on, else last year.
function currentSeason(now) {
  const d = new Date(now());
  return d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
}

function nyDate(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now()));
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function resolveSeason(season, deps) {
  if (season == null || season === '') return currentSeason(deps.now);
  const n = Number(season);
  if (!Number.isInteger(n) || n < 1917 || n > 2100) throw new Error(`invalid season: ${season} (use the start year, e.g. 2025 for 2025-26)`);
  return n;
}

const seasonId = (season) => `${season}${season + 1}`;
// A past season's numbers are final only if fetched after it ended (1 July).
const seasonEnd = (season) => Date.UTC(season + 1, 6, 1);
const finalFor = (season) => ({ ttl: Infinity, minFetchedAt: seasonEnd(season) });
const ttlFor = (season, base, deps) => (season < currentSeason(deps.now) ? finalFor(season) : { ttl: base });

function validateMpCsv(url, body) {
  const cols = new Set(parseCsvHeader(body));
  if (!cols.has('situation') || (!cols.has('playerId') && !cols.has('team'))) {
    const e = new Error(`Fetch failed for ${url}: response was not a valid MoneyPuck CSV (missing key headers)`);
    e.url = url;
    throw e;
  }
}

async function csvRows(deps, url, cache) {
  const r = await deps.fetchText(url, { ...cache, validate: (body) => validateMpCsv(url, body) });
  validateMpCsv(url, r.body);
  return { rows: parseCsv(r.body), fetchedAt: r.fetchedAt, stale: r.stale };
}

// URL builders (shared with scripts/check_upstream_shapes.js and the fixture manifest).
const mpSeasonUrl = (season, file) => `${MP_BASE}/seasonSummary/${season}/regular/${file}.csv`;
const mpGameByGameUrl = (playerId, kind) => `${MP_BASE}/careers/gameByGame/regular/${kind}/${playerId}.csv`;
const nhlStatsUrl = (report, season, start = 0) => {
  const sid = seasonId(season);
  const sortProp = report === 'team/summary' ? 'teamId' : 'playerId';
  const sort = encodeURIComponent(JSON.stringify([{ property: sortProp, direction: 'ASC' }]));
  const exp = encodeURIComponent(`gameTypeId=2 and seasonId<=${sid} and seasonId>=${sid}`);
  return `${NHL_STATS}/${report}?isAggregate=false&isGame=false&sort=${sort}&start=${start}&limit=100&cayenneExp=${exp}`;
};
const webUrl = (pathPart) => `${NHL_WEB}/${pathPart}`;

function moneypuck(deps, season, file) {
  return csvRows(deps, mpSeasonUrl(season, file), ttlFor(season, MP_TTL, deps));
}

function moneypuckGameByGame(deps, playerId, kind) {
  return csvRows(deps, mpGameByGameUrl(playerId, kind), { ttl: MP_TTL });
}

async function nhlStats(deps, report, season) {
  const cache = ttlFor(season, NHL_TTL, deps);
  const rows = [];
  let start = 0;
  let fetchedAt = null;
  let stale = false;
  for (;;) {
    const r = await deps.fetchJson(nhlStatsUrl(report, season, start), cache);
    if (r.fetchedAt != null && (fetchedAt == null || r.fetchedAt < fetchedAt)) fetchedAt = r.fetchedAt;
    if (r.stale) stale = true;
    const pageRows = (r.data && r.data.data) || [];
    if (pageRows.length === 0) break;
    rows.push(...pageRows);
    const total = r.data && typeof r.data.total === 'number' ? r.data.total : pageRows.length;
    start += pageRows.length;
    if (rows.length >= total) break;
  }
  return { rows, fetchedAt, stale };
}

async function webJson(deps, pathPart, cache) {
  const r = await deps.fetchJson(webUrl(pathPart), cache);
  return { data: r.data, fetchedAt: r.fetchedAt, stale: r.stale };
}

const gameLog = (deps, playerId, season) =>
  webJson(deps, `player/${playerId}/game-log/${seasonId(season)}/2`, ttlFor(season, NHL_TTL, deps));

const landing = (deps, playerId) => webJson(deps, `player/${playerId}/landing`, { ttl: NHL_TTL });

// Past seasons resolve to their last standings day via standings-season (a later date returns empty).
async function standings(deps, { date, season }) {
  const cur = currentSeason(deps.now);
  const past = season != null && season < cur;
  if (date) return webJson(deps, `standings/${date}`, past ? finalFor(season) : { ttl: NHL_TTL });
  if (past) {
    const list = await webJson(deps, 'standings-season', { ttl: NHL_TTL });
    const s = (list.data.seasons || []).find((x) => x.id === Number(seasonId(season)));
    if (!s) throw new Error(`no standings for season ${season}`);
    return webJson(deps, `standings/${s.standingsEnd}`, finalFor(season));
  }
  return webJson(deps, 'standings/now', { ttl: NHL_TTL });
}

const schedule = (deps, date) => webJson(deps, `schedule/${date}`, { ttl: NHL_TTL });

const clubSchedule = (deps, team, season) =>
  webJson(deps, `club-schedule-season/${team}/${seasonId(season)}`, ttlFor(season, NHL_TTL, deps));

module.exports = {
  SOURCE, currentSeason, nyDate, resolveSeason, moneypuck, moneypuckGameByGame, nhlStats,
  gameLog, landing, standings, schedule, clubSchedule,
  mpSeasonUrl, nhlStatsUrl,
};
