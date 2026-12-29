# Audit 262: NHL stats MCP server, data scripts and board shape (#265)

## Summary

Audited by Claude Sonnet 5.6 on 2026-12-29 (commit `0ceb861`). Report only; no product code changed.

- **The MCP server is mostly broken today.** Since some time between 2026-12-15 and 2026-12-21 the NHL stats REST API has rejected our query with HTTP 400. `goalie_stats`, `skater_stats`, `team_stats`, `player_lookup` and name-based `player_game_log` fail (`mcp-data-1`).
- **The check built to catch this passed anyway**, twice: it treats HTTP 400 as "unreachable" and exits 0 (`mcp-data-2`).
- **Old numbers can pass as current.** A season cached mid-year is served forever after September, with no `stale` flag (`mcp-data-3`).
- The data scripts can lose ADP while reporting success (`mcp-data-5`, `mcp-data-6`), and refreshing ADP does not touch the board the app uses when a local board exists (`mcp-data-9`).
- **Is each piece earning its place?** Yes for all of them. The MCP server, both data scripts and the shape check each do a job nothing else does. Little is worth deleting.

## Coverage

| Area | Verdict |
|---|---|
| MCP wiring | No significant problem. Errors come back as `isError` text as described. Minor description mismatches (`mcp-data-7`, `mcp-data-8`). |
| MCP tools | **Broken live**: five of seven fail (`mcp-data-1`). Smaller defects in `schedule` and `standings` (`mcp-data-7`). |
| MCP fetching | Two ways to get wrong numbers silently (`mcp-data-3`, `mcp-data-4`). The CSV memo never hits (`mcp-data-8`). Name matching and stale-on-error behave as documented. |
| Upstream shape check | Catches a renamed CSV column; misses a rejected request and an emptied column (`mcp-data-2`). |
| ADP ingest | Defects (`mcp-data-5`); writes only the sample board (`mcp-data-9`). |
| Rankings import | Silent data loss (`mcp-data-6`). |
| Board shape | Several fields are written and never read; harmless, but undocumented (table below, `mcp-data-8`). |
| Name matching | Three normalizers; two are identical, the importer uses none (`mcp-data-6`). |

### Board fields

Readers were found with `grep -nE "\.FIELD\b|\['FIELD'\]"` over `server.js`, `public/js/*.js`, `yahoo-sync/content.js` and `scripts/mock_draft.js`. "Sample" means the committed `draft_data.json`, whose origin is outside this repo.

| Field | Written by | Read by |
|---|---|---|
| `meta.season`, `meta.source`, `meta.count` | sample, importer | **nothing** |
| `config.league.slots` | sample (importer copies it) | `server.js:43`, `public/js/app.js:1075`, `scripts/mock_draft.js:17`, `test/test_data.js:13` |
| `config.league.teams` | sample (copied) | `scripts/mock_draft.js:18`, `test/test_data.js:14`. The app and server hard-code 8 as the default (`server.js:274`); that belongs to #264. |
| `config.scoring`, `config.weights` | sample (copied) | **nothing** |
| `config.model.*` | sample (copied); ingest sets `adp_source` | **nothing** |
| `id`, `rank`, `n`, `t`, `p`, `posLabel` | sample, importer | engine, server, app |
| `vorp` | sample, importer | engine (`gametheory.js:279`, `:478`) |
| `rawVorp` | sample, importer | engine, only when `vorp` is not a number |
| `adjVorp` | sample, importer | **nothing** (the engine computes its own, `gametheory.js:481`) |
| `dropoff`, `fp` | sample, importer | engine, app |
| `adp.espn`, `adp.average`, `adp.yahoo` | sample, ingest, importer (`yahoo`) | engine `resolveAdp` (`gametheory.js:58`, in that order) |
| `tier`, `fpg` | sample, importer | copied into engine rows (`gametheory.js:448`, `:453`); nothing reads the copy |
| `rawPos`, `prnk`, `gp`, `mark` | sample, importer | **nothing** |

## Findings

"Draft" rows are filed from the drafts file under the same title. Evidence blocks follow the table.

| ID | File:line | Kind | Severity | Evidence | Fix | Acceptance check | Outcome |
|---|---|---|---|---|---|---|---|
| mcp-data-1 | `mcp/lib/sources.js:52` | correctness | high | E1 | Send the query the API now accepts and page through 100 rows at a time | `goalie_stats`, `skater_stats`, `team_stats`, `player_lookup` return rows live; offline test asserts the URL and paging | Draft: "MCP: NHL stats API now rejects our query, so five of the seven tools fail" |
| mcp-data-2 | `scripts/check_upstream_shapes.js:41`, `mcp/lib/shapes.js:32` | correctness | high | E2 | Treat HTTP 4xx (other than 403/429) as drift; flag columns that are empty or null in every row | Injected 400 exits 1; injected all-empty column exits 1; network errors and 403 still warn | Draft: "Weekly upstream check stays green when the NHL API rejects requests or a column is emptied" |
| mcp-data-3 | `mcp/lib/sources.js:28` | correctness | high | E3 | A past-season entry is permanent only if it was fetched after that season ended | Entry fetched in January is refetched after rollover | Draft: "MCP cache serves mid-season numbers as final once the season rolls over" |
| mcp-data-4 | `mcp/lib/sources.js:35`, `mcp/lib/tools.js:148` | correctness | medium | E4 | Reject (and do not cache) a CSV without `playerId`/`team`/`situation` headers; warn when a column a computed field needs is absent | HTML 200 errors and is not cached; renamed `xGoals` produces a warning | Draft: "MCP returns empty or null stats with no warning when MoneyPuck sends a bad response or renames a column" |
| mcp-data-5 | `scripts/ingest_espn_adp.js:25`, `:80` | correctness | medium | E5 | Parse row by row; refuse to write when far fewer players carry ESPN ADP than before | One-row page leaves the file unchanged; a row without a name is skipped | Draft: "ADP ingest can wipe or misassign ESPN ADP and still report success" |
| mcp-data-6 | `scripts/import_rankings_csv.js:16`, `:42`, `:48`, `:62` | correctness | medium | E6 | Reuse the MCP CSV parser (strips BOM), match names with the server's normalizer and team, report unmatched counts | BOM file keeps `rank`; "Stutzle" gets Stützle's ADP; summary names what was lost | Draft: "Rankings import drops ADP and ranks without saying so" |
| mcp-data-7 | `mcp/lib/tools.js:397`, `:411`, `:442`, `:145` | correctness | medium | E7 | Use the Eastern date; honour `order`; sort strings or warn; derive season from `date` | The four E7 cases behave as described | Draft: "MCP schedule and standings: wrong default day, ignored sort order, wrong season label" |
| mcp-data-8 | `mcp/lib/sources.js:30`, `mcp/lib/tools.js:36`, `:165`, `mcp/server.js:21` | delete | low | E8, Delete candidates | Delete the dead memo and counter; fix descriptions; say which `config` blocks are a record only | `npm test` and `npm run smoke:mcp` pass | Draft: "Small clean-ups in the MCP server and board data from the 262 audit" |
| mcp-data-9 | `scripts/ingest_espn_adp.js:4` | design | medium | E5 (case C), reasoned from reading only | See Recommendations | n/a | Recommendation |
| mcp-data-10 | `draft_data.json` player rows | design | low | Board fields table | Drop unread fields from the board format | n/a | Not worth fixing: the sample mirrors the owner's export format, removing fields saves nothing that matters and touches 820 rows, the importer and README |

### Design notes

- **Two CSV parsers** (`scripts/import_rankings_csv.js:12`, `mcp/lib/csv.js:3`). Simpler: the importer requires `mcp/lib/csv.js`. Cost: importer, `test/test_data.js` (imports the importer's `parseCsv`, which would return objects); low risk. Worth it, because the only behaviour difference is the BOM bug. Folded into `mcp-data-6`.
- **Three name normalizers.** `server.js:51` and `scripts/ingest_espn_adp.js:11` give identical output; `mcp/lib/names.js:18` keeps spaces because lookup splits first and last names, so it should stay separate. Simpler: one shared function for the first two and the importer. Cost: small module plus three call sites; low risk. Worth doing when the importer is touched (`mcp-data-6`); not on its own.
- **`fetchBody` in the shape check** duplicates some of `mcp/lib/fetch.js`, on purpose: it must bypass the cache. Keep.
- **Name-keyed board.** The sample has no two players with the same normalized name. With a real pair, ingest and the importer give both the same ADP (last one wins, E6) and `server.js` uses the first row. MCP keys on `playerId` and returns candidates on a tie, which is right. The importer part is in `mcp-data-6`; draft-state keying is the engine and server audits' area.

### E1: NHL stats API rejects the query (mcp-data-1)

`node $TMPDIR/live.js` (calls the real handlers with an empty cache):

```
goalie_stats {"limit":3} ERROR Fetch failed for https://api.nhle.com/stats/rest/en/goalie/summary?limit=-1&cayenneExp=seasonId=20262027%20and%20gameTypeId=2: status 400
skater_stats {"limit":3} ERROR (same, skater/summary)
team_stats {"limit":3} ERROR (same, team/summary)
player_lookup {"query":"McDavid"} ERROR (same, goalie/summary)
player_game_log {"player":"McDavid"} ERROR (same, goalie/summary)
player_game_log {"player":8478402,"last_n":2} OK
goalie_stats {"situation":"5on5","limit":2} OK
standings {"limit":2} OK
schedule {} OK
```

The body is `{"message":"Unsupported request (SEASON)"}`. `skater_stats` and `goalie_stats` still work when `situation` is not `all`; `team_stats` fails for every situation. This form is accepted (all five reports, 200, no field missing or changed type against the fixtures):

```
?isAggregate=false&isGame=false&sort=[{"property":"playerId","direction":"ASC"}]&start=0&limit=100&cayenneExp=gameTypeId=2 and seasonId<=20252026 and seasonId>=20252026
```

(`sort` and `cayenneExp` URL-encoded; `team/summary` sorts on `teamId`.) `limit=-1` now answers `PAGINATION`, and reordering the `cayenneExp` terms answers `CANONICAL_ORDER`, so send exactly that order. `total` was 940 skaters for 2025-26, so paging is required.

### E2: the shape check passes anyway (mcp-data-2)

Weekly runs, from `gh run view <id> --log`: 2026-12-15 `nhl_skater_summary.json ok`; 2026-12-21 and 2026-12-28 `unreachable ... (HTTP 400)`, both runs concluded `success`. A live run on 2026-12-29 printed five such warnings and `exit=0`. Offline (`node $TMPDIR/s.js`, see Scripts):

```
emptied column: {"missing":[],"added":[],"typeChanged":[]}
all-null json field: {"missing":[],"added":[],"typeChanged":[]}
all 5 NHL stats reports HTTP 400 -> exit 0 5 unreachable
```

`docs/nhl-stats-mcp.md` §8.1 and #175 made "unreachable" a warning because runner IPs may be blocked. A 400 is a reply from the server, not a block, so this narrows that rule and does not reverse it. A renamed CSV column is caught: all 34 MoneyPuck columns `tools.js` reads are in the fixture headers.

### E3: mid-season cache becomes permanent (mcp-data-3)

`node $TMPDIR/r.js`: fetch season 2025 in January 2026 (45 games), then again in December 2026 when upstream has 82.

```
Jan 2026 gp 45 2026-01-15T12:00:00.000Z
Dec 2026 gp 45 asOf 2026-01-15T12:00:00.000Z stale undefined
```

`ttlFor` returns `Infinity` once the season is past, whatever the age of the entry. It covers MoneyPuck season files, NHL reports, game logs and club schedules. Only `asOf` hints at it.

### E4: bad MoneyPuck responses become silent empties (mcp-data-4)

```
--- HTML 200 as CSV
{"season":2024,...,"warnings":["official NHL columns ... omitted for situation != all"],"count":0,"goalies":[]} fetches 1
(second call: same result, still 1 fetch)
--- renamed/emptied column
renamed xGoals: [["Bad",null],["Good",null]] warnings (only the situation note)
```

For a past season the HTML page is cached forever. New evidence over bug scan #213 B1, which fixed this for JSON bodies only. With `gsax` null on every row the "default sort by gsax" is just file order.

### E5: ADP ingest (mcp-data-5, mcp-data-9)

The script was copied to `$TMPDIR/ing/scripts/` with a copy of the board, so the real file was not touched.

```
W=$TMPDIR/ing; mkdir -p $W/scripts; cp scripts/ingest_espn_adp.js $W/scripts/
row(){ printf "<tr data-madp='%s' data-yadp='%s' data-eadp='%s'><td><span class=\"d-none d-sm-inline\">%s</span></td></tr>\n" "$@"; }
# A: one-row page
cp draft_data.json $W/; row 1.5 1.6 2.0 "Connor McDavid" > $W/a.html; node $W/scripts/ingest_espn_adp.js $W/a.html
# B: a row with no name span before McDavid's
cp draft_data.json $W/; { printf "<tr data-madp='150.0' data-yadp='150.0' data-eadp='150.0'><td><a>Somebody Else</a></td></tr>\n"; row 1.5 1.6 2.0 "Connor McDavid"; row 3.0 3.0 3.0 "Cale Makar"; } > $W/b.html; node $W/scripts/ingest_espn_adp.js $W/b.html
# C
grep -c draft_data.local scripts/ingest_espn_adp.js
```

```
A: Assigned ESPN ADP to 1 players. ✓ Successfully wrote updated draft_data.json
   with espn adp: 576 / 820 before, 1 / 820 after
B: ✓ Successfully wrote updated draft_data.json
   McDavid adp = { average: 150, espn: 150, yahoo: 1.6 }
C: 0
```

#213 B2 guards only the zero-rows case; a partial or changed page is new. Unmatched players are never listed.

### E6: rankings import (mcp-data-6)

`node $TMPDIR/imp.js` and `node $TMPDIR/s.js`:

```
BOM file: rank = null
renamed FanPts, no Next/ADP: { fp: null, dropoff: null, gp: null, tier: undefined }
VORP "1,204.5" -> null
unterminated quote: players = 1 of 3
import McDavid with trailing space -> { yahoo: 5 }
[ 'Tim Stutzle', 'OTT', {} ]            (board has "Tim Stützle" with espn/average/yahoo ADP)
[ 'Sebastian Aho', 'CAR', { espn: 400 } ]  (board: CAR espn 30, NYI espn 400)
[ 'Sebastian Aho', 'NYI', { espn: 400 } ]
```

Every case ends with "wrote N players". `fp` and `dropoff` feed the engine. `meta.season` is hard-coded (`:62`) and unread.

### E7: schedule and standings (mcp-data-7)

`node $TMPDIR/r.js` with stub data, and a live `schedule {team:"EDM"}`:

```
order desc ids [ 1, 2 ] undefined
now 8pm ET Dec 29 -> [ [ 3, '2026-12-30' ] ] date field null
sort teamName asc [ 'Toronto', 'Boston' ] undefined
standings date 2024-01-15 labelled season 2026
EDM default: count 88 returned 25 first 2026-09-19 type 1 last 2026-11-14
```

- "Today" is the UTC date (`:397`), so from 7 or 8 pm Eastern "who plays tonight?" returns tomorrow.
- `order` does nothing without `sort` (`:411`), though the schema says it defaults to `desc`.
- Sorting on a text column does nothing and warns nothing (`:145`), in every tool.
- `standings` with only `date` labels the result with the current season (`:442`). `date` is also not format-checked, unlike `schedule`.
- With only `team`, the default 25 rows start at preseason and stop in November, so the next game is not in them.

### E8: the parse memo never hits (mcp-data-8)

`parsedCache` is keyed on `deps`, and `track()` builds a new `deps` for every call.

```
parses for 2 identical calls: 2
```

`docs/nhl-stats-mcp.md` §6 says parsed CSVs are memoized per process. They are not.

## Delete candidates

| Candidate | Search | Verdict |
|---|---|---|
| `parsedCache` memo (`mcp/lib/sources.js:30`) | `grep -rn parsedCache mcp test scripts docs README.md` → only `sources.js:30-33`; E8 shows it never hits | Delete (and the §6 sentence) |
| `state.calls` (`mcp/lib/tools.js:36`, `:41`) | `grep -rn "state\.calls" mcp test scripts docs README.md` → only the increment at `tools.js:41` | Delete |
| `sv_pct_mp` (`mcp/lib/tools.js:165`) | `grep -rn sv_pct_mp mcp test scripts docs README.md` → only the definition | Delete: undocumented, not a default, and NHL `savePct` covers it. A caller could still name it in `fields`. |
| `config.scoring`, `config.weights`, `config.model` | Board fields table | Keep as a record; say so |
| Unread player fields and `meta` | Board fields table | Keep (`mcp-data-10`) |

`start.sh` and `.github/` reference none of the above.

## Recommendations

1. **`mcp-data-9`: make ADP refresh reach your real board.** Today `ingest_espn_adp.js` updates only the sample `draft_data.json`. If you use `draft_data.local.json`, the app shows old ADP until you also re-run the rankings import, which copies ADP across. Neither the README "Data note" nor the script output says so, and the README does not mention the importer at all. Option: after writing, have the script print that second step (cheap, changes nothing else). Option: let it also update the local board (one step for you, but a script would then write your private board). I suggest the first.
2. **Rule for unattended checks.** After `mcp-data-2`, a real NHL API change will email you a failed run. That is the intent of #175; the cost is an occasional email for a short upstream fault that returns 4xx.

## Leads checked

| Lead | Result | Evidence |
|---|---|---|
| `config.scoring`, `weights`, `model` look unread | **Confirmed.** Not clear to a reader: README calls it "the 820-player board with league config" and nothing says these blocks only record how values were made. The importer's `meta.source` text is the only mention of scoring. | Board fields table; `grep -nE "\.(scoring|weights|model|replacementMethod|tierK)\b"` over app, server, engine, extension, mock draft: no hits |
| Season `2026-27` hard-coded at `import_rankings_csv.js:55` | **Confirmed** (now `:62`). Harmless today because `meta` is unread; wrong next September. | Source line; `meta` has no reader |
| Duplicate `vorp`/`rawVorp`/`adjVorp`, `pos`/`p`, `posLabel` | **Partly confirmed.** `adjVorp` in the file is unread; `rawVorp` is only a fallback; the importer sets all three equal. `pos` is not in the board: the engine accepts `r.pos` or `r.p` for its own rows and the board's. `posLabel` is read and needed. | Board fields table; `import_rankings_csv.js` `convert` |
| Two CSV parsers differ | **Rejected for quoting and line endings, confirmed for BOM.** Quoted commas, quoted newlines, doubled quotes and CRLF give identical output; only `mcp/lib/csv.js` strips a BOM. Both swallow the rest of the file after an unterminated quote. | E6 and the `imp.js` comparison: `"\uFEFFa,b\n1,2\n"` → importer key `"\uFEFFa"`, MCP key `"a"` |
| Refreshing ADP could update the sample while the app uses the real board | **Confirmed.** `server.js:14` prefers the local file; ingest writes only `draft_data.json`; the importer writes `draft_data.local.json` and refuses the sample. | E5 case C; `mcp-data-9` |

## Prior work read

`docs/nhl-stats-mcp.md`, `mcp/README.md`, `docs/bug-scan/tooling-mcp-2026-12.md`, `docs/drift-audit/mcp.md`, `docs/drift-audit/tooling-mcp-2026-12.md`, and issues #1, #31, #103, #131, #175, #213, #219. None of the "Not confirmed" rows is raised again. `mcp-data-4` and `mcp-data-5` extend #213 B1 and B2 with new repros. Issue search (`gh issue list --state all`, including "PAGINATION OR HTTP 400 OR cayenneExp", "cache season stale", "ADP ingest local board") found no duplicate; #273 (smoke check never calls a tool) is related to `mcp-data-1` but would not have caught a live API change.

## Scripts used

All ran from the repo root with `NHL_MCP_CACHE_DIR` or a `mkdtemp` cache. The server was not started, and neither live data file was read or written.

`live.js`:

```js
const root=process.cwd()+'/mcp/lib/';
const {createFetcher}=require(root+'fetch'); const t=require(root+'tools');
const f=createFetcher({cacheDir:process.env.TMPDIR+'/nhlcache-live'}); const deps={fetchText:f.fetchText,fetchJson:f.fetchJson,now:()=>Date.now()};
(async()=>{ for (const [n,a] of [['goalie_stats',{limit:3}],['skater_stats',{limit:3}],['team_stats',{limit:3}],['player_lookup',{query:'McDavid'}],['player_game_log',{player:'McDavid'}],['player_game_log',{player:8478402,last_n:2}],['goalie_stats',{situation:'5on5',limit:2}],['standings',{limit:2}],['schedule',{}],['schedule',{team:'EDM',limit:3}]]) {
 try{const o=await t[n](a,deps); console.log(n,JSON.stringify(a),'OK',JSON.stringify(o).slice(0,300));}catch(e){console.log(n,JSON.stringify(a),'ERROR',e.message.slice(0,200))} }})();
```

`r.js`:

```js
const root=process.cwd()+'/';
const csv=require(root+'mcp/lib/csv'); const orig=csv.parseCsv; let parses=0; csv.parseCsv=(x)=>{parses++;return orig(x)};
const {createFetcher}=require(root+'mcp/lib/fetch'); const t=require(root+'mcp/lib/tools');
const os=require('os'),fs=require('fs'),path=require('path');
const dir=()=>fs.mkdtempSync(path.join(os.tmpdir(),'c-'));
(async()=>{
 console.log('--- cache freeze across season rollover');
 let now=Date.parse('2026-01-15T12:00:00Z'), gp=45;
 const f=createFetcher({cacheDir:dir(),now:()=>now,fetchImpl:async()=>({ok:true,text:async()=>`playerId,name,team,situation,games_played,goals,xGoals,icetime\n1,A,EDM,5on5,${gp},10,12,3600\n`})});
 const d={fetchText:f.fetchText,fetchJson:f.fetchJson,now:()=>now};
 let o=await t.goalie_stats({season:2025,situation:'5on5'},d); console.log('Jan 2026 gp',o.goalies[0].games_played,o.asOf);
 gp=82; now=Date.parse('2026-12-29T12:00:00Z');
 o=await t.goalie_stats({season:2025,situation:'5on5'},d); console.log('Dec 2026 gp',o.goalies[0].games_played,'asOf',o.asOf,'stale',o.stale);
 console.log('--- HTML 200 as CSV');
 let calls=0; const h=createFetcher({cacheDir:dir(),fetchImpl:async()=>{calls++;return{ok:true,text:async()=>'<!DOCTYPE html>\n<html><body>Just a moment...</body></html>'}}});
 const hd={fetchText:h.fetchText,fetchJson:h.fetchJson,now:()=>Date.now()};
 for(let i=0;i<2;i++){o=await t.goalie_stats({season:2024,situation:'5on5'},hd);console.log(JSON.stringify(o),'fetches',calls)}
 console.log('--- renamed/emptied column');
 const mk=(body)=>({fetchText:async()=>({body,fetchedAt:0,stale:false}),now:()=>Date.parse('2026-12-29T12:00:00Z')});
 o=await t.goalie_stats({situation:'5on5'},mk('playerId,name,team,situation,games_played,goals,x_goals,icetime\n1,Bad,EDM,5on5,9,30,10,3600\n2,Good,EDM,5on5,9,5,20,3600\n'));
 console.log('renamed xGoals:',JSON.stringify(o.goalies.map(g=>[g.name,g.gsax])),'warnings',JSON.stringify(o.warnings));
 console.log('--- string sort / schedule order');
 const sd={fetchJson:async()=>({fetchedAt:0,data:{gameWeek:[{date:'2026-12-29',games:[{id:1,startTimeUTC:'2026-12-30T00:00:00Z'},{id:2,startTimeUTC:'2026-12-30T03:00:00Z'}]},{date:'2026-12-30',games:[{id:3,startTimeUTC:'2026-12-31T00:00:00Z'}]}]}}),now:()=>Date.parse('2026-12-30T01:00:00Z')};
 o=await t.schedule({date:'2026-12-29',order:'desc'},sd); console.log('order desc ids',o.games.map(g=>g.id),o.warnings);
 o=await t.schedule({},sd); console.log('now 8pm ET Dec 29 ->',o.games.map(g=>[g.id,g.gameDate]),'date field',o.date);
 const st={fetchJson:async(u)=>({fetchedAt:0,data:{standings:[{teamAbbrev:{default:'TOR'},teamName:{default:'Toronto'},points:10},{teamAbbrev:{default:'BOS'},teamName:{default:'Boston'},points:5}]}}),now:sd.now};
 o=await t.standings({sort:'teamName',order:'asc'},st); console.log('sort teamName asc',o.standings.map(s=>s.teamName),o.warnings);
 o=await t.standings({date:'2024-01-15'},st); console.log('standings date 2024-01-15 labelled season',o.season);
 console.log('--- CSV memo');
 parses=0; const m=mk('playerId,situation,games_played\n1,5on5,1\n'); await t.goalie_stats({situation:'5on5'},m); await t.goalie_stats({situation:'5on5'},m); console.log('parses for 2 identical calls:',parses);
})();
```

`s.js`:

```js
const root=process.cwd()+'/';const fs=require('fs');const {shapeOf,compareShapes}=require(root+'mcp/lib/shapes');const {run}=require(root+'scripts/check_upstream_shapes');
const {convert}=require(root+'scripts/import_rankings_csv');
(async()=>{
const f='playerId,xGoals,goals\n1,12.5,10\n';console.log('emptied column:',JSON.stringify(compareShapes(shapeOf(f,'csv'),shapeOf('playerId,xGoals,goals\n1,,10\n','csv'))));
console.log('all-null json field:',JSON.stringify(compareShapes(shapeOf({data:[{savePct:0.9}]},'json'),shapeOf({data:[{savePct:null}]},'json'))));
const r=await run({manifest:JSON.parse(fs.readFileSync(root+'test/fixtures/mcp/manifest.json')),log:()=>{},retryDelayMs:0,fetchImpl:async(u)=>u.includes('stats/rest')?{ok:false,status:400}:{ok:true,text:async()=>fs.readFileSync(root+'test/fixtures/mcp/'+JSON.parse(fs.readFileSync(root+'test/fixtures/mcp/manifest.json')).find(e=>e.sourceUrl===u).file,'utf8')}});
console.log('all 5 NHL stats reports HTTP 400 -> exit',r.code,r.results.filter(x=>x.status==='unreachable').length,'unreachable');
const base={config:{},players:[{n:'Tim Stützle',adp:{espn:20,average:21,yahoo:19}},{n:'Sebastian Aho',adp:{espn:30}},{n:'Sebastian Aho',adp:{espn:400}}]};
const h='Rank,Player,Team,Pos,VORP,ADP\n';
console.log(convert(h+'1,Tim Stutzle,OTT,C,5,\n2,Sebastian Aho,CAR,C,4,\n3,Sebastian Aho,NYI,D,1,\n',base).players.map(p=>[p.n,p.t,p.adp]));
const Q='isAggregate=false&isGame=false&sort='+encodeURIComponent('[{"property":"playerId","direction":"ASC"}]')+'&start=0&limit=100&cayenneExp='+encodeURIComponent('gameTypeId=2 and seasonId<=20252026 and seasonId>=20252026');
for(const [rep,file] of [['skater/summary','skater_summary'],['skater/realtime','skater_realtime'],['skater/timeonice','skater_timeonice'],['goalie/summary','goalie_summary'],['team/summary','team_summary']]){
 const q=rep.startsWith('team')?Q.replace('playerId','teamId'):Q;const res=await fetch(`https://api.nhle.com/stats/rest/en/${rep}?${q}`);const j=await res.json();
 const d=compareShapes(shapeOf(fs.readFileSync(root+`test/fixtures/mcp/nhl_${file}.json`,'utf8'),'json'),shapeOf(j,'json'));console.log(rep,res.status,'total',j.total,'rows',j.data&&j.data.length,'missing',d.missing.length,'typeChanged',d.typeChanged.length)}
})();
```

`imp.js`:

```js
const root=process.cwd()+'/';const {convert,parseCsv}=require(root+'scripts/import_rankings_csv');const mcp=require(root+'mcp/lib/csv').parseCsv;const fs=require('fs');
const base=require(root+'draft_data.json');const h='Rank,Player,Team,Pos,Tier,PosRank,VORP,Next,FanPts,FP/GP,GP,ADP,Mark\n';
const nm=new Map();for(const p of base.players){const k=p.n.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');nm.set(k,(nm.get(k)||[]).concat(p.n))}
console.log('duplicate names on sample board:',[...nm.values()].filter(v=>v.length>1));
const acc=base.players.find(p=>/[^\x00-\x7f]/.test(p.n));console.log('accented on board:',acc&&acc.n,acc&&acc.adp);
const bare=(acc?acc.n:'Connor McDavid').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
console.log('import unaccented ->',convert(h+`1,${bare},X,C,1,C1,10,1,100,1,80,5,\n`,base).players[0].adp);
console.log('import McDavid with trailing space ->',convert(h+'1,Connor McDavid ,EDM,C,1,C1,10,1,100,1,80,5,\n',base).players[0].adp);
let p=convert('\uFEFF'+h+'1,Connor McDavid,EDM,C,1,C1,10,1,100,1,80,5,\n',base).players[0];console.log('BOM file: rank =',p.rank);
p=convert('Rank,Player,Team,Pos,VORP,Fan Pts\n1,Connor McDavid,EDM,C,10,100\n',base).players[0];console.log('renamed FanPts, no Next/ADP:',{fp:p.fp,dropoff:p.dropoff,gp:p.gp,tier:p.tier});
p=convert(h+'1,Connor McDavid,EDM,C,1,C1,"1,204.5",1,100,1,80,5,\n',base).players[0];console.log('VORP "1,204.5" ->',p.vorp);
const bad=h+'1,A,EDM,C,1,C1,10,1,100,1,80,5,"oops\n2,B,EDM,C,1,C2,9,1,90,1,80,6,\n3,C,EDM,C,1,C3,8,1,80,1,80,7,\n';console.log('unterminated quote: players =',convert(bad,base).players.length,'of 3');
for(const s of ['a,b\r\n"x,y","l1\nl2"\r\n','\uFEFFa,b\n1,2\n','a,b\n"say ""hi""",2']){const r=parseCsv(s);const o=r.slice(1).map(x=>Object.fromEntries(r[0].map((k,i)=>[k,x[i]])));console.log(JSON.stringify(s),'importer',JSON.stringify(o),'mcp',JSON.stringify(mcp(s)))}
const {normalize}=require(root+'mcp/lib/names');const sn=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
for(const s of ['Tim Stützle','T.J. Oshie','J.T. Miller','Pierre-Luc Dubois',"Ryan O’Reilly",'Martin Fehérváry','Anton Forsberg Jr.','Nils Åman','Mats Zuccarello','Nils Höglander','Jesper Fast','Sebastian Aho'])console.log(s,'| server/ingest',sn(s),'| mcp',normalize(s))
```
