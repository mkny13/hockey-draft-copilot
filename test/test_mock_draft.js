// Strategy regression: the engine must keep beating a pure-ADP drafter and end with a full lineup.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const GT = require('../public/js/gametheory.js');
const { runDraft } = require('../scripts/mock_draft.js');

// The strategy check must drive the engine the way the live server does (#293):
// same option keys as buildEvaluation, so room calibration is actually exercised.
{
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const literal = server.match(/function buildEvaluation\(\)[\s\S]*?GameTheory\.evaluateBoard\(loadPlayers\(\), \{([\s\S]*?)\n  \}\);/);
  assert(literal, 'could not find the evaluateBoard call in buildEvaluation');
  const serverKeys = [...literal[1].matchAll(/^    (\w+)\b/gm)].map((m) => m[1]);
  assert(serverKeys.includes('currentPick') && serverKeys.includes('pickHistory'), `unexpected buildEvaluation keys: ${serverKeys}`);

  const evaluateBoard = GT.evaluateBoard;
  const calls = [];
  GT.evaluateBoard = (players, opts) => {
    const res = evaluateBoard(players, opts);
    calls.push({ keys: Object.keys(opts), calibration: res.calibration });
    return res;
  };
  try {
    runDraft(5, 1, true, false);
  } finally {
    GT.evaluateBoard = evaluateBoard;
  }
  assert.strictEqual(calls.length, 22, 'the engine is consulted for each of its picks');
  for (const call of calls) {
    assert.deepStrictEqual(call.keys.slice().sort(), serverKeys.slice().sort(), 'runDraft must pass the same option keys as buildEvaluation');
  }
  assert(calls[calls.length - 1].calibration, 'room calibration must be active late in a mock draft');
  console.log('✓ Mock draft passes the server evaluation options and calibrates the room');
}

for (const [slot, seed] of [[5, 1], [2, 7]]) {
  const eng = runDraft(slot, seed, true, false);
  const adp = runDraft(slot, seed, false, false);
  const val = runDraft(slot, seed, 'value', false);

  assert.strictEqual(eng.roster.length, 22, 'a full 22-man roster');
  assert.strictEqual(val.roster.length, 22, 'value baseline drafts a full 22-man roster');
  assert(eng.mix.G >= 2, `slot ${slot}: engine must draft its 2 starting goalies, got ${eng.mix.G}`);
  assert(eng.mix.C + eng.mix.F >= 9, `slot ${slot}: engine must fill 2C + 6F + UTIL`);
  assert(eng.mineScore > adp.mineScore + 100, `slot ${slot}: engine (${eng.mineScore.toFixed(0)}) should beat pure ADP (${adp.mineScore.toFixed(0)}) by a clear margin`);
  assert(eng.rank <= 2, `slot ${slot}: engine should finish top 2, got ${eng.rank}`);

  const again = runDraft(slot, seed, true, false);
  assert.strictEqual(again.mineScore, eng.mineScore, 'seeded drafts are deterministic');
  const valAgain = runDraft(slot, seed, 'value', false);
  assert.strictEqual(valAgain.mineScore, val.mineScore, 'seeded value-baseline drafts are deterministic');
  assert.notDeepStrictEqual(val.roster.map((p) => p.n), eng.roster.map((p) => p.n), 'value baseline must not silently run engine mode');
  console.log(`✓ Mock draft slot ${slot}: engine ${eng.mineScore.toFixed(0)} pts (rank ${eng.rank}) vs ADP ${adp.mineScore.toFixed(0)} vs value ${val.mineScore.toFixed(0)}, ${eng.mix.G} G`);
}
console.log('ALL MOCK DRAFT TESTS PASSED!');
