# Audit 262: app and server use of the engine, and where league rules come from

Issue #264, part of #262. Audited by **Claude Sonnet 5.6** at commit `4ba3600` (the audited files are unchanged since `7e23c9e`; line numbers match).
Report only: no code, tests or other docs changed. Repros ran on scratch copies under `$TMPDIR`; the live state file and local board were never read or written.

## Summary

The basic wiring is sound. The server and the app pass the engine the same nine options, pick recording and state handling hold up, and evaluating once on the server (HUD) and once in the browser (full table) is justified.

The weak part is league rules. They are **not** read from data everywhere:

- `config.league.teams` is ignored by the server and app, which start at 8 (`app-server-1`), although `README.md:181` says to set it.
- A slot count of 0 becomes the default, and `LW`/`RW`/`W` slots are dropped (`app-server-2`).

Three other defects show up during an ordinary 8-team draft or development: the head-to-head comparator goes blank while the HUD gives a verdict (`app-server-3`), the history "×" button can delete the wrong pick (`app-server-4`), and the strategy check does not run the configuration the live app runs (`app-server-5`).

## Coverage

| Item | Verdict |
|---|---|
| Engine calls | **No significant problem** in the options. `server.js:437` (`evaluateBoard`) and `app.js:428` pass the same nine keys (`currentPick, slot, teams, stdDev, drafted, mine, rosterCounts, rosterLimits, pickHistory`), and both build `rosterCounts` with `getRosterCounts(pickHistory, rosterLimits)` (`server.js:444`, `app.js:419`). `getPickDetails` (`server.js:581`, `695`) uses state teams. `gradeDraft` (`server.js:745`) is passed two options it ignores (`app-server-11`). `getFlexUsed` (`app.js:1067`) is display only. `comparePlayersGameTheory` (`app.js:835`) reuses the rows' calibrated survival, so it matches the HUD, except when the pair is not selectable (`app-server-3`). `roundSurvivalProbabilities` (`app.js:1304`) has no calibration and fixed rounds (`app-server-7`, `-8`). |
| Duplicated evaluation | **Justified.** The content script cannot show the server's board without the server evaluating, and the app needs all 820 rows, which are too much to broadcast. Both run one engine on one state. One edge: the server caches the board at boot while the browser re-reads it (`app-server-13`). |
| League rules | **Significant problems** (`app-server-1`, `-2`, `-6`). Table below. |
| Draft state | **No significant problem.** `revision` and `bootId` are needed to reject late responses (#72). `sanitizeLoadedState`, `makeDefaultState`, atomic `saveState` and `bumpState` each do one job. `drafted`/`mine` duplicate `pickHistory`; deriving them would change the engine's input shape for no visible gain. `retiredBoots` overlaps the start-time comparison in `isStaleState` but is harmless. `resetId` has no reader (`app-server-11`). |
| Pick endpoints | One real defect in `/api/undo` (`app-server-4`). `/api/pick` and `/api/repair-pick` repeat the name lookup, duplicate check, entry build and commit sequence, but their differences (manual ownership, counter, status on duplicate) are intentional and tested. Not worth merging. |
| Settings and report endpoints | `/api/settings` accepts a `rosterLimits` nobody sends and that does not survive a restart (`app-server-10`). `/api/report` returns a `meta` block nobody reads (`app-server-11`). `/api/state`, `/api/evaluation`, `/draft_data.json`: no significant problem. |
| App state and rendering | `applyServerState`/`isStaleState`/`recomputeAndRender` are sound. Game rules in the app are limited to the roster card "capped" text and the slot total; both are wrong only in the cases in `app-server-2`. Comparator (`app-server-3`) and a keyboard shortcut (`app-server-9`). |

### League rules

"Server limits" means `leagueRosterLimits()` (`server.js:42-49`), stored as `state.rosterLimits` and passed to the engine by both sides.

| Rule | Defined | Read | Fallback or literal that can override |
|---|---|---|---|
| C, F, D, G slots | `config.league.slots` | server limits; `mock_draft.js:23,29`; app slot total `app.js:1075-1076` | `\|\| 3/5/4/2` on the server, **also for 0**. Engine: `limits[p] \|\| 4` (`gametheory.js`, diminishing and UTIL), `limits.C \|\| 3` (tally, grader), whole-object defaults in `evaluateBoard` (C2 F6 D6 G2), `computeDraftPhase`, `gradeDraft`, `getRosterCounts` (C3 F5 D4 G2). App card `limits[p] \|\| 4` (`app.js:997`). `mock_draft.js` has none. |
| UTIL, BN | `config.league.slots` | server limits (`UTIL`, `FLEX = UTIL + BN`); `mock_draft.js`; app total | `\|\| 0`. |
| LW, RW, W | `config.league.slots` (all 0 on the sample board) | app total `app.js:1076`; `mock_draft.js:22` (round count only) | **Dropped** from both sets of limits. |
| Team count | `config.league.teams` | `mock_draft.js:21`, `test/test_data.js:14` only | Server `teams: 8` (`server.js:274`), app `8` (`app.js:27,405`), engine `\|\| 8`, `index.html:53` preselects 8. Saved state and the header select override. |
| Rounds | not stored; sum of slots | engine `computeDraftPhase` (C+F+D+G+FLEX); `mock_draft.js:22` (sum of every slot) | The two sums differ when LW/RW/W are non-zero. Monte Carlo modal targets rounds 3, 4, 5 literally (`app.js:1247`). |
| Draft slot | user setting | server state, app, engine, `mock_draft.js --slot` | Default 8 (recorded decision, #219) in `server.js:273`, `app.js:26,404`, engine. `index.html:38` preselects 5 and `:63` shows "Pick #5" until state loads. |
| Board text | `index.html` | replaced on first render | Placeholders `0 / 18`, `0 / 3`, `0 / 5`, `806 players`. |

## Findings

"Repro" letters refer to the appendix.

| ID | File:line | Kind | Severity | Evidence | Fix | Acceptance check | Outcome |
|---|---|---|---|---|---|---|---|
| app-server-1 | `server.js:271-281`, `public/js/app.js:27,405` | correctness | medium | Repro A: 12-team board gives `teams 8 slot 8`; a reported round 2 pick 3 is filed as #11, not #15 | Default `teams` from `config.league.teams` (clamp the default slot to it) | New server on a 12-team board has `teams: 12` | Draft: "Team count in the board file is ignored: the server always starts at 8 teams" |
| app-server-2 | `server.js:42-49`, `public/js/app.js:997,1075-1077` | correctness | medium | Repro B: C0 board gets `C:3` (25 spots, board has 22); LW2 RW2 F0 gets `F:5`, `UTIL 0` (17 spots, board has 16). `app.js:1077` shows 18 if config is missing | One limits helper that keeps 0, folds LW/RW/W into F, and is shared with `mock_draft.js` | Both Repro B boards give a roster size equal to the slot sum, and a C0 roster has no C must-fill | Draft: "Roster limits: a 0 slot becomes the default and LW/RW/W slots are dropped" |
| app-server-3 | `public/js/app.js:767-802` | correctness | medium | Repro E: pick 51, engine matchup Rantanen/Crosby (Crosby is row 45); app select B is empty and shows "Select two distinct players"; HUD shows the verdict. 13 of 169 evaluated picks in an ADP-order draft | Always add the two matchup players to the options | At that state both selects are filled and the verdict equals the HUD's | Draft: "Comparator goes blank when the top matchup is past the first 40 board rows" |
| app-server-4 | `server.js:630-639`, `public/js/app.js:642,1044-1061` | correctness | medium | Repro D: two entries at #1; removing by number (what "×" on the newer row sends) deletes McDavid, not MacKinnon | Send the name with the number; match both | "×" on either duplicate removes that row's player | Draft: "Removing a history entry with a repeated pick number deletes the other pick" |
| app-server-5 | `scripts/mock_draft.js:107-110` | correctness | medium | Repro F: no `pickHistory` is passed, so `calibrateRoom` never runs; passing it changes the 8-slot table (engine points lower in 6 of 8 slots, slot 5 rank 1.0 to 1.3) | Pass `pickHistory: history`; refresh the numbers in `README.md` | The strategy check passes the same option keys as the server | Draft: "Strategy check runs without the room calibration the live app uses" |
| app-server-6 | `public/index.html:33-57` | correctness | low | Repro E: teams 14 slot 14 and teams 16 slot 13 leave "My Slot" blank; a 7-team state leaves "Teams" blank | Build both selects from state (slot 1..teams) | Every accepted teams/slot pair shows in the header | Draft: "My Slot stops at 12 while Teams goes to 16" |
| app-server-7 | `public/js/app.js:1247` | design | low | Repro E: at pick 41 of 176 all three rows say "Round already passed" | Target my next three rounds | n/a | Recommendation |
| app-server-8 | `public/js/app.js:1304-1312` | design | low | Repro G: Oettinger to pick 40, board 92%, Monte Carlo 100%; the modal passes no `pickHistory` | Apply room calibration or say so in the modal | n/a | Recommendation |
| app-server-9 | `public/js/app.js:1562` | correctness | low | Repro H: Cmd+U is swallowed and posts `/api/undo` | Require no modifier for `u` | Cmd+U does not call `/api/undo`; `u` and Cmd+Z still do | Draft (grouped): "App and server clean-ups from the 262 audit" |
| app-server-10 | `server.js:774-797,807,827-829` | delete | low | Repro C: POSTed `C:5` survives reset and is saved, then reverts to 2 on restart; no sender (D1) | Remove `rosterLimits` from `/api/settings`, which also matches the comment at `server.js:343` | `rosterLimits` in a POST is ignored | Draft (grouped): "App and server clean-ups from the 262 audit" |
| app-server-11 | `server.js:280,315,745-759`, `public/js/app.js:29,149-152,387,395` | delete | low | D2 to D4 | Delete the unread values | `npm test` passes | Draft (grouped): "App and server clean-ups from the 262 audit" |
| app-server-12 | `server.js:552-724` | design | low | reasoned from reading only | A shared commit helper for the five mutating routes | n/a | Not worth fixing: five short, identical four-line sequences, already tested |
| app-server-13 | `server.js:23-36` | correctness | low | Repro I: board edited while running; the app is served the new names, the HUD still recommends the old one | Re-read on file change | n/a | Not worth fixing: the board is re-imported before a draft, and a restart clears it |

### Design notes

- **`app-server-2`:** simpler alternative is one exported helper (in `gametheory.js`, so server, mock draft and tests share it). Cost: `server.js`, `scripts/mock_draft.js`, `public/js/app.js`, `public/js/gametheory.js` (its `|| 3`/`|| 4` fallbacks must accept 0), tests in `test_server.js` and `test_gametheory.js`. Low risk on the current board, where the numbers do not change. Worth it because `README.md:5` promises other shapes.
- **`app-server-7`:** cost: `app.js`, `index.html` text, one app test. Low risk. Worth it.
- **`app-server-8`:** cost: `gametheory.js` (Monte Carlo needs a per-position shift), tests. Medium risk. Only worth it if the owner relies on the modal.
- **`app-server-10`:** cost: `server.js`, and the `rosterLimits` assertions in `test/test_server.js` (about lines 461-530), which the fix issue must explicitly allow removing. Low risk. Worth it.
- **`app-server-12`:** see the table.

## Delete candidates

| Candidate | Search that shows nothing uses it |
|---|---|
| `rosterLimits` in `/api/settings` | D1: `grep -rn rosterLimits yahoo-sync public/js/app.js public/js/bookmarklet.js public/index.html start.sh .github README.md AGENTS.md docs/*.md` finds only the app reading state. The only senders are in `test/test_server.js`. `yahoo-sync/content.js:1004` sends `currentPick` only. |
| `resetId` (state field and `RESET` payload) | D2: `grep -rn resetId server.js public yahoo-sync scripts test README.md AGENTS.md`: written in `server.js`; read only by `test/test_server.js:1082-1084`. `test_sync.js` sends it in a fake message that `content.js` ignores. |
| `/api/report` `meta`; `slot`/`teams` passed to `gradeDraft` | D3: `grep -rnE "\.meta\b\|generatedAt" server.js public/js yahoo-sync test scripts` finds no reader (`content.js` hits are a different `meta`). `normalizeGradeDraftOptions` returns only `rosterLimits`; the report is identical with and without the two options (Repro, "grader options"). |
| `isInit` parameter; `msg.evaluation` integrity fallback; literal `rosterLimits` default with `LW`/`RW` | D4: `isInit` is never read inside `isStaleState`. Every server message carries `state.pickHistoryIntegrity` (refreshed at boot and on each mutation), so the fallback at `app.js:149-152` cannot fire. `applyServerState` replaces the default at `app.js:29` before the first render. No test exercises the fallback. |

`stdDev` in `/api/settings` also has no sender (D5) but is a tuning knob, so it is under Recommendations.

## Recommendations

These change what the owner sees or a recorded choice, so they are not drafted.

1. **Monte Carlo rounds (`app-server-7`).** Rounds 3, 4, 5 were requested in #4. Switching to "my next three rounds" would make the modal useful for the whole draft instead of the first 40 picks or so; you lose the fixed early-round view once those rounds have passed, which shows nothing anyway.
2. **Monte Carlo and room habits (`app-server-8`).** The modal and the board can give different odds for the same player once 20 opponent picks are in. Calibrating the modal would make them agree; the cost is more engine code for a side screen.
3. **`stdDev` setting.** Nothing in the app or extension sets it. Keep it for hand tuning with `curl`, or remove it to shrink the API.
4. **`/api/evaluation`.** Only tests and docs use it (the HUD gets evaluations over the WebSocket). It is cheap, documented in `AGENTS.md` and useful for debugging: keep.

## Leads checked

| Lead | Verdict | Evidence |
|---|---|---|
| `makeDefaultState` hard-codes `teams: 8`, `slot: 8` | **Confirmed** for teams; the slot default is a recorded decision | Repro A. Workaround: the header "Teams" select, which persists. |
| `leagueRosterLimits` turns 0 into the default and ignores LW/RW/W | **Confirmed** | Repro B |
| `app.js:1077` shows 18 spots when config is missing; league has 22 | **Confirmed as a literal**, but only reachable if the board has no `config.league.slots`, where the server limits are also wrong | reasoned from reading only; folded into `app-server-2` |
| `app.js:26-27,404-405` repeat the default 8 | **Rejected** as a defect: the server always sends both values, so the fallbacks never decide anything | reasoned from reading only |
| `/api/settings` can change `rosterLimits`; does it survive a restart, does anything use it | **Confirmed**: it does not survive a restart, and nothing sends it | Repro C, D1 |

No finding here matches an existing issue (`gh issue list --state all --search` for roster limits, team count, 10/12 teams, comparator, pick number removal, calibration, Monte Carlo rounds). #263 (engine audit) may also raise the engine's `|| 3`/`|| 4` fallbacks; `app-server-2` covers the server side. The 2026-12 bug scan set aside `limits.C || 3` because "starter counts are >= 1"; what is new is that the server applies the same fallback to board config, where 0 already appears (`LW`, `RW`, `W`) and `README.md:5` invites other shapes.

## Prior work read

`docs/bug-scan/engine-app-2026-12.md`, `docs/bug-scan/server-extension-2026-12.md`, `docs/codebase-health/complexity-ui-server-2026-12.md`, `docs/codebase-health/leaks-2026-12.md`, `docs/codebase-health/dead-code-2026-12.md`, `docs/drift-audit/server-extension-2026-12.md`, `docs/drift-audit/engine-app-2026-12.md`, `docs/security/audit-2026-11.md`, `docs/audits/262-tooling.md`; issues #56, #70, #72, #188, #219 and #4.

## Appendix: repro scripts and output

Scripts ran from a scratch directory with `W` set to the repo root.

### lib.js (scratch server)

```js
// Scratch copy of the server with an edited board; never touches the live state or board.
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const W=process.env.W;
exports.scratch=function(edit){
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'r-'));
  fs.copyFileSync(path.join(W,'server.js'),path.join(d,'server.js'));
  fs.cpSync(path.join(W,'public'),path.join(d,'public'),{recursive:true});
  fs.symlinkSync(path.join(W,'node_modules'),path.join(d,'node_modules'));
  const b=JSON.parse(fs.readFileSync(path.join(W,'draft_data.json')));
  if(edit) edit(b);
  fs.writeFileSync(path.join(d,'draft_data.json'),JSON.stringify(b));
  return d;
};
let port=45000+Math.floor(Math.random()*2000);
exports.start=async function(d){
  const p=port++;
  const c=cp.spawn(process.execPath,['server.js'],{cwd:d,env:{...process.env,PORT:p,DRAFT_STATE_FILE:path.join(d,'state.json')},stdio:'ignore'});
  const base='http://127.0.0.1:'+p;
  for(let i=0;i<100;i++){try{await fetch(base+'/api/state');break;}catch(_){await new Promise(r=>setTimeout(r,100));}}
  return {base,stop:()=>new Promise(r=>{c.on('exit',r);c.kill('SIGTERM');}),
    get:async u=>(await fetch(base+u)).json(),
    post:async(u,b)=>{const r=await fetch(base+u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});return {status:r.status,...(await r.json())};}};
};
```

### Repros A-D and grader options: server_repro.js

```js
const L=require('./lib');
const show=(...a)=>console.log(...a);
(async()=>{
  show('--- A: 12-team board');
  let s=await L.start(L.scratch(b=>b.config.league.teams=12));
  let st=await s.get('/api/state'); show('teams',st.teams,'slot',st.slot);
  // 12-team room reports round 2 pick 3 = overall 15
  let r=await s.post('/api/pick',{name:'Connor McDavid',round:2,pickInRound:3}); show('R2,P3 filed as pick',r.pick.pickNumber,'(12-team answer: 15)');
  await s.stop();
  for(const [label,slots] of [['B1: no C slot (C0 F8)',{C:0,F:8,D:6,G:2,UTIL:1,BN:5}],['B2: LW2 RW2 F0',{C:2,LW:2,RW:2,F:0,D:4,G:2,BN:4}]]){
    show('---',label); s=await L.start(L.scratch(b=>b.config.league.slots=slots));
    st=await s.get('/api/state'); const l=st.rosterLimits;
    show('board roster size',Object.values(slots).reduce((a,b)=>a+b,0),'server limits',JSON.stringify(l),'server roster size',l.C+l.F+l.D+l.G+l.FLEX);
    await s.stop();
  }
  show('--- C: rosterLimits through /api/settings, then restart');
  const d=L.scratch(); s=await L.start(d);
  r=await s.post('/api/settings',{rosterLimits:{C:5}}); show('after POST C =',r.state.rosterLimits.C);
  r=await s.post('/api/reset'); show('after reset C =',r.state.rosterLimits.C);
  await s.stop(); show('saved file C =',JSON.parse(require('fs').readFileSync(d+'/state.json')).rosterLimits.C);
  s=await L.start(d); st=await s.get('/api/state'); show('after restart C =',st.rosterLimits.C); await s.stop();

  show('--- D: remove one of two entries that share a pick number');
  s=await L.start(L.scratch());
  await s.post('/api/pick',{name:'Connor McDavid'});
  await s.post('/api/settings',{currentPick:1});            // the header "-" button
  await s.post('/api/pick',{name:'Nathan MacKinnon'});
  st=await s.get('/api/state'); show('history',st.pickHistory.map(e=>`#${e.pickNumber} ${e.name}`));
  r=await s.post('/api/undo',{pickNumber:1});                // x on the MacKinnon row sends only the number
  show('removed:',r.undone.name,'| left:',r.state.pickHistory.map(e=>e.name));
  await s.stop();
})();
```

### Output of A-D (`node server_repro.js`)

```text
--- A: 12-team board
teams 8 slot 8
R2,P3 filed as pick 11 (12-team answer: 15)
--- B1: no C slot (C0 F8)
board roster size 22 server limits {"C":3,"F":8,"D":6,"G":2,"UTIL":1,"FLEX":6} server roster size 25
--- B2: LW2 RW2 F0
board roster size 16 server limits {"C":2,"F":5,"D":4,"G":2,"UTIL":0,"FLEX":4} server roster size 17
--- C: rosterLimits through /api/settings, then restart
after POST C = 5
after reset C = 5
saved file C = 5
after restart C = 2
--- D: remove one of two entries that share a pick number
history [ '#1 Connor McDavid', '#1 Nathan MacKinnon' ]
removed: Connor McDavid | left: [ 'Nathan MacKinnon' ]
```

### Grader options

```text
$ node -e '<gradeDraft with {rosterLimits} vs {rosterLimits, slot:3, teams:12}, compare JSON>'
same report with/without slot+teams: true
```

### Repro E: parity.js

```js
// Is the engine's top matchup inside the first 40 available rows the app offers in the comparator?
const W=process.env.W, G=require(W+'/public/js/gametheory.js'), data=require(W+'/draft_data.json');
const P=data.players, L={C:2,F:6,D:6,G:2,UTIL:1,FLEX:6};
const adp=p=>(p.adp&&(p.adp.espn||p.adp.average||p.adp.yahoo))||999;
const order=P.slice().sort((a,b)=>adp(a)-adp(b));
let miss=[],total=0;
const hist=[],drafted={},mine={};
for(let pick=1;pick<=176;pick++){
  const res=G.evaluateBoard(P,{currentPick:pick,slot:8,teams:8,stdDev:7,drafted,mine,rosterCounts:G.getRosterCounts(hist,L),rosterLimits:L,pickHistory:hist});
  const m=res.topMatchup;
  if(m&&!res.rosterComplete){total++;const n=res.availableRows.map(r=>r.name);const a=n.indexOf(m.playerA.name),b=n.indexOf(m.playerB.name);if(a>=40||b>=40)miss.push({pick,A:[m.playerA.name,a],B:[m.playerB.name,b]});}
  const own=G.getPickDetails(pick,8).ownerSlot===8;
  const c=order.find(p=>!drafted[p.n]&&!mine[p.n]);
  (own?mine:drafted)[c.n]=true;hist.push({pickNumber:pick,name:c.n,pos:c.p,isMine:own});
}
console.log('picks evaluated',total,'| matchup outside first 40 rows:',miss.length);
console.log(miss.slice(0,4));
require('fs').writeFileSync('miss.json',JSON.stringify({hist:hist.slice(0,(miss[0]||{pick:1}).pick-1),miss:miss[0]}));
```

### Repro E: app_repro.js

```js
const W=process.env.W, fs=require('fs');
const {JSDOM}=require(W+'/node_modules/jsdom');
const data=require(W+'/draft_data.json');
async function load(state){
  const dom=new JSDOM(fs.readFileSync(W+'/public/index.html','utf8').replace(/<script[^>]*><\/script>/g,''),{runScripts:'outside-only',url:'http://localhost:3333/'});
  const w=dom.window;
  w.WebSocket=class{constructor(){this.readyState=0}};w.WebSocket.OPEN=1;w.WebSocket.CONNECTING=0;
  w.fetch=async u=>({ok:true,status:200,text:async()=>'',json:async()=>u==='/draft_data.json'?JSON.parse(JSON.stringify(data)):state});
  w.eval(fs.readFileSync(W+'/public/js/gametheory.js','utf8'));
  w.eval(fs.readFileSync(W+'/public/js/app.js','utf8'));
  await new Promise(r=>setTimeout(r,300));
  return w;
}
const st=(o)=>({currentPick:1,slot:8,teams:8,stdDev:7,rosterLimits:{C:2,F:6,D:6,G:2,UTIL:1,FLEX:6},drafted:{},mine:{},pickHistory:[],...o});
(async()=>{
  const {hist,miss}=JSON.parse(fs.readFileSync('miss.json'));
  if(miss){
    const drafted={},mine={};hist.forEach(h=>(h.isMine?mine:drafted)[h.name]=true);
    const w=await load(st({currentPick:miss.pick,drafted,mine,pickHistory:hist}));
    const d=w.document;
    console.log('pick',miss.pick,'matchup',miss.A[0],'/',miss.B[0]);
    console.log('select A=',JSON.stringify(d.getElementById('compare-player-a').value),'B=',JSON.stringify(d.getElementById('compare-player-b').value));
    console.log('app verdict:',d.getElementById('comparator-verdict').textContent.trim().slice(0,160));
    w.close();
  }
  for(const [teams,slot] of [[14,14],[16,13],[7,7]]){
    const w=await load(st({teams,slot})); const d=w.document;
    console.log(`teams=${teams} slot=${slot} -> slot select=${JSON.stringify(d.getElementById('select-slot').value)} teams select=${JSON.stringify(d.getElementById('select-teams').value)}`);
    w.close();
  }
  // after round 5 (pick 41, 8 teams): what can the Monte Carlo modal answer?
  const w=await load(st({currentPick:41})); const d=w.document;
  d.getElementById('btn-open-montecarlo').click(); d.getElementById('mc-simulations').value='50';
  d.getElementById('btn-run-montecarlo').click(); await new Promise(r=>setTimeout(r,500));
  console.log('MC at pick 41:',d.getElementById('montecarlo-results').textContent.replace(/\s+/g,' ').slice(0,300));
  w.close();
})();
```

### Repro E: hud.js (what the HUD shows at the same pick)

```js
const W=process.env.W, fs=require('fs'), G=require(W+'/public/js/gametheory.js'), P=require(W+'/draft_data.json').players;
const {hist,miss}=JSON.parse(fs.readFileSync('miss.json')); const drafted={},mine={};hist.forEach(h=>(h.isMine?mine:drafted)[h.name]=true);
const L={C:2,F:6,D:6,G:2,UTIL:1,FLEX:6};
const r=G.evaluateBoard(P,{currentPick:miss.pick,slot:8,teams:8,stdDev:7,drafted,mine,rosterCounts:G.getRosterCounts(hist,L),rosterLimits:L,pickHistory:hist});
console.log('HUD tradeoff:',(r.pair?r.liveProtocol.subtext:r.topMatchup.cmp.verdict).slice(0,200));
```

### Output of E (`node parity.js; node app_repro.js; node hud.js`)

```text
picks evaluated 169 | matchup outside first 40 rows: 13
[
  { pick: 51, A: [ 'Mikko Rantanen', 0 ], B: [ 'Sidney Crosby', 45 ] },
  { pick: 105, A: [ 'Lucas Raymond', 0 ], B: [ 'Leo Carlsson', 51 ] },
  { pick: 106, A: [ 'Lucas Raymond', 0 ], B: [ 'Leo Carlsson', 50 ] },
  { pick: 107, A: [ 'Lucas Raymond', 0 ], B: [ 'Leo Carlsson', 50 ] }
]
pick 51 matchup Mikko Rantanen / Sidney Crosby
select A= "Mikko Rantanen" B= ""
app verdict: Select two distinct players to evaluate the Generalized EVONA trade-off.
teams=14 slot=14 -> slot select="" teams select="14"
teams=16 slot=13 -> slot select="" teams select="16"
teams=7 slot=7 -> slot select="7" teams select=""
MC at pick 41: Nathan MacKinnon ADP 1.9 | σ = 7.050 sims | Pick #41 | 8 teamsRound 3 (pick already passed)—Round already passedRound 4 (pick already passed)—Round already passedRound 5 (pick already passed)—Round already passedModel: opponents draft the best available player by their own noisy ADP draw (N(ADP, 7.0
HUD tradeoff: EXPLOIT MARKET: Take Sidney Crosby now. Wait on Mikko Rantanen (ΔEV: +2.3 pts, 85% survival).
```

### Repro F: strategy check with and without pickHistory

```sh
for v in as-is history; do d=m-$v; mkdir -p $d/scripts $d/public/js
  cp $W/scripts/mock_draft.js $d/scripts/; cp $W/public/js/gametheory.js $d/public/js/; cp $W/draft_data.json $d/
  [ $v = history ] && sed -i '' 's/rosterLimits: LIMITS$/rosterLimits: LIMITS, pickHistory: history/' $d/scripts/mock_draft.js
  node $d/scripts/mock_draft.js --slots 1-8 --sims 12; done
```

### Output of F

```text
-- as-is
Monte Carlo: 12 sims per slot, 8 teams, 22 rounds

slot | engine pts | ADP pts | edge  | edge>0 | engine rank | ADP rank | roster mix (C/F/D/G)
   1 |       5520 |    5218 |   302 |   100% |         1.0 |      3.3 | 5.3/7.7/7.1/2.0
   2 |       5456 |    5236 |   220 |   100% |         1.0 |      2.8 | 6.1/6.8/6.9/2.2
   3 |       5495 |    5213 |   281 |    92% |         1.0 |      3.1 | 5.8/7.3/6.8/2.1
   4 |       5533 |    5228 |   305 |   100% |         1.0 |      3.2 | 5.6/7.6/6.6/2.3
   5 |       5512 |    5191 |   321 |   100% |         1.0 |      3.8 | 5.2/7.6/7.0/2.3
   6 |       5507 |    5100 |   407 |   100% |         1.0 |      4.0 | 5.8/7.6/6.4/2.3
   7 |       5510 |    5055 |   454 |   100% |         1.1 |      5.3 | 5.2/7.8/6.8/2.3
   8 |       5502 |    5191 |   312 |   100% |         1.0 |      3.5 | 5.4/7.8/6.6/2.2
-- history
Monte Carlo: 12 sims per slot, 8 teams, 22 rounds

slot | engine pts | ADP pts | edge  | edge>0 | engine rank | ADP rank | roster mix (C/F/D/G)
   1 |       5529 |    5218 |   311 |   100% |         1.0 |      3.3 | 6.0/7.7/6.3/2.0
   2 |       5474 |    5236 |   238 |   100% |         1.0 |      2.8 | 6.3/6.5/7.0/2.2
   3 |       5476 |    5213 |   262 |    92% |         1.0 |      3.1 | 7.3/6.2/6.3/2.2
   4 |       5515 |    5228 |   286 |    92% |         1.1 |      3.2 | 6.3/6.6/6.8/2.3
   5 |       5452 |    5191 |   261 |    92% |         1.3 |      3.8 | 6.5/6.0/7.3/2.3
   6 |       5502 |    5100 |   402 |   100% |         1.0 |      4.0 | 6.2/6.6/7.0/2.3
   7 |       5466 |    5055 |   411 |   100% |         1.0 |      5.3 | 6.1/6.5/7.2/2.3
   8 |       5490 |    5191 |   299 |   100% |         1.0 |      3.5 | 5.7/7.4/6.7/2.3
```

### Repro G: mc.js (state setup) and mc2.js

```js
// Same target, same state: survival shown on the board vs the Monte Carlo modal.
const W=process.env.W, G=require(W+'/public/js/gametheory.js'), P=require(W+'/draft_data.json').players;
const adp=p=>(p.adp&&p.adp.espn)||999, order=P.slice().sort((a,b)=>adp(a)-adp(b));
// a room that takes goalies 40 picks ahead of ADP
const hist=[],drafted={},mine={},L={C:2,F:6,D:6,G:2,UTIL:1,FLEX:6};
const early=p=>adp(p)-(p.p.includes('G')?40:0); const room=P.slice().sort((a,b)=>early(a)-early(b));
for(let pick=1;pick<=24;pick++){const own=G.getPickDetails(pick,8).ownerSlot===8;const c=room.find(p=>!drafted[p.n]&&!mine[p.n]);(own?mine:drafted)[c.n]=true;hist.push({pickNumber:pick,name:c.n,pos:c.p,isMine:own});}
const r=G.evaluateBoard(P,{currentPick:25,slot:8,teams:8,stdDev:7,drafted,mine,rosterCounts:G.getRosterCounts(hist,L),rosterLimits:L,pickHistory:hist});
const g=r.availableRows.filter(x=>x.pos.includes('G')&&x.adp>r.targetTurn+10 && x.adp<r.targetTurn+45).sort((a,b)=>a.adp-b.adp)[0];
const m=G.roundSurvivalProbabilities(g.name,[4,5],2000,{players:P,teams:8,slot:8,currentPick:25,drafted,mine,noiseStd:7,seed:1});
console.log(g.name,'ADP',g.adp,'next turn',r.targetTurn,'board survival',(g.survivalProb*100).toFixed(0)+'%','| Monte Carlo',JSON.stringify(m.rounds),JSON.stringify(m.myPicks));
// --- mc2.js
eval(require('fs').readFileSync('mc.js','utf8').split('const g=')[0].replace(/^const /gm,'var '));
for(const g of r.availableRows.filter(x=>x.pos.includes('G')&&x.adp>40).sort((a,b)=>a.adp-b.adp).slice(0,4)){
  const m=G.roundSurvivalProbabilities(g.name,[5],2000,{players:P,teams:8,slot:8,currentPick:25,drafted,mine,noiseStd:7,seed:1});
  console.log(g.name,'ADP',g.adp,'| to pick 40: board',(g.survivalProb*100).toFixed(0)+'%','Monte Carlo',(m.rounds[5]*100).toFixed(0)+'%');
}
```

### Output of G (`node mc2.js`)

```text
Jake Oettinger ADP 72.4 | to pick 40: board 92% Monte Carlo 100%
Spencer Knight ADP 73.2 | to pick 40: board 93% Monte Carlo 100%
Jet Greaves ADP 81.1 | to pick 40: board 98% Monte Carlo 100%
John Gibson ADP 81.1 | to pick 40: board 98% Monte Carlo 100%
```

### Repro H: key.js

```js
const W=process.env.W, fs=require('fs'), {JSDOM}=require(W+'/node_modules/jsdom');
const dom=new JSDOM(fs.readFileSync(W+'/public/index.html','utf8').replace(/<script[^>]*><\/script>/g,''),{runScripts:'outside-only',url:'http://localhost:3333/'});
const w=dom.window, calls=[];
w.WebSocket=class{constructor(){this.readyState=0}};
w.fetch=async(u)=>{calls.push(u);return {ok:true,status:200,text:async()=>'',json:async()=>u==='/draft_data.json'?require(W+'/draft_data.json'):{}};};
w.eval(fs.readFileSync(W+'/public/js/gametheory.js','utf8'));w.eval(fs.readFileSync(W+'/public/js/app.js','utf8'));
setTimeout(()=>{const e=new w.KeyboardEvent('keydown',{key:'u',metaKey:true,bubbles:true,cancelable:true});w.document.body.dispatchEvent(e);setTimeout(()=>{console.log('Cmd+U: defaultPrevented',e.defaultPrevented,'| calls',calls.filter(c=>c==='/api/undo'));w.close();},50);},200);
```

### Output of H

```text
Cmd+U: defaultPrevented true | calls [ '/api/undo' ]
```

### Repro I: stale.js

```js
const L=require('./lib'),fs=require('fs');
(async()=>{const d=L.scratch(),s=await L.start(d);
 const before=(await s.get('/api/evaluation')).shortlist[0].name;
 const b=JSON.parse(fs.readFileSync(d+'/draft_data.json')); b.players.find(p=>p.n===before).n='Renamed Player'; fs.writeFileSync(d+'/draft_data.json',JSON.stringify(b)); // board re-imported while running
 await s.post('/api/settings',{currentPick:1});
 const served=(await s.get('/draft_data.json')).players.some(p=>p.n==='Renamed Player');
 console.log('app is served the new board:',served,'| HUD top pick still:',(await s.get('/api/evaluation')).shortlist[0].name); await s.stop();})();
```

### Output of I

```text
app is served the new board: true | HUD top pick still: Connor McDavid
```

### Delete-candidate searches D1-D5

```text
# D1
$ grep -rn rosterLimits yahoo-sync public/js/app.js public/js/bookmarklet.js public/index.html start.sh .github README.md AGENTS.md docs/*.md | cut -c1-120
public/js/app.js:29:    rosterLimits: { C: 4, LW: 4, RW: 4, D: 4, G: 2 },
public/js/app.js:410:    if (s.rosterLimits) state.rosterLimits = s.rosterLimits;
public/js/app.js:419:    return GameTheory.getRosterCounts(state.pickHistory, state.rosterLimits);
public/js/app.js:436:      rosterLimits: state.rosterLimits,
public/js/app.js:1064:    var limits = state.rosterLimits;
# D2
$ grep -rn resetId server.js public yahoo-sync scripts test README.md AGENTS.md | cut -c1-120
server.js:280:    resetId: Date.now(),
server.js:315:  if (loaded.resetId !== undefined) out.resetId = loaded.resetId;
server.js:730:  draftState.resetId = Date.now();
server.js:735:  broadcast('RESET', { resetId: draftState.resetId });
server.js:736:  console.log(`[RESET] Draft board cleared (Reset ID: ${draftState.resetId}).`);
test/test_sync.js:1099:    sock.onmessage({ data: JSON.stringify({ type: 'RESET', payload: { resetId: 999 } }) });
test/test_sync.js:1266:    w.__sockets[0].onmessage({ data: JSON.stringify({ type: 'RESET', payload: { resetId: 42 } }) 
test/test_server.js:1082:    const before = (await json(fetch(`${base}/api/state`))).resetId;
test/test_server.js:1084:    const after = (await json(post(base, '/api/reset'))).state.resetId;
# D3
$ grep -rnE "\.meta\b|generatedAt" server.js public/js yahoo-sync test scripts | cut -c1-120
server.js:757:        generatedAt: new Date().toISOString()
yahoo-sync/content.js:596:            body: JSON.stringify({ name: item.name, ...item.meta })
yahoo-sync/content.js:653:      body: JSON.stringify({ name: clean, ...meta })
# D4
$ grep -nE "isInit|msg\.evaluation" public/js/app.js
150:        if ((!msg.state || !msg.state.pickHistoryIntegrity) && msg.evaluation && msg.evaluation.pickHistoryIntegrity) {
151:          state.pickHistoryIntegrity = msg.evaluation.pickHistoryIntegrity;
153:        if (msg.state || msg.evaluation) {
387:  function isStaleState(s, isInit) {
395:  function applyServerState(s, isInit) {
397:    if (isStaleState(s, isInit)) return;
# D5
$ grep -rn stdDev public/index.html yahoo-sync/content.js yahoo-sync/popup.js README.md; grep -n "payload\.stdDev\|delta\.stdDev" public/js/app.js
```
