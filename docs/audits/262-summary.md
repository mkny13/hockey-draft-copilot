# Audit 262: ranked summary

The app is mostly built the right way: picks are recorded reliably, the roster rules fit your league, and its advice clearly beats drafting by average draft position.
The most important problem is that its "wait or take him now" reasoning currently costs you points: in simulated drafts, simply taking the most valuable player left for your roster did about 2% better.
The different panels also sometimes recommend different players for the same pick, and a third centre is rated too highly.
Separately, most of the hockey statistics lookups have stopped working because the league changed its data service, and the weekly check meant to notice this reported that all was well.
Every fix worth making is already filed or done, and the choices that would change what you see are listed below for you to consider.

Issue #267, part of #262. Written by **Claude Opus 5.6** on 2026-12-29 at commit `9401823`. Report only: no code, tests or other docs changed.

Area reports, which hold the evidence and file references:

- [Draft engine](262-engine.md) (#263, Claude Opus 5.6)
- [App and server](262-app-server.md) (#264, Claude Sonnet 5.6)
- [NHL stats server, data scripts and board](262-mcp-data.md) (#265, Claude Sonnet 5.6)
- [Test runner, smoke scripts, hooks and CI](262-tooling.md) (#266, Claude Sonnet 5.6)

Terms used below: **ADP** is the average position at which a player is drafted. **Survival odds** are the app's estimate that a player will still be there at your next turn. **Points** are the projected season points of the best starting lineup, about 5,500 per team in the simulations.

## Ranked findings

Ranked by effect on a live draft, then risk of silent failure, then upkeep cost. Severity is after the recheck below.

### Effect on a live draft

| Rank | Finding | Severity | Kind | Finding ids | Issue |
|---|---|---|---|---|---|
| 1 | The ranking loses about 118 points to "take the most valuable player left". The banner and the head-to-head panel named different players on 70 of 268 ordinary picks. Adjusting to the room's habits costs about 13 more points, but only because of this ranking. | high | design | engine-4, engine-14 | Recommendation 1 |
| 2 | A third centre is valued as a centre although he would play forward. Fixing this alone gained about 138 points. | high | correctness | engine-1 | [#297](https://github.com/mkny13/hockey-draft-copilot/issues/297) |
| 3 | With one starting spot left, the app can recommend someone who can't fill it, such as a centre when you need a goalie. Rare: it never happened in the simulated drafts. | high | correctness | engine-3 | [#299](https://github.com/mkny13/hockey-draft-copilot/issues/299) |
| 4 | The "×" button in the pick history can delete the wrong pick when two entries share a pick number. | medium | correctness | app-server-4 | [#292](https://github.com/mkny13/hockey-draft-copilot/issues/292) |
| 5 | The advice says a player "will not survive" when his odds are good: 206 of 352 times in simulated drafts. | medium | correctness | engine-8 | [#302](https://github.com/mkny13/hockey-draft-copilot/issues/302) |
| 6 | Survival odds are too optimistic from the middle rounds on, and the simulation window gives different odds from the board for the same player. | medium | design | engine-5, app-server-8 | Recommendation 2 |
| 7 | With two picks in a row, the app shows a chance of losing a player between them, though nobody else picks. | medium | correctness | engine-6 | [#300](https://github.com/mkny13/hockey-draft-copilot/issues/300) |
| 8 | The head-to-head panel goes blank when one of its two players is far down the board (13 of 169 picks in one simulated draft). | medium | correctness | app-server-3 | [#291](https://github.com/mkny13/hockey-draft-copilot/issues/291) |
| 9 | Refreshing ADP can wipe or mix up the numbers and still report success. | medium | correctness | mcp-data-5 | [#284](https://github.com/mkny13/hockey-draft-copilot/issues/284) |
| 10 | Importing your rankings can drop ADP and ranks without saying so. | medium | correctness | mcp-data-6 | [#285](https://github.com/mkny13/hockey-draft-copilot/issues/285) |
| 11 | Refreshing ADP updates only the sample board, not your own. | medium | design | mcp-data-9 | Recommendation 3 |
| 12 | A player who has slipped very far jumps from 0.4% to 37% survival odds. | medium | correctness | engine-7 | [#301](https://github.com/mkny13/hockey-draft-copilot/issues/301) |
| 13 | A hard-coded league size of 8 wins over the real one: the server ignores the board file, the simulation window ignores the setting, and the slot menu stops at 12. No effect in your 8-team league. | medium | correctness | app-server-1, engine-2, app-server-6 | [#289](https://github.com/mkny13/hockey-draft-copilot/issues/289), [#298](https://github.com/mkny13/hockey-draft-copilot/issues/298), [#294](https://github.com/mkny13/hockey-draft-copilot/issues/294) |
| 14 | Roster rules break for other league shapes: a spot count of 0 becomes the default, left and right wing spots are dropped, and a league without bench spots loses the "fill your lineup" rule. No effect in your league. | medium | correctness | app-server-2, engine-11 | [#290](https://github.com/mkny13/hockey-draft-copilot/issues/290), then [#304](https://github.com/mkny13/hockey-draft-copilot/issues/304) |
| 15 | Cmd+U undoes the last pick. | low | correctness | app-server-9 | [#295](https://github.com/mkny13/hockey-draft-copilot/issues/295) |
| 16 | While you wait, the top "target" is often someone who will probably be gone (61 of 189 cases). | low | design | engine-13 | Recommendation 4 |
| 17 | The simulation window covers only rounds 3 to 5, so it is empty after that. | low | design | app-server-7 | Recommendation 5 |

### Risk of silent failure

| Rank | Finding | Severity | Kind | Finding ids | Issue |
|---|---|---|---|---|---|
| 18 | Five of the seven NHL statistics tools fail because the league's service now rejects the request. Draft advice doesn't use them. | high | correctness | mcp-data-1 | [#280](https://github.com/mkny13/hockey-draft-copilot/issues/280) |
| 19 | The weekly check for that kind of change passed twice while it was broken. | high | correctness | mcp-data-2 | [#281](https://github.com/mkny13/hockey-draft-copilot/issues/281) |
| 20 | The strategy check compares the app only with an ADP drafter, and leaves out a setting the live app uses, so it can't reveal rank 1. | medium | correctness, design | engine-9, app-server-5 | [#303](https://github.com/mkny13/hockey-draft-copilot/issues/303), [#293](https://github.com/mkny13/hockey-draft-copilot/issues/293) |
| 21 | A bad reply from the MoneyPuck statistics site shows up as "no players" or blank values, with no warning. | medium | correctness | mcp-data-4 | [#283](https://github.com/mkny13/hockey-draft-copilot/issues/283) |
| 22 | Statistics saved mid-season would be shown as final once the next season starts. | medium | correctness | mcp-data-3 | [#282](https://github.com/mkny13/hockey-draft-copilot/issues/282) |
| 23 | The guard on your live draft files misses some ways to delete them, and blocks harmless commands. | medium | correctness | tooling-4 | [#271](https://github.com/mkny13/hockey-draft-copilot/issues/271) |
| 24 | A test that stalls part way is reported as passed. | medium | correctness | tooling-2 | [#269](https://github.com/mkny13/hockey-draft-copilot/issues/269) |
| 25 | The check for files left behind by tests has been off since [#258](https://github.com/mkny13/hockey-draft-copilot/issues/258). | medium | correctness | tooling-1 | [#268](https://github.com/mkny13/hockey-draft-copilot/issues/268) |
| 26 | The two quick start-up checks pass with a broken extension popup or a broken statistics server. | medium | correctness | tooling-5, tooling-6 | [#272](https://github.com/mkny13/hockey-draft-copilot/issues/272), [#273](https://github.com/mkny13/hockey-draft-copilot/issues/273) |
| 27 | The schedule tool shows tomorrow's games in the evening, and sorting and season labels are wrong in places. | medium | correctness | mcp-data-7 | [#286](https://github.com/mkny13/hockey-draft-copilot/issues/286) |
| 28 | The end-of-draft grade doesn't track how good the team is: a team ranked 7th of 8 got an A. | medium | design | engine-10 | Recommendation 6 |

### Upkeep cost

| Rank | Finding | Severity | Kind | Finding ids | Issue |
|---|---|---|---|---|---|
| 29 | Tests can fail for no real reason on the computer that holds your own board. | medium | correctness | tooling-3 | [#270](https://github.com/mkny13/hockey-draft-copilot/issues/270) |
| 30 | The security check blocks the upgrade that fixes two known advisories. | low | design | tooling-7 | [#274](https://github.com/mkny13/hockey-draft-copilot/issues/274) |
| 31 | A test's helper programs can keep running, or hold up the test run. | low | correctness | tooling-8 | [#275](https://github.com/mkny13/hockey-draft-copilot/issues/275) |
| 32 | Small clean-ups in the engine, including a poor choice on your very last pick. | low | correctness, delete | engine-12 | [#305](https://github.com/mkny13/hockey-draft-copilot/issues/305) |
| 33 | Small clean-ups in the app and server. | low | delete | app-server-10, app-server-11 | [#295](https://github.com/mkny13/hockey-draft-copilot/issues/295) |
| 34 | Small clean-ups in the statistics server and board file. | low | delete | mcp-data-8 | [#287](https://github.com/mkny13/hockey-draft-copilot/issues/287) |

**Suggested order.** Do #303 and #293 first: they make the strategy check able to judge the other fixes. Both rewrite the same results in the README, so don't run them at the same time. Then do #297, then Recommendation 1 if you want it. #280 can go at any time.

No finding has two issues that duplicate each other. Where a row lists several, each fixes a different part, so keep them all.

### Recheck of high-severity findings

Each repro from the area reports was rerun at commit `9401823`. The engine, app, server and statistics code hasn't changed since the audits.

| Finding | Result | What was seen |
|---|---|---|
| engine-1 | **Confirmed, high** | A 315-point centre still scores 144.0 against 148.7 for a 404-point forward. Fix worth +138.4 ± 11.9 points over 160 paired drafts. |
| engine-2 | **Confirmed, lowered to medium** | A 12-team request still simulates 8 teams. Lowered because it only affects a side window, and only in leagues that don't have 8 teams. |
| engine-3 | **Confirmed, high** | Last pick with only a goalie spot open: the top four are all centres. The same happens with only a defence spot open. Kept high because the result is an empty starting spot. |
| engine-4 | **Confirmed, high** | "Most valuable player left" beats the app by 117.5 ± 10.6 points; following the head-to-head panel loses a further 80.7 ± 19.9. The app still beats ADP by 334.2 ± 31.4. Panels disagree on 70 of 268 picks. |
| mcp-data-1 | **Confirmed, high** | Live calls to the same five tools still return HTTP 400. The replacement request in the report returned data for all five reports. |
| mcp-data-2 | **Confirmed, high** | Five HTTP 400 replies still give a passing result, as does an emptied column. The log of the 2026-12-28 weekly run shows the same five failures and ended in success. |
| mcp-data-3 | **Confirmed, lowered to medium** | A January copy is still served the following December. Lowered because the server was added in October 2026, so it can't yet hold a mid-season copy of a finished season; the first harm would come in September 2027. |
| tooling-1 | **Confirmed, lowered to medium** | A test that writes a file into the repo still passes. Lowered because it misses stray files, not failing tests or wrong advice. The tooling audit found nothing hiding behind it. |

The point figures come from the sample board, whose values are synthetic, and from simulated opponents. The direction held under three opponent models for engine-4 and two for engine-1, but the size will differ on your real board.

## Recommendations for the owner

These change what you see or reverse an earlier decision, so no issue is filed for them. Nothing is waiting on you.

1. **Use one calculation behind every panel** (engine-4, engine-14).
   - *Gain:* about 95 to 120 more points in simulated drafts, and panels that agree with each other.
   - *Lose:* the picks would look more like "take the best value", with fewer dramatic "wait on him" calls.
   - *Advice:* yes, after #303, #293 and #297. This is the most valuable change here. The simplest version ranks by value to your roster and shows survival odds as information; it scored at least as well as the cleverer one. Leave the adjustment to the room's habits on.
2. **Base survival odds on draft order instead of the raw ADP number** (engine-5, app-server-8).
   - *Gain:* more accurate odds from about round 5, and the board and simulation window would roughly agree.
   - *Lose:* many mid and late players would show lower odds than you are used to.
   - *Advice:* yes, but after Recommendation 1. Then check whether the simulation window still needs its own adjustment to the room; probably not.
3. **Make the ADP refresh reach your own board** (mcp-data-9).
   - *Gain:* no more drafting from old ADP without realising.
   - *Lose:* nothing if the refresh just reminds you to re-import your rankings. If it updated your board itself you would save a step, but a script would be changing your private file.
   - *Advice:* add the reminder.
4. **While you wait, lead with players who can actually reach you** (engine-13).
   - *Gain:* the top target would usually still be there at your turn.
   - *Lose:* stars likely to go first would no longer top the list.
   - *Advice:* yes, as part of Recommendation 1.
5. **Have the simulation window cover your next three rounds** (app-server-7).
   - *Gain:* it would be useful for the whole draft.
   - *Lose:* the fixed view of rounds 3 to 5, which is empty once those rounds pass.
   - *Advice:* yes. It is small.
6. **Grade your starting lineup against the other teams** (engine-10).
   - *Gain:* an A would mean a strong team.
   - *Lose:* the current "value for draft position" grade, though it could stay as a second number.
   - *Advice:* only if you look at the grade.
7. **Don't let a failed test stop the app from starting** (262-tooling.md, recommendation 4).
   - *Gain:* it always opens on draft day.
   - *Lose:* a fault would be a warning you could miss. The start-up check reads only the sample board, so it never protected your own.
   - *Advice:* yes, show a warning instead.
8. **Keep automatic backups of the live draft** (262-tooling.md, recommendation 5).
   - *Gain:* you could recover a draft that was deleted by accident, which the guard in rank 23 can never fully prevent.
   - *Lose:* a few extra files on disk.
   - *Advice:* yes, if losing a draft part way would matter to you.
9. **Run the online security check on a schedule instead of in every test run** (262-tooling.md, recommendation 1).
   - *Gain:* an outage or an unrelated new advisory would stop blocking other work.
   - *Lose:* a new advisory could be noticed up to a week later. This reverses a recorded rule.
   - *Advice:* yes, weekly.
10. **Ask for less paperwork on routine library updates** (262-tooling.md, recommendation 2).
    - *Gain:* updates stop failing until someone edits a record by hand.
    - *Lose:* less hand review, although nothing checks those records against the source today.
    - *Advice:* have a script fill in the record, and keep hand review for new libraries.
11. **Drop the time limits set for each test file** (262-tooling.md, recommendation 3).
    - *Gain:* no limits to adjust by hand.
    - *Lose:* gradual slowdowns would only be flagged. This reverses #174.
    - *Advice:* leave as is. No false alarm was seen.
12. **Accept an occasional email from the weekly data check** (262-mcp-data.md, recommendation 2).
    - *Gain:* you hear about breakages like rank 18 within a week.
    - *Lose:* now and then an email about a brief fault at the other end.
    - *Advice:* accept it. It comes with #281.
13. **Remove the hidden "how unpredictable is the room" setting** (262-app-server.md, recommendation 3).
    - *Gain:* slightly less to maintain.
    - *Lose:* the only way to tune it by hand. No screen offers it.
    - *Advice:* keep it. The same goes for the unused evaluation address (recommendation 4 there), which is cheap and helps with debugging.

## What to delete

There is little dead weight. Every piece does a job, and most deletions are already in issues:

| What | Issue |
|---|---|
| Engine: comparison and trade-off values nobody reads, the unused cliff alert, copied tier and per-game fields | [#305](https://github.com/mkny13/hockey-draft-copilot/issues/305) |
| App and server: roster limits sent through settings, the reset id, the report's `meta` block, other unread values | [#295](https://github.com/mkny13/hockey-draft-copilot/issues/295) |
| Statistics server: a cache that never works, an unused counter, an unused goalie column | [#287](https://github.com/mkny13/hockey-draft-copilot/issues/287) |
| Tests: the list of accepted security advisories, once the upgrade is in | [#274](https://github.com/mkny13/hockey-draft-copilot/issues/274) |
| Tests: one-off date checks and duplicated documentation checks | Done in [#277](https://github.com/mkny13/hockey-draft-copilot/issues/277) |

Recommendation 1 would let more engine code go: the search for a rival, the same-position fallback, the "decisive edge" rule and the extra cliff bonus.

## Dropped or merged

**Already fixed**, and confirmed in the current code:

- tooling-9: the statistics server's libraries had six known advisories. Fixed in #276; the check now reports none.
- tooling-10a, tooling-10b, tooling-10c, tooling-10d, tooling-10e: small test and guidance clean-ups. Fixed in #277.

**Dropped as not worth fixing**, as the area reports advised:

- app-server-12: five short repeated sequences in the server. They are identical and tested.
- app-server-13: the server doesn't notice a board edited while it runs. Restarting clears it, and the board is normally imported before a draft.
- mcp-data-10: unread fields in the board file. Removing them would touch 820 rows for no real gain.

**Merged:**

| Kept together | Why |
|---|---|
| engine-4, engine-14 | The room adjustment only costs points under the current ranking. |
| engine-5, app-server-8 | Both make the board and simulation window disagree on odds. |
| app-server-1, engine-2, app-server-6 | The same rule, league size, is hard-coded in three places. |
| app-server-2, engine-11 | The same rule, roster spots, falls back to built-in numbers. [#304](https://github.com/mkny13/hockey-draft-copilot/issues/304) depends on [#290](https://github.com/mkny13/hockey-draft-copilot/issues/290). |
| engine-9, app-server-5 | Both stop the strategy check from judging the live app. |
| tooling-5, tooling-6 | Both are start-up checks that stop short of using what they check. |

app-server-9 and app-server-10/11 share issue #295 but are ranked apart, because only the first can lose a pick.

Merging turned up no confirmed defect that the area reports had missed, so no new issue was drafted.

## Coverage and gaps

Covered: the draft engine, how the app and server use it, where league rules come from, the statistics server, the data scripts and board format, and the test tooling.

Not covered:

- **The Chrome extension (`yahoo-sync/`) and the bookmarklet (`public/js/bookmarklet.js`)**, which were outside the requested focus. The area reports mention them only in passing, so this audit doesn't show that picks are read correctly from a real draft room.
- **Your real board and live draft.** Neither was read. All point figures use the sample board.
- **Real opponents.** Simulated drafters follow ADP more closely than people do.
- **Medium and low findings** were not rerun here, except where a high-severity repro also covered them. Their evidence is in the area reports.
