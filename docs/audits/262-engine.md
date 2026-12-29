# Audit 262: the draft engine (`public/js/gametheory.js`)

Issue #263, part of #262. Audited by **Claude Opus 5.6** on 2026-12-29 at commit `4ba3600`. `gametheory.js`, `scripts/mock_draft.js` and the tests are unchanged since `7e23c9e`, so line numbers match the issue.
Report only: no code, tests or other docs changed. Experiments patched copies of the engine in memory or under `$TMPDIR`. The live draft state and local board were never read or written.

## Summary

**The advice is better than drafting by ADP, but worse than ignoring the game theory and taking the highest Adj VORP.** In the project's own mock drafts the shipped ranking beats an ADP drafter by about 334 lineup points, and loses to "take the highest Adj VORP" by about 118 (`engine-4`). The strategy check only compares against ADP, so it cannot show this (`engine-9`).

The main causes:

- **The two-pick comparison assumes a bad second pick.** It assumes that if you miss a player, you take someone else at his position, however poor. Letting the fallback be any position recovers most of the loss.
- **The panels disagree.** On 70 of 268 ordinary picks the comparator told you to take someone other than the banner's pick.
- **A third centre is priced as a centre although he would play forward** (`engine-1`). Fixing that alone adds about 138 points on the sample board.

Three more defects can give plainly wrong output:

- Monte Carlo always simulates 8 teams, whatever the Teams setting (`engine-2`).
- The "must-fill" safety net can recommend a centre when the only open slot is a goalie (`engine-3`).
- At the snake turn, survival odds are below 100% although nobody picks in between (`engine-6`).

League rules: roster slots, team count and draft slot are passed in as data on the live path. The hard-coded values are fallbacks, and they disagree with each other (`engine-11`). Monte Carlo is the one live path where a hard-coded 8 wins.

**Limits of this evidence.** All point figures come from the sample board, whose FP and VORP are synthetic, and from simulated opponents. The direction of the main result held under three opponent models, and `engine-1` under two. The size will differ on the real board, especially for `engine-1`, which depends on the gap between centre and forward replacement levels (84 points here).

## Coverage

| Area | Verdict |
|---|---|
| Survival odds | **Significant problems.** `normalCDF` is sound. `pSurvive` treats an ADP number as a pick number, which it is not deep in the draft (`engine-5`). It has a jump for very overdue players (`engine-7`) and counts opponents who do not pick at the turn (`engine-6`). `calibrateRoom` makes the odds more accurate, mostly by learning that ADP offset; it only starts after 20 opponent picks. `resolveAdp` is fine. |
| Snake schedule | No significant problem. `getNextSnakePick`, `getPickDetails`, `isMyTurn` and `snakePickNumber` agree. `getNextSnakePick` returns a pick past the end of the draft and callers do not check (`engine-12`). Defaults for a missing slot differ (`engine-11`). |
| Roster rules | **Significant problems.** `valueForRoster` corrects value for UTIL but not for a centre in a forward slot (`engine-1`). The must-fill cap fails when the needed position has only negative VORP (`engine-3`). `getMustFillGroups` is off with no flex slots (`engine-11`). `getRosterCounts`, `tallyPlayer`, `getFlexUsed` and `getSkaterFlexUsed` are right for the league as configured. |
| Board evaluation | **Significant problem** in `rankShortlist` (`engine-4`). `computeDynamicCliffs` falls back to a stale value on ties (`engine-12`). `computeDraftPhase` is right on the live path. `buildLiveProtocol` repeats a false sentence (`engine-8`) and, while you wait, leads with players who will probably be gone (`engine-13`). |
| Two-pick decisions | **Significant problem.** Two different expected-value calculations exist, and panels do recommend different players for the same pick (`engine-4`). `planBackToBack` is the sound one: it re-prices the roster after the first pick and considers every position. |
| Post-draft grader | Arithmetic is right, but the grade does not track how good the team is (`engine-10`). |
| Monte Carlo | **Significant problem:** ignores the team count (`engine-2`). Its simulation is otherwise sound, and its odds differ widely from the board's for the same player and pick (`engine-5`). |
| Strategy harness | Uses the same `evaluateBoard` path as the app, except for calibration (already filed as #293). Lineup scoring is correct. The baseline is too weak to judge the engine (`engine-9`). Opponents each draw their own view of ADP, so players go early; a shared view gave the same conclusions. |

## Findings

"Draft" rows are in the drafts file under the same title. E-numbers refer to Evidence.

| ID | File:line | Kind | Severity | Evidence | Fix | Acceptance check | Outcome |
|---|---|---|---|---|---|---|---|
| engine-1 | `gametheory.js:289-296` (`valueForRoster`) | correctness | high | E1, E2: with C full and F open, a 315 FP centre scores 144.0 and a 404 FP forward 148.7. Fix is worth +138 ± 12 points | Price a centre who can only start at F by FP over a replacement forward, as already done for UTIL | In that state the forward's Adj VORP exceeds the centre's by about their FP gap | Draft: "Engine: a third centre is overvalued because he is priced as a centre, not as the forward he would play" |
| engine-2 | `gametheory.js:1451` (`normalizeMonteCarloConfig`), called from `:1685` | correctness | high | E3: `teams: 12, slot: 12` returns `teams: 8`, "your round 2 pick" #5, and 0% for a player who should be 100% | Read `options.teams` too | `roundSurvivalProbabilities` with 12 teams returns `teams: 12` and picks 12, 13, 36 | Draft: "Monte Carlo ignores the team count and always simulates 8 teams" |
| engine-3 | `gametheory.js:408-413`, `:596-597` | correctness | high | E4: last pick, only G open, every remaining goalie below 0 VORP: top pick is a centre | When must-fill is active, restrict candidates to players who fill an open slot, if any exist | In both E4 states the top pick fills the open slot | Draft: "Engine: with one starter slot left, the top pick can be a player who cannot fill it" |
| engine-4 | `gametheory.js:593-639`, `:854-877`, `:879-937`, `:1110-1131` | design | high | E1, E5: shipped ranking loses 118 ± 11 points to "highest Adj VORP"; following the comparator loses a further 81 | One expected-value function for every panel, based on the one in `planBackToBack` | Banner, shortlist and comparator name the same player, and the engine is no worse than "highest Adj VORP" | Recommendation 1 |
| engine-5 | `gametheory.js:42-53`, `:473-476` | design | medium | E6, E7: at pick 45, Stützle to #53 is 55% on the board and 22% in Monte Carlo; the 48th player by ADP has ADP 53.8, the 176th 187.1 | Predict from ADP rank among the players left, not the raw ADP number | Brier score in E7 improves; board and Monte Carlo roughly agree | Recommendation 2 |
| engine-6 | `gametheory.js:473-476` | correctness | medium | E6, E8: on the clock at #8 with #9 also mine, Draisaitl shows 58% to #9. Actual is always 100% | Survival is 1 when I am on the clock and also own the next pick | Every available row shows 1 at that turn; at the second pick of the pair odds are normal | Draft: "Engine: survival odds at the snake turn count opponents who never pick" |
| engine-7 | `gametheory.js:51` | correctness | medium | E9: survival falls smoothly to 0.4% at ADP 62, then is 36.8% at ADP 61.75 | Give the curve one continuous constant-rate tail | Survival never rises as ADP gets earlier; existing overdue tests still pass | Draft: "Engine: a player very overdue against ADP jumps from 0.4% to 37% survival" |
| engine-8 | `gametheory.js:994` | correctness | medium | E5: 206 of 352 evaluations said "he will not survive" about a player with over 50% odds, one at 99% | Word it from his survival odds | At 97% the text does not claim he will be gone | Draft: "Advice says a player 'will not survive' when his odds are high" |
| engine-9 | `scripts/mock_draft.js:148-168`, `README.md:155` | design | medium | E1: the only baseline is ADP, which does not see projections. Most of the reported edge is having projections at all | Add a "highest Adj VORP" column | The table shows both baselines | Draft: "Strategy check has no 'take the best value' baseline, so it hides that the ranking costs points" |
| engine-10 | `gametheory.js:1176-1255` | design | medium | E10: a team ranked 7th of 8 gets an A; 22 centres get an A; expected total swings from 984 (slot 4) to 1830 (slot 1) | Grade the starting lineup against the other teams | n/a | Recommendation 3 |
| engine-11 | `gametheory.js:166`, `:376`, `:211`, `:373`, `:736`, `:1151`, `:1731`, `:116-117`, `:370-371`, `:799`, `:804`, `:1420-1421` | correctness | low | E11 | Roster size known from the sum of slots, one default object, one slot default | See draft | Draft: "Engine: a league with no UTIL or bench loses must-fill, and fallback limits disagree" |
| engine-12 | several | correctness, delete | low | E12, Delete candidates | See draft | See draft | Draft (grouped): "Small engine clean-ups from the 262 audit" |
| engine-13 | `gametheory.js:694-708` | design | low | E13: while waiting, the top "target" has under 50% odds of reaching me in 61 of 189 states | Rank by odds times value while waiting | n/a | Recommendation 4 |
| engine-14 | `gametheory.js:758` | design | medium | E1, E14: calibration costs 12.9 ± 8.3 points under the shipped ranking, lower in 6 of 8 slots. #223 said to ship it off by default if more than two slots dropped; #226 did not report that check | Keep it on and fix `engine-4` | n/a | Recommendation 1 |

### Design notes

- **`engine-4`.** *Simpler alternative:* one function, `V(pick) + expected best player left at my next turn`, re-priced for the roster. It already exists inside `planBackToBack` as `expectedNext`. The shortlist, badges, comparator and top matchup would read from it, and `findChallenger`, `findNextAlt`'s same-position fallback, the "decisive" key and the cliff bonus could go. *Cost:* `gametheory.js`, about ten assertions in `test/test_gametheory.js` that pin wording and order, and README section 1. Medium risk. *Worth it:* yes, the most valuable change here. It would roughly tie "highest Adj VORP", not beat it (E1), so a plain value ranking plus survival odds is a legitimate, even simpler choice.
- **`engine-5`.** *Cost:* `evaluatePlayerRow`, `planBackToBack` and survival tests. Medium risk. *Worth it* after `engine-4`; today's ranking uses the odds badly, so better odds alone may not help.
- **`engine-9`.** *Cost:* one script, a README paragraph. Low risk. Worth it, first: it is how the other fixes get judged.
- **`engine-10`.** *Cost:* `gradeDraft`, its tests, and moving `lineupPoints` from the harness. Low risk. Worth it only if the owner looks at the grade.
- **`engine-13`.** *Cost:* one sort rule and its tests. Low risk. Worth it as part of `engine-4`.
- **`engine-14`.** With a sound expected value, calibration costs nothing (99.5 against 93.8, within noise), and it improves the odds themselves (E7). Turning it off would treat the symptom.
- **Two calculations of roster position.** `computePositionalBalance` (`:1267-1285`) repeats `tallyPlayer` (`:1713-1723`). Folded into `engine-12`.
- **`runMonteCarlo` accepts settings in two places** (`draftOrder` and `options`) with different precedence per field. That is what caused `engine-2`. A single config object is cleaner, but the tests use both forms; fixing the one field is enough.

## Evidence

Save the scripts from the appendix in `$TMPDIR/a263/` and run them from the repo root. "±" is a 95% interval on paired differences (same seeds and opponents).

### E1: strategy comparison (engine-1, 4, 9, 14)

`node $TMPDIR/a263/h.js 20` (8 slots × 20 seeds):

```
shipped+hist   pts 5475 vs shipped -12.9 ± 8.3 rank 1.05 n 160    calibration on, as in the live app
greedyVORP     pts 5606 vs shipped 117.5 ± 10.6 rank 1.00 n 160   always the highest Adj VORP
comparator     pts 5407 vs shipped -80.7 ± 19.9 rank 1.43 n 160   always follow the comparator verdict
cInF           pts 5626 vs shipped 138.4 ± 11.9 rank 1.00 n 160   engine-1 fixed, nothing else
greedy+cInF    pts 5686 vs shipped 197.8 ± 10.5 rank 1.00 n 160
noDouble       pts 5491 vs shipped 2.7 ± 2.9 rank 1.02 n 160      without the extra cliff bonus
single         pts 5584 vs shipped 96.2 ± 12.6 rank 1.00 n 160    planBackToBack's EV used for every pick
single+cInF    pts 5691 vs shipped 203.4 ± 11.3 rank 1.00 n 160
ADP only       pts 5154 vs shipped -334.2 ± 31.4 rank 3.88 n 160
```

(Text to the right of `n` is annotation.) The "shipped" row runs without `pickHistory`, exactly like `mock_draft.js`. Which rule causes the loss, `node $TMPDIR/a263/h.js 15 "..."`:

```
noWait            pts 5475 vs shipped -24.9 ± 7.6 rank 1.07 n 120   keep "safe" players on the list
noDecisive        pts 5532 vs shipped 32.3 ± 11.0 rank 1.00 n 120   drop the "decisive edge first" key
anyPosFallback    pts 5588 vs shipped 88.6 ± 15.0 rank 1.00 n 120   fallback may be any position
cmp anyPos        pts 5599 vs shipped 99.3 ± 15.1 rank 1.00 n 120   follow comparator, any-position fallback
single            pts 5593 vs shipped 93.8 ± 14.7 rank 1.00 n 120
single+hist       pts 5599 vs shipped 99.5 ± 13.7 rank 1.00 n 120
```

The same-position fallback is the main cause. Hiding "safe" players helps, so keep that rule.

Other opponent models. `OPP=shared` gives all opponents one common noisy ADP list, the model the engine assumes; `NOISE=15` doubles the disagreement:

```
OPP=shared  greedyVORP 123.7 ± 13.0   cInF 154.1 ± 12.8   comparator -112.7 ± 25.9   single 114.1 ± 13.5   shipped+hist -16.8 ± 9.0   ADP only -300.4 ± 39.4
NOISE=15    greedyVORP 107.0 ± 14.3   ADP only -247.4 ± 35.9
```

Baseline, `node scripts/mock_draft.js --slots 1-8 --sims 12`: edge over ADP per slot 302, 220, 281, 305, 321, 407, 454, 312; engine rank 1.0 to 1.1.

### E2: centre in a forward slot (engine-1)

`node $TMPDIR/a263/p3.js`, roster C2 F2 D3 G1, so C is full and F is open:

```
C full, F open: Tage Thompson C/F FP 314.74 adjVorp 144.0 | Matthew Tkachuk F FP 403.84 adjVorp 148.7
```

Both would play forward, and Tkachuk scores 89 more points, yet they look nearly equal. The board's replacement levels (FP minus VORP, from `probe.js`) are C 171, F 255, D 184, G 274. The comment above `fillsOnlyUtil` (`:256-261`) already states the principle for UTIL.

### E3: Monte Carlo team count (engine-2)

`node $TMPDIR/a263/p4.js`:

```
teams passed the way that works Jake Sanderson teams 12 myPicks {"1":12,"2":13,"3":36,"4":37,"5":60} survival {"1":1,"2":1,"3":1,"4":1,"5":0.997}
app call, same player Jake Sanderson teams 8 myPicks {"1":12,"2":5,"3":28,"4":21} survival {"1":0,"2":0,"3":0,"4":0,"5":null}
app call, 10 teams slot 3 Jake Sanderson teams 8 myPicks {"1":3,"2":14,"3":19,"4":30,"5":35} survival {"1":1,"2":1,"3":1,"4":1,"5":1}
```

`roundSurvivalProbabilities` passes `{ targets }` as `draftOrder` and `teams` in `options`; the config reads only `cfg.teams || draftOrder`. The owner's 8-team league is unaffected. Tests only used 8 teams.

### E4: must-fill (engine-3)

`node $TMPDIR/a263/p5.js`, real league limits, last pick, 21 of 22 spots filled:

```
positive-VORP players on the sample board: C 24, F 60, D 56, G 20
last pick, only G open, mustFill [ 'G' ] onTheClock true -> Sebastian Aho C raw 35.45 adj 1.8 | Aleksander Barkov C raw 27.55 adj 1.4 | Dylan Larkin C raw 20.08 adj 1.0 | Leo Carlsson C raw 13.01 adj 0.7
last pick, only D open, mustFill [ 'D' ] onTheClock true -> Sebastian Aho C raw 35.45 adj 1.8 | Aleksander Barkov C raw 27.55 adj 1.4 | Dylan Larkin C raw 20.08 adj 1.0 | Leo Carlsson C raw 13.01 adj 0.7
```

The cap multiplies the wrong player by 0.05, which stays above zero, while the needed goalie is negative and loses. Eight teams start 16 goalies and only 20 are above zero, so a few bench goalies are enough to cause this. `README.md:89` says the rule "guarantees a full lineup", and opt-in auto-draft would click the wrong player. It never fired in the mock drafts, because the engine takes its goalies earlier.

### E5: panels compared (engine-4, engine-8)

`node $TMPDIR/a263/p2.js`, 16 mock drafts with calibration on:

```
claim: 0.97 Clayton Keller (F): Locks in dominant overall board value (137.5 VORP). Miss him now and he will not survive to Turn #33.
claim: 0.99 Mikko Rantanen (F): Locks in dominant overall board value (133.8 VORP). Miss him now and he will not survive to Turn #49.
single picks 268 banner!=comparator 70 | pairs 84 comparator pick outside pair 15 | "will not survive" with >50% odds 206 of 352
```

Example, slot 1 at pick 49. Banner: Sam Reinhart. Comparator: "EXPLOIT MARKET: Take Tim Stutzle now. Wait on Sam Reinhart (ΔEV: +21.2 pts, 11% survival)."

Three differences explain it:

| | Shortlist and comparator | `planBackToBack` |
|---|---|---|
| Second pick | the one named rival, or his position's fallback | best of any position |
| Roster after first pick | not re-priced: with one goalie slot left, two goalies both count in full (E2 script: second goalie counted at 118.0, worth 35.4 on the bench) | re-priced |
| Extra terms | shortlist adds the cliff again on top of EV and puts "decisive" candidates first | none |

### E6: board against Monte Carlo (engine-5, engine-6)

Same script. "pS" is the board's uncalibrated figure, "cond" adds "still here now":

```
pick 45 slot 5
  Tim Stutzle          53.8 #53 MC 22 / pS 55 / cond 61   #60 MC 3 / pS 19 / cond 21   #69 MC 0 / pS 1 / cond 2
  Sidney Crosby        64.4 #53 MC 78 / pS 95 / cond 95   #60 MC 32 / pS 74 / cond 74   #69 MC 2 / pS 26 / cond 26
  Dylan Larkin         69.4 #53 MC 92 / pS 99 / cond 99   #60 MC 61 / pS 91 / cond 91   #69 MC 9 / pS 52 / cond 52
```

At pick 1 the two are close (Quinn Hughes to #12: 99 and 100). They part as the ADP numbers pull ahead of pick numbers.

### E7: are the odds accurate? (engine-5, 6, 14)

`node $TMPDIR/a263/surv.js` compares each prediction with what happened in 48 mock drafts. Buckets read "predicted → actual":

```
back-to-back shown      n   1608 mean pred 0.962 actual 1.000 Brier 0.0055   29→100%  53→100%  66→100%  97→100%
early shown             n   3228 mean pred 0.759 actual 0.691 Brier 0.0877   10→1%  30→10%  50→29%  71→51%  96→96%
mid shown               n   6781 mean pred 0.757 actual 0.602 Brier 0.1474   13→0%  31→1%  50→11%  71→43%  94→88%
mid fixed sd7           n   6781 mean pred 0.828 actual 0.602 Brier 0.1946   12→0%  31→2%  51→6%  70→21%  96→80%
late shown              n   8021 mean pred 0.739 actual 0.591 Brier 0.1827   13→5%  31→11%  51→23%  71→48%  91→83%
late fixed sd7          n   8021 mean pred 0.926 actual 0.591 Brier 0.3096   13→8%  31→3%  51→6%  71→12%  97→66%
```

"Shown" includes calibration and beats the fixed curve, but stays too optimistic. With `OPP=shared` the pattern is the same (mid shown 0.1537, late shown 0.1935). `node $TMPDIR/a263/rank.js` tries ADP rank among the players left:

```
early rank   n 3468 pred 0.707 actual 0.713 Brier 0.0758     early shown  pred 0.770 Brier 0.0836
mid rank     n 7495 pred 0.632 actual 0.640 Brier 0.0915     mid shown    pred 0.778 Brier 0.1335
late rank    n 8675 pred 0.604 actual 0.621 Brier 0.1303     late shown   pred 0.756 Brier 0.1691
ADP of the Nth player: 8:9.9 24:27.5 48:53.8 64:72.2 96:112.6 128:143.3 160:173.9 176:187.1
```

Simulated opponents follow ADP order by construction, so real rooms would show a smaller gain.

### E8: the snake turn (engine-6)

`node $TMPDIR/a263/probe.js`, slot 8, on the clock at #8, also picking #9:

```
BACK-TO-BACK PICKS (#8 + #9): Leon Draisaitl (C/F) + Auston Matthews (C) Nobody picks between your two turns, so plan them as one. ...
[ 'Leon Draisaitl', '0.58', 'TARGET' ], [ 'Auston Matthews', '0.74', 'SAFE SLEEPER (74% Surv)' ], [ 'Cale Makar', '0.55', ... ]
```

The banner says nobody picks in between, while the cards beneath give 55 to 74% odds. #222 kept the back-to-back pick as the target on purpose. That stays; only the number is wrong.

### E9: overdue jump (engine-7)

Same script, at pick 100, survival to 108, sd 8, by ADP:

```
90 0.1157   82 0.0472   74 0.0185   66 0.0071   62 0.0044   61.75 0.3679   58 0.3679   42 0.3679
```

The `stillHere < 1e-6` branch was meant to stop a division by almost zero. It replaces a figure near 0.4% with `exp(-8/8)`. #223 wanted overdue players "clearly above 0", which holds past the jump and fails just before it. No mock draft reached it, so it does not affect E1. The live sign: Jason Robertson (ADP 7.4) still there at #45 shows 36.8% with calibration and 0.0% "MUST REACH" without.

### E10: grader (engine-10)

`p2.js` again. An all-ADP room, one row per slot: grade, capture ratio, best-lineup points.

```
[1,"C","0.94","5313"],[2,"A","1.40","5311"],[3,"A","1.26","5223"],[4,"A","1.26","5129"],[5,"F","0.67","4975"],[6,"B","1.01","5080"],[7,"A","1.06","4910"],[8,"C","0.89","5046"]
adp A 1.12 1106 984 rank 7
22 centres A Unbalanced - at least one starting position empty
late-only picks true null No picks recorded -161.57999999999998
```

Slot 1 has the best lineup and gets a C; slot 7 has the worst and gets an A. The yardstick is the VORP of whichever single player sits at each ADP position, so it depends on luck, and bench players count in full.

### E11: league shape (engine-11)

`p4.js`, `p3.js` and `probe.js`:

```
FLEX 0 only G open, last roster spot -> best pick: Third centre mustFill null
FLEX 1 only G open, last roster spot -> best pick: Third centre mustFill [ 'G' ]      (this one is engine-3)
draftComplete at 129: false            C2 F6 D6 G2, 16 rounds x 8 teams, 128 picks made
nolimits 177 false false Drafting in 7 picks (Turn #184)        evaluateBoard without rosterLimits, 22 players mine
omit slot: board target 8 getNextSnakePick 16 MC slot 1
```

### E12: small items (engine-12)

```
final picks 27 not best AdjVORP 17 [[1,176,177,"Patrick Kane","7.6","best","Shea Theodore","7.8",""],...,[3,174,179,"Quinton Byfield","-83.1","best","Brock Boeser","9.1",""]]
MC null adp ... name: "Charle-Edouard D'Astous", adp: null, drafted: true, roundSurvival all 0      (board shows survival 1)
cliff tie { a: 64, b: 64, c: 50 }      three players tied on VORP 50; a and b fall back to the file's old value
```

- On my final pick there is no second pick, but the two-pick sum is still used, against pick #177 or #179. The players involved were nearly all bench, so the lineup effect is small.
- 155 of 820 sample players have no ADP. Monte Carlo reports each as "already drafted".

### E13 and E14: waiting state and calibration by slot

```
waiting: top "target" has <50% odds of reaching me 61 of 189 mean 0.64
calibration on minus off, mean lineup pts by slot (20 sims) 1: 12  2: 12  3: -4  4: -18  5: -52  6: -12  7: -33  8: -9
```

### E15: would the fixes break tests?

`node $TMPDIR/a263/fix.js` applies minimal versions of `engine-1`, `-2`, `-3`, `-6` and `-7` one at a time to a scratch copy:

```
engine-1  test_gametheory.js pass   test_mock_draft.js pass
engine-2  test_gametheory.js pass   test_mock_draft.js pass   teams 12
engine-3  test_gametheory.js pass   test_mock_draft.js pass   last pick G
engine-6  test_gametheory.js pass   test_mock_draft.js pass
engine-7  test_gametheory.js pass   test_mock_draft.js pass   sweep 95:0.230 90:0.218 82:0.218 70:0.218 62:0.218 58:0.218 42:0.218
```

## Delete candidates

Search, run for each name: `grep -rnwE NAME public server.js yahoo-sync scripts test start.sh .github README.md AGENTS.md`.

| Candidate | Result |
|---|---|
| `lossB`, `threshold` on the comparator result (`:930`, `:933`) | Only `gametheory.js`. The `threshold` hits in `AGENTS.md` and `index.html` are ordinary words. |
| `vsPos`, `vsSurv` on trade-offs (`:1089-1090`) | Only the line that writes them. |
| `cliffAlert` on rows (`:443`) | Only the line that writes it. `getCliffAlert` then has no caller but its test; an earlier audit kept it as a test seam while the engine called it, which would stop being true. |
| `tier`, `fpg` copied to rows (`:448`, `:453`) | No reader of the copies. The `262-mcp-data.md` board table found the same; it did not draft it. |
| `nextAltA`, `nextAltB` parameters of `comparePlayersGameTheory` | Every caller, including `app.js:835`, passes `null, null`. One test passes objects (`test/test_gametheory.js:876`). Not worth changing the signature alone; it goes with `engine-4`. |
| `plans`, `step`, `avgSurplusPerPick`, `poolSize`, `lossA` | Read only by tests. Keep: removing them means editing tests for no gain. |
| First of two stacked comments above `findNextAlt` (`:839-844`) | Describes `comparePlayersGameTheory`, 40 lines below it. Move it. |

The two unused options passed to `gradeDraft` are already in #295.

## Recommendations

These change what you see or reverse a recorded decision, so they are not drafted.

1. **Use one calculation behind every panel (`engine-4`, `engine-14`).** *Gain:* about 95 to 115 more lineup points on the sample board, and the banner, shortlist and comparator stop contradicting each other. *Loss:* picks would look more like "take the best value", with fewer dramatic "game theory" calls, and the README's documented order (decisive edge first, then EV plus cliff) would go. A simpler version is to rank by Adj VORP and keep survival odds as information; it scored the same or slightly better. Do the third-centre fix and the strategy-check baseline first. Leave room calibration on: it only hurts under the current ranking.
2. **Base survival odds on ADP order, not the ADP number (`engine-5`).** *Gain:* more accurate odds from about round 5 on, and the board and Monte Carlo would agree. *Loss:* many mid and late players would show lower odds than you are used to, and the documented formula changes. It would also remove most of what calibration corrects.
3. **Grade the starting lineup against the other teams (`engine-10`).** *Gain:* an A would mean a strong team. *Loss:* the "value against draft slot" idea from #5, though it could stay as a second number.
4. **While waiting, lead with who can actually reach you (`engine-13`).** *Gain:* the top target would usually still be there. *Loss:* you would no longer see stars likely to go first at the top of the list.

## Leads checked

| Lead | Result |
|---|---|
| Fallback roster limits disagree | **Confirmed, latent.** `:211`, `:373`, `:1151` and `:1731` use C3 F5 D4 G2 with no flex; `:736` uses the real shape. Within one `evaluateBoard` call without limits, players are priced for one league while the draft end is judged by another, so the draft never completes (E11). Every live caller passes limits. `engine-11`. |
| `limits[p] \|\| 4` and `limits.C \|\| 3` treat 0 as the default | **Confirmed.** Also at `:1274` and `:1277`. Already filed as #290, whose fix covers the engine lines. The bug scan's reason for leaving it (starter counts are at least 1) does not hold for a league with no C slot. |
| Team count and slot fall back to 8 | **Confirmed.** A missing slot gives three answers: 8 in `evaluateBoard`, 1 in `getNextSnakePick`, 1 in Monte Carlo (E11). It does real harm in Monte Carlo, where the team count *is* passed and still dropped (`engine-2`). The server's own default is #289. |
| `getMustFillGroups` returns `null` when `FLEX` is 0 | **Confirmed** (E11). The shortlist's "no open slot" filter hides it until the needed position has no positive value left. The draft end is not detected either. `engine-11`. |
| Calibration, pair planning and UTIL value were never bug-scanned | **Confirmed, and they held defects:** calibration and conditional survival (`engine-7`, `engine-14`), pair turn odds (`engine-6`), the UTIL rule missing its forward twin (`engine-1`). Pair planning itself is the soundest decision code in the file. |

## Prior work read

Read: `docs/bug-scan/engine-app-2026-12.md`, `docs/codebase-health/complexity-engine-2026-12.md`, `docs/codebase-health/dead-code-2026-12.md`, `docs/drift-audit/engine-app-2026-12.md`, the two merged 262 reports, the app and server report (commit `d3514bc`, not yet merged here), and issues #69, #187, #211, #221, #222, #223 with PRs #224, #225, #226.

Known items touched again, and what is new:

- **`limits.C || 3`** ("Not confirmed" in the bug scan): not re-filed; see #290.
- **Back-to-back target** (#69, #222): the target stays. New: the odds to it are wrong.
- **Missing `pickHistory` in the harness:** #293. New here: the size of the effect over 160 paired drafts, and that #223's off-by-default condition was met.
- **Monte Carlo without calibration** (`app-server-8`): not re-filed. New: most of the disagreement comes from ADP numbers against ADP order.
- **`ev2 === 0`** and the **empty-board banner** ("Not confirmed"): no new evidence, not raised.

Each finding was searched in open and closed issues; no other duplicate was found.

## Appendix: scripts

Paths assume the repo root as the working directory and the scripts in `$TMPDIR/a263/`.

<details><summary><code>h.js</code></summary>

```js
// Paired strategy experiments: same opponents and seeds as scripts/mock_draft.js, patched in-memory copies of the engine.
const fs=require('fs'),path=require('path'),Module=require('module');const R=process.cwd();
const src=fs.readFileSync(R+'/public/js/gametheory.js','utf8');
const rep=(s,a,b)=>{if(!s.includes(a))throw new Error('patch miss: '+a.slice(0,60));return s.replace(a,()=>b)};
const load=(patches)=>{let s=src;patches.forEach(([a,b])=>{s=rep(s,a,b)});const m={exports:{}};new Function('module','exports','self',s)(m,m.exports,undefined);return m.exports};
const P={
 // a centre who can only start at F is worth FP over a replacement forward
 cInF:[["    return discountVorp(base, mult);","    else if (skaterRepl !== null && skaterRepl !== undefined && fp && rawVorp >= 0 && positions.indexOf('C') !== -1 && limits && counts && (counts.C || 0) >= limits.C && (counts.F || 0) < limits.F) base = Math.max(0, Math.min(rawVorp, fp - skaterRepl));\n    return discountVorp(base, mult);"]],
 noTail:[["if (stillHere < 1e-6) return Math.exp(-Math.max(0, targetPick - availableAt) / std);","if (stillHere < 1e-6) { var z0=(availableAt-mu)/std; return Math.exp(-(z0+1/z0)*Math.max(0,targetPick-availableAt)/std); }"]],
 noDouble:[[" + (1.0 - cand.survivalProb) * cand.dropoff;",";"]],
 cond:[["      : pSurvive(targetTurn, adpNum, stdDev));","      : pSurvive(targetTurn, adpNum, stdDev, 0, ctx.currentPick));"]],
 noWait:[['if (c.action !== "WAIT (ADP Safe)" || c.adjVorp > bestUrgentVorp)','if (true)']],
 noDecisive:[['var decisive = gtAdv >= 2.0 ? 1 : 0;','var decisive = 0;']],
 anyPos:[['if ((r.pos || [])[0] !== group) continue;','']],
 single:[["    var plans = [];\n    for (var i = 0; i < candidates","    if (ctx.single) return candidates.map(function(a){return {name:a.name, ev:a.adjVorp+(ctx.last?0:expectedNext(a,a,counted([a])))};}).sort(function(x,y){return y.ev-x.ev;});\n    var plans = [];\n    for (var i = 0; i < candidates"],
  ["      pair: pair,\n      calibration: calibration","      single: planBackToBack(availableRows, rosterCounts, rosterLimits, {single:true,last:phase.targetTurn>phase.totalPicks,stdDev:stdDev,skaterRepl:skaterRepl,nextTurn:phase.targetTurn,calibration:calibration,currentPick:currentPick}),\n      pair: pair,\n      calibration: calibration"]],
};
const d=JSON.parse(fs.readFileSync(R+'/draft_data.json'));const players=d.players;
const LIM={C:2,F:6,D:6,G:2,UTIL:1,FLEX:6},T=8,N=22;const G0=load([]);
const md=fs.readFileSync(R+'/scripts/mock_draft.js','utf8');
const mk=new Function('GT','players','slotsCfg','ROUNDS','LIMITS','TEAMS',md.slice(md.indexOf('function espnAdp'),md.indexOf('function runDraft'))+';return {makePicker,lineupPoints}')(G0,players,d.config.league.slots,N,LIM,T);
function run(slot,seed,GT,hist,pol,log){
 const pk=Array.from({length:T},(_,i)=>mk.makePicker(G0.mulberry32(seed*100+(process.env.OPP==='shared'?0:i)),i+1===slot?0:+(process.env.NOISE||7)));
 const dr=new Set(),teams=Array.from({length:T},()=>[]),h=[],mine={},dro={};
 for(let p=1;p<=T*N;p++){const o=G0.getPickDetails(p,T).ownerSlot;let c;
  if(o===slot&&GT){const res=GT.evaluateBoard(players,{currentPick:p,slot,teams:T,stdDev:7,drafted:dro,mine,rosterCounts:GT.getRosterCounts(h,LIM),rosterLimits:LIM,...(hist?{pickHistory:h}:{})});
   const nm=pol(res);c=players.find(x=>x.n===nm);if(log)log(res,p,h,nm);}
  else c=pk[o-1](dr,teams[o-1]);
  dr.add(c.n);teams[o-1].push(c);(o===slot?mine:dro)[c.n]=true;h.push({pickNumber:p,name:c.n,pos:c.p,isMine:o===slot});}
 const s=teams.map(mk.lineupPoints);return {pts:s[slot-1],s,rank:1+s.filter(x=>x>s[slot-1]).length,h};}
const best=r=>(r.liveProtocol.bestPick||r.availableRows[0]).name;
const greedy=r=>r.availableRows.slice().sort((a,b)=>b.adjVorp-a.adjVorp)[0].name;
const cmpP=r=>{const m=r.topMatchup;return m.cmp.waitOnA?m.playerB.name:m.playerA.name};
module.exports={load,P,run,best,greedy,cmpP,G0,players,LIM,mk};
if(require.main===module){
 const V={shipped:[[],0,best],'shipped+hist':[[],1,best],greedyVORP:[[],0,greedy],comparator:[[],0,cmpP],cInF:[P.cInF,0,best],'greedy+cInF':[P.cInF,0,greedy],noDouble:[P.noDouble,0,best],
 single:[P.single,0,r=>r.single?r.single[0].name:best(r)],'single+hist':[P.single,1,r=>r.single?r.single[0].name:best(r)],'single+cInF':[[...P.single,...P.cInF],0,r=>r.single?r.single[0].name:best(r)],cond:[P.cond,0,best],noWait:[P.noWait,0,best],noDecisive:[P.noDecisive,0,best],anyPosFallback:[P.anyPos,0,best],'noWait+noDecisive':[[...P.noWait,...P.noDecisive],0,best],'cmp anyPos':[P.anyPos,0,cmpP],'hist+noTail':[P.noTail,1,best],'ADP only':[null,0,null]};
 const sims=+process.argv[2],only=process.argv[3]?process.argv[3].split(';'):Object.keys(V);const cacheB={};
 const seeds=[];for(let sl=1;sl<=8;sl++)for(let i=0;i<sims;i++)seeds.push([sl,1000+i]);
 const base=seeds.map(([a,b])=>run(a,b,G0,0,best));
 for(const k of only){const [pt,hi,pol]=V[k];const g=pt?load(pt):null;const r=k==='shipped'?base:seeds.map(([a,b])=>run(a,b,g,hi,pol));
  const df=r.map((x,i)=>x.pts-base[i].pts);const m=df.reduce((a,b)=>a+b,0)/df.length;const se=Math.sqrt(df.reduce((a,b)=>a+(b-m)**2,0)/(df.length-1)/df.length);
  console.log(k.padEnd(14),'pts',(r.reduce((a,b)=>a+b.pts,0)/r.length).toFixed(0),'vs shipped',m.toFixed(1),'±',(1.96*se).toFixed(1),'rank',(r.reduce((a,b)=>a+b.rank,0)/r.length).toFixed(2),'n',r.length);}
}
```

</details>

<details><summary><code>surv.js</code></summary>

```js
// Reliability of the shown survival odds: prediction at my pick vs whether an opponent took him before my next pick.
const H=require('./h.js');const {G0,run,best}=H;
const cond=H.load(H.P.cond);const rec={};const add=(k,p,o)=>{(rec[k]=rec[k]||[]).push([p,o])};const bias={};
for(let sl=1;sl<=8;sl++)for(let s=0;s<6;s++){
 const pend=[];const out=run(sl,1000+s,G0,1,best,(res,p,h,nm)=>{
  const ph=p<=22?'early':p<=88?'mid':'late';const opp=G0.getNextSnakePick(p,sl,8)-p-1;
  if(res.calibration){const c=res.calibration;const b=Math.floor(p/32)*32;(bias[b]=bias[b]||[]).push([c.all.mean,c.all.sd])}
  if(res.targetTurn>176)return;
  res.availableRows.forEach(r=>{if(r.name===nm||!r.adp)return;if(r.adp>res.targetTurn+25)return;
   const c=res.calibration;const rm=c&&(c.byPos[r.pos[0]]||c.all);
   pend.push({n:r.name,p,t:res.targetTurn,ph,opp,shown:r.survivalProb,unc:G0.pSurvive(res.targetTurn,r.adp,7),con:G0.pSurvive(res.targetTurn,r.adp,7,0,p),tail:!!rm&&(1-G0.normalCDF(p,r.adp+rm.mean,rm.sd))<1e-6})})});
 const at={};out.h.forEach(x=>at[x.name]=x);
 pend.forEach(q=>{const x=at[q.n];if(x&&x.isMine&&x.pickNumber<=q.t)return;const o=(!x||x.pickNumber>=q.t)?1:0;
  const g=q.opp===0?'back-to-back':q.ph;add(g+' shown',q.shown,o);add(g+' fixed sd7',q.unc,o);add(g+' fixed sd7, still-here',q.con,o);if(q.tail)add('overdue-tail fallback shown',q.shown,o)});
}
for(const k of Object.keys(rec).sort()){const a=rec[k];const br=a.reduce((s,[p,o])=>s+(p-o)**2,0)/a.length;const bins=[0,.2,.4,.6,.8,1.0001];
 console.log(k.padEnd(34),'n',String(a.length).padStart(6),'mean pred',(a.reduce((s,x)=>s+x[0],0)/a.length).toFixed(3),'actual',(a.reduce((s,x)=>s+x[1],0)/a.length).toFixed(3),'Brier',br.toFixed(4),bins.slice(0,-1).map((b,i)=>{const z=a.filter(([p])=>p>=b&&p<bins[i+1]);return z.length?(z.reduce((s,x)=>s+x[0],0)/z.length*100).toFixed(0)+'→'+(z.reduce((s,x)=>s+x[1],0)/z.length*100).toFixed(0)+'%':'-'}).join('  '))}
console.log('calibration mean/sd by pick (room truth: unbiased, sd 7)');for(const b in bias){const a=bias[b];console.log('picks',b+'+',(a.reduce((s,x)=>s+x[0],0)/a.length).toFixed(1),(a.reduce((s,x)=>s+x[1],0)/a.length).toFixed(1))}
```

</details>

<details><summary><code>rank.js</code></summary>

```js
// Same reliability test, adding: expected pick = current pick + his ADP rank among players still on the board.
const {G0,run,best}=require('./h.js');const rec={};const add=(k,p,o)=>{(rec[k]=rec[k]||[]).push([p,o])};
for(let sl=1;sl<=8;sl++)for(let s=0;s<6;s++){const pend=[];const out=run(sl,1000+s,G0,1,best,(res,p,h,nm)=>{if(res.targetTurn>176)return;
 const ord=res.availableRows.filter(r=>r.adp&&r.name!==nm).sort((a,b)=>a.adp-b.adp);
 ord.forEach((r,i)=>{if(r.adp>res.targetTurn+25)return;pend.push({n:r.name,t:res.targetTurn,ph:p<=22?'early':p<=88?'mid':'late',shown:r.survivalProb,raw:G0.pSurvive(res.targetTurn,r.adp,7),rank:res.targetTurn===p+1?1:1-G0.normalCDF(res.targetTurn-.5,p+i+1,7)})})});
 const at={};out.h.forEach(x=>at[x.name]=x);pend.forEach(q=>{const x=at[q.n];if(x&&x.isMine&&x.pickNumber<=q.t)return;const o=(!x||x.pickNumber>=q.t)?1:0;for(const k of ['shown','raw','rank'])add(q.ph+' '+k,q[k],o)})}
for(const k of Object.keys(rec).sort()){const a=rec[k];console.log(k.padEnd(12),'n',a.length,'pred',(a.reduce((s,x)=>s+x[0],0)/a.length).toFixed(3),'actual',(a.reduce((s,x)=>s+x[1],0)/a.length).toFixed(3),'Brier',(a.reduce((s,[p,o])=>s+(p-o)**2,0)/a.length).toFixed(4))}
const o=G0&&require('./h.js').players.map(p=>p.adp.espn||p.adp.average||p.adp.yahoo).filter(Boolean).sort((a,b)=>a-b);console.log('ADP of the Nth player:',[8,24,48,64,96,128,160,176].map(n=>n+':'+o[n-1]).join(' '));
```

</details>

<details><summary><code>slots.js</code></summary>

```js
const {G0,run,best}=require('./h.js');let o=[];for(let sl=1;sl<=8;sl++){let a=0,n=20;for(let s=0;s<n;s++)a+=run(sl,1000+s,G0,1,best).pts-run(sl,1000+s,G0,0,best).pts;o.push(sl+': '+(a/n).toFixed(0))}console.log('calibration on minus off, mean lineup pts by slot (20 sims)',o.join('  '));
```

</details>

<details><summary><code>probe.js</code></summary>

```js
const R=process.cwd();const G=require(R+'/public/js/gametheory.js');const d=require(R+'/draft_data.json');const P=d.players;
const L={C:2,F:6,D:6,G:2,UTIL:1,FLEX:6};
const c={};P.forEach(p=>{const k=p.p.join(',')+'|'+p.posLabel;c[k]=(c[k]||0)+1});console.log('pos',c);
const rep={};P.forEach(p=>{const k=p.p[0];const v=(p.fp-p.vorp).toFixed(0);rep[k]=rep[k]||{};rep[k][v]=(rep[k][v]||0)+1});console.log('repl',rep);
console.log('noADP',P.filter(p=>{const a=p.adp||{};return !(a.espn||a.average||a.yahoo)}).length,'top noADP',P.filter(p=>{const a=p.adp||{};return !(a.espn||a.average||a.yahoo)}).slice(0,3).map(p=>[p.n,p.vorp]));
console.log('MC teams',G.roundSurvivalProbabilities(P[20].n,[3,4,5],200,{players:P,teams:12,slot:12,currentPick:1,seed:1}));
const nul=P.find(p=>!(p.adp&&(p.adp.espn||p.adp.average||p.adp.yahoo)));if(nul)console.log('MC null adp',G.roundSurvivalProbabilities(nul.n,[3],100,{players:P,teams:8,slot:8,seed:1}), 'live',G.pSurvive(17,999,7));
console.log('overdue sweep adp A, at pick 100 -> 108, sd 8');for(let a=90;a>=40;a-=4)console.log(a,G.pSurvive(108,a,8,0,100).toFixed(4));
for(let a=63;a>=61;a-=.25)console.log(a,G.pSurvive(108,a,8,0,100).toFixed(4));
// zero live cliff
console.log('cliff tie',G.computeDynamicCliffs([{name:'a',pos:['D'],rawVorp:50,dropoff:64},{name:'b',pos:['D'],rawVorp:50,dropoff:64},{name:'c',pos:['D'],rawVorp:50,dropoff:3}]));
// turn
const e=G.evaluateBoard(P,{currentPick:8,slot:8,teams:8,rosterLimits:L,drafted:Object.fromEntries(P.slice().sort((a,b)=>(a.adp.espn||999)-(b.adp.espn||999)).slice(0,7).map(p=>[p.n,1])),mine:{},rosterCounts:{C:0,F:0,D:0,G:0,total:0}});
console.log(e.liveProtocol.headline,e.liveProtocol.subtext);console.log(e.shortlist.map(s=>[s.name,s.survivalProb.toFixed(2),s.action,s.gtTradeoff.badgeText]));console.log('matchup',e.topMatchup.cmp.verdict,'red',e.redAlerts.map(r=>r.name));
// no limits
const mine=Object.fromEntries(P.slice(0,22).map(p=>[p.n,1]));const nl=G.evaluateBoard(P,{currentPick:177,slot:8,teams:8,mine});console.log('nolimits 177',nl.draftComplete,nl.rosterComplete,nl.liveProtocol.headline);
// flex 0
const L0={C:2,F:6,D:6,G:2,UTIL:0,FLEX:0};const cts={C:2,F:6,D:6,G:1,total:15};console.log('mustfill flex0',G.getMustFillGroups(cts,L0));
const byAdp=P.slice().sort((a,b)=>(a.adp.espn||999)-(b.adp.espn||999));const dr=Object.fromEntries(byAdp.slice(0,60).map(p=>[p.n,1]));
let f=G.evaluateBoard(P,{currentPick:121,slot:8,teams:8,rosterLimits:L0,rosterCounts:cts,drafted:dr});console.log('flex0 last pick',f.shortlist.slice(0,4).map(s=>[s.name,s.posLabel,s.adjVorp.toFixed(1)]), f.targetTurn,'draftComplete at 129:',G.evaluateBoard(P,{currentPick:129,slot:8,teams:8,rosterLimits:L0,rosterCounts:{C:2,F:6,D:6,G:2,total:16},drafted:dr}).draftComplete);
const t=process.hrtime.bigint();for(let i=0;i<20;i++)G.evaluateBoard(P,{currentPick:8,slot:8,teams:8,rosterLimits:L});console.log('ms/eval',Number(process.hrtime.bigint()-t)/2e7);
```

</details>

<details><summary><code>p2.js</code></summary>

```js
const H=require('./h.js');const {G0:G,players:P,LIM:L}=H;
// disagreement of panels
let n=0,dis=0,pairN=0,pairDis=0,unwarr=0,topN=0,ex=[];const {run,best}=H;
for(const sl of [1,3,5,8])for(let s=0;s<4;s++)run(sl,1000+s,G,1,best,(r,p)=>{const b=r.liveProtocol.bestPick;if(!b)return;const m=r.topMatchup;const w=m.cmp.waitOnA?m.playerB:m.playerA;
 if(r.pair){pairN++;if(w.name!==r.pair.first.name&&w.name!==r.pair.second.name){pairDis++;}}
 else{n++;if(w.name!==b.name){dis++;if(ex.length<4)ex.push([sl,p,'banner: '+b.name,m.cmp.verdict])}}
 const t=m.playerA;topN++;if(t.survivalProb>.5&&/will not survive/.test(t.gtTradeoff.advice)){unwarr++;if(unwarr<3)console.log('claim:',t.survivalProb.toFixed(2),t.gtTradeoff.advice)}});
console.log('single picks',n,'banner!=comparator',dis,'| pairs',pairN,'comparator pick outside pair',pairDis,'| "will not survive" with >50% odds',unwarr,'of',topN);console.log(ex);
// MC vs pSurvive
for(const [cp,label] of [[1,'pick 1 slot 5'],[45,'pick 45 slot 5']]){const byAdp=P.filter(p=>p.adp.espn).sort((a,b)=>a.adp.espn-b.adp.espn);const dr=Object.fromEntries(byAdp.slice(0,cp-1).map(p=>[p.n,1]));
 console.log(label);for(const i of [cp+3,cp+9,cp+15,cp+25,cp+40]){const p=byAdp[i];const r=G.roundSurvivalProbabilities(p.n,[1,2,3,4,5,6,7,8,9],1500,{players:P,teams:8,slot:5,currentPick:cp,drafted:dr,seed:3});
 console.log(' ',p.n.padEnd(20),p.adp.espn,Object.keys(r.myPicks).slice(0,4).map(k=>'#'+r.myPicks[k]+' MC '+(r.roundSurvival[k]*100).toFixed(0)+' / pS '+(G.pSurvive(r.myPicks[k],p.adp.espn,7)*100).toFixed(0)+' / cond '+(G.pSurvive(r.myPicks[k],p.adp.espn,7,0,cp)*100).toFixed(0)).join('   '))}}
// overdue star MC
{const byAdp=P.filter(p=>p.adp.espn).sort((a,b)=>a.adp.espn-b.adp.espn);const star=byAdp[4];const dr=Object.fromEntries(byAdp.slice(0,45).filter(p=>p!==star).map(p=>[p.n,1]));const h=Object.keys(dr).slice(0,44).map((n,i)=>({name:n,pickNumber:i+1,isMine:false}));
 for(const ph of [h,undefined]){const e=G.evaluateBoard(P,{currentPick:45,slot:5,teams:8,rosterLimits:L,drafted:dr,mine:{},...(ph?{pickHistory:ph}:{})});const r=e.availableRows.find(x=>x.name===star.n);console.log('overdue',star.n,star.adp.espn,'at #45 ->',e.targetTurn,r.survivalProb.toFixed(4),r.action, 'hist',!!ph)}
 console.log('MC',G.roundSurvivalProbabilities(star.n,[6,7],1000,{players:P,teams:8,slot:5,currentPick:45,drafted:dr,seed:3}).rounds)}
// Grader
{const g=[];for(const sl of [1,4,8])for(let s=0;s<4;s++){for(const k of ['eng','adp']){const o=run(sl,1000+s,k==='eng'?G:null,1,best);const r=G.gradeDraft(o.h,P,{rosterLimits:L});g.push([k,r.summary.grade,r.summary.captureRatio.toFixed(2),r.summary.totalCapturedVorp.toFixed(0),r.summary.totalExpectedVorp.toFixed(0),'rank',o.rank]);
   if(sl===4&&s===0&&k==='adp'){const all=[];for(let t=1;t<=8;t++){const hh=o.h.map(x=>({...x,isMine:G.getPickDetails(x.pickNumber,8).ownerSlot===t}));const q=G.gradeDraft(hh,P,{rosterLimits:L});all.push([t,q.summary.grade,q.summary.captureRatio&&q.summary.captureRatio.toFixed(2),o.s[t-1].toFixed(0)])}console.log('ADP room: slot, grade, ratio, lineup pts',JSON.stringify(all))}}}
 console.log(g.map(x=>x.join(' ')).join('\n'));
 const goal=P.filter(p=>p.p[0]==='C').slice(0,22);const r=G.gradeDraft(goal.map((p,i)=>({pickNumber:8*i+5,name:p.n,pos:p.p,isMine:true})),P,{rosterLimits:L});console.log('22 centres',r.summary.grade,r.positionalBalance.verdict);
 const late=P.filter(p=>p.vorp<0&&p.adp.espn).slice(0,5);const r2=G.gradeDraft(late.map((p,i)=>({pickNumber:170+i,name:p.n,pos:p.p,isMine:true})),P,{rosterLimits:L});console.log('late-only picks',r2.graded,r2.summary.grade,r2.summary.gradeLabel,r2.summary.totalExpectedVorp);}
// last round
{let c=0,k=0;const exs=[];for(const sl of [1,2,3,4,5,6,7,8])for(let s=0;s<3;s++)run(sl,1000+s,G,1,best,(r,p,h,nm)=>{if(r.targetTurn>176||(r.pair&&r.pair.nextTurn>176)){k++;const b=r.availableRows.slice().sort((x,y)=>y.adjVorp-x.adjVorp)[0];const got=r.availableRows.find(x=>x.name===nm);if(got.adjVorp<b.adjVorp-.05){c++;if(exs.length<5)exs.push([sl,p,r.targetTurn,nm,got.adjVorp.toFixed(1),'best',b.name,b.adjVorp.toFixed(1),r.pair?'pair':''])}}});console.log('final picks',k,'not best AdjVORP',c,JSON.stringify(exs))}
```

</details>

<details><summary><code>p3.js</code></summary>

```js
const {G0:G,players:P,LIM:L,load,P:X}=require('./h.js');
const byF=P.filter(p=>p.p[0]==='F'),byC=P.filter(p=>p.p[0]==='C');
// C full, F open
{const mineN=byC.slice(0,2);const dr={};P.forEach(p=>{if(p.vorp>150)dr[p.n]=1});mineN.forEach(p=>delete dr[p.n]);const rc={C:2,F:2,D:3,G:1,total:8};
const e=G.evaluateBoard(P,{currentPick:69,slot:5,teams:8,rosterLimits:L,rosterCounts:rc,mine:Object.fromEntries(mineN.map(p=>[p.n,1])),drafted:dr});
const f=e.availableRows.filter(r=>r.pos[0]==='F').sort((a,b)=>b.adjVorp-a.adjVorp)[0],c=e.availableRows.filter(r=>r.pos[0]==='C'&&r.fp<f.fp).sort((a,b)=>b.adjVorp-a.adjVorp)[0];
console.log('C full, F open:',c.name,c.posLabel,'FP',c.fp,'adjVorp',c.adjVorp.toFixed(1),'|',f.name,f.posLabel,'FP',f.fp,'adjVorp',f.adjVorp.toFixed(1))}
// UTIL-only cliff
{const dr={};P.forEach(p=>{if(p.vorp>60)dr[p.n]=1});const rc={C:2,F:6,D:6,G:2,total:16};
const e=G.evaluateBoard(P,{currentPick:125,slot:5,teams:8,rosterLimits:L,rosterCounts:rc,drafted:dr});console.log('UTIL only',e.shortlist.slice(0,5).map(s=>[s.name,s.posLabel,'fp',s.fp,'raw',s.rawVorp,'adj',s.adjVorp.toFixed(1),'cliff',s.dropoff.toFixed(1),'surv',s.survivalProb.toFixed(2)].join(' ')), e.liveProtocol.headline)}
// omitted slot/teams
{const e=G.evaluateBoard(P,{currentPick:5,rosterLimits:L});console.log('omit slot: board target',e.targetTurn,'getNextSnakePick',G.getNextSnakePick(5),'MC slot',G.runMonteCarlo(P,{targets:['x']},2,1,{}).slot)}
console.log('goalies 1 slot left: both full?');{const rc={C:0,F:0,D:0,G:1,total:1};const e=G.evaluateBoard(P,{currentPick:20,slot:5,teams:8,rosterLimits:L,rosterCounts:rc});const g=e.availableRows.filter(r=>r.pos[0]==='G').sort((a,b)=>b.adjVorp-a.adjVorp);const m=G.comparePlayersGameTheory(g[0],g[1],null,null,e.targetTurn,7,e.availableRows);console.log(g[0].name,g[0].adjVorp,g[1].name,g[1].adjVorp,'EV2',m.evOption2.toFixed(1),'pB',m.pSurviveB.toFixed(2),'real value of 2nd goalie (bench 0.3)',(g[1].adjVorp*.3).toFixed(1))}
// stale static dropoff frequency
{let e=G.evaluateBoard(P,{currentPick:5,slot:5,teams:8,rosterLimits:L});console.log('zero vorp ties with stale cliff on sample at start',e.availableRows.filter(r=>r.dropoff>0).length)}
// turn-of-draft: FLEX 0 mid draft
{const L0={C:2,F:6,D:6,G:2,UTIL:0,FLEX:0};const rc={C:2,F:6,D:6,G:1,total:15};const dr={};P.forEach(p=>{if(p.p[0]==='G'&&p.vorp>10||p.vorp>200)dr[p.n]=1});const e=G.evaluateBoard(P,{currentPick:124,slot:5,teams:8,rosterLimits:L0,rosterCounts:rc,drafted:dr});console.log('FLEX 0, only G open, last pick:',e.shortlist.slice(0,3).map(s=>s.name+' '+s.posLabel+' '+s.adjVorp.toFixed(1)))}
```

</details>

<details><summary><code>p4.js</code></summary>

```js
const {G0:G,players:P,LIM:L,run,best}=require('./h.js');
for(const o of [['as the app calls it',()=>G.roundSurvivalProbabilities(P[20].n,[3,4,5],1000,{players:P,teams:12,slot:12,currentPick:1,seed:1})],['teams passed the way that works',()=>{const r=G.runMonteCarlo(P,{teams:12,slot:12,currentPick:1,seed:1,targets:[P[60].n]},5,1000);return {...r,name:P[60].n,rounds:r.targets[0].roundSurvival}}],['app call, same player',()=>G.roundSurvivalProbabilities(P[60].n,[1,2,3,4,5],1000,{players:P,teams:12,slot:12,currentPick:1,seed:1})],['app call, 10 teams slot 3',()=>G.roundSurvivalProbabilities(P[60].n,[1,2,3,4,5],1000,{players:P,teams:10,slot:3,currentPick:1,seed:1})]]){const r=o[1]();console.log(o[0],r.name,'teams',r.teams,'myPicks',JSON.stringify(r.myPicks),'survival',JSON.stringify(r.rounds))}
{const L0={C:2,F:6,D:6,G:2,UTIL:0,FLEX:0};const rows=[{name:'Third centre',pos:['C','F'],posLabel:'C',vorp:40,fp:220,adp:100},{name:'Last goalie',pos:['G'],posLabel:'G',vorp:-5,fp:270,adp:120}];
for(const [n,l] of [['FLEX 0',L0],['FLEX 1',{...L0,F:5,UTIL:1,FLEX:1}]]){const rc={C:2,F:n==='FLEX 0'?6:6,D:6,G:1,total:15};const e=G.evaluateBoard(rows,{currentPick:124,slot:5,teams:8,rosterLimits:l,rosterCounts:rc});console.log(n,'only G open, last roster spot -> best pick:',e.liveProtocol.bestPick.name,'mustFill',G.getMustFillGroups(rc,l))}}
let n=0,lo=0,sum=0;for(const sl of [2,4,7])for(let s=0;s<3;s++){let last=null;run(sl,1000+s,G,1,best,(r,p,h,nm)=>{ // state right after my pick: opponents on the clock
 const mine={},dr={};h.forEach(x=>(x.isMine?mine:dr)[x.name]=1);mine[nm]=1;const c=P.find(x=>x.n===nm);const hh=[...h,{pickNumber:p,name:nm,pos:c.p,isMine:true}];
 const e=G.evaluateBoard(P,{currentPick:p+1,slot:sl,teams:8,rosterLimits:L,rosterCounts:G.getRosterCounts(hh,L),mine,drafted:dr,pickHistory:hh});if(e.onTheClock||!e.shortlist.length||e.targetTurn>176)return;n++;const q=e.shortlist[0].survivalProb;sum+=q;if(q<.5)lo++})}
console.log('waiting: top "target" has <50% odds of reaching me',lo,'of',n,'mean',(sum/n).toFixed(2));
```

</details>

<details><summary><code>p5.js</code></summary>

```js
const {G0:G,players:P,LIM:L}=require('./h.js');
console.log('positive-VORP players on the sample board:',['C','F','D','G'].map(k=>k+' '+P.filter(p=>p.p[0]===k&&p.vorp>0).length).join(', '));
for(const [need,rc] of [['G',{C:2,F:8,D:10,G:1,total:21}],['D',{C:2,F:12,D:5,G:2,total:21}]]){
 const dr={};P.forEach(p=>{if(p.p[0]===need?p.vorp>0:p.vorp>40)dr[p.n]=1});
 const e=G.evaluateBoard(P,{currentPick:172,slot:5,teams:8,rosterLimits:L,rosterCounts:rc,drafted:dr});
 console.log('last pick, only',need,'open, mustFill',G.getMustFillGroups(rc,L),'onTheClock',e.onTheClock,'->',e.shortlist.slice(0,4).map(s=>`${s.name} ${s.posLabel} raw ${s.rawVorp} adj ${s.adjVorp.toFixed(1)}`).join(' | '))}
```

</details>

<details><summary><code>fix.js</code></summary>

```js
// Apply each proposed fix to a scratch copy and run the engine tests against it.
const fs=require('fs'),path=require('path'),cp=require('child_process');const R=process.cwd(),W=path.join(__dirname,'copy');
fs.rmSync(W,{recursive:true,force:true});for(const f of ['public/js','test','scripts'])fs.cpSync(R+'/'+f,W+'/'+f,{recursive:true});fs.cpSync(R+'/yahoo-sync',W+'/yahoo-sync',{recursive:true});for(const f of ['draft_data.json','package.json'])fs.copyFileSync(R+'/'+f,W+'/'+f);
const H=require('./h.js');const src=fs.readFileSync(R+'/public/js/gametheory.js','utf8');
const F={none:[],
'engine-1':H.P.cInF,
'engine-2':[["cfg.teams || draftOrder)","cfg.teams || (options.teams || draftOrder))"]],
'engine-3':[["    var usefulRows = availableRows.filter(","    if (mustFill) { var fits = availableRows.filter(function (p) { return p.pos.some(function (g) { return mustFill.indexOf(g) !== -1; }); }); if (fits.length) availableRows = fits; }\n    var usefulRows = availableRows.filter("],["function rankShortlist(availableRows)","function rankShortlist(availableRows, mustFill)"],["rankShortlist(availableRows);","rankShortlist(availableRows, evalCtx.mustFill);"]],
'engine-6':[["    var surv = isDrafted ? 0 : (room","    var surv = isDrafted ? 0 : ctx.nobodyBetween ? 1 : (room"],["skaterRepl: skaterRepl, calibration: calibration, currentPick: currentPick\n    };","skaterRepl: skaterRepl, calibration: calibration, currentPick: currentPick,\n      nobodyBetween: phase.onTheClock && phase.targetTurn === currentPick + 1\n    };"]],
'engine-7':[["    var stillHere = 1.0 - normalCDF(availableAt, mu, std);\n    if (stillHere < 1e-6) return Math.exp(-Math.max(0, targetPick - availableAt) / std);\n    return Math.max(0, Math.min(1, gone / stillHere));","    function logS(x) { var z = (x - mu) / std; return z <= 1 ? Math.log(1.0 - normalCDF(z, 0, 1)) : Math.log(1.0 - normalCDF(1, 0, 1)) - 1.525 * (z - 1); }\n    return Math.min(1, Math.exp(logS(targetPick) - logS(availableAt)));"]]};
for(const k in F){let s=src;for(const [a,b] of F[k]){if(!s.includes(a))throw k+a;s=s.replace(a,()=>b)}fs.writeFileSync(W+'/public/js/gametheory.js',s);
 for(const t of ['test_gametheory.js','test_mock_draft.js']){const r=cp.spawnSync('node',['test/'+t],{cwd:W,encoding:'utf8'});const e=(r.stderr.match(/(AssertionError.*|\w*Error: .*)/)||[''])[0].slice(0,200),l=(r.stderr.match(/test_\w+\.js:\d+/)||[''])[0];console.log(k.padEnd(9),t.padEnd(20),r.status===0?'pass':'FAIL '+l+' '+e)}
 delete require.cache[W+'/public/js/gametheory.js'];const G=require(W+'/public/js/gametheory.js');const P=H.players;
 if(k==='engine-7')console.log('  sweep',[95,90,82,70,62,58,42].map(a=>a+':'+G.pSurvive(108,a,8,0,100).toFixed(3)).join(' '));
 if(k==='engine-2')console.log('  teams',G.roundSurvivalProbabilities(P[60].n,[3],50,{players:P,teams:12,slot:12,seed:1}).teams);
 if(k==='engine-3'){const dr={};P.forEach(p=>{if(p.p[0]==='G'?p.vorp>0:p.vorp>40)dr[p.n]=1});console.log('  last pick',G.evaluateBoard(P,{currentPick:172,slot:5,teams:8,rosterLimits:H.LIM,rosterCounts:{C:2,F:8,D:10,G:1,total:21},drafted:dr}).liveProtocol.bestPick.posLabel)}
}
```

</details>
