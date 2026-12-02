# gametheory.js complexity report (issue #187, part of #183)

Measured with `npx --yes eslint@9 --no-config-lookup --rule '{"complexity":["warn",15]}' public/js/gametheory.js`.
"Before" is the state at 4788cf4 (13 functions above 15); "After" is this branch. After scores for refactored functions were measured at threshold 1 so exact values are shown; unrefactored functions are unchanged.
Behaviour is unchanged: `node scripts/mock_draft.js --slots 1-8 --sims 12` output is byte-identical before and after.

| Function | Before | After | Refactored |
|---|---|---|---|
| `computeTargetTradeoffs` | 32 | 11 | yes |
| `evaluatePlayerRow` | 31 | 12 | yes |
| `normalizeMonteCarloConfig` | 28 | 14 | yes |
| `buildLiveProtocol` | 26 | 26 | no (out of scope) |
| `computeDynamicCliffs` | 25 | 25 | no (out of scope) |
| `evaluateBoard` | 25 | 25 | no (out of scope) |
| `comparePlayersGameTheory` | 25 | 25 | no (out of scope) |
| `computePositionalBalance` | 25 | 25 | no (out of scope) |
| `getDiminishingMultiplier` | 22 | 22 | no (out of scope) |
| `computeDraftPhase` | 21 | 21 | no (out of scope) |
| `roundSurvivalProbabilities` | 20 | 20 | no (out of scope) |
| `buildMonteCarloPool` | 19 | 19 | no (out of scope) |
| `simulateOneDraft` | 18 | 18 | no (out of scope) |

## What changed
- `computeTargetTradeoffs`: extracted `findChallenger`, `evaluateTradeoffEv`, `topPlayerBadge`, `otherPlayerBadge`, `buildTradeoffBadge`.
- `evaluatePlayerRow`: extracted `applyMustFillCap`, `resolveRowDropoff`, `computeAdpDelta`, `discountVorp`, `buildPlayerRowResult`.
- `normalizeMonteCarloConfig`: table-driven integer clamping (`MC_INT_FIELDS`) plus `resolveMcNoise` and `firstTruthy`.

Public exports and return shapes are unchanged. The other 10 flagged functions are recorded only.
