# Drift audit 2026-12: game-theory engine, app UI, bookmarklet, mock_draft, ingest (#198, part of #196)

Second pass over `docs/drift-audit/engine-app.md` (unchanged). README.md and AGENTS.md stand in for the
missing spec docs (#128). Code wins over docs, except safety rules; no safety-rule gaps found in these files.

## Re-check of `engine-app.md` rows

| claim | doc location | code location | verdict | action |
|---|---|---|---|---|
| normal CDF via Abramowitz & Stegun, default std 7.0 | README §1 / AGENTS gametheory.js | gametheory.js normalCDF, pSurvive | match | none |
| ΔEV formula | README §1 | comparePlayersGameTheory | match (fixed in #130, still correct after #193 refactor) | none |
| shortlist ordering | README §1 "Strict shortlist ordering" | rankShortlist (decisive, score, adjVorp, name) | match | none |
| diminishing multipliers (100/100/30/35, 85/65/35, 5% must-fill) | README §3 / AGENTS | getDiminishingMultiplier (BENCH_VALUE, 0.35, 0.85/0.65/0.35 fallback) | match | none |
| discount never raises negative VORP | AGENTS conventions | discountVorp (`rawVorp >= 0 ? rawVorp * mult : rawVorp`) | match | none |
| named functions exist | AGENTS | gametheory.js exports | match | none (now guarded, see below) |
| isomorphic wrapper | AGENTS | IIFE: `module.exports` or `root.GameTheory` | match | none (now guarded) |

## New claim rows

| claim | doc location | code location | verdict | action |
|---|---|---|---|---|
| `computeTargetTradeoffs`, `getTopMatchup`, `findNextAlt`, `comparePlayersGameTheory` exist and are exported | AGENTS Architecture & Code Map | gametheory.js return object | match | test_docs check #8 |
| post-draft grader and Monte Carlo exist | AGENTS Code Map | exports `gradeDraft`, `runMonteCarlo` | match | test_docs check #8 |
| isomorphic (`require()` + `window.GameTheory`) | AGENTS Conventions | gametheory.js lines 12-18 | match | test_docs check #8 |
| dual-eligible `C, F` flex into open slots without penalty | AGENTS Conventions; README §3 | getDiminishingMultiplier takes best multiplier across positions; getRosterCounts comment "dual C,F fill C first, then F" | match | none |
| a discount never raises a negative VORP | AGENTS Conventions | discountVorp | match | none |
| shortlist is a strict total order | AGENTS Conventions | rankShortlist comparator ends in name tiebreak | match | none |
| README §1 Automated Game Theory Decision Engine (survival-weighted fallbacks, strict ordering, tradeoff cards, banner, auto comparator) | README §1 | findNextAlt, rankShortlist, buildTradeoffBadge, app.js renderers | match | none |
| README §2 Post-Draft Report, Monte Carlo & Alerts (`GET /api/report`, Monte Carlo, Enable Alerts) | README §2 | gradeDraft, runMonteCarlo, app.js fetchAndRenderReport, openMonteCarloModal, enableAlerts | match | none |
| README §3 League Roster & Multi-Position Rules (C/F mapping, flex pool UTIL1+BN5, 100/100/30/35, 85/65/35 fallback, 5% must-fill) | README §3 | getDiminishingMultiplier, getMustFillGroups | match | none |
| ingest input is a saved-HTML path argument or `HASHTAG_HTML`; plain one-decimal values only | AGENTS Code Map | ingest_espn_adp.js `process.argv[2] \|\| process.env.HASHTAG_HTML`, `cleanAdp` | match | none |
| mock_draft flags `--slot`, `--slots`, `--sims`, `--seed`, `--verbose` | README Mock Drafts | mock_draft.js args() | match | already guarded by test_docs check #6 |
| README mock_draft numbers (+210 to +446, rank 1.0-1.2) | README Mock Drafts | `--slots 1-8 --sims 12` run | match | none |

## Zombie code

Method: for every top-level function/const in gametheory.js, app.js, bookmarklet.js, mock_draft.js and
ingest_espn_adp.js, `grep -rnw <name>` across the repo (excluding node_modules, .git, docs) and require at
least one hit besides its definition; every exported key of gametheory.js was grepped outside gametheory.js.

- Top-level names with only the definition: none. Every name had at least one further hit (a call site, not a comment).
- Exported keys with no non-test caller: `normalCDF`, `pSurvive`, `getNextSnakePick`, `isMyTurn`, `getMustFillGroups`, `getCliffAlert`, `getDiminishingMultiplier`, `classifyAction`, `computeDynamicCliffs`, `computeTargetTradeoffs`, `getTopMatchup`, `findNextAlt`, `sampleNormalNoise`, `runMonteCarlo`. All are called inside gametheory.js and/or by `test/test_gametheory.js`; the four AGENTS-named ones are also documented API. Decision: keep all (callers exist, tests included, per the issue's rule).

Nothing deleted.

## mock_draft note

No decision-logic change (no edit to `public/js/gametheory.js`), so no before/after run is needed.

## Changes

- `test/test_docs.js` check #8: every function named in the AGENTS.md gametheory.js code-map bullet is an exported function; the four named functions must stay named; `gradeDraft` / `runMonteCarlo` stay exported; `window.GameTheory` attachment stays.
- No README/AGENTS changes: no `doc-drift` rows found.
- App UI unchanged.
