const assert = require('assert');
const GT = require('../public/js/gametheory.js');

console.log('Testing GameTheory Module (Enhanced C & F Edition)...');

// 1. Test normalCDF
const cdfMean = GT.normalCDF(20, 20, 7.0);
assert(Math.abs(cdfMean - 0.5) < 0.001, `CDF at mean should be 0.5, got ${cdfMean}`);

// Test pSurvive
const foxSurv = GT.pSurvive(12, 49.5, 7.0);
assert(foxSurv > 0.99, `Fox survival to 12 should be > 99%, got ${foxSurv}`);

const earlySurv = GT.pSurvive(12, 6, 7.0);
assert(earlySurv > 0.15 && earlySurv < 0.35, `Early pick survival should be ~24%, got ${earlySurv}`);
console.log('✓ Normal CDF & Survival probability calculations pass');

// 2. Test Snake Turn Schedule
assert.strictEqual(GT.getNextSnakePick(1, 5, 8), 5);
assert.strictEqual(GT.getNextSnakePick(4, 5, 8), 5);
assert.strictEqual(GT.getNextSnakePick(5, 5, 8), 12);
assert.strictEqual(GT.getNextSnakePick(6, 5, 8), 12);
assert.strictEqual(GT.getNextSnakePick(11, 5, 8), 12);
assert.strictEqual(GT.getNextSnakePick(12, 5, 8), 21);
assert.strictEqual(GT.getNextSnakePick(13, 5, 8), 21);
console.log('✓ Snake Draft Turn Schedule calculations pass');

// 3. Test isMyTurn
assert.strictEqual(GT.isMyTurn(5, 5, 8), true);
assert.strictEqual(GT.isMyTurn(6, 5, 8), false);
assert.strictEqual(GT.isMyTurn(12, 5, 8), true);
assert.strictEqual(GT.isMyTurn(21, 5, 8), true);
console.log('✓ Turn detector passes');

// 4. Test Cliff Alerts
assert.strictEqual(GT.getCliffAlert(25), 'CRITICAL CLIFF');
assert.strictEqual(GT.getCliffAlert(15), 'Tier Drop');
assert.strictEqual(GT.getCliffAlert(5), 'Flat');
console.log('✓ Cliff Alert classifications pass');

// 5. Test Game Theory Action Flags
assert.strictEqual(GT.classifyAction(true, false, 0.1, 20), 'DRAFTED');
assert.strictEqual(GT.classifyAction(false, true, 0.1, 20), 'MY TEAM');
assert.strictEqual(GT.classifyAction(false, false, 0.85, 5), 'WAIT (ADP Safe)');
assert.strictEqual(GT.classifyAction(false, false, 0.25, 18), 'MUST REACH (Cliff)');
assert.strictEqual(GT.classifyAction(false, false, 0.15, 8), 'NOW OR NEVER');
assert.strictEqual(GT.classifyAction(false, false, 0.50, 8), 'TARGET');
console.log('✓ Game Theory Action Flags pass');

// 6. Test C & F Multi-Position Optionality & Graded Diminishing Returns
const limits = { C: 3, F: 5, D: 4, G: 2 };
// Case A: 3 Centers drafted (C is full), 0 Forwards drafted
const rosterCountsA = { C: 3, F: 0, D: 0, G: 0 };
// Any Center (whether dual C/F or pure C) flexes into open F starting slots and receives 100% utility!
const multDraisaitl = GT.getDiminishingMultiplier(['C', 'F'], rosterCountsA, limits);
assert.strictEqual(multDraisaitl, 1.0, 'Dual C, F player must NOT be diminished when F is open');

const multPureC = GT.getDiminishingMultiplier(['C'], rosterCountsA, limits);
assert.strictEqual(multPureC, 1.0, 'Center player flexes into Forward (F) starting slot at 100% utility');

// Case B: Both C and F starters are full (3 Centers + 5 Forwards = 8 starters)
const rosterCountsFullStarters = { C: 3, F: 5, D: 0, G: 0 };
const multNinthForward = GT.getDiminishingMultiplier(['C'], rosterCountsFullStarters, limits);
assert.strictEqual(multNinthForward, 0.85, 'Center receives 0.85 primary bench discount once both C and F slots are full');

// Case C: Overfilled bench
const rosterCountsOverfull = { C: 4, F: 6, D: 4, G: 2 };
const multOverfull = GT.getDiminishingMultiplier(['C', 'F'], rosterCountsOverfull, limits);
assert(multOverfull < 0.85, 'Dual player diminishes further when bench is deep');
console.log('✓ C & F Multi-position optionality and graded diminishing returns pass (C counts as F)');

// 7. Test Generalized EVONA Comparator
const pA = { name: 'Adam Fox', rawVorp: 129.68, adjVorp: 129.68, dropoff: 3.95, adp: 49.5 };
const pB = { name: 'Cale Makar', rawVorp: 205.75, adjVorp: 205.75, dropoff: 15.80, adp: 7.5 };
const cmp = GT.comparePlayersGameTheory(pA, pB, null, null, 5, 7.0);
console.log('Comparator verdict sample:', cmp.verdict);
assert(cmp !== null);
assert(typeof cmp.deltaEV === 'number');
assert.strictEqual(cmp.waitOnA, true, 'At pick 5 with target pick 5, Adam Fox (ADP 49.5) should be waited on');
console.log('✓ Generalized EVONA Trade-off evaluator passes');

// 8. Test Automated Multi-Candidate Trade-Offs (Pick 5 scenario)
const fs = require('fs');
const path = require('path');
const rawData = JSON.parse(fs.readFileSync(path.join(__dirname, '../draft_data.json'), 'utf8'));

const draftedPick5 = {
  'Connor McDavid': true,
  'Nathan MacKinnon': true,
  'Nikita Kucherov': true,
  'Macklin Celebrini': true
};

const resPick5 = GT.evaluateBoard(rawData.players, {
  currentPick: 5,
  slot: 5,
  teams: 8,
  drafted: draftedPick5,
  mine: {},
  rosterCounts: { C: 0, F: 0, D: 0, G: 0 },
  rosterLimits: { C: 3, F: 5, D: 4, G: 2 }
});

assert(resPick5.shortlist.length > 0, 'Shortlist must not be empty');
const pick5Best = resPick5.shortlist[0];
console.log(`Pick 5 Top Shortlist Recommendation: ${pick5Best.name} (${pick5Best.posLabel})`);
assert(pick5Best.gtTradeoff, 'Candidate must have attached gtTradeoff');
assert(pick5Best.gtTradeoff.netGain > 10.0, `Top pick net EV gain should be > 10, got ${pick5Best.gtTradeoff.netGain}`);
assert(pick5Best.gtTradeoff.advice.startsWith(pick5Best.name), 'Advice must name the recommended player');
assert(resPick5.shortlist.slice(1).every((c) => c.gtTradeoff.netGain <= pick5Best.gtTradeoff.netGain), 'Top pick must hold the largest 2-round EV edge');
console.log('✓ Automated multi-candidate trade-off identifies the 2-round EV optimal pick at Pick 5');

// 9. Test Top Matchup for Comparator
assert(resPick5.topMatchup, 'Top matchup must be generated');
assert(resPick5.topMatchup.playerA && resPick5.topMatchup.playerB, 'Top matchup must name both players');
assert(Number.isFinite(resPick5.topMatchup.cmp.deltaEV), 'Top matchup must carry a numeric deltaEV');
console.log('✓ Top Matchup automatically identifies board dilemma');

// 10. Test Pick 1 (Empty Board) Integrity: McDavid must be #1
const resPick1 = GT.evaluateBoard(rawData.players, {
  currentPick: 1,
  slot: 1,
  teams: 8,
  drafted: {},
  mine: {},
  rosterCounts: { C: 0, F: 0, D: 0, G: 0 },
  rosterLimits: { C: 3, F: 5, D: 4, G: 2 }
});

assert.strictEqual(resPick1.shortlist[0].name, 'Connor McDavid', 'Connor McDavid must be strictly #1 at Pick 1');
assert(resPick1.shortlist[0].gtTradeoff.advice.includes('dominant overall board value'), 'McDavid advice must acknowledge dominant board value');
assert(resPick1.shortlist.every((c) => c.gtTradeoff.advice.startsWith(c.name)), 'Every trade-off advice line must name its player');
// Fallback logic: never the other side of the matchup, and weighted by survival
const altPool = [
  { name: 'C1', pos: ['C', 'F'], adjVorp: 200, survivalProb: 0.0 },
  { name: 'C2', pos: ['C', 'F'], adjVorp: 190, survivalProb: 0.0 },
  { name: 'C3', pos: ['C', 'F'], adjVorp: 150, survivalProb: 1.0 },
  { name: 'W1', pos: ['F'], adjVorp: 300, survivalProb: 1.0 }
];
const altForC1 = GT.findNextAlt(altPool, altPool[0], ['C2']);
assert.strictEqual(altForC1.adjVorp, 150, 'Fallback skips the matchup partner and players who will be gone, and ignores other positions');
assert.strictEqual(GT.findNextAlt([altPool[0]], altPool[0], []), null, 'No fallback when nobody else is left');
console.log('✓ findNextAlt fallback passes');

// Pick 1 on the clock at slot 1: order follows VORP through the top of the board
const top3ByVorp = rawData.players.slice().sort((a, b) => b.vorp - a.vorp).slice(0, 3).map((p) => p.n);
assert.deepStrictEqual(resPick1.shortlist.slice(0, 3).map((c) => c.name), top3ByVorp, 'Pick 1 shortlist follows board value');
// Shortlist order must not depend on the order rows arrive in (strict total order)
const orderOpts = { currentPick: 1, slot: 5, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0 }, rosterLimits: { C: 2, F: 6, D: 6, G: 2 } };
const shuffled = rawData.players.slice().sort((a, b) => ((a.id * 7919) % 101) - ((b.id * 7919) % 101));
const orderA = GT.evaluateBoard(rawData.players, orderOpts).shortlist.map((c) => c.name);
const orderB = GT.evaluateBoard(shuffled, orderOpts).shortlist.map((c) => c.name);
assert.deepStrictEqual(orderA, orderB, 'Shortlist must be identical for any input row order');
console.log('✓ Shortlist order is input-order independent');

console.log('✓ Pick 1 board integrity verified: McDavid strictly dominant at #1');

// 11. Test Post-Draft Roster Grader (VORP surplus, ADP Delta steals, positional balance)
const synthPlayers = [
  { name: 'Alpha', vorp: 200, adp: { average: 1 }, pos: ['C'] },
  { name: 'Bravo', vorp: 150, adp: { average: 2 }, pos: ['F'] },
  { name: 'Charlie', vorp: 120, adp: { average: 3 }, pos: ['D'] },
  { name: 'Delta', vorp: 100, adp: { average: 4 }, pos: ['G'] },
  { name: 'Echo', vorp: 80, adp: { average: 5 }, pos: ['C', 'F'] },
  { name: 'Foxtrot', vorp: 60, adp: { average: 6 }, pos: ['D'] },
  { name: 'Golf', vorp: 40, adp: { average: 7 }, pos: ['F'] },
  { name: 'Hotel', vorp: 20, adp: { average: 8 }, pos: ['G'] }
];

const synthHistory = [
  { pickNumber: 1, name: 'Alpha', pos: ['C'], isMine: true },
  { pickNumber: 2, name: 'Echo', pos: ['C', 'F'], isMine: true },
  { pickNumber: 3, name: 'Foxtrot', pos: ['D'], isMine: true },
  { pickNumber: 4, name: 'Golf', pos: ['F'], isMine: false }
];

const grade1 = GT.gradeDraft(synthHistory, synthPlayers, { rosterLimits: { C: 3, F: 5, D: 4, G: 2 } });

assert.strictEqual(grade1.graded, true, 'Draft with my picks must be graded');
assert.strictEqual(grade1.summary.picksCount, 3, 'Only my picks count toward the grade');
// Expected VORP per slot = VORP of the Nth player on the ADP-ordered board
assert.strictEqual(grade1.myPicks[0].expectedVorp, 200, 'Pick 1 expected VORP = Alpha (ADP 1)');
assert.strictEqual(grade1.myPicks[1].expectedVorp, 150, 'Pick 2 expected VORP = Bravo (ADP 2)');
assert.strictEqual(grade1.myPicks[2].expectedVorp, 120, 'Pick 3 expected VORP = Charlie (ADP 3)');
// Surplus = captured - expected
assert.strictEqual(grade1.myPicks[0].surplus, 0, 'Alpha at pick 1 is ADP-fair (0 surplus)');
assert.strictEqual(grade1.myPicks[1].surplus, -70, 'Echo at pick 2 is a 70 VORP reach');
assert.strictEqual(grade1.myPicks[2].surplus, -60, 'Foxtrot at pick 3 is a 60 VORP reach');
assert.strictEqual(grade1.summary.totalCapturedVorp, 340, 'Total captured VORP = 200+80+60');
assert.strictEqual(grade1.summary.totalExpectedVorp, 470, 'Total expected VORP = 200+150+120');
assert.strictEqual(grade1.summary.totalSurplus, -130, 'Total surplus = -130');
// ADP Delta = ADP - pickNumber
assert.strictEqual(grade1.myPicks[1].adpDelta, 3, 'Echo ADP 5 at pick 2 = +3 delta');
assert.strictEqual(grade1.myPicks[0].adpDelta, 0, 'Alpha ADP 1 at pick 1 = 0 delta');
console.log('✓ Post-draft grading computes VORP surplus vs expected value per slot');

// Steals ranked by ADP Delta across the entire draft (ties broken by VORP)
assert.strictEqual(grade1.steals[0].name, 'Echo', 'Echo (+3, VORP 80) ranks above Foxtrot (+3, VORP 60)');
assert.strictEqual(grade1.steals[1].name, 'Foxtrot', 'Foxtrot (+3 delta) is second steal');
assert(grade1.steals.every(s => s.adpDelta > 0), 'Steals list must only contain positive ADP Delta picks');
console.log('✓ ADP Delta steal ranking passes');

// Positional balance: C-only and dual C,F fill C first, then flex to F
const bal1 = grade1.positionalBalance;
assert.strictEqual(bal1.counts.C, 2, 'Alpha (C) + Echo (dual C,F) fill C slots first');
assert.strictEqual(bal1.counts.F, 0, 'No F slots used while C is open');
assert.strictEqual(bal1.counts.D, 1, 'Foxtrot fills one D slot');
assert.strictEqual(bal1.counts.G, 0, 'No goalies drafted');
assert.strictEqual(bal1.slots.find(s => s.pos === 'G').status, 'EMPTY (critical)', 'Empty G position flagged critical');
assert.strictEqual(bal1.slots.find(s => s.pos === 'D').status, 'LIGHT', 'Under-limit D position flagged LIGHT');
console.log('✓ Positional balance counting and C/F flex logic passes');

// Filled-roster balance verdict
const filledHistory = [
  { pickNumber: 1, name: 'Alpha', pos: ['C'], isMine: true },
  { pickNumber: 2, name: 'Bravo', pos: ['F'], isMine: true },
  { pickNumber: 3, name: 'Charlie', pos: ['D'], isMine: true },
  { pickNumber: 4, name: 'Delta', pos: ['G'], isMine: true }
];
// limits C:1 F:1 D:1 G:1 -> everything filled
const grade2 = GT.gradeDraft(filledHistory, synthPlayers, { rosterLimits: { C: 1, F: 1, D: 1, G: 1 } });
assert.strictEqual(grade2.positionalBalance.slots.every(s => s.status === 'FILLED'), true, 'All slots FILLED');
assert(grade2.positionalBalance.verdict.indexOf('Balanced') === 0, 'Verdict reports balanced roster');
console.log('✓ Balanced roster verdict passes');

// Empty draft history degrades gracefully
const gradeEmpty = GT.gradeDraft([], synthPlayers, { rosterLimits: { C: 3, F: 5, D: 4, G: 2 } });
assert.strictEqual(gradeEmpty.graded, false, 'Empty history must not be graded');
assert.strictEqual(gradeEmpty.summary.grade, null, 'Empty history has no letter grade');
assert.strictEqual(gradeEmpty.summary.totalCapturedVorp, 0, 'Empty history captures nothing');
console.log('✓ Empty draft history handled gracefully');

// Real-board sanity: grade a fixed 4-pick history (never the live draft_state.json, which changes during a draft)
const fixedHistory = [
  { pickNumber: 1, name: 'Connor McDavid', team: 'EDM', pos: ['C', 'F'], isMine: false },
  { pickNumber: 2, name: 'Nathan MacKinnon', team: 'COL', pos: ['C', 'F'], isMine: false },
  { pickNumber: 3, name: 'Nikita Kucherov', team: 'TBL', pos: ['F'], isMine: false },
  { pickNumber: 4, name: 'Cale Makar', team: 'COL', pos: ['D'], isMine: false }
];
const gradeReal = GT.gradeDraft(fixedHistory, rawData.players, { rosterLimits: { C: 2, F: 6, D: 6, G: 2 } });
assert.strictEqual(gradeReal.picks.length, fixedHistory.length, 'Every recorded pick is graded');
assert.strictEqual(gradeReal.summary.picksCount, 0, 'None of the fixed picks are mine');
console.log('✓ Real draft board grading sanity passes');

// 12. Monte Carlo: seeded gaussian noise follows N(0, 1)
const rngNoise = GT.mulberry32(42);
const noiseSamples = [];
for (let ns = 0; ns < 20000; ns++) noiseSamples.push(GT.gaussian(rngNoise));
const noiseMean = noiseSamples.reduce((a, b) => a + b, 0) / noiseSamples.length;
const noiseStd = Math.sqrt(
  noiseSamples.reduce((a, b) => a + (b - noiseMean) * (b - noiseMean), 0) / noiseSamples.length
);
assert(Math.abs(noiseMean) < 0.05, `Gaussian sample mean should be ~0, got ${noiseMean}`);
assert(Math.abs(noiseStd - 1) < 0.05, `Gaussian sample std should be ~1, got ${noiseStd}`);

// Noisy ADP observations: N(mean, std^2)
const rngAdp = GT.mulberry32(1234);
const adpObs = [];
for (let ao = 0; ao < 20000; ao++) adpObs.push(GT.sampleNormalNoise(50, 7, rngAdp));
const adpMean = adpObs.reduce((a, b) => a + b, 0) / adpObs.length;
const adpStd = Math.sqrt(
  adpObs.reduce((a, b) => a + (b - adpMean) * (b - adpMean), 0) / adpObs.length
);
assert(Math.abs(adpMean - 50) < 0.4, `Noisy ADP mean should be ~50, got ${adpMean}`);
assert(Math.abs(adpStd - 7) < 0.35, `Noisy ADP std should be ~7, got ${adpStd}`);
console.log('✓ Monte Carlo normal-distribution ADP noise passes');

// 13. Monte Carlo simulation: determinism, extremes, convergence, monotonicity
const mcPlayers = [];
for (let mp = 0; mp < 100; mp++) {
  mcPlayers.push({
    id: mp,
    name: 'SimP' + (mp + 1),
    n: 'SimP' + (mp + 1),
    vorp: 200 - mp * 2,
    rawVorp: 200 - mp * 2,
    pos: ['F'],
    adp: { average: mp + 1 }
  });
}

// Determinism: identical seeds produce identical results
const runA = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 7, targets: ['SimP25'] }, 5, 300);
const runB = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 7, targets: ['SimP25'] }, 5, 300);
assert.deepStrictEqual(runA.targets[0].roundSurvival, runB.targets[0].roundSurvival, 'Same seed must reproduce identical survival probabilities');
console.log('✓ Monte Carlo seeded determinism passes');

// Early target (ADP 1) never survives to round 3 (my pick #21 in an 8-team draft)
const mcEarly = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 11, targets: ['SimP1'] }, 5, 500);
assert(mcEarly.targets[0].roundSurvival[3] < 0.05, `ADP-1 target survival to round 3 must be ~0, got ${mcEarly.targets[0].roundSurvival[3]}`);
console.log('✓ Monte Carlo early-target extinction passes');

// Deep sleeper (ADP 100) always survives to round 3
const mcDeep = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 11, targets: ['SimP100'] }, 5, 500);
assert(mcDeep.targets[0].roundSurvival[3] > 0.98, `ADP-100 sleeper must survive to round 3, got ${mcDeep.targets[0].roundSurvival[3]}`);
console.log('✓ Monte Carlo deep-sleeper survival passes');

// Mid target: monotone non-increasing survival across rounds 3 → 4 → 5
const mcMid = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 21, targets: ['SimP25'] }, 5, 500);
const p3 = mcMid.targets[0].roundSurvival[3];
const p4 = mcMid.targets[0].roundSurvival[4];
const p5 = mcMid.targets[0].roundSurvival[5];
assert(p3 >= p4 && p4 >= p5, `Round survival must be non-increasing (r3 ${p3} >= r4 ${p4} >= r5 ${p5})`);
assert(p3 > 0.05 && p3 < 0.95, `Mid-ADP target round-3 survival should be interior, got ${p3}`);
console.log('✓ Monte Carlo round monotonicity passes');

// Convergence: independent seeds converge toward the same estimate
const convA = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 101, targets: ['SimP25'] }, 5, 2000);
const convB = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 202, targets: ['SimP25'] }, 5, 2000);
const convDelta = Math.abs(convA.targets[0].roundSurvival[3] - convB.targets[0].roundSurvival[3]);
assert(convDelta < 0.06, `Independent 2000-sim runs must converge (Δ=${convDelta})`);
console.log(`✓ Monte Carlo convergence passes (independent estimates Δ=${convDelta.toFixed(3)})`);

// Noise application: larger ADP noise must decrease round-3 survival of a mid target
const mcTight = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 33, noiseStd: 1, targets: ['SimP25'] }, 5, 500);
const mcLoose = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 1, seed: 33, noiseStd: 40, targets: ['SimP25'] }, 5, 500);
assert(
  mcLoose.targets[0].roundSurvival[3] < mcTight.targets[0].roundSurvival[3] - 0.15,
  `Wider noise must erode round-3 survival (tight ${mcTight.targets[0].roundSurvival[3]} vs loose ${mcLoose.targets[0].roundSurvival[3]})`
);
console.log('✓ Monte Carlo ADP noise application passes');

// Mid-draft start: only upcoming rounds are tracked, past rounds are null
const mcMidDraft = GT.runMonteCarlo(mcPlayers, { teams: 8, slot: 5, currentPick: 12, seed: 7, targets: ['SimP25'] }, 5, 200);
assert(mcMidDraft.myPicks[1] === undefined, 'Round 1 pick is in the past and must not be scheduled');
assert.strictEqual(mcMidDraft.targets[0].roundSurvival[1], null, 'Past round survival must be null');
assert(typeof mcMidDraft.targets[0].roundSurvival[3] === 'number', 'Upcoming round 3 must have a probability');
assert.strictEqual(mcMidDraft.myPicks[3], 21, 'My round-3 pick in an 8-team slot-5 draft is overall pick #21');
console.log('✓ Monte Carlo mid-draft scheduling passes');

// 14. roundSurvivalProbabilities wrapper (per-round sleeper estimates)
const rsHughes = GT.roundSurvivalProbabilities('Quinn Hughes', [3, 4, 5], 500, {
  players: rawData.players,
  teams: 8,
  slot: 5,
  currentPick: 1,
  seed: 7
});
assert(rsHughes !== null, 'roundSurvivalProbabilities must resolve the target by name');
assert.strictEqual(rsHughes.name, 'Quinn Hughes');
assert(rsHughes.adp > 0, 'Target ADP must be resolved');
for (const rt of [3, 4, 5]) {
  const prob = rsHughes.rounds[rt];
  assert(typeof prob === 'number' && prob >= 0 && prob <= 1, `Round ${rt} probability must be in [0,1], got ${prob}`);
}
assert(
  rsHughes.rounds[3] >= rsHughes.rounds[4] && rsHughes.rounds[4] >= rsHughes.rounds[5],
  'Round survival must not increase with deeper rounds'
);
assert.strictEqual(rsHughes.myPicks[3], 21, 'myPicks must map round 3 to overall pick #21 (8 teams, slot 5)');

// Resolves by master row id as well as by name
const hughesRow = rawData.players.find(p => p.n === 'Quinn Hughes');
const rsById = GT.roundSurvivalProbabilities(hughesRow.id, [3], 200, {
  players: rawData.players, teams: 8, slot: 5, currentPick: 1, seed: 7
});
assert.strictEqual(rsById.name, 'Quinn Hughes', 'roundSurvivalProbabilities must resolve targets by row id');
console.log('✓ roundSurvivalProbabilities per-round sleeper estimates pass');

// Non-default team count via options.teams (12-team league, slot 12) and numeric draftOrder
const rs12 = GT.roundSurvivalProbabilities('Quinn Hughes', [3], 100, {
  players: rawData.players,
  teams: 12,
  slot: 12,
  seed: 1
});
assert.strictEqual(rs12.teams, 12, 'roundSurvivalProbabilities must honor options.teams = 12');
assert.strictEqual(rs12.myPicks[1], 12, '12-team slot 12 round 1 pick must be 12');
assert.strictEqual(rs12.myPicks[2], 13, '12-team slot 12 round 2 pick must be 13');
assert.strictEqual(rs12.myPicks[3], 36, '12-team slot 12 round 3 pick must be 36');

const mcNumericTeams = GT.runMonteCarlo(rawData.players, 12, 3, 20, {
  slot: 12,
  seed: 1,
  targets: ['Quinn Hughes']
});
assert.strictEqual(mcNumericTeams.teams, 12, 'runMonteCarlo must honor numeric draftOrder = 12');
assert.strictEqual(mcNumericTeams.myPicks[1], 12, 'numeric draftOrder 12 slot 12 round 1 pick must be 12');
assert.strictEqual(mcNumericTeams.myPicks[2], 13, 'numeric draftOrder 12 slot 12 round 2 pick must be 13');
assert.strictEqual(mcNumericTeams.myPicks[3], 36, 'numeric draftOrder 12 slot 12 round 3 pick must be 36');
console.log('✓ roundSurvivalProbabilities & numeric draftOrder honor 12-team league');

// Already-drafted targets report 0% survival everywhere
const rsDrafted = GT.roundSurvivalProbabilities('Quinn Hughes', [3, 4, 5], 200, {
  players: rawData.players,
  teams: 8,
  slot: 5,
  currentPick: 1,
  drafted: { 'Quinn Hughes': true },
  seed: 7
});
assert.strictEqual(rsDrafted.drafted, true, 'Drafted target must be flagged');
assert.strictEqual(rsDrafted.rounds[3], 0, 'Drafted target has 0% survival in every round');
console.log('✓ Drafted-target edge case passes');

// Real-board sanity: 500-sim run on the full 800+ player board stays in bounds
const tMcStart = Date.now();
const mcReal = GT.runMonteCarlo(rawData.players, {
  teams: 8, slot: 5, currentPick: 1, seed: 99,
  targets: ['Quinn Hughes', 'Leon Draisaitl', 'Connor McDavid']
}, 5, 500);
const mcRealElapsed = Date.now() - tMcStart;
assert.strictEqual(mcReal.simulations, 500);
assert.strictEqual(mcReal.targets.length, 3, 'All requested targets must be reported');
for (const tgt of mcReal.targets) {
  for (const rr of [3, 4, 5]) {
    const prob = tgt.roundSurvival[rr];
    assert(typeof prob === 'number' && prob >= 0 && prob <= 1, `${tgt.name} round ${rr} probability out of bounds: ${prob}`);
  }
}
// McDavid (ADP 1.6) must be gone by round 3; Draisaitl (early ADP) rarely survives either
assert(mcReal.targets[2].roundSurvival[3] < 0.05, 'McDavid cannot survive to round 3');
assert(mcReal.targets[1].roundSurvival[3] < 0.35, 'Draisaitl (early first-round ADP) rarely survives to round 3');
console.log(`✓ Real-board Monte Carlo sanity passes (${mcRealElapsed}ms for 500 sims)`);

// Overflow beyond starter slots: UTIL (one skater, full value), then bench (discounted), then nothing
const flexLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
assert.strictEqual(GT.getFlexUsed({ C: 2, F: 6, D: 8, G: 2 }, flexLimits), 2);
assert.strictEqual(GT.getDiminishingMultiplier(['D'], { C: 2, F: 6, D: 6, G: 2 }, flexLimits), 1.0, 'First overflow skater takes the UTIL slot at full value');
assert.strictEqual(GT.getDiminishingMultiplier(['G'], { C: 2, F: 6, D: 6, G: 2 }, flexLimits), 0.3, 'A goalie cannot use UTIL: bench value');
assert.strictEqual(GT.getDiminishingMultiplier(['D'], { C: 2, F: 6, D: 7, G: 2 }, flexLimits), 0.3, 'Once UTIL is used, extra skaters are bench depth');
assert.strictEqual(GT.getDiminishingMultiplier(['D'], { C: 2, F: 6, D: 12, G: 2 }, flexLimits), 0.35, 'Nothing left in the roster: value collapses');
assert.strictEqual(GT.getDiminishingMultiplier(['D'], { C: 2, F: 6, D: 3, G: 2 }, flexLimits), 1.0, 'Open starter slot: full value');
console.log('✓ Flex (UTIL + bench) pool passes');

// Must-fill: with as many picks left as open starter slots, only those groups matter
assert.strictEqual(GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 0, total: 19 }, flexLimits), null, 'Slack remains (3 picks, 2 open slots): no forcing');
assert.deepStrictEqual(GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 1, total: 21 }, flexLimits), ['G'], 'One pick left, one open G slot: forced');
assert.strictEqual(GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 2, total: 16 }, flexLimits), null, 'All starters filled');
const forced = GT.evaluateBoard(rawData.players, {
  currentPick: 169, slot: 5, teams: 8, drafted: {}, mine: {},
  rosterCounts: { C: 2, F: 6, D: 6, G: 1, total: 21 }, rosterLimits: flexLimits
});
assert(forced.shortlist[0].pos.includes('G'), 'With one pick left and an open G starter slot the top recommendation is a goalie');
console.log('✓ Must-fill starter logic passes');

// A discount must never make a negative-VORP player look better
const negRows = [
  { id: 1, name: 'Neg D', pos: ['D'], vorp: -8, dropoff: 0, rank: 1, adp: 100 },
  { id: 2, name: 'Pos G', pos: ['G'], vorp: 60, dropoff: 0, rank: 2, adp: 100 }
];
const negEval = GT.evaluateBoard(negRows, { currentPick: 100, slot: 4, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 2, F: 6, D: 9, G: 0, total: 17 }, rosterLimits: flexLimits });
const negD = negEval.allRows.find((r) => r.name === 'Neg D');
assert.strictEqual(negD.adjVorp, -8, 'Discounting a negative VORP must not raise it');

// Safe (high-survival) players are still recommended when worth more than every urgent option
assert.strictEqual(negEval.shortlist[0].name, 'Pos G', 'A safe goalie beats a replacement-level defenseman when nothing urgent is worth more');
console.log('✓ Negative-VORP discount and safe-star shortlist pass');

// Draft end: 8 teams x 22 rounds = 176 picks; nothing is "on the clock" afterwards
const doneOpts = { slot: 5, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0 }, rosterLimits: flexLimits };
const lastPick = GT.evaluateBoard(rawData.players, Object.assign({ currentPick: 176 }, doneOpts));
assert.strictEqual(lastPick.draftComplete, false, 'Pick 176 is still part of the draft');
const afterEnd = GT.evaluateBoard(rawData.players, Object.assign({ currentPick: 181 }, doneOpts));
assert.strictEqual(afterEnd.draftComplete, true);
assert.strictEqual(afterEnd.onTheClock, false, 'Nobody is on the clock once the draft is over');
assert(afterEnd.liveProtocol.headline.includes('Draft complete'));
console.log('✓ Draft-complete state passes');

// Roster complete: my 22 picks fill the 22-slot roster even though the room's
// counter never reached the end (the missing final pick must not matter)
const fullMine = {};
for (let i = 1; i <= 22; i++) fullMine['Roster Filler ' + i] = true;
const rosterDone = GT.evaluateBoard(rawData.players, {
  currentPick: 170, slot: 5, teams: 8,
  drafted: {}, mine: fullMine,
  rosterCounts: { C: 2, F: 6, D: 6, G: 2, total: 22 }, rosterLimits: flexLimits
});
assert.strictEqual(rosterDone.rosterComplete, true, '22 of my picks fill the 22-slot roster');
assert.strictEqual(rosterDone.draftComplete, false, 'Pick 170 is still inside the draft');
assert.strictEqual(rosterDone.onTheClock, false, 'A full roster is never on the clock');
assert.deepStrictEqual(rosterDone.shortlist, [], 'No recommendations once my roster is full');
assert.deepStrictEqual(rosterDone.redAlerts, [], 'No cliff alerts once my roster is full');
assert.deepStrictEqual(rosterDone.waitSafePlayers, [], 'No sleeper picks once my roster is full');
assert.strictEqual(rosterDone.picksUntilTurn, 0, 'No next turn to wait for');
assert.strictEqual(rosterDone.targetTurn, null, 'No next turn once my roster is full');
assert.strictEqual(rosterDone.liveProtocol.bestPick, null, 'No best pick once my roster is full');
assert(rosterDone.liveProtocol.headline.includes('roster is complete'));
console.log('✓ Roster-complete state passes');

// One slot short: recommendations continue exactly as before
const almostMine = {};
for (let i = 1; i <= 21; i++) almostMine['Roster Filler ' + i] = true;
const almostDone = GT.evaluateBoard(rawData.players, {
  currentPick: 170, slot: 5, teams: 8,
  drafted: {}, mine: almostMine,
  rosterCounts: { C: 2, F: 6, D: 6, G: 1, total: 21 }, rosterLimits: flexLimits
});
assert.strictEqual(almostDone.rosterComplete, false, '21 of 22 slots still leaves work to do');
assert(almostDone.shortlist.length > 0, 'Still recommending with a roster spot open');
console.log('✓ Near-complete roster keeps recommending');


// Roster counts: only my picks count; C spills to F once C slots are full
const rcLimits = { C: 1, F: 5, D: 4, G: 2 };
const rc = GT.getRosterCounts([
  { isMine: true, pos: ['C', 'F'] },
  { isMine: true, pos: ['C'] },
  { isMine: true, pos: ['D'] },
  { isMine: false, pos: ['G'] }
], rcLimits);
assert.deepStrictEqual(rc, { C: 1, F: 1, D: 1, G: 0, total: 3 }, 'Roster counts must ignore opponents and spill C into F');
assert.deepStrictEqual(GT.getRosterCounts([], rcLimits), { C: 0, F: 0, D: 0, G: 0, total: 0 });
console.log('✓ getRosterCounts passes');

// 15. Golden-snapshot tests: liveProtocol and shortlist order
const goldenLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
const goldenBoard = rawData.players.slice(0, 25);

// Branch 1: On the clock
const goldenClock = GT.evaluateBoard(goldenBoard, {
  currentPick: 5,
  slot: 5,
  teams: 8,
  drafted: {
    'Connor McDavid': true,
    'Nathan MacKinnon': true,
    'Nikita Kucherov': true,
    'Auston Matthews': true
  },
  mine: {},
  rosterCounts: { C: 0, F: 0, D: 0, G: 0 },
  rosterLimits: goldenLimits
});

assert.strictEqual(goldenClock.liveProtocol.headline, '🎯 GAME THEORY PICK: Draft Macklin Celebrini (C)');
assert.strictEqual(
  goldenClock.liveProtocol.subtext,
  'Macklin Celebrini (C): Locks in dominant overall board value (265.1 VORP). Unlikely to be there by Turn #12 (12% survival).'
);
assert.strictEqual(goldenClock.liveProtocol.alertType, 'turn');
assert.strictEqual(goldenClock.liveProtocol.step, 3);
assert.deepStrictEqual(
  goldenClock.shortlist.slice(0, 5).map((p) => p.name),
  ['Macklin Celebrini', 'Leon Draisaitl', 'David Pastrnak', 'Jason Robertson', 'Matt Boldy']
);
assert.strictEqual(goldenClock.targetTurn, 12);
assert.strictEqual(goldenClock.picksUntilTurn, 0);
assert.strictEqual(goldenClock.draftComplete, false);
assert.strictEqual(goldenClock.rosterComplete, false);
assert.strictEqual('_decisive' in goldenClock.shortlist[0], false, 'Row must not have _decisive');
assert.strictEqual('_score' in goldenClock.shortlist[0], false, 'Row must not have _score');

// Branch 2: Waiting
const goldenWait = GT.evaluateBoard(goldenBoard, {
  currentPick: 1,
  slot: 5,
  teams: 8,
  drafted: {},
  mine: {},
  rosterCounts: { C: 0, F: 0, D: 0, G: 0 },
  rosterLimits: goldenLimits
});

assert.strictEqual(goldenWait.liveProtocol.headline, '⏱️ Drafting in 4 picks (Turn #5)');
assert.strictEqual(
  goldenWait.liveProtocol.subtext,
  'Game Theory Target: Connor McDavid (C) holds +14.3 EV advantage over field.'
);
assert.strictEqual(goldenWait.liveProtocol.alertType, 'waiting');
assert.strictEqual(goldenWait.liveProtocol.step, 1);
assert.deepStrictEqual(
  goldenWait.shortlist.slice(0, 5).map((p) => p.name),
  ['Connor McDavid', 'Nathan MacKinnon', 'Macklin Celebrini', 'Nikita Kucherov', 'David Pastrnak']
);
assert.strictEqual(goldenWait.targetTurn, 5);
assert.strictEqual(goldenWait.picksUntilTurn, 4);
assert.strictEqual(goldenWait.draftComplete, false);
assert.strictEqual(goldenWait.rosterComplete, false);

// Branch 3: Roster complete
const goldenFullMine = {};
for (let i = 1; i <= 22; i++) goldenFullMine['Filler Player ' + i] = true;
const goldenDone = GT.evaluateBoard(goldenBoard, {
  currentPick: 170,
  slot: 5,
  teams: 8,
  drafted: {},
  mine: goldenFullMine,
  rosterCounts: { C: 2, F: 6, D: 6, G: 2, total: 22 },
  rosterLimits: goldenLimits
});

assert.strictEqual(goldenDone.liveProtocol.headline, '✅ Your roster is complete');
assert.strictEqual(
  goldenDone.liveProtocol.subtext,
  'All 22 of your roster slots are filled. The remaining picks belong to your opponents — no action needed.'
);
assert.strictEqual(goldenDone.liveProtocol.alertType, 'info');
assert.strictEqual(goldenDone.liveProtocol.step, 4);
assert.deepStrictEqual(goldenDone.shortlist.slice(0, 5).map((p) => p.name), []);
assert.strictEqual(goldenDone.targetTurn, null);
assert.strictEqual(goldenDone.picksUntilTurn, 0);
assert.strictEqual(goldenDone.draftComplete, false);
assert.strictEqual(goldenDone.rosterComplete, true);
console.log('✓ Golden-snapshot evaluation assertions pass (on-the-clock, waiting, roster-complete)');

// 16. Direct coverage for computeDynamicCliffs, computeTargetTradeoffs, getTopMatchup
const cliffBoard = [
  { name: 'C1', pos: ['C'], vorp: 100 },
  { name: 'C2', pos: ['C'], vorp: 80 },
  { name: 'C3', pos: ['C'], vorp: 20 },
  { name: 'F1', pos: ['F'], vorp: 100 },
  { name: 'F2', pos: ['F'], vorp: 92 },
  { name: 'F3', pos: ['F'], vorp: 50 },
  { name: 'D1', pos: ['D'], vorp: 90 }
];
const cliffMap = GT.computeDynamicCliffs(cliffBoard);
assert.strictEqual(cliffMap.C1, 20, 'C1 cliff = gap to next-best Center (100-80)');
assert.strictEqual(cliffMap.C2, 60, 'C2 cliff = gap to next-best Center (80-20)');
assert.strictEqual(cliffMap.C3, 20, 'C3 has no next Center, so cliff falls back to its own VORP');
assert.strictEqual(cliffMap.F2, 42, 'F2 cliff = gap to next-best Forward (92-50)');
assert.strictEqual(cliffMap.D1, 90, 'D1 is the only Defenseman, cliff falls back to its own VORP');
// F1's direct drop to F2 is only 8 (< 15), but F2 -> F3 is a 42-point tier drop,
// so the tier-skip cliff (F1 -> F3 = 50) must win over the shallow direct drop.
assert.strictEqual(cliffMap.F1, 50, 'Tier-skip cliff must be used when the direct drop is shallow but the next tier is not');
console.log('✓ computeDynamicCliffs matches the VORP gaps in a hand-built fixture');

const gtRows = [
  { name: 'Star', pos: ['C'], posLabel: 'C', adjVorp: 200, dropoff: 20, survivalProb: 0.1, adp: 3, action: 'TARGET' },
  { name: 'Rival', pos: ['D'], posLabel: 'D', adjVorp: 150, dropoff: 30, survivalProb: 0.2, adp: 5, action: 'TARGET' },
  { name: 'Filler', pos: ['F'], posLabel: 'F', adjVorp: 50, dropoff: 5, survivalProb: 0.9, adp: 80, action: 'TARGET' }
];
const targetTradeoffs = GT.computeTargetTradeoffs(gtRows, 5, 7.0);
assert.strictEqual(Object.keys(targetTradeoffs.tradeoffs).length, gtRows.length, 'One trade-off row per eligible target');
assert.strictEqual(targetTradeoffs.pTop.name, 'Star', 'Highest adjVorp candidate anchors the board');
const rowsRequiringCmp = ['Star', 'Rival', 'Filler'];
rowsRequiringCmp.forEach((name) => {
  const row = targetTradeoffs.tradeoffs[name];
  assert(row, `Trade-offs must include a row for ${name}`);
  assert.notStrictEqual(row.vsPlayer, name, `${name}'s fallback matchup must never be itself`);
  assert(row.cmp, `${name} must carry a comparator object`);
  assert(row.cmp.pSurviveA >= 0 && row.cmp.pSurviveA <= 1, `${name} cmp.pSurviveA must be a probability in [0, 1]`);
  assert(row.cmp.pSurviveB >= 0 && row.cmp.pSurviveB <= 1, `${name} cmp.pSurviveB must be a probability in [0, 1]`);
});
console.log('✓ computeTargetTradeoffs produces one bounded, non-self-referential row per target');

const topMatch = GT.getTopMatchup(gtRows, 5, 7.0);
assert(topMatch, 'Top matchup must be found for a non-empty board');
assert.strictEqual(topMatch.playerA.name, targetTradeoffs.pTop.name, 'Top matchup player A is the board anchor');
assert.notStrictEqual(topMatch.playerB.name, topMatch.playerA.name, 'Top matchup must never pit a player against themself');
assert.strictEqual(GT.getTopMatchup([], 5, 7.0), null, 'Top matchup must be null-safe on an empty board');
console.log('✓ getTopMatchup surfaces the board anchor matchup and is empty-safe');

// 17. evaluateBoard() with no rosterCounts/rosterLimits must default to the FLEX roster
// shape (C2 F6 D6 UTIL1 G2 BN5), not the legacy pre-flex curve, and use default roster counts.
const resTrulyNoOptions = GT.evaluateBoard(rawData.players, {
  currentPick: 40, slot: 5, teams: 8, drafted: {}, mine: {}
});
assert(resTrulyNoOptions.shortlist.length > 0, 'Shortlist must not be empty with entirely undefined roster options');
assert(resTrulyNoOptions.availableRows.every((p) => !Number.isNaN(p.adjVorp)), 'No adjVorp may be NaN with entirely undefined roster options');
const makarTrulyNoOpts = resTrulyNoOptions.availableRows.find((p) => p.name === 'Cale Makar');
assert.strictEqual(makarTrulyNoOpts.isDiminished, false, 'With default (zero) rosterCounts, players must not be diminished');

// 17b. D:4 hits the legacy D limit (4), so the pre-flex curve diminishes him (0.85x).
// The same D:4 is still under the FLEX-shaped D limit (6), so the default path must not.
const dHeavyCounts = { C: 0, F: 0, D: 4, G: 0, total: 4 };
const resNoRosterOpts = GT.evaluateBoard(rawData.players, {
  currentPick: 40, slot: 5, teams: 8, drafted: {}, mine: {}, rosterCounts: dHeavyCounts
});
const resLegacyRosterOpts = GT.evaluateBoard(rawData.players, {
  currentPick: 40, slot: 5, teams: 8, drafted: {}, mine: {}, rosterCounts: dHeavyCounts,
  rosterLimits: { C: 3, F: 5, D: 4, G: 2 }
});

const makarNoOpts = resNoRosterOpts.availableRows.find((p) => p.name === 'Cale Makar');
const makarLegacyOpts = resLegacyRosterOpts.availableRows.find((p) => p.name === 'Cale Makar');
assert.strictEqual(makarNoOpts.isDiminished, false, 'With default rosterLimits, D:4 must sit under the FLEX D limit (6) and stay undiminished');
assert.strictEqual(makarLegacyOpts.isDiminished, true, 'The legacy D limit (4) would have diminished the same roster shape');
assert.strictEqual(makarNoOpts.adjVorp, makarNoOpts.rawVorp, 'FLEX path leaves an under-limit player at full value');
console.log('✓ evaluateBoard() with no roster options takes the FLEX multiplier path, not the legacy curve');

// 18. evaluateBoard()'s default rosterLimits must include UTIL, so the first
// starter-overflow pick prices at the UTIL slot (not BENCH_VALUE): a forward
// keeps full rawVorp, while a D is priced by FP over replacement forward rather
// than BENCH_VALUE (and neither is flagged as diminished).
const dFullCounts = { C: 2, F: 6, D: 6, G: 2, total: 16 };
const resOverflowNoOpts = GT.evaluateBoard(rawData.players, {
  currentPick: 40, slot: 5, teams: 8, drafted: {}, mine: {}, rosterCounts: dFullCounts
});
const makarOverflowNoOpts = resOverflowNoOpts.availableRows.find((p) => p.name === 'Cale Makar');
const kucherovOverflowNoOpts = resOverflowNoOpts.availableRows.find((p) => p.name === 'Nikita Kucherov');
assert(Math.abs(kucherovOverflowNoOpts.adjVorp - kucherovOverflowNoOpts.rawVorp) < 1e-9, 'With no roster options, the first F overflow past the starter limit must take the UTIL slot at full value, not the BENCH_VALUE discount');
assert.strictEqual(kucherovOverflowNoOpts.isDiminished, false, 'The UTIL-slot forward overflow pick must not be flagged as diminished');
assert.strictEqual(makarOverflowNoOpts.isDiminished, false, 'The UTIL-slot D overflow pick must not be flagged as diminished');
assert(makarOverflowNoOpts.adjVorp < makarOverflowNoOpts.rawVorp, 'A D filling only UTIL is valued by FP over a forward, not raw D VORP');
console.log('✓ evaluateBoard() default rosterLimits price the first overflow pick at UTIL (full value), not BENCH_VALUE');

// Snake-turn back-to-back picks: on the clock at the turn, the next pick is the very next one
const turnRows = [{ name: 'Turn Guy', pos: ['C'], adp: 20, vorp: 50 }];
const turn8 = GT.evaluateBoard(turnRows, { slot: 8, teams: 8, currentPick: 8, rosterLimits: goldenLimits });
assert.strictEqual(turn8.onTheClock, true);
assert.strictEqual(turn8.targetTurn, 9, 'Slot 8 at pick 8 picks again at 9');
const turn1 = GT.evaluateBoard(turnRows, { slot: 1, teams: 8, currentPick: 16, rosterLimits: goldenLimits });
assert.strictEqual(turn1.onTheClock, true);
assert.strictEqual(turn1.targetTurn, 17, 'Slot 1 at pick 16 picks again at 17');
console.log('✓ evaluateBoard() targetTurn at the snake turn is the back-to-back pick');

// One ADP resolution (espn first) across board, grader and Monte Carlo
const adpRows = [
  { name: 'Dual Adp', pos: ['C'], adp: { espn: 10, yahoo: 40 }, vorp: 80 },
  { name: 'Filler One', pos: ['F'], adp: { espn: 30 }, vorp: 40 },
  { name: 'Filler Two', pos: ['D'], adp: { yahoo: 50 }, vorp: 30 }
];
const adpBoard = GT.evaluateBoard(adpRows, { slot: 5, teams: 8, currentPick: 1, rosterLimits: goldenLimits });
const adpBoardRow = (adpBoard.rows || adpBoard.shortlist || adpBoard.board).find((r) => r.name === 'Dual Adp');
assert.strictEqual(adpBoardRow.adp, 10, 'evaluateBoard uses ESPN ADP');
const adpGrade = GT.gradeDraft([{ pickNumber: 1, name: 'Dual Adp', pos: ['C'], isMine: true }], adpRows, { rosterLimits: { C: 3, F: 5, D: 4, G: 2 } });
assert.strictEqual(adpGrade.picks[0].adp, 10, 'gradeDraft uses ESPN ADP');
const adpMc = GT.runMonteCarlo(adpRows, { teams: 8, slot: 5, currentPick: 1, seed: 1, targets: ['Dual Adp'] }, 3, 20);
assert.strictEqual(adpMc.targets[0].adp, 10, 'runMonteCarlo uses ESPN ADP');
console.log('✓ evaluateBoard/gradeDraft/runMonteCarlo resolve the same (ESPN-first) ADP');

// 19. Characterization: runMonteCarlo exact seeded output (behavior lock for the #124 refactor).
//    Locks poolSize, myPicks and each target's full roundSurvival object, with defaults omitted
//    and with options supplied. Must stay byte-identical after the behavior-preserving split.
const mcBoard = [];
for (let mcx = 0; mcx < 20; mcx++) {
  mcBoard.push({ id: mcx + 1, name: 'Filler ' + (mcx + 1), pos: ['F'], adp: mcx + 1, vorp: 200 - mcx * 2 });
}
mcBoard.push({ id: 21, name: 'Target A', pos: ['F'], adp: 10, vorp: 100 });
mcBoard.push({ id: 22, name: 'Target B', pos: ['F'], adp: 15, vorp: 90 });

// Defaults omitted: no options argument, seed-driven RNG.
const mcDefaults = GT.runMonteCarlo(mcBoard, { teams: 8, slot: 5, currentPick: 1, seed: 42, targets: ['Target A', 'Target B'] }, 3, 100);
assert.strictEqual(mcDefaults.poolSize, 22, 'runMonteCarlo poolSize (defaults omitted)');
assert.deepStrictEqual(mcDefaults.myPicks, { '1': 5, '2': 12, '3': 21 }, 'runMonteCarlo myPicks (defaults omitted)');
assert.deepStrictEqual(mcDefaults.targets[0].roundSurvival, { '1': 0.83, '2': 0.49, '3': 0.06 }, 'runMonteCarlo Target A roundSurvival (defaults omitted)');
assert.deepStrictEqual(mcDefaults.targets[1].roundSurvival, { '1': 0.98, '2': 0.73, '3': 0.11 }, 'runMonteCarlo Target B roundSurvival (defaults omitted)');
assert.strictEqual(mcDefaults.noiseStd, 7, 'runMonteCarlo default noiseStd is 7');
assert.strictEqual(mcDefaults.simulations, 100, 'runMonteCarlo simulations');

// Options supplied: noiseStd override via the options argument.
const mcOptions = GT.runMonteCarlo(mcBoard, { teams: 8, slot: 5, currentPick: 1, seed: 42, targets: ['Target A', 'Target B'], noiseStd: 3 }, 3, 100);
assert.strictEqual(mcOptions.poolSize, 22, 'runMonteCarlo poolSize (options supplied)');
assert.deepStrictEqual(mcOptions.myPicks, { '1': 5, '2': 12, '3': 21 }, 'runMonteCarlo myPicks (options supplied)');
assert.deepStrictEqual(mcOptions.targets[0].roundSurvival, { '1': 0.99, '2': 0.39, '3': 0 }, 'runMonteCarlo Target A roundSurvival (options supplied)');
assert.deepStrictEqual(mcOptions.targets[1].roundSurvival, { '1': 1, '2': 0.94, '3': 0.08 }, 'runMonteCarlo Target B roundSurvival (options supplied)');
assert.strictEqual(mcOptions.noiseStd, 3, 'runMonteCarlo noiseStd override applied');
console.log('✓ Characterization: runMonteCarlo exact seeded output locked (defaults omitted + options supplied)');

// 20. Characterization: gradeDraft exact full output (behavior lock for the #124 refactor).
//    Locks the complete returned object, with defaults omitted and with options supplied.
const gdPlayers = [
  { id: 1, name: 'Target A', pos: ['F'], adp: 5, vorp: 100 },
  { id: 2, name: 'Filler 1', pos: ['F'], adp: 20, vorp: 80 },
  { id: 3, name: 'Target B', pos: ['F'], adp: 12, vorp: 90 },
];
const gdHistory = [
  { pickNumber: 1, name: 'Target A', team: 'EDM', pos: ['F'], isMine: true },
  { pickNumber: 2, name: 'Filler 1', team: 'COL', pos: ['F'], isMine: false },
  { pickNumber: 3, name: 'Target B', team: 'TBL', pos: ['F'], isMine: true },
];
function gdEntry(pickNumber, name, team, isMine, vorp, adp, expectedVorp, surplus, adpDelta) {
  return {
    pickNumber: pickNumber, name: name, team: team, pos: ['F'], posLabel: 'F',
    isMine: isMine, vorp: vorp, adp: adp, expectedVorp: expectedVorp, surplus: surplus, adpDelta: adpDelta
  };
}
const gdPicks = [
  gdEntry(1, 'Target A', 'EDM', true, 100, 5, 100, 0, 4),
  gdEntry(2, 'Filler 1', 'COL', false, 80, 20, 90, -10, 18),
  gdEntry(3, 'Target B', 'TBL', true, 90, 12, 80, 10, 9),
];
const gdMyPicks = [gdPicks[0], gdPicks[2]];
const gdSummary = {
  totalCapturedVorp: 190, totalExpectedVorp: 180, totalSurplus: 10, picksCount: 2,
  avgSurplusPerPick: 5, captureRatio: 1.0555555555555556, grade: 'A',
  gradeLabel: 'Elite draft - beat the board'
};
const gdSteals = [
  gdPicks[1], gdPicks[2], gdPicks[0]
];

// Defaults omitted: default rosterLimits { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 }.
const gdDefaults = GT.gradeDraft(gdHistory, gdPlayers);
assert.deepStrictEqual(gdDefaults, {
  graded: true,
  picks: gdPicks,
  myPicks: gdMyPicks,
  summary: gdSummary,
  steals: gdSteals,
  positionalBalance: {
    counts: { C: 0, F: 2, D: 0, G: 0 },
    slots: [
      { pos: 'C', count: 0, limit: 2, status: 'EMPTY (critical)' },
      { pos: 'F', count: 2, limit: 6, status: 'LIGHT' },
      { pos: 'D', count: 0, limit: 6, status: 'EMPTY (critical)' },
      { pos: 'G', count: 0, limit: 2, status: 'EMPTY (critical)' }
    ],
    fillRatio: 0.125,
    verdict: 'Unbalanced - at least one starting position empty'
  }
});
console.log('✓ Characterization: gradeDraft full output locked (defaults omitted)');

// Options supplied: distinct rosterLimits { C: 2, F: 6, D: 6, G: 2 } (teams/slot ignored by grader).
const gdOptions = GT.gradeDraft(gdHistory, gdPlayers, { rosterLimits: { C: 2, F: 6, D: 6, G: 2 }, teams: 8, slot: 5 });
assert.deepStrictEqual(gdOptions, {
  graded: true,
  picks: gdPicks,
  myPicks: gdMyPicks,
  summary: gdSummary,
  steals: gdSteals,
  positionalBalance: {
    counts: { C: 0, F: 2, D: 0, G: 0 },
    slots: [
      { pos: 'C', count: 0, limit: 2, status: 'EMPTY (critical)' },
      { pos: 'F', count: 2, limit: 6, status: 'LIGHT' },
      { pos: 'D', count: 0, limit: 6, status: 'EMPTY (critical)' },
      { pos: 'G', count: 0, limit: 2, status: 'EMPTY (critical)' }
    ],
    fillRatio: 0.125,
    verdict: 'Unbalanced - at least one starting position empty'
  }
});
console.log('✓ Characterization: gradeDraft full output locked (options supplied)');

// 29. Characterization for the #187 complexity refactor (behaviour-preserving)
{
  const mcPlayers187 = [];
  for (let i = 1; i <= 60; i++) mcPlayers187.push({ name: 'P' + i, pos: ['C'], adp: i, vorp: 10, rank: i });
  // normalizeMonteCarloConfig: invalid / missing fields fall back to defaults
  const bad = GT.runMonteCarlo(mcPlayers187, 'junk', undefined, -5, { seed: 3, targets: ['P20'], noiseStd: -1 });
  assert.strictEqual(bad.teams, 8);
  assert.strictEqual(bad.rounds, 10);
  assert.strictEqual(bad.simulations, 1, 'negative simulations clamp to 1');
  assert.strictEqual(bad.slot, 8);
  assert.strictEqual(bad.currentPick, 1);
  assert.strictEqual(bad.noiseStd, 7);
  const zero = GT.runMonteCarlo(mcPlayers187, { teams: 'x', slot: 0, seed: 3, stdDev: 4, targets: ['P20'] }, 0, 0);
  assert.strictEqual(zero.teams, 8);
  assert.strictEqual(zero.rounds, 10);
  assert.strictEqual(zero.simulations, 500, 'zero simulations falls back to 500');
  assert.strictEqual(zero.noiseStd, 4, 'stdDev is used when noiseStd is absent');
  const viaOptions = GT.runMonteCarlo(mcPlayers187, null, 3, 2, { slot: 4, currentPick: 5, noiseStd: 2.5, seed: 1, targets: ['P20'] });
  assert.strictEqual(viaOptions.slot, 4);
  assert.strictEqual(viaOptions.currentPick, 5);
  assert.strictEqual(viaOptions.noiseStd, 2.5);
  assert.strictEqual(viaOptions.rounds, 3);

  // computeTargetTradeoffs: empty board and a lone candidate (no alternatives)
  assert.deepStrictEqual(GT.computeTargetTradeoffs([], 5, 7), { tradeoffs: {}, pTop: null, pChallenger: null, bestGTCandidate: null, topNetGain: -999 });
  const solo = GT.computeTargetTradeoffs([{ name: 'Solo', adjVorp: 5, survivalProb: 0.5, dropoff: 3, posLabel: 'C', pos: ['C'], action: 'x' }], 5, 7);
  assert.strictEqual(solo.pChallenger, null);
  assert.strictEqual(solo.bestGTCandidate, null);
  assert.strictEqual(solo.tradeoffs.Solo.cmp, null);
  assert.strictEqual(solo.tradeoffs.Solo.netGain, 0);
  assert.strictEqual(solo.tradeoffs.Solo.vsPlayer, '');
  assert.strictEqual(solo.tradeoffs.Solo.badgeText, '🏆 TOP VALUE (VORP 5.0)');
  assert.strictEqual(solo.tradeoffs.Solo.advice, 'Solo (C): Locks in dominant overall board value (5.0 VORP). Toss-up to survive to Turn #5 (50% survival).');

  // evaluatePlayerRow (via evaluateBoard): negative VORP is never raised, ADP delta and defaults
  const board = GT.evaluateBoard([
    { name: 'Neg', pos: ['D'], adp: 30, vorp: -4, rank: 1, dropoff: 2 },
    { name: 'Cee', pos: ['C'], adp: 5, vorp: 8, rank: 2, dropoff: 6 },
    { name: 'NoAdp', pos: ['G'], vorp: 6 }
  ], { currentPick: 1, slot: 5, teams: 8 });
  const byName = {};
  board.allRows.forEach(function (x) { byName[x.name] = x; });
  assert.strictEqual(byName.Neg.adjVorp, -4);
  assert.strictEqual(byName.Neg.adpDelta, 29);
  assert.strictEqual(byName.Cee.dropoff, 8, 'dynamic cliff overrides the static dropoff');
  assert.strictEqual(byName.NoAdp.adp, null);
  assert.strictEqual(byName.NoAdp.adpDelta, 0);
  assert.strictEqual(byName.NoAdp.rank, 3);
  assert.strictEqual(byName.NoAdp.posLabel, 'G');
  console.log('✓ Characterization: Monte Carlo config, tradeoffs, and row evaluation edge branches');
}

// Bug scan 2026-12 regression tests (#211)
{
  // 1. normalCDF and sampleNormalNoise handle NaN/undefined mean/std without returning NaN
  assert.strictEqual(GT.normalCDF(10, NaN, 7), 0.5, 'normalCDF returns 0.5 when mean is NaN');
  assert.strictEqual(GT.normalCDF(10, undefined, 7), 0.5, 'normalCDF returns 0.5 when mean is undefined');
  const noisy = GT.sampleNormalNoise(10, NaN, GT.mulberry32(1));
  assert.strictEqual(Number.isFinite(noisy), true, 'sampleNormalNoise falls back when std is NaN');

  // 2. findNextAlt tolerates omitted excludeNames
  const alt = GT.findNextAlt(
    [
      { name: 'Center A', pos: ['C'], adjVorp: 20, survivalProb: 0.5 },
      { name: 'Center B', pos: ['C'], adjVorp: 12, survivalProb: 0.8 }
    ],
    { name: 'Center A', pos: ['C'] }
  );
  assert.strictEqual(alt.adjVorp > 0, true, 'findNextAlt works without excludeNames');

  // 3. comparePlayersGameTheory preserves adp: null (unranked = 999), adjVorp: 0, dropoff: 0
  const unrankedBoard = GT.evaluateBoard([
    { id: 1, name: 'RankedStar', pos: ['C'], vorp: 50, adp: { espn: 20 } },
    { id: 2, name: 'UnrankedGuy', pos: ['F'], vorp: 40, adp: null }
  ], { currentPick: 140, slot: 1, teams: 8 });
  const rA = unrankedBoard.availableRows.find(p => p.name === 'UnrankedGuy');
  const rB = unrankedBoard.availableRows.find(p => p.name === 'RankedStar');
  const cmpUnranked = GT.comparePlayersGameTheory(rA, rB, null, null, unrankedBoard.targetTurn, 7.0, unrankedBoard.availableRows);
  assert.strictEqual(cmpUnranked.pSurviveA > 0.99, true, 'comparePlayersGameTheory treats adp: null as unranked (999), not 100');

  const cmpZero = GT.comparePlayersGameTheory(
    { name: 'ZeroA', pos: ['C'], adjVorp: 0, rawVorp: 20, adp: 50, dropoff: 0 },
    { name: 'TenB', pos: ['F'], adjVorp: 10, rawVorp: 10, adp: 50, dropoff: 0 },
    null, null, 50, 7.0
  );
  assert.strictEqual(cmpZero.lossA, 0.1, 'comparePlayersGameTheory uses adjVorp=0 and dropoff=0 instead of rawVorp/10');

  // 4. evaluatePlayerRow coerces null/non-numeric vorp to 0 so rawVorp is always finite
  const nullVorpBoard = GT.evaluateBoard([
    { id: 1, name: 'NullVorp', pos: ['C'], vorp: null, adp: 10 }
  ], { currentPick: 1, slot: 1, teams: 8 });
  assert.strictEqual(nullVorpBoard.allRows[0].rawVorp, 0, 'null vorp coerced to 0');
  assert.strictEqual(nullVorpBoard.allRows[0].adjVorp, 0, 'null vorp adjVorp is 0');
  console.log('✓ Bug scan 2026-12 edge-case regression tests pass');
}

// Sept 20 shortlist fixes (#221: aadee5a, bbda37b)
{
  // UTIL is worth FP over a forward, not VORP over a same-position replacement:
  // with D full and UTIL open, the top D must not outrank a forward on VORP alone
  const utilLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
  const utilRows = [
    { n: 'Full D', p: ['D'], vorp: 92, fp: 235, adp: 200, rank: 1 },
    { n: 'Open F', p: ['F'], vorp: 63, fp: 300, adp: 200, rank: 2 },
    { n: 'F Anchor', p: ['C', 'F'], vorp: 0, fp: 237, adp: 200, rank: 3 },
    { n: 'Neg D', p: ['D'], vorp: -10, fp: 220, adp: 200, rank: 4 }
  ];
  const utilRes = GT.evaluateBoard(utilRows, { currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 2, F: 2, D: 6, G: 0, total: 10 }, rosterLimits: utilLimits });
  const utilD = utilRes.availableRows.find((r) => r.name === 'Full D');
  const utilF = utilRes.availableRows.find((r) => r.name === 'Open F');
  const utilNegD = utilRes.availableRows.find((r) => r.name === 'Neg D');
  assert(utilD.adjVorp < 5, `A D filling only UTIL is worth ~FP over a forward (0), got ${utilD.adjVorp}`);
  assert.strictEqual(utilF.adjVorp, 63, 'A forward with an open F slot keeps his VORP');
  assert.strictEqual(utilNegD.adjVorp, -10, 'Negative VORP is never raised even when filling only UTIL');
  const utilOpenD = GT.evaluateBoard(utilRows, { currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 2, F: 2, D: 5, G: 0, total: 9 }, rosterLimits: utilLimits });
  assert.strictEqual(utilOpenD.availableRows.find((r) => r.name === 'Full D').adjVorp, 92, 'A D with an open D slot keeps his VORP');
  console.log('✓ UTIL value is FP over a forward, not position VORP');

  // A position with every slot full (2 of 2 G) must not appear on the shortlist
  const fullG = GT.evaluateBoard(rawData.players, { currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 2, total: 2 }, rosterLimits: utilLimits });
  assert(fullG.shortlist.length > 0 && fullG.shortlist.every((c) => !c.pos.includes('G')), 'No goalies on the shortlist when both G starters are set');
  console.log('✓ Shortlist omits bench-only players');

  // Zero-value (and negative-value) players are omitted from the shortlist while useful players remain
  assert(utilRes.shortlist.length > 0, 'Shortlist is non-empty when Open F has positive value');
  assert(utilRes.shortlist.every((c) => c.adjVorp > 0), 'No zero-value or negative-value players on the shortlist when useful players remain');
  console.log('✓ Shortlist omits zero-value players');

  // Bench-only urgent player must not crowd out an ADP-safe useful starter from the shortlist
  const urgentBenchRows = [
    { n: 'Urgent G', p: ['G'], vorp: 100, fp: 300, adp: 1, rank: 1 },
    { n: 'Safe F', p: ['F'], vorp: 20, fp: 257, adp: 200, rank: 2 },
    { n: 'F Repl', p: ['F'], vorp: 0, fp: 237, adp: 300, rank: 3 }
  ];
  const urgentBenchRes = GT.evaluateBoard(urgentBenchRows, {
    currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {},
    rosterCounts: { C: 0, F: 0, D: 0, G: 2, total: 2 }, rosterLimits: utilLimits
  });
  assert(urgentBenchRes.shortlist.some((c) => c.name === 'Safe F'), 'Useful ADP-safe starter remains on shortlist when only other option is a bench-only goalie');
  assert(urgentBenchRes.shortlist.every((c) => c.name !== 'Urgent G'), 'Urgent bench-only goalie is excluded from shortlist when a useful starter exists');
  console.log('✓ Urgent bench-only player does not crowd out ADP-safe starter');

  // Third goalie on bench must not consume UTIL: UTIL remains open for skaters
  const benchGRows = [
    { n: 'Util D', p: ['D'], vorp: 92, fp: 260, adp: 200, rank: 1 },
    { n: 'F Anchor', p: ['C', 'F'], vorp: 0, fp: 237, adp: 200, rank: 2 }
  ];
  const benchGRes = GT.evaluateBoard(benchGRows, {
    currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {},
    rosterCounts: { C: 2, F: 6, D: 6, G: 3, total: 17 }, rosterLimits: utilLimits
  });
  const benchGD = benchGRes.availableRows.find((r) => r.name === 'Util D');
  assert.strictEqual(benchGD.isDiminished, false, 'UTIL remains open when a 3rd goalie occupies the bench');
  assert.strictEqual(benchGD.adjVorp, 23, `UTIL-only D with 260 FP and 237 F repl should be valued at 23, got ${benchGD.adjVorp}`);
  console.log('✓ Bench goalie does not consume UTIL slot');
}

// Back-to-back picks (#222, ported from 40e37b5): at the first of two consecutive
// picks the shortlist leads with the jointly planned pair; #76's targetTurn (the
// back-to-back pick) is unchanged, and the pair's next-turn term looks past it.
{
  const b2bLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
  const b2bDrafted = {};
  rawData.players.slice(0, 7).forEach((p) => { b2bDrafted[p.n] = true; });
  const b2bOpts = { slot: 8, teams: 8, drafted: b2bDrafted, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0, total: 0 }, rosterLimits: b2bLimits };
  const b2b = GT.evaluateBoard(rawData.players, Object.assign({ currentPick: 8 }, b2bOpts));
  assert(b2b.pair, 'On the clock at the first of two consecutive picks must produce a pair plan');
  assert.notStrictEqual(b2b.pair.first.name, b2b.pair.second.name);
  assert.deepStrictEqual(b2b.shortlist.slice(0, 2).map((c) => c.name), [b2b.pair.first.name, b2b.pair.second.name], 'Shortlist must lead with the pair');
  const b2bNames = b2b.shortlist.map((c) => c.name);
  assert.strictEqual(new Set(b2bNames).size, b2bNames.length, 'Shortlist with a pair has no duplicates');
  assert(b2b.shortlist.length <= 8);
  assert.strictEqual(b2b.targetTurn, 9, '#76: targetTurn at the snake turn stays the back-to-back pick');
  assert.strictEqual(b2b.pair.nextTurn, 24, 'Pair next-turn term uses the next non-adjacent turn (after the pair)');
  assert.strictEqual(b2b.liveProtocol.bestPick.name, b2b.pair.first.name);
  assert.strictEqual(b2b.liveProtocol.pair, b2b.pair);
  assert(b2b.liveProtocol.headline.includes('BACK-TO-BACK') && b2b.liveProtocol.headline.includes(b2b.pair.second.name));
  assert(b2b.liveProtocol.subtext.startsWith('Nobody picks between your two turns, so plan them as one. Best pair EV '));
  assert(b2b.pair.runnerUp && b2b.pair.ev >= b2b.pair.runnerUp.ev, 'Best pair must not lose to the runner-up');
  assert(b2b.availableRows.every((r) => r.survivalProb === 1), 'Every available row has survivalProb === 1 at slot 8 pick 8 (nobody picks before #9)');
  assert(b2b.allRows.filter((r) => r.isDrafted).every((r) => r.survivalProb === 0), 'Drafted rows remain at survivalProb === 0 at the snake turn');
  const b2bSecond = GT.evaluateBoard(rawData.players, Object.assign({ currentPick: 9 }, b2bOpts));
  assert.strictEqual(b2bSecond.pair, null, 'The second of the two picks is an ordinary single pick');
  assert(b2bSecond.availableRows.some((r) => r.adp !== null && r.adp <= 20 && r.survivalProb < 1), 'Slot 8 pick 9 uses normal (< 1) survival odds for top-ADP players');
  const nextPair = GT.evaluateBoard(rawData.players, Object.assign({ currentPick: 24 }, b2bOpts));
  assert(nextPair.pair, 'Slot 8 gets a pair at every round turn (#24 + #25)');
  assert.strictEqual(nextPair.pair.nextTurn, 40);
  const slot1 = GT.evaluateBoard(rawData.players, Object.assign({}, b2bOpts, { slot: 1, currentPick: 16, drafted: {} }));
  assert(slot1.pair, 'Slot 1 plans #16 + #17 as a pair');
  assert(slot1.availableRows.every((r) => r.survivalProb === 1), 'Every available row has survivalProb === 1 at slot 1 pick 16 (nobody picks before #17)');
  console.log('✓ Back-to-back pair planning (ported 40e37b5) passes');

  // (a) Hand-built pool where the single-pick greedy pair differs from the joint plan.
  // One goalie already rostered: two goalies now would bench the second, so the
  // joint plan takes the best goalie plus the defenseman instead.
  const hb = [
    { n: 'Goalie A', p: ['G'], posLabel: 'G', vorp: 70, fp: 300, adp: 8 },
    { n: 'Goalie B', p: ['G'], posLabel: 'G', vorp: 68, fp: 295, adp: 9 },
    { n: 'Def One', p: ['D'], posLabel: 'D', vorp: 55, fp: 260, adp: 10 },
    { n: 'Fwd One', p: ['F'], posLabel: 'F', vorp: 40, fp: 250, adp: 30 },
    { n: 'Fwd Two', p: ['F'], posLabel: 'F', vorp: 35, fp: 245, adp: 40 },
    { n: 'Ctr One', p: ['C'], posLabel: 'C', vorp: 30, fp: 240, adp: 50 }
  ];
  const hbOpts = { slot: 8, teams: 8, currentPick: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 1, total: 1 }, rosterLimits: b2bLimits };
  const hbRes = GT.evaluateBoard(hb, hbOpts);
  const greedyTop2 = hbRes.availableRows.slice().sort((x, y) => y.adjVorp - x.adjVorp).slice(0, 2).map((c) => c.name);
  assert.deepStrictEqual(greedyTop2, ['Goalie A', 'Goalie B'], 'Fixture: greedy single-pick values take both goalies');
  assert(hbRes.pair, 'Hand-built pool at a snake turn yields a pair');
  assert.deepStrictEqual([hbRes.pair.first.name, hbRes.pair.second.name].sort(), ['Def One', 'Goalie A'], 'Joint plan pairs the goalie with the defenseman');
  assert.deepStrictEqual(hbRes.shortlist.slice(0, 2).map((c) => c.name).sort(), ['Def One', 'Goalie A']);
  const evs = hbRes.pair.plans.map((pl) => pl.ev);
  assert.strictEqual(hbRes.pair.ev, Math.max.apply(null, evs), 'The chosen pair maximizes joint EV over every candidate pair');
  const twoGoalies = hbRes.pair.plans.find((pl) => [pl.first.name, pl.second.name].sort().join() === 'Goalie A,Goalie B');
  assert(twoGoalies && twoGoalies.ev < hbRes.pair.ev, 'Greedy two-goalie pair scores below the joint plan');
  console.log('✓ Back-to-back pair maximizes joint EV where greedy differs');

  // (b) Not at the first of a back-to-back: no pair, shortlist unchanged from main.
  const midDrafted = {};
  rawData.players.slice(0, 11).forEach((p) => { midDrafted[p.n] = true; });
  const mid = GT.evaluateBoard(rawData.players, { currentPick: 12, slot: 5, teams: 8, drafted: midDrafted, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0, total: 0 }, rosterLimits: b2bLimits });
  assert.strictEqual(mid.onTheClock, true);
  assert.strictEqual(mid.pair, null, 'No pair plan when the next pick is not mine');
  assert.strictEqual(mid.liveProtocol.pair, null);
  assert.deepStrictEqual(mid.shortlist.map((c) => c.name), ['Kirill Kaprizov', 'Matt Boldy', 'Cole Caufield', 'Tage Thompson', 'Filip Forsberg', 'Andrei Vasilevskiy', 'Cale Makar', 'Zach Werenski'], 'Shortlist off a back-to-back matches main');
  assert.strictEqual(mid.liveProtocol.headline, '🎯 GAME THEORY PICK: Draft Kirill Kaprizov (F)');
  const waiting = GT.evaluateBoard(rawData.players, { currentPick: 3, slot: 8, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0, total: 0 }, rosterLimits: b2bLimits });
  assert.strictEqual(waiting.pair, null, 'No pair plan while waiting for the turn');
  console.log('✓ No pair plan off a back-to-back; shortlist unchanged');
}

// Room calibration & conditional survival (ported 0418fdf)
{
  const rowAdpOk = (p) => p.adp && p.adp.espn;
  const calLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
  const zeroCounts = { C: 0, F: 0, D: 0, G: 0, total: 0 };

  assert(GT.pSurvive(60, 50, 10, -20) < GT.pSurvive(60, 50, 10, 0), 'A room that drafts early lowers survival');
  assert(GT.pSurvive(150, 50, 10, 0, 120) > 0.01, 'A player long overdue is not written off');
  assert(Math.abs(GT.pSurvive(60, 50, 10) - GT.pSurvive(60, 50, 10, 0, undefined)) < 1e-12);
  assert.strictEqual(GT.calibrateRoom([{ pickNumber: 1, name: 'Connor McDavid' }], rawData.players), null, 'Too few picks to calibrate');

  const calHistory = rawData.players.slice(20, 60).map((p, i) => ({ pickNumber: 10 + i, name: p.n, isMine: false, pos: p.p }));
  const cal = GT.calibrateRoom(calHistory, rawData.players);
  assert(cal && cal.all.mean < 0 && cal.all.sd >= 8, 'Players taken before ADP must give a negative mean');
  const calRes = GT.evaluateBoard(rawData.players, { currentPick: 61, slot: 8, teams: 8, stdDev: 7, drafted: {}, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits, pickHistory: calHistory });
  const rawRes = GT.evaluateBoard(rawData.players, { currentPick: 61, slot: 8, teams: 8, stdDev: 7, drafted: {}, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits });
  assert(calRes.calibration && rawRes.calibration === null);
  const later = rawData.players.find((p) => rowAdpOk(p) && p.adp.espn > 75 && p.adp.espn < 95);
  assert(calRes.availableRows.find((r) => r.name === later.n).survivalProb < rawRes.availableRows.find((r) => r.name === later.n).survivalProb, 'An early-drafting room lowers survival of mid-ADP players');

  // (a) Empty pick history: survival equals main's values (uncalibrated)
  const emptyHistRes = GT.evaluateBoard(rawData.players, { currentPick: 25, slot: 5, teams: 8, stdDev: 7, drafted: {}, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits, pickHistory: [] });
  const noHistRes = GT.evaluateBoard(rawData.players, { currentPick: 25, slot: 5, teams: 8, stdDev: 7, drafted: {}, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits });
  assert.strictEqual(emptyHistRes.calibration, null);
  assert.strictEqual(emptyHistRes.availableRows.length, noHistRes.availableRows.length);
  for (let i = 0; i < emptyHistRes.availableRows.length; i++) {
    assert.strictEqual(emptyHistRes.availableRows[i].survivalProb, noHistRes.availableRows[i].survivalProb, 'Empty pickHistory must match uncalibrated survival');
  }

  // (b) Other teams take D ~10 picks before ADP -> D survival drops vs uncalibrated model
  const dEarlyPlayers = rawData.players.filter((p) => rowAdpOk(p) && p.p[0] === 'D' && p.adp.espn >= 20 && p.adp.espn <= 70).slice(0, 12);
  const nonDPlayers = rawData.players.filter((p) => rowAdpOk(p) && p.p[0] !== 'D' && p.adp.espn >= 10 && p.adp.espn <= 50).slice(0, 12);
  const dEarlyHistory = [
    ...dEarlyPlayers.map((p) => ({ pickNumber: Math.max(1, Math.round(p.adp.espn - 10)), name: p.n, isMine: false, pos: p.p })),
    ...nonDPlayers.map((p) => ({ pickNumber: Math.round(p.adp.espn), name: p.n, isMine: false, pos: p.p }))
  ];
  const dEarlyDrafted = {};
  dEarlyHistory.forEach((h) => { dEarlyDrafted[h.name] = true; });
  const dCalRes = GT.evaluateBoard(rawData.players, { currentPick: 52, slot: 5, teams: 8, stdDev: 7, drafted: dEarlyDrafted, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits, pickHistory: dEarlyHistory });
  const dRawRes = GT.evaluateBoard(rawData.players, { currentPick: 52, slot: 5, teams: 8, stdDev: 7, drafted: dEarlyDrafted, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits });
  assert(dCalRes.calibration && dCalRes.calibration.byPos.D.mean < 0, 'Early D picks must yield negative D mean');
  const targetD = dCalRes.availableRows.find((r) => r.pos[0] === 'D' && r.adp >= 65 && r.adp <= 85);
  const rawTargetD = dRawRes.availableRows.find((r) => r.name === targetD.name);
  assert(targetD.survivalProb < rawTargetD.survivalProb, `Early-D room must lower D survival (${targetD.survivalProb} < ${rawTargetD.survivalProb})`);

  // (c) Overdue faller (currentPick well past ADP) still has survival clearly above 0
  const overdueD = dCalRes.availableRows.find((r) => r.pos[0] === 'D' && r.adp >= 20 && r.adp <= 35);
  if (overdueD) {
    assert(overdueD.survivalProb > 0.01, `Overdue faller in evaluateBoard must not be scored ~0 (got ${overdueD.survivalProb})`);
  }
  const overdueBoard = [
    ...rawData.players.slice(0, 25),
  ];
  const overdueFaller = overdueBoard.find((p) => rowAdpOk(p) && p.adp.espn < 30);
  const overdueDrafted = {};
  rawData.players.slice(25, 50).forEach((p) => { overdueDrafted[p.n] = true; });
  const overdueHist = rawData.players.slice(25, 50).map((p, i) => ({ pickNumber: 25 + i, name: p.n, isMine: false, pos: p.p }));
  const overdueRes = GT.evaluateBoard(rawData.players, { currentPick: 120, slot: 8, teams: 8, stdDev: 7, drafted: overdueDrafted, mine: {}, rosterCounts: zeroCounts, rosterLimits: calLimits, pickHistory: overdueHist });
  const fallerRow = overdueRes.availableRows.find((r) => r.name === overdueFaller.n);
  assert(fallerRow && fallerRow.survivalProb > 0.01, `Overdue faller (${overdueFaller.n}, ADP ${fallerRow.adp} at pick 120) must have survival > 0.01 (got ${fallerRow && fallerRow.survivalProb})`);

  // (d) User's own picks (isMine: true) do not affect calibration
  const mineOnlyHist = rawData.players.slice(0, 25).map((p, i) => ({ pickNumber: i + 1, name: p.n, isMine: true, pos: p.p }));
  assert.strictEqual(GT.calibrateRoom(mineOnlyHist, rawData.players), null, 'User own picks alone must not trigger calibration');
  const withMineOutliers = calHistory.concat(
    rawData.players.slice(60, 70).map((p, i) => ({ pickNumber: 200 + i, name: p.n, isMine: true, pos: p.p }))
  );
  assert.deepStrictEqual(GT.calibrateRoom(withMineOutliers, rawData.players), cal, 'User own picks must not alter calibration');

  // (e) Comparator and shortlist report identical survival for the same player
  assert(calRes.topMatchup && calRes.topMatchup.cmp, 'Calibrated board has topMatchup');
  const shortlistA = calRes.availableRows.find((r) => r.name === calRes.topMatchup.playerA.name);
  const shortlistB = calRes.availableRows.find((r) => r.name === calRes.topMatchup.playerB.name);
  assert.strictEqual(calRes.topMatchup.cmp.pSurviveA, shortlistA.survivalProb, 'Comparator pSurviveA must equal shortlist survivalProb');
  assert.strictEqual(calRes.topMatchup.cmp.pSurviveB, shortlistB.survivalProb, 'Comparator pSurviveB must equal shortlist survivalProb');
  const directCmp = GT.comparePlayersGameTheory(calRes.shortlist[0], calRes.shortlist[1], null, null, calRes.targetTurn, 7, calRes.availableRows);
  assert.strictEqual(directCmp.pSurviveA, calRes.shortlist[0].survivalProb, 'Direct comparePlayersGameTheory must use shortlist survivalProb for A');
  assert.strictEqual(directCmp.pSurviveB, calRes.shortlist[1].survivalProb, 'Direct comparePlayersGameTheory must use shortlist survivalProb for B');

  console.log('✓ Room calibration & conditional survival (ported 0418fdf) passes');
}

// Conditional survival continuity for very overdue players (#301)
{
  let prev = GT.pSurvive(108, 100, 8, 0, 100);
  for (let adp = 99; adp >= 1; adp--) {
    const cur = GT.pSurvive(108, adp, 8, 0, 100);
    assert(cur <= prev + 1e-12, `pSurvive(108, ${adp}, 8, 0, 100) = ${cur} must not rise above ${prev}`);
    assert(Math.abs(cur - prev) <= 0.05, `pSurvive(108, ${adp}, 8, 0, 100) step ${Math.abs(cur - prev)} must be <= 0.05`);
    prev = cur;
  }
  const at90 = GT.pSurvive(108, 90, 8, 0, 100);
  assert(Math.abs(at90 - 0.218) < 0.002, `pSurvive(108, 90, 8, 0, 100) should be ~0.218 (got ${at90})`);
  // Unconditioned calls remain unchanged
  assert.strictEqual(GT.pSurvive(108, 62, 8, 0), 1 - GT.normalCDF(108, 62, 8));
  console.log('✓ Conditional survival is continuous and monotonic for overdue players (#301)');
}

// Default slot is 8 when omitted
{
  const defaultPhase = GT.evaluateBoard(rawData.players.slice(0, 30), { currentPick: 8, teams: 8, drafted: {}, mine: {}, rosterCounts: { C: 0, F: 0, D: 0, G: 0, total: 0 }, rosterLimits: { C: 2, F: 6, D: 6, G: 2, FLEX: 6 } });
  assert.strictEqual(defaultPhase.onTheClock, true, 'Default slot 8 is on the clock at pick 8');
  assert.strictEqual(defaultPhase.targetTurn, 9, 'Default slot 8 next pick after pick 8 is pick 9');
  console.log('✓ Default slot is 8 when omitted');
}

// topPlayerBadge reflects survivalProb across all three bands (< 0.35, 0.35..0.75, > 0.75) (#302)
{
  const makeTop = (survivalProb) => ({
    name: 'TopStar',
    adjVorp: 120.0,
    survivalProb,
    dropoff: 15.0,
    posLabel: 'C',
    pos: ['C'],
    action: 'NOW OR NEVER'
  });

  const low = GT.computeTargetTradeoffs([makeTop(0.18)], 24, 7);
  assert.strictEqual(
    low.tradeoffs.TopStar.advice,
    'TopStar (C): Locks in dominant overall board value (120.0 VORP). Unlikely to be there by Turn #24 (18% survival).'
  );

  const midLowBound = GT.computeTargetTradeoffs([makeTop(0.35)], 24, 7);
  assert.strictEqual(
    midLowBound.tradeoffs.TopStar.advice,
    'TopStar (C): Locks in dominant overall board value (120.0 VORP). Toss-up to survive to Turn #24 (35% survival).'
  );

  const midHighBound = GT.computeTargetTradeoffs([makeTop(0.75)], 24, 7);
  assert.strictEqual(
    midHighBound.tradeoffs.TopStar.advice,
    'TopStar (C): Locks in dominant overall board value (120.0 VORP). Toss-up to survive to Turn #24 (75% survival).'
  );

  const high = GT.computeTargetTradeoffs([makeTop(0.99)], 49, 7);
  assert.strictEqual(
    high.tradeoffs.TopStar.advice,
    'TopStar (C): Locks in dominant overall board value (120.0 VORP). Likely still there at Turn #49 (99% survival).'
  );
  console.log('✓ topPlayerBadge reflects survivalProb across all three bands');
}

// Engine clean-ups from audit #262 (#305)
{
  const stdLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };

  // 1. Final pick (no next turn): rank by adjVorp descending (including ADP-safe),
  //    and back-to-back final pair drops the third expectedNext term.
  const finalMine = {};
  for (let i = 0; i < 21; i++) finalMine[`Picked_${i}`] = true;
  const finalRows = [
    { n: 'Safe High VORP', p: ['F'], posLabel: 'F', vorp: 30, fp: 267, adp: 200, dropoff: 0 },
    { n: 'Urgent Low VORP', p: ['F'], posLabel: 'F', vorp: 10, fp: 247, adp: 1, dropoff: 25 },
    { n: 'F Repl', p: ['F'], posLabel: 'F', vorp: 0, fp: 237, adp: 250, dropoff: 0 }
  ];
  const finalRes = GT.evaluateBoard(finalRows, {
    currentPick: 176,
    slot: 1,
    teams: 8,
    drafted: {},
    mine: finalMine,
    rosterCounts: { C: 2, F: 5, D: 6, G: 2, total: 21 },
    rosterLimits: stdLimits
  });
  assert.strictEqual(finalRes.shortlist[0].name, 'Safe High VORP', 'Final pick ranks by adjVorp without excluding WAIT (ADP Safe)');
  assert.strictEqual(finalRes.topMatchup, null, 'Final pick must not generate a 2-round topMatchup');
  assert.strictEqual(finalRes.liveProtocol.headline, '🎯 ON THE CLOCK: TAKE BEST VALUE', 'Final pick protocol uses TAKE BEST VALUE');
  assert(!finalRes.liveProtocol.subtext.includes('Turn #177'), 'Final pick protocol subtext must not cite nonexistent Turn #177');
  assert(!finalRes.liveProtocol.subtext.includes('Urgent Low VORP'), 'Final pick protocol subtext must not recommend Urgent Low VORP');
  assert(!finalRes.shortlist[0].gtTradeoff.advice.includes('Turn #177'), 'Final pick gtTradeoff.advice must not cite nonexistent Turn #177');
  assert(!finalRes.shortlist[0].gtTradeoff.advice.includes('Urgent Low VORP'), 'Final pick gtTradeoff.advice must not recommend Urgent Low VORP');
  assert.strictEqual(finalRes.shortlist[0].gtTradeoff.netGain, 0, 'Final pick gtTradeoff.netGain is 0');
  assert.strictEqual(finalRes.shortlist[0].gtTradeoff.cmp, null, 'Final pick gtTradeoff.cmp is null');

  // Final pick where highest-adjVorp player has no ADP (adp: null) alongside a lower-VORP cliff player
  const finalNoAdpRows = [
    { n: 'No-ADP High VORP', p: ['F'], posLabel: 'F', vorp: 30, fp: 267, adp: null, dropoff: 0 },
    { n: 'Urgent Low VORP', p: ['F'], posLabel: 'F', vorp: 10, fp: 247, adp: 1, dropoff: 25 },
    { n: 'F Repl', p: ['F'], posLabel: 'F', vorp: 0, fp: 237, adp: 250, dropoff: 0 }
  ];
  const finalNoAdpRes = GT.evaluateBoard(finalNoAdpRows, {
    currentPick: 176,
    slot: 1,
    teams: 8,
    drafted: {},
    mine: finalMine,
    rosterCounts: { C: 2, F: 5, D: 6, G: 2, total: 21 },
    rosterLimits: stdLimits
  });
  assert.strictEqual(finalNoAdpRes.shortlist[0].name, 'No-ADP High VORP', 'Final pick ranks no-ADP high-VORP player first');
  assert.strictEqual(finalNoAdpRes.topMatchup, null, 'Final pick with no-ADP top player has null topMatchup');
  assert.strictEqual(finalNoAdpRes.liveProtocol.headline, '🎯 ON THE CLOCK: TAKE BEST VALUE', 'Final pick with no-ADP top player uses TAKE BEST VALUE');
  assert(!finalNoAdpRes.liveProtocol.subtext.includes('Turn #177'), 'Final pick with no-ADP top player must not cite Turn #177');
  assert(!finalNoAdpRes.liveProtocol.subtext.includes('Urgent Low VORP'), 'Final pick with no-ADP top player must not recommend Urgent Low VORP');
  assert(!finalNoAdpRes.shortlist[0].gtTradeoff.advice.includes('Turn #177'), 'Final pick no-ADP advice must not cite Turn #177');
  assert(!finalNoAdpRes.shortlist[0].gtTradeoff.advice.includes('Urgent Low VORP'), 'Final pick no-ADP advice must not recommend Urgent Low VORP');

  // Direct computeTargetTradeoffs and getTopMatchup with noNextTurn = true
  const directNoNextRows = [
    { name: 'Safe High VORP', pos: ['F'], posLabel: 'F', adjVorp: 30, dropoff: 0, survivalProb: 1.0, adp: 200, action: 'WAIT (ADP Safe)' },
    { name: 'Urgent Low VORP', pos: ['F'], posLabel: 'F', adjVorp: 10, dropoff: 25, survivalProb: 0.01, adp: 1, action: 'MUST REACH (Cliff)' }
  ];
  const directNoNext = GT.computeTargetTradeoffs(directNoNextRows, 177, 7.0, true);
  assert.strictEqual(directNoNext.bestGTCandidate, null, 'computeTargetTradeoffs with noNextTurn=true sets bestGTCandidate to null');
  assert.strictEqual(directNoNext.topNetGain, -999, 'computeTargetTradeoffs with noNextTurn=true sets topNetGain to -999');
  assert.strictEqual(directNoNext.tradeoffs['Safe High VORP'].ev2, 30, 'noNextTurn=true uses cand.adjVorp for ev2');
  assert.strictEqual(directNoNext.tradeoffs['Safe High VORP'].netGain, 0, 'noNextTurn=true sets netGain to 0');
  assert.strictEqual(directNoNext.tradeoffs['Safe High VORP'].cmp, null, 'noNextTurn=true sets cmp to null');
  assert(!directNoNext.tradeoffs['Safe High VORP'].badgeText.includes('SAFE TO WAIT'), 'noNextTurn=true badgeText must not say SAFE TO WAIT');
  assert(!directNoNext.tradeoffs['Safe High VORP'].advice.includes('Turn #177'), 'noNextTurn=true advice must not cite Turn #177');
  assert(!directNoNext.tradeoffs['Urgent Low VORP'].advice.includes('Turn #177'), 'noNextTurn=true challenger advice must not cite Turn #177');
  assert(!directNoNext.tradeoffs['Urgent Low VORP'].advice.includes('let fall'), 'noNextTurn=true challenger advice must not say let fall');
  assert.strictEqual(GT.getTopMatchup(directNoNextRows, 177, 7.0, true), null, 'getTopMatchup with noNextTurn=true returns null');

  // Off the clock with 21 of 22 players and only the final pick left (#333)
  const offClockFinalRes = GT.evaluateBoard(finalRows, {
    currentPick: 170,
    slot: 1,
    teams: 8,
    drafted: {},
    mine: finalMine,
    rosterCounts: { C: 2, F: 5, D: 6, G: 2, total: 21 },
    rosterLimits: stdLimits
  });
  assert.strictEqual(offClockFinalRes.onTheClock, false, 'Off the clock at pick 170 for slot 1');
  assert.strictEqual(offClockFinalRes.targetTurn, 176, 'Target turn is final pick 176');
  assert.strictEqual(offClockFinalRes.shortlist[0].name, 'Safe High VORP', 'Off-clock final pick ranks by adjVorp without excluding WAIT (ADP Safe)');

  // Off the clock before the last scheduled turn with missed picks (< 21 recorded)
  const missedPicksMine = {};
  for (let i = 0; i < 19; i++) missedPicksMine[`Picked_${i}`] = true;
  const offClockMissedRes = GT.evaluateBoard(finalRows, {
    currentPick: 170,
    slot: 1,
    teams: 8,
    drafted: {},
    mine: missedPicksMine,
    rosterCounts: { C: 2, F: 3, D: 6, G: 2, total: 19 },
    rosterLimits: stdLimits
  });
  assert.strictEqual(offClockMissedRes.shortlist[0].name, 'Safe High VORP', 'Off-clock before last scheduled turn with missed picks ranks by adjVorp');

  // Off the clock with two picks left: WAIT (ADP Safe) filtering still applies
  const twoLeftMine = {};
  for (let i = 0; i < 20; i++) twoLeftMine[`Picked_${i}`] = true;
  const offClockTwoLeftRes = GT.evaluateBoard(finalRows, {
    currentPick: 158,
    slot: 1,
    teams: 8,
    drafted: {},
    mine: twoLeftMine,
    rosterCounts: { C: 2, F: 4, D: 6, G: 2, total: 20 },
    rosterLimits: stdLimits
  });
  assert.strictEqual(offClockTwoLeftRes.onTheClock, false, 'Off the clock at pick 158 for slot 1');
  assert.strictEqual(offClockTwoLeftRes.targetTurn, 160, 'Target turn is 160 (two picks left: 160 and 161)');
  assert.strictEqual(offClockTwoLeftRes.shortlist[0].name, 'Urgent Low VORP', 'Off-clock with two picks left still excludes WAIT (ADP Safe) below best urgent');

  const b2bFinalMine = {};
  for (let i = 0; i < 20; i++) b2bFinalMine[`Picked_${i}`] = true;
  const b2bFinalRows = [
    { n: 'Pair A', p: ['F'], posLabel: 'F', vorp: 25, fp: 262, adp: 170 },
    { n: 'Pair B', p: ['F'], posLabel: 'F', vorp: 20, fp: 257, adp: 172 },
    { n: 'Leftover Star', p: ['F'], posLabel: 'F', vorp: 15, fp: 252, adp: 200 },
    { n: 'F Repl', p: ['F'], posLabel: 'F', vorp: 0, fp: 237, adp: 250 }
  ];
  const b2bFinalRes = GT.evaluateBoard(b2bFinalRows, {
    currentPick: 168,
    slot: 8,
    teams: 8,
    drafted: {},
    mine: b2bFinalMine,
    rosterCounts: { C: 2, F: 4, D: 6, G: 2, total: 20 },
    rosterLimits: stdLimits
  });
  assert(b2bFinalRes.pair, 'Back-to-back final pair still plans the pair');
  assert.strictEqual(b2bFinalRes.pair.nextTurn, null, 'Final pair has nextTurn === null');
  assert.strictEqual(b2bFinalRes.pair.ev, 45, 'Final pair EV omits expectedNext third term (25 + 20 = 45)');
  assert(!b2bFinalRes.liveProtocol.subtext.includes('(#null)'), 'Protocol subtext must not print (#null)');

  // 2. Monte Carlo: undrafted targets without ADP are reported as drafted: false with survival 1
  const mcNoAdpPlayers = [
    { id: 1, name: 'Ranked Player', pos: ['C'], vorp: 50, adp: { espn: 5 } },
    { id: 2, name: 'Unranked Available', pos: ['F'], vorp: 10 },
    { id: 3, name: 'Unranked Drafted', pos: ['D'], vorp: 5 }
  ];
  const mcNoAdp = GT.runMonteCarlo(
    mcNoAdpPlayers,
    {
      teams: 8,
      slot: 1,
      currentPick: 10,
      drafted: { 'Unranked Drafted': true },
      seed: 123,
      targets: ['Ranked Player', 'Unranked Available', 'Unranked Drafted']
    },
    3,
    20
  );
  const availTarget = mcNoAdp.targets.find((t) => t.name === 'Unranked Available');
  const draftedTarget = mcNoAdp.targets.find((t) => t.name === 'Unranked Drafted');
  assert.strictEqual(availTarget.drafted, false, 'Unranked available target is not marked drafted');
  assert.strictEqual(availTarget.adp, null);
  assert.strictEqual(availTarget.roundSurvival[1], null, 'Passed round remains null for unranked target');
  assert.strictEqual(availTarget.roundSurvival[2], 1, 'Remaining round survival is 1 for unranked target');
  assert.strictEqual(availTarget.roundSurvival[3], 1, 'Remaining round survival is 1 for unranked target');
  assert.strictEqual(draftedTarget.drafted, true, 'Drafted unranked target is still marked drafted');
  assert.strictEqual(draftedTarget.roundSurvival[2], 0);

  // 3. computeDynamicCliffs preserves a live cliff of 0 instead of falling back to static dropoff
  const tiedCliffs = GT.computeDynamicCliffs([
    { name: 'Tied A', pos: ['C'], rawVorp: 50, dropoff: 64 },
    { name: 'Tied B', pos: ['C'], rawVorp: 50, dropoff: 64 }
  ]);
  assert.strictEqual(tiedCliffs['Tied A'], 0, 'Tied VORP yields live cliff of 0, not static dropoff');

  // 4. computeGradeSummary / gradeDraft distinguishes ungradable drafts from empty drafts
  const ungradablePlayers = [
    { name: 'NegPick', pos: ['F'], vorp: -10, adp: { espn: 1 } }
  ];
  const ungradableGrade = GT.gradeDraft(
    [{ pickNumber: 1, name: 'NegPick', pos: ['F'], isMine: true }],
    ungradablePlayers,
    { teams: 8, slot: 1, rosterLimits: { C: 2, F: 6, D: 6, G: 2 } }
  );
  assert.strictEqual(ungradableGrade.summary.picksCount, 1);
  assert.strictEqual(ungradableGrade.summary.captureRatio, null);
  assert.strictEqual(ungradableGrade.summary.grade, null);
  assert.notStrictEqual(ungradableGrade.summary.gradeLabel, 'No picks recorded');
  assert(/cannot be graded/i.test(ungradableGrade.summary.gradeLabel), 'Ungradable draft label explains it cannot be graded');

  console.log('✓ Engine clean-ups from audit #262 (#305) pass');
}

// buildRosterLimits & C0/LW/RW/W zero-slot handling (#290)
{
  assert.strictEqual(typeof GT.buildRosterLimits, 'function', 'GT.buildRosterLimits is exported');

  const c0Limits = GT.buildRosterLimits({ C: 0, F: 8, D: 6, G: 2, UTIL: 1, BN: 5 });
  assert.deepStrictEqual(c0Limits, { C: 0, F: 8, D: 6, G: 2, UTIL: 1, FLEX: 6 }, 'C0 board keeps C: 0');
  assert.strictEqual(c0Limits.C + c0Limits.F + c0Limits.D + c0Limits.G + c0Limits.FLEX, 22, 'C0 board sums to 22');

  const wingLimits = GT.buildRosterLimits({ C: 2, LW: 2, RW: 2, F: 0, D: 4, G: 2, BN: 4 });
  assert.deepStrictEqual(wingLimits, { C: 2, F: 4, D: 4, G: 2, UTIL: 0, FLEX: 4 }, 'LW/RW/W fold into F when F is 0');
  assert.strictEqual(wingLimits.C + wingLimits.F + wingLimits.D + wingLimits.G + wingLimits.FLEX, 16, 'LW/RW/F0 board sums to 16');

  const sampleLimits = GT.buildRosterLimits(rawData.config.league.slots);
  assert.deepStrictEqual(sampleLimits, { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 }, 'Sample board limits unchanged');

  assert.deepStrictEqual(GT.buildRosterLimits({}), { C: 3, F: 5, D: 4, G: 2, UTIL: 0, FLEX: 0 }, 'Empty slots use defaults');

  // C0 league: must-fill never includes C, pure C spills to F, diminishing multiplier respects 0 limit
  const mustFill = GT.getMustFillGroups({ C: 0, F: 7, D: 6, G: 2, total: 21 }, c0Limits);
  assert.deepStrictEqual(mustFill, ['F'], 'C0 league must-fill only includes F, never C');

  const c0Counts = GT.getRosterCounts([
    { isMine: true, pos: ['C'] },
    { isMine: true, pos: ['C', 'F'] }
  ], c0Limits);
  assert.deepStrictEqual(c0Counts, { C: 0, F: 2, D: 0, G: 0, total: 2 }, 'C0 league spills pure C and C/F picks to F');

  const c0DimBench = GT.getDiminishingMultiplier(['C'], { C: 0, F: 9, D: 6, G: 2, total: 17 }, c0Limits);
  assert.strictEqual(c0DimBench, 0.3, 'C0 league treats C as capped (BENCH_VALUE) once F and UTIL are full');

  const c0Grade = GT.gradeDraft(
    [
      { pickNumber: 1, name: 'Wing1', pos: ['F'], isMine: true },
      { pickNumber: 2, name: 'Def1', pos: ['D'], isMine: true },
      { pickNumber: 3, name: 'Goal1', pos: ['G'], isMine: true }
    ],
    [
      { name: 'Wing1', pos: ['F'], vorp: 100, adp: { espn: 1 } },
      { name: 'Def1', pos: ['D'], vorp: 80, adp: { espn: 2 } },
      { name: 'Goal1', pos: ['G'], vorp: 70, adp: { espn: 3 } }
    ],
    { teams: 8, slot: 1, rosterLimits: { C: 0, F: 1, D: 1, G: 1, UTIL: 0, FLEX: 0 } }
  );
  const cSlotBalance = c0Grade.positionalBalance.slots.find((s) => s.pos === 'C');
  assert.strictEqual(cSlotBalance.status, 'FILLED', 'C0 position with 0 drafted is FILLED, not EMPTY (critical)');

  console.log('✓ buildRosterLimits and zero-slot handling (#290) pass');
}

// Must-fill with all positive-VORP players at the open slot drafted (#299)
{
  const limits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };

  // 1. Only G open ({ C: 2, F: 8, D: 10, G: 1, total: 21 }), all positive-VORP goalies drafted
  const noPosGDrafted = {};
  rawData.players.forEach((p) => {
    const pos = p.p || p.pos || [];
    const name = p.n || p.name;
    if (pos.includes('G') && p.vorp > 0) noPosGDrafted[name] = true;
  });
  const gMustRes = GT.evaluateBoard(rawData.players, {
    currentPick: 169, slot: 1, teams: 8, drafted: noPosGDrafted, mine: {},
    rosterCounts: { C: 2, F: 8, D: 10, G: 1, total: 21 }, rosterLimits: limits
  });
  assert(gMustRes.shortlist.length > 0, 'G must-fill shortlist is non-empty');
  assert(gMustRes.shortlist.every((p) => p.pos.includes('G')), 'Every shortlist entry fills G when only G is open');
  assert(gMustRes.availableRows.some((p) => !p.pos.includes('G')), 'availableRows stays unfiltered for UI display');
  for (let i = 1; i < gMustRes.shortlist.length; i++) {
    const prev = gMustRes.shortlist[i - 1], cur = gMustRes.shortlist[i];
    assert(prev.adjVorp > cur.adjVorp || (prev.adjVorp === cur.adjVorp && prev.name < cur.name),
      'G must-fill shortlist remains strictly ordered');
  }
  if (gMustRes.topMatchup) {
    assert(gMustRes.topMatchup.playerA.pos.includes('G') && gMustRes.topMatchup.playerB.pos.includes('G'),
      'G must-fill topMatchup only considers goalies');
  }

  // 2. Only D open ({ C: 2, F: 12, D: 5, G: 2, total: 21 }), all positive-VORP defensemen drafted
  const noPosDDrafted = {};
  rawData.players.forEach((p) => {
    const pos = p.p || p.pos || [];
    const name = p.n || p.name;
    if (pos.includes('D') && p.vorp > 0) noPosDDrafted[name] = true;
  });
  const dMustRes = GT.evaluateBoard(rawData.players, {
    currentPick: 169, slot: 1, teams: 8, drafted: noPosDDrafted, mine: {},
    rosterCounts: { C: 2, F: 12, D: 5, G: 2, total: 21 }, rosterLimits: limits
  });
  assert(dMustRes.shortlist.length > 0, 'D must-fill shortlist is non-empty');
  assert(dMustRes.shortlist.every((p) => p.pos.includes('D')), 'Every shortlist entry fills D when only D is open');
  assert(dMustRes.availableRows.some((p) => !p.pos.includes('D')), 'availableRows stays unfiltered for D must-fill');
  for (let i = 1; i < dMustRes.shortlist.length; i++) {
    const prev = dMustRes.shortlist[i - 1], cur = dMustRes.shortlist[i];
    assert(prev.adjVorp > cur.adjVorp || (prev.adjVorp === cur.adjVorp && prev.name < cur.name),
      'D must-fill shortlist remains strictly ordered');
  }

  // 3. planBackToBack with two slots left (D and G open, remaining G has negative VORP)
  const b2bMustRows = [
    { id: 1, name: 'Center Star', pos: ['C'], vorp: 80, fp: 300, dropoff: 0, rank: 1, adp: 10 },
    { id: 2, name: 'Wing Star', pos: ['F'], vorp: 75, fp: 290, dropoff: 0, rank: 2, adp: 11 },
    { id: 3, name: 'Def One', pos: ['D'], vorp: 20, fp: 210, dropoff: 5, rank: 3, adp: 150 },
    { id: 4, name: 'Def Two', pos: ['D'], vorp: 19, fp: 209, dropoff: 5, rank: 4, adp: 155 },
    { id: 5, name: 'Neg Goalie', pos: ['G'], vorp: -20, fp: 140, dropoff: 0, rank: 5, adp: 165 }
  ];
  const b2bMustRes = GT.evaluateBoard(b2bMustRows, {
    currentPick: 168, slot: 8, teams: 8, drafted: {}, mine: {},
    rosterCounts: { C: 2, F: 8, D: 5, G: 1, total: 20 }, rosterLimits: limits
  });
  assert(b2bMustRes.pair, 'Back-to-back with two slots left produces a pair');
  const pairPositions = [b2bMustRes.pair.first.pos[0], b2bMustRes.pair.second.pos[0]].sort();
  assert.deepStrictEqual(pairPositions, ['D', 'G'], 'planBackToBack with D and G open fills both starter slots even when G has negative VORP');

  console.log('✓ Must-fill shortlist and pair planner with negative-VORP open slots (#299) pass');
}

// C-eligible player spilling into open F slot is priced against forward replacement (#297)
{
  const limits = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
  const spillRows = [
    { n: 'Third C', p: ['C'], vorp: 144, fp: 315, adp: 50, rank: 1 },
    { n: 'Top F', p: ['F'], vorp: 149, fp: 404, adp: 50, rank: 2 },
    { n: 'Low C', p: ['C'], vorp: 49, fp: 220, adp: 200, rank: 3 },
    { n: 'Neg C', p: ['C'], vorp: -10, fp: 161, adp: 250, rank: 4 },
    { n: 'F Repl', p: ['F'], vorp: 0, fp: 255, adp: 300, rank: 5 }
  ];

  // 1. With C full (2/2) and F open (2/6), C-eligible players are priced vs F replacement (255 FP)
  const cFullRes = GT.evaluateBoard(spillRows, {
    currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {},
    rosterCounts: { C: 2, F: 2, D: 2, G: 0, total: 6 }, rosterLimits: limits
  });
  const thirdC = cFullRes.availableRows.find((r) => r.name === 'Third C');
  const topF = cFullRes.availableRows.find((r) => r.name === 'Top F');
  const lowC = cFullRes.availableRows.find((r) => r.name === 'Low C');
  const negC = cFullRes.availableRows.find((r) => r.name === 'Neg C');

  assert.strictEqual(thirdC.adjVorp, 60, `With C full and F open, Third C (315 FP) vs 255 F repl should be 60, got ${thirdC.adjVorp}`);
  assert.strictEqual(topF.adjVorp, 149, 'Top F keeps his forward VORP');
  assert.strictEqual(topF.adjVorp - thirdC.adjVorp, 404 - 315, 'Top F beats Third C by their FP gap (89)');
  assert.strictEqual(lowC.adjVorp, 0, 'Positive rawVorp below F replacement is floored at 0');
  assert.strictEqual(negC.adjVorp, -10, 'Negative rawVorp is left unchanged');

  // 2. With C open (1/2), C-eligible values are unchanged
  const cOpenRes = GT.evaluateBoard(spillRows, {
    currentPick: 30, slot: 8, teams: 8, drafted: {}, mine: {},
    rosterCounts: { C: 1, F: 2, D: 2, G: 0, total: 5 }, rosterLimits: limits
  });
  assert.strictEqual(cOpenRes.availableRows.find((r) => r.name === 'Third C').adjVorp, 144, 'With C open, Third C keeps his C VORP');
  assert.strictEqual(cOpenRes.availableRows.find((r) => r.name === 'Low C').adjVorp, 49, 'With C open, Low C keeps his C VORP');
  assert.strictEqual(cOpenRes.availableRows.find((r) => r.name === 'Neg C').adjVorp, -10, 'With C open, Neg C keeps -10');

  console.log('✓ C-eligible spill into open F slot priced against forward replacement (#297) passes');
}

// No-flex (FLEX: 0) leagues & shared fallback defaults (#304)
{
  const noFlexLimits = { C: 2, F: 6, D: 6, G: 2, UTIL: 0, FLEX: 0 };

  // 1. getMustFillGroups activates when FLEX === 0, stays null when FLEX is missing
  assert.deepStrictEqual(
    GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 1, total: 15 }, noFlexLimits),
    ['G'],
    'FLEX: 0 league must-fill activates when remaining picks equal open starter slots'
  );
  assert.strictEqual(
    GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 2, total: 16 }, noFlexLimits),
    null,
    'FLEX: 0 league must-fill is null when all starters are filled'
  );
  assert.strictEqual(
    GT.getMustFillGroups({ C: 2, F: 6, D: 6, G: 1, total: 15 }, { C: 2, F: 6, D: 6, G: 2 }),
    null,
    'Missing FLEX still leaves must-fill off (roster size unknown)'
  );

  // 2. evaluateBoard/computeDraftPhase completes after 128 picks for C2 F6 D6 G2 with FLEX: 0
  const phase128 = GT.evaluateBoard(rawData.players.slice(0, 20), {
    currentPick: 128,
    slot: 8,
    teams: 8,
    rosterLimits: noFlexLimits
  });
  assert.strictEqual(phase128.draftComplete, false, 'Pick 128 of 128 is not draftComplete');

  const phase129 = GT.evaluateBoard(rawData.players.slice(0, 20), {
    currentPick: 129,
    slot: 8,
    teams: 8,
    rosterLimits: noFlexLimits
  });
  assert.strictEqual(phase129.draftComplete, true, 'Pick 129 of 128 is draftComplete');

  // 3. getDiminishingMultiplier returns 0.35 (past whole roster) when FLEX === 0 and count >= limit,
  //    while missing FLEX still uses the legacy 0.85 / 0.65 / 0.35 curve
  assert.strictEqual(
    GT.getDiminishingMultiplier(['G'], { C: 0, F: 0, D: 0, G: 2 }, noFlexLimits),
    0.35,
    'FLEX: 0 gives overflow player 0.35 (past the whole roster)'
  );
  assert.strictEqual(
    GT.getDiminishingMultiplier(['C'], { C: 2, F: 0, D: 0, G: 0 }, noFlexLimits),
    1.0,
    'FLEX: 0 gives C->F spill 1.0 when F has open slots'
  );
  assert.strictEqual(
    GT.getDiminishingMultiplier(['G'], { C: 0, F: 0, D: 0, G: 2 }, { C: 2, F: 6, D: 6, G: 2 }),
    0.85,
    'Missing FLEX retains legacy 0.85 curve for first overflow'
  );

  // 4. evaluateBoard without rosterLimits completes after 176 picks (22 * 8)
  const default176 = GT.evaluateBoard(rawData.players.slice(0, 20), { currentPick: 176 });
  assert.strictEqual(default176.draftComplete, false, 'evaluateBoard without limits is not complete at pick 176');

  const default177 = GT.evaluateBoard(rawData.players.slice(0, 20), { currentPick: 177 });
  assert.strictEqual(default177.draftComplete, true, 'evaluateBoard without limits completes after 176 picks');

  // 5. Default slot (8) and teams (8) agree across getNextSnakePick, evaluateBoard, and runMonteCarlo
  assert.strictEqual(GT.getNextSnakePick(1), 8, 'getNextSnakePick defaults slot=8, teams=8');
  assert.strictEqual(GT.getNextSnakePick(8), 9, 'getNextSnakePick pick 8 defaults slot=8, teams=8');
  const evalDefaultSlot = GT.evaluateBoard(rawData.players.slice(0, 20), { currentPick: 1 });
  assert.strictEqual(evalDefaultSlot.targetTurn, 8, 'evaluateBoard defaults slot=8, teams=8');
  const mcDefaultSlot = GT.runMonteCarlo(
    rawData.players.slice(0, 30),
    { currentPick: 1, seed: 42, targets: [rawData.players[0].name] },
    2,
    10
  );
  assert.strictEqual(mcDefaultSlot.slot, 8, 'runMonteCarlo defaults slot=8');
  assert.strictEqual(mcDefaultSlot.teams, 8, 'runMonteCarlo defaults teams=8');
  assert.deepStrictEqual(mcDefaultSlot.myPicks, { '1': 8, '2': 9 }, 'runMonteCarlo myPicks uses slot=8, teams=8');

  console.log('✓ No-flex (FLEX: 0) leagues & shared fallback defaults (#304) pass');
}

console.log('ALL GAMETHEORY TESTS PASSED!');
