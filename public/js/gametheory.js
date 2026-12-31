/**
 * Game Theory Decision Engine for Fantasy Hockey Drafts (Enhanced VONA/EVONA)
 * 
 * Key mathematical enhancements:
 * 1. High-precision normal CDF (Abramowitz & Stegun 7.1.26) for survival odds P(Survives).
 * 2. Dynamic Positional Cliffs: computes live drop-off to the next available undrafted player.
 * 3. Multi-position eligibility optionality: avoids penalizing dual-eligible players if one position is open.
 * 4. Graded diminishing returns curve (Starters 100%, Primary Bench 85%, Deep Bench 65%).
 * 5. Generalized EVONA Trade-off Comparator: fully accounts for mutual survival odds and intra-position matchups without divide-by-zero errors.
 * 6. Continuous Urgency Scoring to break ties cleanly.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.GameTheory = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DEFAULT_ROSTER_LIMITS = { C: 2, F: 6, D: 6, G: 2, UTIL: 1, FLEX: 6 };
  var DEFAULT_SLOT = 8;
  var DEFAULT_TEAMS = 8;

  /**
   * Standard normal cumulative distribution function (CDF)
   * Abramowitz & Stegun formula 7.1.26 (error < 1.5e-7)
   */
  function normalCDF(x, mean, std) {
    if (!std || std <= 0) std = 7.0;
    if (x === null || x === undefined || isNaN(x) || mean === null || mean === undefined || isNaN(mean)) return 0.5;
    var z = (x - mean) / std;
    var absZ = Math.abs(z);
    var t = 1.0 / (1.0 + 0.2316419 * absZ);
    var zPdf = (1.0 / Math.sqrt(2.0 * Math.PI)) * Math.exp(-0.5 * absZ * absZ);
    var tail = zPdf * (t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))));
    var cdf = z >= 0 ? (1.0 - tail) : tail;
    return Math.max(0, Math.min(1, cdf));
  }

  /**
   * Survival Probability to target turn:
   * P(Survive) = 1 - NORM.DIST(targetTurn, ADP + offset, std, TRUE)
   * When availableAt is provided, conditions on the player still being on the board.
   */
  function pSurvive(targetPick, adp, std, offset, availableAt) {
    if (!adp || isNaN(adp)) return 0.5;
    std = std || 7.0;
    var mu = adp + (offset || 0);
    var gone = Math.max(0, Math.min(1, 1.0 - normalCDF(targetPick, mu, std)));
    if (availableAt === undefined) return gone;
    // Already on the board at availableAt: condition on that using a single
    // continuous log-survival curve (normal up to z = 1, linear hazard slope
    // -1.525/std beyond z = 1) so overdue fallers never jump discontinuously.
    if (targetPick <= availableAt) return 1;
    var logSAt1 = Math.log(Math.max(1e-15, 1.0 - normalCDF(mu + std, mu, std)));
    function logS(x) {
      var z = (x - mu) / std;
      if (z <= 1) return Math.log(Math.max(1e-15, 1.0 - normalCDF(x, mu, std)));
      return logSAt1 - 1.525 * (z - 1);
    }
    return Math.max(0, Math.min(1, Math.exp(logS(targetPick) - logS(availableAt))));
  }

  /** ADP number for a player row (live board order: espn, average, yahoo, fantrax), or null. */
  function resolveAdp(row) {
    var adpVal = (row.adp && typeof row.adp === "object")
      ? (row.adp.espn || row.adp.average || row.adp.yahoo || row.adp.fantrax)
      : row.adp;
    var adpNum = parseFloat(adpVal);
    return isNaN(adpNum) ? null : adpNum;
  }

  /**
   * How this room actually drafts versus ADP, learned from the picks so far
   * (other teams only; my own picks are my choices). Per position group:
   * mean and spread of (pick - ADP), shrunk toward the room-wide figures so a
   * few picks at a position do not swing it. Negative mean = taken before ADP.
   * Returns null until enough picks are in to say anything.
   */
  function calibrateRoom(pickHistory, rows) {
    var byName = {};
    (rows || []).forEach(function (r) { byName[r.name || r.n] = r; });
    var all = [];
    var groups = {};
    (pickHistory || []).forEach(function (h) {
      if (h.isMine) return;
      if (typeof h.pickNumber !== "number" || isNaN(h.pickNumber)) return;
      var r = byName[h.name];
      if (!r) return;
      var adp = resolveAdp(r);
      if (!adp || adp >= 900) return;
      var d = h.pickNumber - adp;
      var g = (r.pos || r.p || [])[0];
      all.push(d);
      if (g) (groups[g] = groups[g] || []).push(d);
    });
    if (all.length < 20) return null;
    function stats(x) {
      var m = x.reduce(function (a, b) { return a + b; }, 0) / x.length;
      var v = x.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / x.length;
      return { mean: m, variance: v, n: x.length };
    }
    var roomStats = stats(all);
    var K = 8;
    var calibration = {
      all: { mean: roomStats.mean, sd: Math.max(8, Math.sqrt(roomStats.variance)), n: roomStats.n },
      byPos: {}
    };
    Object.keys(groups).forEach(function (g) {
      var st = stats(groups[g]);
      var w = st.n / (st.n + K);
      calibration.byPos[g] = {
        mean: w * st.mean + (1 - w) * roomStats.mean,
        sd: Math.max(8, Math.sqrt(w * st.variance + (1 - w) * roomStats.variance)),
        n: st.n
      };
    });
    return calibration;
  }

  /**
   * Snake Draft Turn Schedule Calculator
   */
  function getNextSnakePick(currentPick, slot, teams) {
    slot = parseInt(slot, 10) || DEFAULT_SLOT;
    teams = parseInt(teams, 10) || DEFAULT_TEAMS;
    currentPick = parseInt(currentPick, 10) || 1;

    var rnd = Math.floor((currentPick - 1) / teams) + 1;
    var isOddRnd = (rnd % 2) === 1;
    var pickInCurRnd = (rnd - 1) * teams + (isOddRnd ? slot : teams - slot + 1);

    if (currentPick < pickInCurRnd) {
      return pickInCurRnd;
    }
    var nextRnd = rnd + 1;
    var isOddNext = (nextRnd % 2) === 1;
    return rnd * teams + (isOddNext ? slot : teams - slot + 1);
  }

  function getPickDetails(overallPick, teams) {
    teams = parseInt(teams, 10) || DEFAULT_TEAMS;
    var round = Math.floor((overallPick - 1) / teams) + 1;
    var pickInRound = ((overallPick - 1) % teams) + 1;
    var isOdd = (round % 2) === 1;
    var ownerSlot = isOdd ? pickInRound : (teams - pickInRound + 1);
    return {
      round: round,
      pickInRound: pickInRound,
      ownerSlot: ownerSlot
    };
  }

  function isMyTurn(currentPick, slot, teams) {
    var details = getPickDetails(currentPick, teams);
    return details.ownerSlot === parseInt(slot, 10);
  }

  function getCliffAlert(dropoff) {
    if (dropoff === null || dropoff === undefined || isNaN(dropoff)) return "Flat";
    if (dropoff >= 20) return "CRITICAL CLIFF";
    if (dropoff >= 10) return "Tier Drop";
    return "Flat";
  }

  function isNumericLimit(v) {
    return typeof v === 'number' && !isNaN(v);
  }

  function getSlotLimit(limits, key, def) {
    return (limits && isNumericLimit(limits[key])) ? limits[key] : def;
  }

  /**
   * Derives normalized roster limits from league slot config, preserving
   * explicit 0s and folding LW/RW/W slots into F.
   */
  function buildRosterLimits(slots) {
    slots = slots || {};
    var c = getSlotLimit(slots, 'C', 3);
    var hasForward = isNumericLimit(slots.F) || isNumericLimit(slots.LW) ||
      isNumericLimit(slots.RW) || isNumericLimit(slots.W);
    var f = hasForward
      ? (getSlotLimit(slots, 'F', 0) + getSlotLimit(slots, 'LW', 0) +
         getSlotLimit(slots, 'RW', 0) + getSlotLimit(slots, 'W', 0))
      : 5;
    var d = getSlotLimit(slots, 'D', 4);
    var g = getSlotLimit(slots, 'G', 2);
    var util = getSlotLimit(slots, 'UTIL', 0);
    var bn = getSlotLimit(slots, 'BN', 0);
    return {
      C: c,
      F: f,
      D: d,
      G: g,
      UTIL: util,
      FLEX: util + bn
    };
  }

  // Value of a player who only makes the bench, relative to a starter
  var BENCH_VALUE = 0.3;

  /**
   * Starter groups (C/F/D/G) that must be filled with every remaining pick.
   * Once remaining picks <= unfilled starter slots, only those groups matter.
   * Returns null while there is slack, or when the roster size is unknown.
   */
  function getMustFillGroups(counts, limits) {
    if (!limits || !isNumericLimit(limits.FLEX)) return null;
    var size = (limits.C || 0) + (limits.F || 0) + (limits.D || 0) + (limits.G || 0) + limits.FLEX;
    var remaining = size - ((counts && counts.total) || 0);
    var open = [];
    var unfilled = 0;
    ['C', 'F', 'D', 'G'].forEach(function (g) {
      var gap = (limits[g] || 0) - ((counts && counts[g]) || 0);
      if (gap > 0) { open.push(g); unfilled += gap; }
    });
    return unfilled > 0 && remaining <= unfilled ? open : null;
  }

  /**
   * How many flex slots (UTIL + bench, `limits.FLEX`) my roster has consumed:
   * every player beyond a position's starter limit lands in the shared pool.
   */
  function getFlexUsed(counts, limits) {
    var used = 0;
    ['C', 'F', 'D', 'G'].forEach(function (p) {
      used += Math.max(0, ((counts && counts[p]) || 0) - ((limits && limits[p]) || 0));
    });
    return used;
  }

  /**
   * How many skater flex slots (starting with UTIL) my roster has consumed:
   * only C/F/D overflow can occupy UTIL; extra goalies go straight to bench.
   */
  function getSkaterFlexUsed(counts, limits) {
    var used = 0;
    ['C', 'F', 'D'].forEach(function (p) {
      used += Math.max(0, ((counts && counts[p]) || 0) - ((limits && limits[p]) || 0));
    });
    return used;
  }

  /**
   * Graded Positional Diminishing Returns Curve
   * - Under starter limit: 1.0 (100% utility)
   * - At starter limit (1st bench): 0.85
   * - 1 over limit (2nd bench): 0.65
   * - 2+ over limit (excess): 0.35
   * Multi-position players use the most favorable open slot.
   */
  function getDiminishingMultiplier(positions, myRosterCounts, limits) {
    limits = limits || DEFAULT_ROSTER_LIMITS;
    if (!positions || !positions.length) return 1.0;

    // Starter overflow goes to the shared flex pool: UTIL (one skater, full
    // value) then bench (BENCH_VALUE: cover for injuries and byes, but it never
    // scores). Past the whole roster the value collapses. Without FLEX info the
    // old graded discount by overflow count applies.
    var hasFlex = isNumericLimit(limits.FLEX);
    var flexTotal = hasFlex ? limits.FLEX : 0;
    var flexUsed = getFlexUsed(myRosterCounts, limits);
    var skaterFlexUsed = getSkaterFlexUsed(myRosterCounts, limits);

    // In leagues with C and F slots, all Centers (C) are eligible for Forward (F) slots
    var effectivePositions = positions.slice();
    if (effectivePositions.indexOf('C') !== -1 && effectivePositions.indexOf('F') === -1 && limits.F) {
      effectivePositions.push('F');
    }

    var bestMultiplier = 0.0;
    for (var i = 0; i < effectivePositions.length; i++) {
      var p = effectivePositions[i];
      var count = (myRosterCounts && myRosterCounts[p]) || 0;
      var limit = getSlotLimit(limits, p, 4);

      var mult = 1.0;
      if (count < limit) {
        mult = 1.0;
      } else if (hasFlex) {
        if (p !== 'G' && flexUsed < flexTotal && skaterFlexUsed < (limits.UTIL || 0)) mult = 1.0;
        else if (flexUsed < flexTotal) mult = BENCH_VALUE;
        else mult = 0.35;
      } else if (flexUsed === 0) {
        mult = 0.85;
      } else if (flexUsed === 1) {
        mult = 0.65;
      } else {
        mult = 0.35;
      }

      if (mult > bestMultiplier) {
        bestMultiplier = mult;
      }
    }
    return bestMultiplier > 0 ? bestMultiplier : 1.0;
  }

  /**
   * True when a player has no starter slot left and would land in the open UTIL
   * slot. VORP (measured against his own position's replacement) is not the
   * right value there: UTIL competes with every skater, so he is worth his
   * fantasy points above a replacement-level forward.
   */
  function fillsOnlyUtil(positions, counts, limits) {
    if (!limits || !limits.FLEX || !positions || !positions.length) return false;
    if (getFlexUsed(counts, limits) >= limits.FLEX) return false;
    if (getSkaterFlexUsed(counts, limits) >= (limits.UTIL || 0)) return false;
    var eligible = positions.slice();
    if (eligible.indexOf('C') !== -1 && eligible.indexOf('F') === -1 && limits.F) eligible.push('F');
    return eligible.every(function (p) {
      return p !== 'G' && ((counts && counts[p]) || 0) >= getSlotLimit(limits, p, 4);
    });
  }

  /** Forward replacement level in fantasy points (FP - VORP is constant per position). */
  function getSkaterReplacement(rows) {
    var repl = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var pos = r.pos || r.p || [];
      var v = (typeof r.vorp === "number" && !isNaN(r.vorp))
        ? r.vorp
        : ((typeof r.rawVorp === "number" && !isNaN(r.rawVorp)) ? r.rawVorp : null);
      if (!r.fp || v === null || (pos.indexOf('F') === -1 && pos.indexOf('C') === -1)) continue;
      if (repl === null || r.fp - v > repl) repl = r.fp - v;
    }
    return repl;
  }

  /** Value of a player for my roster now: VORP, or FP over a forward when a C spills into F or a skater would only fill UTIL. */
  function valueForRoster(positions, rawVorp, fp, counts, limits, mult, skaterRepl) {
    var base = rawVorp;
    var cSpillsToF = limits && limits.F && positions && positions.indexOf('C') !== -1 &&
      ((counts && counts.C) || 0) >= getSlotLimit(limits, 'C', 4) &&
      ((counts && counts.F) || 0) < limits.F;
    if (skaterRepl !== null && skaterRepl !== undefined && fp && (cSpillsToF || fillsOnlyUtil(positions, counts, limits))) {
      var replValue = fp - skaterRepl;
      base = rawVorp >= 0 ? Math.max(0, Math.min(rawVorp, replValue)) : rawVorp;
    }
    return discountVorp(base, mult);
  }

  function classifyAction(isDrafted, isMine, survivalOdds, dropoff) {
    if (isMine) return "MY TEAM";
    if (isDrafted) return "DRAFTED";
    if (survivalOdds > 0.75) return "WAIT (ADP Safe)";
    if (survivalOdds < 0.35 && dropoff >= 15) return "MUST REACH (Cliff)";
    if (survivalOdds < 0.20) return "NOW OR NEVER";
    return "TARGET";
  }

  /**
   * Calculate Dynamic Positional Cliffs among currently available undrafted players
   */
  function computeDynamicCliffs(availablePlayers) {
    var posMap = {};
    for (var i = 0; i < availablePlayers.length; i++) {
      var p = availablePlayers[i];
      var vorp = p.rawVorp || p.vorp || 0;
      var positions = p.pos || [];
      for (var j = 0; j < positions.length; j++) {
        var pos = positions[j];
        if (!posMap[pos]) posMap[pos] = [];
        posMap[pos].push({ id: p.id, name: p.name, vorp: vorp });
      }
    }

    for (var k in posMap) {
      posMap[k].sort(function (a, b) { return b.vorp - a.vorp; });
    }

    var dynamicCliffMap = {};
    for (var m = 0; m < availablePlayers.length; m++) {
      var pl = availablePlayers[m];
      var plVorp = pl.rawVorp || pl.vorp || 0;
      var plPos = pl.pos || [];

      var maxCliff = 0;
      var computed = false;
      for (var n = 0; n < plPos.length; n++) {
        var list = posMap[plPos[n]] || [];
        var myIdx = -1;
        for (var l = 0; l < list.length; l++) {
          if (list[l].name === pl.name) {
            myIdx = l;
            break;
          }
        }

        if (myIdx !== -1) {
          computed = true;
          var nextPl = list[myIdx + 1];
          var directDrop = nextPl ? (plVorp - nextPl.vorp) : plVorp;
          var tierDrop = directDrop;
          if (nextPl && directDrop < 15 && (myIdx + 2 < list.length)) {
            var tierNext = list[myIdx + 2];
            var nextDrop = nextPl.vorp - tierNext.vorp;
            if (nextDrop >= 15) {
              tierDrop = plVorp - tierNext.vorp;
            }
          }
          var effectiveCliff = Math.max(directDrop, tierDrop);
          if (effectiveCliff > maxCliff) maxCliff = effectiveCliff;
        }
      }
      dynamicCliffMap[pl.name] = computed ? maxCliff : (pl.dropoff || 0);
    }
    return dynamicCliffMap;
  }

  /**
   * Computes draft schedule and roster progress metrics.
   */
  function computeDraftPhase(options) {
    options = options || {};
    var currentPick = options.currentPick || 1;
    var slot = options.slot || DEFAULT_SLOT;
    var teams = options.teams || DEFAULT_TEAMS;
    var mineSet = options.mine || {};
    var rosterLimits = options.rosterLimits || DEFAULT_ROSTER_LIMITS;

    // Total picks are known when the roster size is (starters + flex pool)
    var rosterSize = isNumericLimit(rosterLimits.FLEX)
      ? (rosterLimits.C || 0) + (rosterLimits.F || 0) + (rosterLimits.D || 0) + (rosterLimits.G || 0) + rosterLimits.FLEX
      : 0;
    var totalPicks = rosterSize * teams;
    var draftComplete = totalPicks > 0 && currentPick > totalPicks;

    // My roster being full ends my involvement even while the room keeps picking
    // (e.g. the final pick never reached the server). Count my recorded picks.
    var myPickCount = 0;
    for (var mineKey in mineSet) {
      if (Object.prototype.hasOwnProperty.call(mineSet, mineKey) && mineSet[mineKey]) myPickCount++;
    }
    var rosterComplete = rosterSize > 0 && myPickCount >= rosterSize;

    var onTheClock = !draftComplete && !rosterComplete && isMyTurn(currentPick, slot, teams);
    var targetTurn = getNextSnakePick(currentPick, slot, teams);
    var turnAfterDecided = onTheClock ? targetTurn : getNextSnakePick(targetTurn, slot, teams);
    var noNextTurn = (totalPicks > 0 && turnAfterDecided > totalPicks) ||
      (rosterSize > 0 && (myPickCount + 1) >= rosterSize);

    var picksUntilTurn = (onTheClock || rosterComplete) ? 0 : Math.max(0, targetTurn - currentPick);

    return {
      rosterSize: rosterSize,
      totalPicks: totalPicks,
      draftComplete: draftComplete,
      myPickCount: myPickCount,
      rosterComplete: rosterComplete,
      onTheClock: onTheClock,
      targetTurn: targetTurn,
      noNextTurn: noNextTurn,
      picksUntilTurn: picksUntilTurn
    };
  }

  function fillsMustFill(posArray, mustFill) {
    if (!mustFill) return true;
    var pos = posArray || [];
    return pos.some(function (g) { return mustFill.indexOf(g) !== -1; }) ||
      (pos.indexOf('C') !== -1 && mustFill.indexOf('F') !== -1);
  }

  // Only players who fill an open starter slot still matter when must-fill slots remain.
  function applyMustFillCap(mult, posArray, mustFill) {
    if (!mustFill) return mult;
    return fillsMustFill(posArray, mustFill) ? mult : Math.min(mult, 0.05);
  }

  // Dynamic cliff if available, else static dropoff.
  function resolveRowDropoff(r, name, isDrafted, dynamicCliffs) {
    if (!isDrafted && dynamicCliffs[name] !== undefined) return dynamicCliffs[name];
    return r.dropoff !== undefined ? r.dropoff : 0;
  }

  function computeAdpDelta(adpNum, rank) {
    return (adpNum < 900 && rank) ? (adpNum - rank) : 0;
  }

  // A discount only ever lowers value: scaling a negative VORP toward zero would reward it.
  function discountVorp(rawVorp, mult) {
    return rawVorp >= 0 ? rawVorp * mult : rawVorp;
  }

  function buildPlayerRowResult(r, index, v) {
    return {
      id: r.id !== undefined ? r.id : index,
      name: v.name,
      team: r.team || r.t || "",
      pos: v.posArray,
      posLabel: r.posLabel || v.posArray.join("/"),
      age: r.age,
      adp: v.adpNum < 900 ? v.adpNum : null,
      adpDelta: v.adpDelta,
      rawVorp: v.rawVorp,
      adjVorp: v.adjVorp,
      dropoff: v.drop,
      survivalProb: v.surv,
      action: v.action,
      isDrafted: v.isDrafted,
      isMine: v.isMine,
      rank: r.rank || (index + 1),
      isDiminished: v.mult < 1.0,
      urgencyScore: v.urgencyScore,
      fp: r.fp || 0
    };
  }

  /**
   * Evaluates a single player row against current draft context.
   */
  function evaluatePlayerRow(r, index, ctx) {
    var mineSet = ctx.mineSet || {}, draftedSet = ctx.draftedSet || {};
    var rosterCounts = ctx.rosterCounts, rosterLimits = ctx.rosterLimits;
    var mustFill = ctx.mustFill, dynamicCliffs = ctx.dynamicCliffs || {};
    var targetTurn = ctx.targetTurn, stdDev = ctx.stdDev;

    var name = r.name || r.n;
    var isMine = !!mineSet[name];
    var isDrafted = isMine || !!draftedSet[name];

    var adpNum = resolveAdp(r) || 999;

    var posArray = r.pos || r.p || [];
    var room = ctx.calibration ? (ctx.calibration.byPos[posArray[0]] || ctx.calibration.all) : null;
    var surv = isDrafted ? 0 : (ctx.noPickBetween ? 1 : (room
      ? pSurvive(targetTurn, adpNum, room.sd, room.mean, ctx.currentPick)
      : pSurvive(targetTurn, adpNum, stdDev)));
    var mult = applyMustFillCap(getDiminishingMultiplier(posArray, rosterCounts, rosterLimits), posArray, mustFill);
    var rawVorp = (typeof r.vorp === "number" && !isNaN(r.vorp))
      ? r.vorp
      : ((typeof r.rawVorp === "number" && !isNaN(r.rawVorp)) ? r.rawVorp : 0);
    var adjVorp = valueForRoster(posArray, rawVorp, r.fp, rosterCounts, rosterLimits, mult, ctx.skaterRepl);

    var drop = resolveRowDropoff(r, name, isDrafted, dynamicCliffs);

    var action = classifyAction(isDrafted, isMine, surv, drop);
    var adpDelta = computeAdpDelta(adpNum, r.rank);

    // Continuous urgency score: Intrinsic Value * (1 + Urgency) + Cliff * Urgency
    var urgency = 1.0 - surv;
    var urgencyScore = adjVorp * (1.0 + 0.6 * urgency) + (drop * urgency * 0.4);

    return buildPlayerRowResult(r, index, {
      name: name, posArray: posArray, adpNum: adpNum, adpDelta: adpDelta,
      rawVorp: rawVorp, adjVorp: adjVorp, drop: drop, surv: surv,
      action: action, isDrafted: isDrafted, isMine: isMine, mult: mult,
      urgencyScore: urgencyScore
    });
  }

  /**
   * Back-to-back picks (snake turn): nobody picks between my two selections, so
   * they are one decision. Scores every pair among the most urgent candidates as
   *   EV = V(first) + V(second | first) + E[best player still there at my next turn]
   * where the last term is the survival-weighted best of the pool left after
   * both picks, re-priced for the roster those two picks create (taking two
   * defensemen makes a third worth less). Survival in that term is measured to
   * `ctx.nextTurn`, the next non-adjacent turn after the pair; row survival
   * (#76) stays measured to the back-to-back pick. Returns the best pair (with
   * runnerUp, nextTurn and every scored plan, best first) or null.
   */
  function planBackToBack(availableRows, rosterCounts, rosterLimits, ctx) {
    ctx = ctx || {};
    var stdDev = ctx.stdDev || 7.0;
    var nextTurn = ctx.nextTurn;
    var skaterRepl = ctx.skaterRepl;
    var mustFill = getMustFillGroups(rosterCounts, rosterLimits);
    var baseRows = availableRows;
    if (mustFill) {
      var matching = availableRows.filter(function (p) { return fillsMustFill(p.pos, mustFill); });
      if (matching.length) baseRows = matching;
    }
    // Same exclusions as the shortlist: bench-only and zero-value players stay out while anyone useful remains,
    // except under must-fill where negative-VORP players at open starter slots must remain eligible.
    var useful = baseRows.filter(function (p) {
      return !p.isDiminished && (mustFill || p.adjVorp > 0);
    });
    var source = useful.length >= 2 ? useful : baseRows;
    var sortedSource = source.slice().sort(function (a, b) {
      return (b.urgencyScore - a.urgencyScore) || (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0));
    });
    var candidates = sortedSource.slice(0, 16);
    if (mustFill) {
      mustFill.forEach(function (g) {
        var added = 0;
        for (var k = 0; k < sortedSource.length && added < 4; k++) {
          var p = sortedSource[k];
          if (fillsMustFill(p.pos, [g])) {
            if (candidates.indexOf(p) === -1) candidates.push(p);
            added++;
          }
        }
      });
    }
    if (candidates.length < 2) return null;
    var pool = nextTurn ? availableRows.slice().sort(function (a, b) {
      return b.rawVorp - a.rawVorp;
    }).slice(0, 40) : [];
    var calibration = ctx.calibration || null;
    var currentPick = ctx.currentPick;
    var survNext = nextTurn ? pool.map(function (p) {
      var adp = p.adp !== null && p.adp !== undefined ? p.adp : 999;
      var pos = p.pos || [];
      var room = calibration ? (calibration.byPos[pos[0]] || calibration.all) : null;
      return room
        ? pSurvive(nextTurn, adp, room.sd, room.mean, currentPick)
        : pSurvive(nextTurn, adp, stdDev);
    }) : [];

    function counted(players) {
      var c = {};
      for (var k in rosterCounts) c[k] = rosterCounts[k];
      players.forEach(function (p) { tallyPlayer(c, p.pos || [], rosterLimits); });
      return c;
    }
    function valueOf(p, counts) {
      var pos = p.pos || [];
      var mult = applyMustFillCap(getDiminishingMultiplier(pos, counts, rosterLimits), pos, getMustFillGroups(counts, rosterLimits));
      return valueForRoster(pos, p.rawVorp, p.fp, counts, rosterLimits, mult, skaterRepl);
    }
    function expectedNext(a, b, counts) {
      if (!nextTurn) return 0;
      var left = [];
      for (var i = 0; i < pool.length; i++) {
        if (pool[i] === a || pool[i] === b) continue;
        left.push({ v: valueOf(pool[i], counts), s: survNext[i] });
      }
      left.sort(function (x, y) { return y.v - x.v; });
      left = left.slice(0, 12);
      var expected = 0;
      var mass = 1.0;
      for (var j = 0; j < left.length; j++) {
        expected += mass * left[j].s * left[j].v;
        mass *= (1.0 - left[j].s);
      }
      return left.length ? expected + mass * left[left.length - 1].v : expected;
    }

    function hasAvailableMatch(first, mf) {
      for (var k = 0; k < availableRows.length; k++) {
        if (availableRows[k] !== first && fillsMustFill(availableRows[k].pos, mf)) return true;
      }
      return false;
    }
    function canPair(first, second) {
      var mfAfter = getMustFillGroups(counted([first]), rosterLimits);
      if (!mfAfter || fillsMustFill(second.pos, mfAfter)) return true;
      return !hasAvailableMatch(first, mfAfter);
    }

    var plans = [];
    for (var i = 0; i < candidates.length; i++) {
      for (var j = i + 1; j < candidates.length; j++) {
        var a = candidates[i];
        var b = candidates[j];
        var abOk = canPair(a, b);
        var baOk = canPair(b, a);
        if (!abOk && !baOk) continue;
        var aFirst = abOk ? (a.adjVorp + valueOf(b, counted([a]))) : -Infinity;
        var bFirst = baOk ? (b.adjVorp + valueOf(a, counted([b]))) : -Infinity;
        plans.push({
          first: aFirst >= bFirst ? a : b,
          second: aFirst >= bFirst ? b : a,
          ev: Math.max(aFirst, bFirst) + expectedNext(a, b, counted([a, b]))
        });
      }
    }
    if (!plans.length) return null;
    // Stable sort keeps candidate (urgency) order among equal EVs
    plans.sort(function (x, y) { return y.ev - x.ev; });
    var best = plans[0];
    best.runnerUp = plans[1] || null;
    best.nextTurn = nextTurn || null;
    best.plans = plans;
    return best;
  }

  /**
   * Ranks shortlist candidates using 2-round EV and strict total order.
   * Sort keys are computed in wrapper objects to avoid mutating player rows.
   */
  function rankShortlist(availableRows, noNextTurn) {
    // Players with no open slot (a third goalie, a seventh D once UTIL is used)
    // are bench-only, and a D whose UTIL value is nil adds nothing: keep both off the list while anyone useful remains.
    var usefulRows = availableRows.filter(function (p) { return !p.isDiminished && p.adjVorp > 0; });
    var candidatePool = usefulRows.length ? usefulRows : availableRows;

    if (noNextTurn) {
      return candidatePool.slice().sort(function (a, b) {
        if (a.adjVorp !== b.adjVorp) return b.adjVorp - a.adjVorp;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      });
    }

    var bestUrgentVorp = -Infinity;
    for (var i = 0; i < candidatePool.length; i++) {
      var p = candidatePool[i];
      if (p.action !== "WAIT (ADP Safe)" && p.adjVorp > bestUrgentVorp) {
        bestUrgentVorp = p.adjVorp;
      }
    }

    var shortlistCandidates = [];
    for (var j = 0; j < candidatePool.length; j++) {
      var c = candidatePool[j];
      if (c.action !== "WAIT (ADP Safe)" || c.adjVorp > bestUrgentVorp) {
        shortlistCandidates.push(c);
      }
    }

    var wrapped = [];
    for (var m = 0; m < shortlistCandidates.length; m++) {
      var cand = shortlistCandidates[m];
      var gtAdv = (cand.gtTradeoff && typeof cand.gtTradeoff.netGain === "number") ? cand.gtTradeoff.netGain : 0;
      var decisive = gtAdv >= 2.0 ? 1 : 0;
      var score = (cand.gtTradeoff && cand.gtTradeoff.ev2 ? cand.gtTradeoff.ev2 : cand.adjVorp) + (1.0 - cand.survivalProb) * cand.dropoff;
      wrapped.push({
        candidate: cand,
        decisive: decisive,
        score: score
      });
    }

    wrapped.sort(function (a, b) {
      if (a.decisive !== b.decisive) return b.decisive - a.decisive;
      if (a.score !== b.score) return b.score - a.score;
      if (a.candidate.adjVorp !== b.candidate.adjVorp) return b.candidate.adjVorp - a.candidate.adjVorp;
      return a.candidate.name < b.candidate.name ? -1 : (a.candidate.name > b.candidate.name ? 1 : 0);
    });

    var sorted = [];
    for (var k = 0; k < wrapped.length; k++) {
      sorted.push(wrapped[k].candidate);
    }
    return sorted;
  }

  /**
   * Assembles live decision protocol narration.
   */
  function buildLiveProtocol(ctx) {
    var shortlist = ctx.shortlist || [], redAlerts = ctx.redAlerts || [], waitSafePlayers = ctx.waitSafePlayers || [];
    var onTheClock = ctx.onTheClock, currentPick = ctx.currentPick, targetTurn = ctx.targetTurn;
    var picksUntilTurn = ctx.picksUntilTurn, rosterComplete = ctx.rosterComplete, draftComplete = ctx.draftComplete;
    var myPickCount = ctx.myPickCount, totalPicks = ctx.totalPicks;
    var pair = ctx.pair || null;
    var noNextTurn = !!ctx.noNextTurn;

    var liveProtocol = {
      step: 1, alertType: "info", headline: "", subtext: "",
      bestPick: shortlist[0] || null, onTheClock: onTheClock,
      currentPick: currentPick, targetTurn: targetTurn, picksUntilTurn: picksUntilTurn,
      pair: pair
    };

    if (onTheClock) {
      if (pair) {
        liveProtocol.alertType = "turn";
        liveProtocol.step = 3;
        liveProtocol.headline = "🎯 BACK-TO-BACK PICKS (#" + currentPick + " + #" + (currentPick + 1) + "): " +
          pair.first.name + " (" + pair.first.posLabel + ") + " + pair.second.name + " (" + pair.second.posLabel + ")";
        liveProtocol.subtext = "Nobody picks between your two turns, so plan them as one. Best pair EV " + pair.ev.toFixed(1) +
          (pair.runnerUp ? " vs " + pair.runnerUp.ev.toFixed(1) + " for " + pair.runnerUp.first.name + " + " + pair.runnerUp.second.name : "") +
          (pair.nextTurn
            ? (". " + Math.max(0, pair.nextTurn - currentPick - 2) + " picks pass before your next turn (#" + pair.nextTurn + ").")
            : ". Final picks of your draft.");
      } else if (!noNextTurn && shortlist.length > 0 && shortlist[0].gtTradeoff && shortlist[0].gtTradeoff.netGain >= 2.0) {
        liveProtocol.alertType = "turn";
        liveProtocol.step = 3;
        liveProtocol.headline = "🎯 GAME THEORY PICK: Draft " + shortlist[0].name + " (" + shortlist[0].posLabel + ")";
        liveProtocol.subtext = shortlist[0].gtTradeoff.advice;
      } else if (!noNextTurn && redAlerts.length > 0) {
        liveProtocol.alertType = "critical";
        liveProtocol.step = 1;
        liveProtocol.headline = "🚨 CRITICAL CLIFF DETECTED: MUST REACH NOW";
        liveProtocol.subtext = redAlerts[0].gtTradeoff ? redAlerts[0].gtTradeoff.advice : (redAlerts[0].name + " (" + redAlerts[0].posLabel + ") sits atop a +" +
          redAlerts[0].dropoff.toFixed(1) + " VORP cliff with only " + (redAlerts[0].survivalProb * 100).toFixed(0) +
          "% odds to reach your next pick (#" + targetTurn + "). Passing forfeits irreplaceable value.");
      } else if (!noNextTurn && shortlist.length > 0 && shortlist[0].action === "NOW OR NEVER") {
        liveProtocol.alertType = "warning";
        liveProtocol.step = 2;
        liveProtocol.headline = "⚡ ON THE CLOCK: IMMINENT TARGET DISAPPEARING";
        liveProtocol.subtext = shortlist[0].gtTradeoff ? shortlist[0].gtTradeoff.advice : (shortlist[0].name + " (" + shortlist[0].posLabel + ") has <20% survival to pick #" +
          targetTurn + " and high Adj VORP (" + shortlist[0].adjVorp.toFixed(1) + "). Lock in before opponents strike.");
      } else if (shortlist.length > 0) {
        liveProtocol.alertType = "turn";
        liveProtocol.step = 3;
        liveProtocol.headline = "🎯 ON THE CLOCK: TAKE BEST VALUE";
        liveProtocol.subtext = shortlist[0].gtTradeoff ? shortlist[0].gtTradeoff.advice : ("Top recommendation: " + shortlist[0].name + " (" + shortlist[0].posLabel + ", Adj VORP " +
          shortlist[0].adjVorp.toFixed(1) + ", Cliff +" + shortlist[0].dropoff.toFixed(1) + "). Safe sleepers like " +
          (waitSafePlayers[0] ? waitSafePlayers[0].name : "late ADPs") + " will fall back to you.");
      }
    } else {
      liveProtocol.alertType = "waiting";
      liveProtocol.headline = "⏱️ Drafting in " + picksUntilTurn + " picks (Turn #" + targetTurn + ")";
      if (shortlist.length > 0 && shortlist[0].gtTradeoff && shortlist[0].gtTradeoff.netGain >= 2.0) {
        liveProtocol.subtext = "Game Theory Target: " + shortlist[0].name + " (" + shortlist[0].posLabel + ") holds +" +
          shortlist[0].gtTradeoff.netGain.toFixed(1) + " EV advantage over field.";
      } else if (redAlerts.length > 0) {
        liveProtocol.subtext = "Tracking Red Alert: " + redAlerts[0].name + " (" + (redAlerts[0].survivalProb * 100).toFixed(0) +
          "% survival). Prepare to draft if opponents pass.";
      } else if (shortlist.length > 0) {
        liveProtocol.subtext = "Top target queue: " + shortlist[0].name + " (" + shortlist[0].posLabel + ") and " +
          (shortlist[1] ? shortlist[1].name : "next best");
      }
    }

    if (rosterComplete && !draftComplete) {
      liveProtocol.alertType = "info";
      liveProtocol.step = 4;
      liveProtocol.headline = "✅ Your roster is complete";
      liveProtocol.subtext = "All " + myPickCount + " of your roster slots are filled. The remaining picks belong to your opponents — no action needed.";
      liveProtocol.bestPick = null;
      liveProtocol.picksUntilTurn = 0;
    }

    if (draftComplete) {
      liveProtocol.alertType = "info";
      liveProtocol.headline = "✅ Draft complete";
      liveProtocol.subtext = "All " + totalPicks + " picks are in. Open the Draft Report for your grade.";
      liveProtocol.picksUntilTurn = 0;
    }

    return liveProtocol;
  }

  /**
   * Step-by-Step Decision Protocol on the Clock
   */
  function evaluateBoard(rows, options) {
    options = options || {};
    var currentPick = options.currentPick || 1, stdDev = options.stdDev || 7.0;
    var draftedSet = options.drafted || {}, mineSet = options.mine || {};
    var rosterCounts = options.rosterCounts || { C: 0, F: 0, D: 0, G: 0, total: 0 };
    var rosterLimits = options.rosterLimits || DEFAULT_ROSTER_LIMITS;

    // Phase
    var phase = computeDraftPhase({
      currentPick: options.currentPick,
      slot: options.slot,
      teams: options.teams,
      mine: options.mine,
      rosterLimits: rosterLimits
    });

    // Raw available
    var rawAvailable = [];
    for (var rIdx = 0; rIdx < rows.length; rIdx++) {
      var rowItem = rows[rIdx], pName = rowItem.name || rowItem.n;
      if (!mineSet[pName] && !draftedSet[pName]) {
        rawAvailable.push({
          id: rowItem.id !== undefined ? rowItem.id : rIdx,
          name: pName, pos: rowItem.pos || rowItem.p || [],
          rawVorp: rowItem.vorp !== undefined ? rowItem.vorp : (rowItem.rawVorp || 0),
          dropoff: rowItem.dropoff || 0
        });
      }
    }

    // Dynamic cliffs
    var dynamicCliffs = computeDynamicCliffs(rawAvailable);
    var skaterRepl = getSkaterReplacement(rows);
    var calibration = options.pickHistory ? calibrateRoom(options.pickHistory, rows) : null;

    // Evaluate rows
    var evalCtx = {
      draftedSet: draftedSet, mineSet: mineSet, rosterCounts: rosterCounts,
      rosterLimits: rosterLimits, mustFill: getMustFillGroups(rosterCounts, rosterLimits),
      dynamicCliffs: dynamicCliffs, targetTurn: phase.targetTurn, stdDev: stdDev,
      skaterRepl: skaterRepl, calibration: calibration, currentPick: currentPick,
      noPickBetween: phase.onTheClock && phase.targetTurn === currentPick + 1
    };

    var evaluatedRows = [], availableRows = [];
    for (var i = 0; i < rows.length; i++) {
      var evalRow = evaluatePlayerRow(rows[i], i, evalCtx);
      evaluatedRows.push(evalRow);
      if (!evalRow.isDrafted) availableRows.push(evalRow);
    }

    var decisionRows = availableRows;
    if (evalCtx.mustFill) {
      var mustFillRows = availableRows.filter(function (p) {
        return fillsMustFill(p.pos, evalCtx.mustFill);
      });
      if (mustFillRows.length) decisionRows = mustFillRows;
    }

    // Trade-offs
    var gtData = computeTargetTradeoffs(decisionRows, phase.targetTurn, stdDev, phase.noNextTurn);
    for (var g = 0; g < availableRows.length; g++) {
      var avRow = availableRows[g];
      avRow.gtTradeoff = (gtData && gtData.tradeoffs) ? gtData.tradeoffs[avRow.name] : null;
    }

    // Alerts / sleepers
    var redAlerts = availableRows.filter(function (p) {
      return p.action === "MUST REACH (Cliff)" && !p.isDiminished;
    });
    var waitSafePlayers = availableRows.filter(function (p) {
      return p.action === "WAIT (ADP Safe)" && p.adjVorp >= 15;
    }).sort(function (a, b) { return b.adjVorp - a.adjVorp; });

    // Shortlist
    var ranked = rankShortlist(decisionRows, phase.noNextTurn);
    var shortlist = ranked.slice(0, 8);
    if (phase.rosterComplete) {
      shortlist = []; redAlerts = []; waitSafePlayers = [];
    }

    // Back-to-back: on the clock and the next pick is mine too, so plan both as one
    var pair = null;
    if (phase.onTheClock && isMyTurn(currentPick + 1, options.slot || DEFAULT_SLOT, options.teams || DEFAULT_TEAMS) &&
        (!phase.totalPicks || currentPick + 1 <= phase.totalPicks) &&
        (!phase.rosterSize || phase.myPickCount + 2 <= phase.rosterSize)) {
      var pairNextTurn = getNextSnakePick(currentPick + 1, options.slot || DEFAULT_SLOT, options.teams || DEFAULT_TEAMS);
      var hasNextAfterPair = (!phase.totalPicks || pairNextTurn <= phase.totalPicks) &&
        (!phase.rosterSize || phase.myPickCount + 2 < phase.rosterSize);
      pair = planBackToBack(decisionRows, rosterCounts, rosterLimits, {
        stdDev: stdDev, skaterRepl: skaterRepl,
        nextTurn: hasNextAfterPair ? pairNextTurn : null,
        calibration: calibration,
        currentPick: currentPick
      });
      if (pair) {
        shortlist = [pair.first, pair.second].concat(ranked.filter(function (c) {
          return c !== pair.first && c !== pair.second;
        })).slice(0, 8);
      }
    }

    // Protocol
    var liveProtocol = buildLiveProtocol({
      shortlist: shortlist, redAlerts: redAlerts, waitSafePlayers: waitSafePlayers,
      onTheClock: phase.onTheClock, currentPick: currentPick, targetTurn: phase.targetTurn,
      picksUntilTurn: phase.picksUntilTurn, rosterComplete: phase.rosterComplete,
      draftComplete: phase.draftComplete, myPickCount: phase.myPickCount, totalPicks: phase.totalPicks,
      pair: pair, noNextTurn: phase.noNextTurn
    });

    // Result
    return {
      draftComplete: phase.draftComplete, rosterComplete: phase.rosterComplete,
      allRows: evaluatedRows, availableRows: availableRows,
      shortlist: shortlist, redAlerts: redAlerts,
      waitSafePlayers: waitSafePlayers.slice(0, 5), liveProtocol: liveProtocol,
      topMatchup: getTopMatchup(decisionRows, phase.targetTurn, stdDev, phase.noNextTurn),
      onTheClock: phase.onTheClock,
      targetTurn: phase.rosterComplete ? null : phase.targetTurn,
      currentPick: currentPick, picksUntilTurn: phase.picksUntilTurn,
      pair: pair,
      calibration: calibration
    };
  }

  /**
   * Fallback if you miss `player`: the survival-weighted expected best of the
   * still-available players at the same primary position at your next turn,
   * excluding `player` and anyone in `excludeNames`. It must not include the
   * other side of a matchup (two centers are not each other's fallback), and it
   * must not assume the best remaining name survives: a fallback with 2%
   * survival is worth roughly the next one down, not his full VORP.
   * Returns a stand-in row { name, adjVorp } or null when nobody is left.
   */
  function findNextAlt(availableRows, player, excludeNames) {
    excludeNames = excludeNames || [];
    var group = (player.pos || [])[0];
    var pool = [];
    for (var i = 0; i < availableRows.length; i++) {
      var r = availableRows[i];
      if (r.name === player.name || excludeNames.indexOf(r.name) !== -1) continue;
      if ((r.pos || [])[0] !== group) continue;
      pool.push(r);
    }
    if (!pool.length) return null;
    pool.sort(function (x, y) { return y.adjVorp - x.adjVorp; });
    pool = pool.slice(0, 12);

    var expected = 0;
    var mass = 1.0; // probability that every better name is already gone
    for (var j = 0; j < pool.length; j++) {
      expected += mass * pool[j].survivalProb * pool[j].adjVorp;
      mass *= (1.0 - pool[j].survivalProb);
    }
    // If all twelve are gone, you take the last of them anyway
    expected += mass * pool[pool.length - 1].adjVorp;
    return { name: "(expected " + group + " fallback)", adjVorp: expected };
  }

  /**
   * Generalized EVONA Head-to-Head Trade-Off Evaluator
   * Fully accounts for cross-positional alternatives and dual survival odds:
   * EV(Pick B) = VORP(B) + P(A)*VORP(A) + (1-P(A))*VORP(A')
   * EV(Pick A) = VORP(A) + P(B)*VORP(B) + (1-P(B))*VORP(B')
   */
  function comparePlayersGameTheory(playerA, playerB, nextAltA, nextAltB, targetTurn, stdDev, availableRows) {
    if (!playerA || !playerB) return null;
    stdDev = stdDev || 7.0;

    if (availableRows) {
      nextAltA = nextAltA || findNextAlt(availableRows, playerA, [playerB.name]);
      nextAltB = nextAltB || findNextAlt(availableRows, playerB, [playerA.name]);
    }

    var vorpA = playerA.adjVorp !== undefined ? playerA.adjVorp : (playerA.rawVorp !== undefined ? playerA.rawVorp : (playerA.vorp || 0));
    var vorpB = playerB.adjVorp !== undefined ? playerB.adjVorp : (playerB.rawVorp !== undefined ? playerB.rawVorp : (playerB.vorp || 0));

    var dropA = (playerA.dropoff !== undefined && playerA.dropoff !== null) ? playerA.dropoff : 10;
    var dropB = (playerB.dropoff !== undefined && playerB.dropoff !== null) ? playerB.dropoff : 10;

    var altVorpA = nextAltA
      ? (nextAltA.adjVorp !== undefined ? nextAltA.adjVorp : (nextAltA.rawVorp || 0))
      : Math.max(0, vorpA - dropA);

    var altVorpB = nextAltB
      ? (nextAltB.adjVorp !== undefined ? nextAltB.adjVorp : (nextAltB.rawVorp || 0))
      : Math.max(0, vorpB - dropB);

    var lossA = Math.max(0.1, vorpA - altVorpA);

    var adpA = (playerA.adp === null) ? 999 : (playerA.adp || 100);
    var adpB = (playerB.adp === null) ? 999 : (playerB.adp || 100);

    var pA = typeof playerA.survivalProb === "number" ? playerA.survivalProb : pSurvive(targetTurn, adpA, stdDev);
    var pB = typeof playerB.survivalProb === "number" ? playerB.survivalProb : pSurvive(targetTurn, adpB, stdDev);

    // Option 1: Pick B now, gamble on A reaching your next turn
    var evOption1 = vorpB + (pA * vorpA) + ((1.0 - pA) * altVorpA);

    // Option 2: Pick A now, gamble on B reaching your next turn (usually pB ~ 0 if imminent)
    var evOption2 = vorpA + (pB * vorpB) + ((1.0 - pB) * altVorpB);

    var deltaEV = evOption1 - evOption2;
    var waitOnA = deltaEV >= 0;

    var verdict = waitOnA
      ? "EXPLOIT MARKET: Take " + playerB.name + " now. Wait on " + playerA.name + " (ΔEV: +" + deltaEV.toFixed(1) + " pts, " + (pA * 100).toFixed(0) + "% survival)."
      : "LOCK IN VALUE: Draft " + playerA.name + " now. Do not gamble on ADP (ΔEV: +" + Math.abs(deltaEV).toFixed(1) + " pts for Option 2).";

    return {
      playerA: playerA,
      playerB: playerB,
      lossA: lossA,
      pSurviveA: pA,
      pSurviveB: pB,
      evOption1: evOption1,
      evOption2: evOption2,
      deltaEV: deltaEV,
      waitOnA: waitOnA,
      verdict: verdict
    };
  }

  // Top cliff / urgency challenger among the top 15 by adjVorp (excluding pTop).
  function findChallenger(sorted, pTop) {
    var pChallenger = null;
    var maxLoss = -1;
    var limit = Math.min(sorted.length, 15);
    for (var i = 0; i < limit; i++) {
      var p = sorted[i];
      if (p.name === pTop.name) continue;
      var loss = (1.0 - p.survivalProb) * p.dropoff;
      if (loss > maxLoss) {
        maxLoss = loss;
        pChallenger = p;
      }
    }
    if (!pChallenger && sorted.length > 1) pChallenger = sorted[1];
    return pChallenger;
  }

  // EV / net gain of one candidate versus its reference player.
  function evaluateTradeoffEv(cand, isTop, pTop, pChallenger, targetTurn, stdDev, availableRows) {
    var refPlayer = isTop ? pChallenger : pTop;
    var out = { refPlayer: refPlayer, netGain: 0, ev2: cand.adjVorp, cmp: null };
    if (!refPlayer) return out;
    out.cmp = comparePlayersGameTheory(pTop, isTop ? pChallenger : cand, null, null, targetTurn, stdDev, availableRows);
    if (out.cmp) {
      if (isTop) {
        // Picking pTop gives evOption2; net gain over challenger is -cmp.deltaEV
        out.ev2 = out.cmp.evOption2;
        out.netGain = -out.cmp.deltaEV;
      } else {
        // Picking candidate gives evOption1; net gain over pTop is cmp.deltaEV
        out.ev2 = out.cmp.evOption1;
        out.netGain = out.cmp.deltaEV;
      }
    }
    return out;
  }

  // Badge for the board's top-VORP player.
  function topPlayerBadge(cand, netGain, pTop, pChallenger, targetTurn, survPct, cliffText) {
    if (pChallenger && netGain < -2.0) {
      return {
        badgeText: "🛡️ SAFE TO WAIT (" + survPct + " Surv)",
        badgeClass: "badge-wait",
        advice: pTop.name + " has " + survPct + " survival to Turn #" + targetTurn + " with a small " + cliffText +
          " cliff. Prioritizing " + pChallenger.name + " locks in their +" + pChallenger.dropoff.toFixed(1) +
          " cliff with +" + Math.abs(netGain).toFixed(1) + " net EV gain."
      };
    }
    var survivalNote;
    if (cand.survivalProb < 0.35) {
      survivalNote = "Unlikely to be there by Turn #" + targetTurn + " (" + survPct + " survival).";
    } else if (cand.survivalProb <= 0.75) {
      survivalNote = "Toss-up to survive to Turn #" + targetTurn + " (" + survPct + " survival).";
    } else {
      survivalNote = "Likely still there at Turn #" + targetTurn + " (" + survPct + " survival).";
    }
    return {
      badgeText: "🏆 TOP VALUE (VORP " + cand.adjVorp.toFixed(1) + ")",
      badgeClass: "badge-gt-winner",
      advice: "Locks in dominant overall board value (" + cand.adjVorp.toFixed(1) + " VORP). " + survivalNote
    };
  }

  // Badge for a non-top candidate by action / survival.
  function otherPlayerBadge(cand, targetTurn, survPct, cliffText) {
    if (cand.action === "MUST REACH (Cliff)") {
      return {
        badgeText: "🚨 MUST REACH (" + cliffText + " Cliff)",
        badgeClass: "badge-must-reach",
        advice: "Critical cliff: only " + survPct + " survival to Turn #" + targetTurn + " with a " + cliffText +
          " dropoff. Passing forfeits irreplaceable tier value at " + cand.posLabel + "."
      };
    }
    if (cand.action === "NOW OR NEVER") {
      return {
        badgeText: "⚡ NOW OR NEVER",
        badgeClass: "badge-now-or-never",
        advice: "High snipe risk: only " + survPct + " survival to Turn #" + targetTurn + ". Draft now if prioritizing " + cand.posLabel + " before opponents strike."
      };
    }
    if (cand.survivalProb > 0.65) {
      return {
        badgeText: "🛡️ SAFE SLEEPER (" + survPct + " Surv)",
        badgeClass: "badge-wait",
        advice: "High survival (" + survPct + " to Turn #" + targetTurn + "). Let fall to your next turn; drafting now forfeits urgent cliff value."
      };
    }
    return {
      badgeText: "🎯 SOLID TARGET (" + cand.adjVorp.toFixed(1) + " VORP)",
      badgeClass: "badge-target",
      advice: "Steady " + cand.adjVorp.toFixed(1) + " VORP at " + cand.posLabel + ". Moderate survival (" + survPct + ") to Turn #" + targetTurn + "."
    };
  }

  // Plain-English advice & badge for one candidate.
  function buildTradeoffBadge(cand, isTop, netGain, pTop, pChallenger, targetTurn) {
    var survPct = (cand.survivalProb * 100).toFixed(0) + "%";
    var cliffText = cand.dropoff > 0 ? ("+" + cand.dropoff.toFixed(1)) : "0.0";
    var badge;
    if (!isTop && netGain >= 2.0) {
      badge = {
        badgeText: "🏆 GT WINNER (+" + netGain.toFixed(1) + " EV)",
        badgeClass: "badge-gt-winner",
        advice: "Locks in " + cliffText + " " + cand.posLabel + " cliff. " + pTop.name +
          " (" + (pTop.survivalProb * 100).toFixed(0) + "% surv) is likely to slide to Turn #" + targetTurn +
          " (+" + netGain.toFixed(1) + " net EV advantage over drafting " + pTop.name + " now)."
      };
    } else if (isTop) {
      badge = topPlayerBadge(cand, netGain, pTop, pChallenger, targetTurn, survPct, cliffText);
    } else {
      badge = otherPlayerBadge(cand, targetTurn, survPct, cliffText);
    }
    // Always say who the advice is about (the banner shows it without the row)
    if (badge.advice.indexOf(cand.name) !== 0) {
      badge.advice = cand.name + " (" + cand.posLabel + "): " + badge.advice;
    }
    return badge;
  }

  function buildFinalPickBadge(cand, isTop) {
    if (isTop) {
      return {
        badgeText: "🏆 TOP VALUE (VORP " + cand.adjVorp.toFixed(1) + ")",
        badgeClass: "badge-gt-winner",
        advice: cand.name + " (" + cand.posLabel + "): Final pick — locks in top remaining value (" +
          cand.adjVorp.toFixed(1) + " Adj VORP)."
      };
    }
    return {
      badgeText: "🎯 FINAL PICK (" + cand.adjVorp.toFixed(1) + " VORP)",
      badgeClass: "badge-target",
      advice: cand.name + " (" + cand.posLabel + "): Final pick option (" + cand.adjVorp.toFixed(1) + " Adj VORP)."
    };
  }

  /**
   * Evaluates Game Theory Trade-Offs automatically across all available targets.
   * Compares each candidate against the board's top VORP anchor (pTop) or the top challenger.
   */
  function computeTargetTradeoffs(availableRows, targetTurn, stdDev, noNextTurn) {
    var empty = { tradeoffs: {}, pTop: null, pChallenger: null, bestGTCandidate: null, topNetGain: -999 };
    if (!availableRows || !availableRows.length) return empty;
    stdDev = stdDev || 7.0;

    var sorted = availableRows.slice().sort(function (a, b) {
      return b.adjVorp - a.adjVorp;
    });
    var pTop = sorted[0];
    if (!pTop) return empty;
    var pChallenger = findChallenger(sorted, pTop);

    var tradeoffs = {};
    var topNetGain = -999;
    var bestGTCandidate = null;

    for (var j = 0; j < availableRows.length; j++) {
      var cand = availableRows[j];
      var isTop = (cand.name === pTop.name);
      var ev, badge;
      if (noNextTurn) {
        ev = { refPlayer: isTop ? pChallenger : pTop, netGain: 0, ev2: cand.adjVorp, cmp: null };
        badge = buildFinalPickBadge(cand, isTop);
      } else {
        ev = evaluateTradeoffEv(cand, isTop, pTop, pChallenger, targetTurn, stdDev, availableRows);
        if (!isTop && ev.netGain > topNetGain) {
          topNetGain = ev.netGain;
          bestGTCandidate = cand;
        }
        badge = buildTradeoffBadge(cand, isTop, ev.netGain, pTop, pChallenger, targetTurn);
      }
      var ref = ev.refPlayer;
      tradeoffs[cand.name] = {
        name: cand.name,
        ev2: ev.ev2,
        netGain: ev.netGain,
        vsPlayer: ref ? ref.name : "",
        badgeText: badge.badgeText,
        badgeClass: badge.badgeClass,
        advice: badge.advice,
        cmp: ev.cmp
      };
    }

    return {
      tradeoffs: tradeoffs,
      pTop: pTop,
      pChallenger: pChallenger,
      bestGTCandidate: bestGTCandidate,
      topNetGain: topNetGain
    };
  }

  /**
   * Identifies the primary strategic dilemma on the board for automated comparator display
   */
  function getTopMatchup(availableRows, targetTurn, stdDev, noNextTurn) {
    if (noNextTurn) return null;
    var res = computeTargetTradeoffs(availableRows, targetTurn, stdDev);
    if (!res || !res.pTop) return null;

    var playerA = res.pTop;
    var playerB = (res.bestGTCandidate && res.topNetGain >= 2.0)
      ? res.bestGTCandidate
      : res.pChallenger;

    if (!playerB && availableRows.length > 1) {
      playerB = availableRows[1];
    }

    if (!playerA || !playerB) return null;

    var cmp = comparePlayersGameTheory(playerA, playerB, null, null, targetTurn, stdDev, availableRows);
    return {
      playerA: playerA,
      playerB: playerB,
      cmp: cmp
    };
  }

  /**
   * Post-Draft Roster Grader & Surplus Value Recap
   *
   * Retroactive analysis once a draft has concluded:
   * 1. Total VORP captured vs expected value per draft slot
   *    (expected VORP at pick N = VORP of the Nth player on the ADP-ordered board).
   * 2. Best value steals: picks made well past a player's ADP (highest ADP Delta
   *    = ADP - pickNumber; positive means the drafter beat consensus).
   * 3. Positional balance summary of the grader's own roster vs roster limits,
   *    using the same C -> F flex rule as the live draft co-pilot.
   *
   * @param {Array}  pickHistory  [{ pickNumber, name, team, pos, isMine, timestamp }]
   * @param {Array}  players      master board rows (draft_data.json players)
   * @param {Object} options      { rosterLimits, teams, slot }
   */
  // Option normalization for gradeDraft.
  function normalizeGradeDraftOptions(options) {
    options = options || {};
    var rosterLimits = options.rosterLimits || DEFAULT_ROSTER_LIMITS;
    return { rosterLimits: rosterLimits };
  }

  // Player lookup by name.
  function buildPlayerLookup(players) {
    var byName = {};
    for (var i = 0; i < players.length; i++) {
      var pl = players[i];
      var nm = pl.name || pl.n;
      if (!nm) continue;
      var adpNum = resolveAdp(pl) || 999;
      var posArr = pl.pos || pl.p || [];
      byName[nm] = {
        name: nm,
        vorp: pl.vorp !== undefined ? pl.vorp : (pl.rawVorp || 0),
        adp: adpNum,
        pos: posArr,
        posLabel: pl.posLabel || posArr.join("/")
      };
    }
    return byName;
  }

  // Expected board: every player with a usable ADP, ordered by ADP.
  function buildExpectedBoard(byName) {
    var board = [];
    for (var key in byName) {
      if (byName.hasOwnProperty(key) && byName[key].adp < 900) board.push(byName[key]);
    }
    board.sort(function (a, b) { return (a.adp - b.adp) || (b.vorp - a.vorp); });
    function expectedVorpAt(pickNumber) {
      if (!board.length || pickNumber < 1) return 0;
      var idx = Math.min(pickNumber, board.length) - 1;
      return board[idx].vorp;
    }
    return { expectedVorpAt: expectedVorpAt };
  }

  // Score every recorded pick against the expected board.
  function scorePickHistory(pickHistory, byName, expectedVorpAt) {
    var picks = [];
    var myPicks = [];
    var totalCaptured = 0;
    var totalExpected = 0;
    for (var p = 0; p < pickHistory.length; p++) {
      var h = pickHistory[p];
      var info = byName[h.name] || {
        vorp: 0,
        adp: 999,
        pos: h.pos || [],
        posLabel: (h.pos || []).join("/")
      };
      var expectedVorp = expectedVorpAt(h.pickNumber);
      var hasAdp = info.adp !== null && info.adp !== undefined && info.adp < 900;
      var adpDelta = hasAdp ? (info.adp - h.pickNumber) : 0;
      var surplus = info.vorp - expectedVorp;
      var entry = {
        pickNumber: h.pickNumber,
        name: h.name,
        team: h.team || "",
        pos: info.pos,
        posLabel: info.posLabel,
        isMine: !!h.isMine,
        vorp: info.vorp,
        adp: hasAdp ? info.adp : null,
        expectedVorp: expectedVorp,
        surplus: surplus,
        adpDelta: adpDelta
      };
      picks.push(entry);
      if (entry.isMine) {
        myPicks.push(entry);
        totalCaptured += entry.vorp;
        totalExpected += entry.expectedVorp;
      }
    }
    return { picks: picks, myPicks: myPicks, totalCaptured: totalCaptured, totalExpected: totalExpected };
  }

  // Letter grade and derived summary stats from capture ratio.
  function computeGradeSummary(picksCount, totalCaptured, totalExpected) {
    var totalSurplus = totalCaptured - totalExpected;
    var avgSurplus = picksCount ? totalSurplus / picksCount : 0;
    var captureRatio = totalExpected > 0 ? totalCaptured / totalExpected : null;
    var grade = null;
    var gradeLabel = "No picks recorded";
    if (picksCount > 0 && captureRatio === null) {
      gradeLabel = "Cannot be graded - expected VORP not positive";
    } else if (picksCount > 0 && captureRatio !== null) {
      if (captureRatio >= 1.05) { grade = "A"; gradeLabel = "Elite draft - beat the board"; }
      else if (captureRatio >= 0.95) { grade = "B"; gradeLabel = "Solid draft - at or above expectation"; }
      else if (captureRatio >= 0.88) { grade = "C"; gradeLabel = "Average draft - roughly ADP-fair"; }
      else if (captureRatio >= 0.78) { grade = "D"; gradeLabel = "Below expectation - too many reaches"; }
      else { grade = "F"; gradeLabel = "Poor draft - significant value left behind"; }
    }
    return {
      totalCapturedVorp: totalCaptured,
      totalExpectedVorp: totalExpected,
      totalSurplus: totalSurplus,
      picksCount: picksCount,
      avgSurplusPerPick: avgSurplus,
      captureRatio: captureRatio,
      grade: grade,
      gradeLabel: gradeLabel
    };
  }

  // Best value steals across the draft, ranked by ADP Delta (tiebreak on VORP).
  function computeSteals(picks) {
    return picks
      .filter(function (x) { return x.adpDelta > 0; })
      .sort(function (a, b) { return (b.adpDelta - a.adpDelta) || (b.vorp - a.vorp); })
      .slice(0, 10);
  }

  // Positional balance of my roster (mirrors app.js flex logic: C-only and
  // dual C,F players fill C first, then flex to F).
  function computePositionalBalance(myPicks, rosterLimits, picksCount) {
    var counts = { C: 0, F: 0, D: 0, G: 0 };
    for (var m = 0; m < myPicks.length; m++) {
      var positions = myPicks[m].pos || [];
      if (positions.length) tallyPlayer(counts, positions, rosterLimits);
    }
    delete counts.total;
    var balanceSlots = [];
    var posOrder = ["C", "F", "D", "G"];
    var filledTotal = 0;
    var slotsTotal = 0;
    var hasEmpty = false;
    for (var b = 0; b < posOrder.length; b++) {
      var bp = posOrder[b];
      var bCount = counts[bp] || 0;
      var bLimit = rosterLimits[bp] || 0;
      var status;
      if (bCount === 0 && bLimit === 0) { status = "FILLED"; }
      else if (bCount === 0) { status = "EMPTY (critical)"; hasEmpty = true; }
      else if (bCount < bLimit) { status = "LIGHT"; }
      else if (bCount === bLimit) { status = "FILLED"; }
      else { status = "OVER"; }
      filledTotal += Math.min(bCount, bLimit);
      slotsTotal += bLimit;
      balanceSlots.push({ pos: bp, count: bCount, limit: bLimit, status: status });
    }
    var fillRatio = slotsTotal > 0 ? filledTotal / slotsTotal : null;
    var balanceVerdict;
    if (hasEmpty && picksCount > 0) balanceVerdict = "Unbalanced - at least one starting position empty";
    else if (fillRatio === null) balanceVerdict = "No roster to grade";
    else if (fillRatio >= 0.98) balanceVerdict = "Balanced - all starting slots filled";
    else balanceVerdict = "Mostly balanced - " + (slotsTotal - filledTotal) + " starting slot(s) still open";
    return {
      counts: counts,
      slots: balanceSlots,
      fillRatio: fillRatio,
      verdict: balanceVerdict
    };
  }

  function gradeDraft(pickHistory, players, options) {
    if (!pickHistory) pickHistory = [];
    if (!players) players = [];
    var limits = normalizeGradeDraftOptions(options).rosterLimits;

    var byName = buildPlayerLookup(players);
    var expected = buildExpectedBoard(byName);

    /* Grade every recorded pick */
    var scored = scorePickHistory(pickHistory, byName, expected.expectedVorpAt);
    var picks = scored.picks;
    var myPicks = scored.myPicks;
    var totalCaptured = scored.totalCaptured;
    var totalExpected = scored.totalExpected;

    var picksCount = myPicks.length;
    var summary = computeGradeSummary(picksCount, totalCaptured, totalExpected);

    /* Best value steals across the entire draft, ranked by ADP Delta. */
    var steals = computeSteals(picks);

    var balance = computePositionalBalance(myPicks, limits, picksCount);

    return {
      graded: picksCount > 0,
      picks: picks,
      myPicks: myPicks,
      summary: summary,
      steals: steals,
      positionalBalance: balance
    };
  }

  /* ============================================================
   * Monte Carlo Draft Simulation (round-by-round opponent modeling)
   *
   * Simulates full draft runs where every remaining player's ADP is
   * perturbed with normally-distributed noise (Box-Muller sampling of
   * N(adp, noiseStd^2)). Opponents always draft the best available
   * player by their noisy ADP; my turns draft the best available
   * NON-target (a proxy pick) so we can measure how often a sleeper
   * target is still on the board when my round-N pick arrives.
   * ============================================================ */

  /**
   * Deterministic seeded PRNG (mulberry32) for reproducible simulations.
   */
  function mulberry32(seed) {
    var a = (seed === undefined || seed === null) ? 0 : (seed >>> 0);
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Standard normal deviate via Box-Muller transform from a uniform [0,1) rng.
   */
  function gaussian(rng) {
    var source = rng || Math.random;
    var u = 0, v = 0;
    while (u === 0) u = source();
    while (v === 0) v = source();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  /**
   * One noisy ADP observation: N(mean, std^2).
   */
  function sampleNormalNoise(mean, std, rng) {
    var s = (!std || isNaN(std) || std <= 0) ? 7.0 : std;
    return mean + gaussian(rng) * s;
  }

  /**
   * Overall pick number of `slot` in round `r` of a snake draft.
   */
  function snakePickNumber(round, slot, teams) {
    var isOdd = (round % 2) === 1;
    return (round - 1) * teams + (isOdd ? slot : (teams - slot + 1));
  }

  /**
   * Run N simulated drafts with normally-distributed ADP noise.
   *
   * @param {Array}  players    master board rows (draft_data.json players)
   * @param {Object|Number} draftOrder  { teams, slot, currentPick, drafted, mine,
   *                                noiseStd, seed, targets } — or just a teams count
   * @param {Number} rounds     rounds to simulate (e.g. 5)
   * @param {Number} simulations number of draft runs (e.g. 500)
   * @param {Object} options    fallback overrides { slot, currentPick, drafted, mine,
   *                                noiseStd, stdDev, seed, targets }
   *
   * Returns per-target round-by-round survival probabilities:
   * { simulations, teams, rounds, currentPick, slot, noiseStd, poolSize,
   *   myPicks: { [round]: pickNumber },
   *   targets: [{ name, id, adp, drafted, roundSurvival: { [round]: prob|null } }] }
   */
  // Config normalization for runMonteCarlo (pure; no RNG consumed here).
  // Table of integer fields: { default, min } applied after parseInt (NaN/0 -> default).
  var MC_INT_FIELDS = {
    teams: { def: DEFAULT_TEAMS, min: -Infinity },
    slot: { def: DEFAULT_SLOT, min: -Infinity },
    rounds: { def: 10, min: -Infinity },
    simulations: { def: 500, min: 1 },
    currentPick: { def: 1, min: -Infinity }
  };

  function clampMcInt(field, raw) {
    var spec = MC_INT_FIELDS[field];
    return Math.max(spec.min, parseInt(raw, 10) || spec.def);
  }

  // First truthy value among candidates, else the last one (mirrors an `||` chain).
  function firstTruthy(list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i]) return list[i];
    }
    return list[list.length - 1];
  }

  function resolveMcNoise(cfg, options) {
    var noiseStd = parseFloat(firstTruthy([cfg.noiseStd, options.noiseStd, cfg.stdDev, options.stdDev]));
    return (isNaN(noiseStd) || noiseStd <= 0) ? 7.0 : noiseStd;
  }

  function normalizeMonteCarloConfig(draftOrder, rounds, simulations, options) {
    options = options || {};
    var cfg = (draftOrder && typeof draftOrder === "object") ? draftOrder : {};
    var seed = (cfg.seed !== undefined) ? cfg.seed : options.seed;
    var rng = (seed !== undefined && seed !== null) ? mulberry32(seed) : Math.random;
    return {
      teams: clampMcInt("teams", cfg.teams || options.teams || draftOrder),
      slot: clampMcInt("slot", cfg.slot || options.slot),
      rounds: clampMcInt("rounds", rounds),
      simulations: clampMcInt("simulations", simulations),
      currentPick: clampMcInt("currentPick", cfg.currentPick || options.currentPick),
      noiseStd: resolveMcNoise(cfg, options),
      draftedSet: cfg.drafted || options.drafted || {},
      mineSet: cfg.mine || options.mine || {},
      seed: seed, rng: rng
    };
  }

  // Resolve the de-duplicated list of target names from the flexible signature.
  function resolveMonteCarloTargets(draftOrder, options) {
    options = options || {};
    var cfg = (draftOrder && typeof draftOrder === "object") ? draftOrder : {};
    var requestedTargets = cfg.targets || options.targets || [];
    if (!Array.isArray(requestedTargets)) requestedTargets = [requestedTargets];
    var targetNames = [];
    for (var t = 0; t < requestedTargets.length; t++) {
      var reqName = (requestedTargets[t] && typeof requestedTargets[t] === "object")
        ? (requestedTargets[t].name || requestedTargets[t].n)
        : requestedTargets[t];
      if (reqName && targetNames.indexOf(reqName) === -1) targetNames.push(reqName);
    }
    return targetNames;
  }

  // Pool of remaining players (drafted & mine excluded) + unranked/missing targets.
  function buildMonteCarloPool(players, targetNames, draftedSet, mineSet) {
    var rows = players || [];
    var pool = [];
    var unrankedByName = {};
    var nameSet = {};
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var name = row.name || row.n;
      if (!name || nameSet[name]) continue;
      nameSet[name] = true;
      if (draftedSet[name] || mineSet[name]) continue;
      var adp = resolveAdp(row);
      if (adp === null) {
        if (targetNames.indexOf(name) !== -1) {
          unrankedByName[name] = {
            name: name,
            id: row.id !== undefined ? row.id : i,
            pos: row.pos || row.p || []
          };
        }
        continue;
      }
      pool.push({
        name: name,
        id: row.id !== undefined ? row.id : i,
        adp: adp,
        vorp: row.vorp !== undefined ? row.vorp : (row.rawVorp || 0),
        pos: row.pos || row.p || [],
        isTarget: targetNames.indexOf(name) !== -1
      });
    }
    var unrankedTargets = [];
    var missingTargets = [];
    for (var m = 0; m < targetNames.length; m++) {
      var tName = targetNames[m];
      if (unrankedByName[tName]) {
        unrankedTargets.push(unrankedByName[tName]);
        continue;
      }
      var found = false;
      for (var f = 0; f < pool.length; f++) {
        if (pool[f].isTarget && pool[f].name === tName) { found = true; break; }
      }
      if (!found) missingTargets.push(tName);
    }
    return { pool: pool, unrankedTargets: unrankedTargets, missingTargets: missingTargets };
  }

  // One simulated draft walk (fixed RNG call order for seeded stability).
  function simulateOneDraft(pool, rng, noiseStd, slot, teams, currentPick, maxPick, targetNames, perTargetHits) {
    var n = pool.length;
    var nadp = new Float64Array(n);
    var taken = new Uint8Array(n);
    var order = new Int32Array(n);
    for (var a = 0; a < n; a++) {
      nadp[a] = Math.max(1, sampleNormalNoise(pool[a].adp, noiseStd, rng));
      taken[a] = 0;
    }
    for (var o = 0; o < n; o++) order[o] = o;
    Array.prototype.sort.call(order, function (x, y) {
      var d = nadp[x] - nadp[y];
      if (d !== 0) return d;
      d = pool[x].adp - pool[y].adp;
      if (d !== 0) return d;
      return pool[y].vorp - pool[x].vorp;
    });
    var head = 0;
    var simTaken = {};
    var takenTargets = 0;
    for (var pick = currentPick; pick <= maxPick; pick++) {
      var details = getPickDetails(pick, teams);
      if (details.ownerSlot === slot) {
        for (var ti = 0; ti < targetNames.length; ti++) {
          var tName = targetNames[ti];
          if (!simTaken[tName]) {
            perTargetHits[tName][details.round] = (perTargetHits[tName][details.round] || 0) + 1;
          }
        }
        var my = head;
        while (my < n && (taken[order[my]] || pool[order[my]].isTarget)) my++;
        if (my < n) taken[order[my]] = 1;
      } else {
        while (head < n && taken[order[head]]) head++;
        if (head < n) {
          var idx = order[head];
          taken[idx] = 1;
          if (pool[idx].isTarget && !simTaken[pool[idx].name]) {
            simTaken[pool[idx].name] = true;
            takenTargets++;
          }
          head++;
        }
      }
      if (takenTargets >= targetNames.length) break;
    }
  }

  // Aggregate per-target survival probabilities from the simulation hits.
  function aggregateMonteCarloResults(pool, targetNames, missingTargets, unrankedTargets, perTargetHits, simulations, rounds, myPicks) {
    var targetResults = [];
    for (var g = 0; g < pool.length; g++) {
      if (!pool[g].isTarget) continue;
      var pEntry = pool[g];
      var rs = {};
      for (var rr = 1; rr <= rounds; rr++) {
        rs[rr] = (myPicks[rr] === undefined) ? null : ((perTargetHits[pEntry.name][rr] || 0) / simulations);
      }
      targetResults.push({
        name: pEntry.name,
        id: pEntry.id,
        adp: pEntry.adp,
        pos: pEntry.pos,
        drafted: false,
        roundSurvival: rs
      });
    }
    for (var ui = 0; ui < unrankedTargets.length; ui++) {
      var uEntry = unrankedTargets[ui];
      var uRs = {};
      for (var ur = 1; ur <= rounds; ur++) {
        uRs[ur] = (myPicks[ur] === undefined) ? null : 1;
      }
      targetResults.push({
        name: uEntry.name,
        id: uEntry.id,
        adp: null,
        pos: uEntry.pos,
        drafted: false,
        roundSurvival: uRs
      });
    }
    for (var mi = 0; mi < missingTargets.length; mi++) {
      var missRs = {};
      for (var mr = 1; mr <= rounds; mr++) missRs[mr] = 0;
      targetResults.push({
        name: missingTargets[mi], id: null, adp: null, pos: [],
        drafted: true, roundSurvival: missRs
      });
    }
    targetResults.sort(function (x, y) {
      return targetNames.indexOf(x.name) - targetNames.indexOf(y.name);
    });
    return targetResults;
  }

  function runMonteCarlo(players, draftOrder, rounds, simulations, options) {
    var cfg = normalizeMonteCarloConfig(draftOrder, rounds, simulations, options);
    var teams = cfg.teams;
    var slot = cfg.slot;
    rounds = cfg.rounds;
    simulations = cfg.simulations;
    var currentPick = cfg.currentPick;
    var noiseStd = cfg.noiseStd;
    var draftedSet = cfg.draftedSet;
    var mineSet = cfg.mineSet;
    var rng = cfg.rng;
    var targetNames = resolveMonteCarloTargets(draftOrder, options);

    var built = buildMonteCarloPool(players, targetNames, draftedSet, mineSet);
    var pool = built.pool;
    var unrankedTargets = built.unrankedTargets;
    var missingTargets = built.missingTargets;

    var maxPick = teams * rounds;
    var myPicks = {};
    for (var r = 1; r <= rounds; r++) {
      var pickNo = snakePickNumber(r, slot, teams);
      if (pickNo >= currentPick && pickNo <= maxPick) myPicks[r] = pickNo;
    }

    var perTargetHits = {};
    for (var h = 0; h < targetNames.length; h++) {
      perTargetHits[targetNames[h]] = {};
    }

    for (var sim = 0; sim < simulations; sim++) {
      simulateOneDraft(pool, rng, noiseStd, slot, teams, currentPick, maxPick, targetNames, perTargetHits);
    }

    var targetResults = aggregateMonteCarloResults(pool, targetNames, missingTargets, unrankedTargets, perTargetHits, simulations, rounds, myPicks);

    return {
      simulations: simulations,
      teams: teams,
      rounds: rounds,
      currentPick: currentPick,
      slot: slot,
      noiseStd: noiseStd,
      poolSize: pool.length,
      myPicks: myPicks,
      targets: targetResults
    };
  }

  /**
   * Round-by-round survival probability for a single sleeper target.
   * Estimates P(target still available at my pick in round R) for each
   * requested round (e.g. [3, 4, 5]) via Monte Carlo simulation with
   * normally-distributed ADP noise on the remaining player pool.
   *
   * @param {String|Number} playerId    player name (or master row id)
   * @param {Array|Number}  roundTargets e.g. [3, 4, 5]
   * @param {Number}        simulations  e.g. 500
   * @param {Object}        options     { players (required), teams, slot,
   *                                      currentPick, drafted, mine, noiseStd, seed }
   */
  function roundSurvivalProbabilities(playerId, roundTargets, simulations, options) {
    options = options || {};
    var rows = options.players || [];
    if (!rows.length) return null;

    var row = null;
    for (var i = 0; i < rows.length; i++) {
      var nm = rows[i].name || rows[i].n;
      if (nm === playerId || rows[i].id === playerId) { row = rows[i]; break; }
    }
    if (!row) return null;

    var name = row.name || row.n;
    var rts = Array.isArray(roundTargets) ? roundTargets : [roundTargets];
    var maxRound = 5;
    for (var t = 0; t < rts.length; t++) {
      var rt = parseInt(rts[t], 10);
      if (!isNaN(rt) && rt > maxRound) maxRound = rt;
    }

    var mcOptions = {
      players: rows,
      teams: options.teams,
      slot: options.slot,
      currentPick: options.currentPick,
      drafted: options.drafted,
      mine: options.mine,
      noiseStd: options.noiseStd !== undefined ? options.noiseStd : options.stdDev,
      seed: options.seed
    };

    var res = runMonteCarlo(rows, { targets: [name] }, maxRound, simulations, mcOptions);
    var entry = (res.targets && res.targets[0]) || {
      name: name, id: row.id, adp: null, drafted: false, roundSurvival: {}
    };

    var roundsOut = {};
    for (var r = 0; r < rts.length; r++) {
      var roundNum = parseInt(rts[r], 10);
      roundsOut[roundNum] = (entry.roundSurvival[roundNum] === undefined) ? null : entry.roundSurvival[roundNum];
    }

    return {
      playerId: row.id !== undefined ? row.id : playerId,
      name: name,
      adp: entry.adp,
      drafted: entry.drafted,
      simulations: res.simulations,
      teams: res.teams,
      slot: res.slot,
      currentPick: res.currentPick,
      noiseStd: res.noiseStd,
      myPicks: res.myPicks,
      rounds: roundsOut,
      roundSurvival: entry.roundSurvival
    };
  }

  /** Adds one player to a roster-count object (mutates it); see getRosterCounts for the C -> F rule. */
  function tallyPlayer(counts, positions, limits) {
    counts.total = (counts.total || 0) + 1;
    if (positions.indexOf('C') !== -1 && (positions.length === 1 || positions.indexOf('F') !== -1)) {
      if ((counts.C || 0) < getSlotLimit(limits, 'C', 3)) counts.C = (counts.C || 0) + 1;
      else counts.F = (counts.F || 0) + 1;
    } else {
      positions.forEach(function (posKey) {
        if (counts[posKey] !== undefined) counts[posKey]++;
      });
    }
  }

  /**
   * Tallies my drafted players against roster slots. Pure Centers spill into
   * F once C slots are full; dual C/F players fill C first, then F.
   */
  function getRosterCounts(pickHistory, limits) {
    var counts = { C: 0, F: 0, D: 0, G: 0, total: 0 };
    limits = limits || DEFAULT_ROSTER_LIMITS;
    (pickHistory || []).forEach(function (item) {
      if (item.isMine) tallyPlayer(counts, item.pos || [], limits);
    });
    return counts;
  }

  return {
    normalCDF: normalCDF,
    pSurvive: pSurvive,
    calibrateRoom: calibrateRoom,
    getNextSnakePick: getNextSnakePick,
    getPickDetails: getPickDetails,
    isMyTurn: isMyTurn,
    buildRosterLimits: buildRosterLimits,
    getRosterCounts: getRosterCounts,
    getFlexUsed: getFlexUsed,
    getMustFillGroups: getMustFillGroups,
    getCliffAlert: getCliffAlert,
    getDiminishingMultiplier: getDiminishingMultiplier,
    classifyAction: classifyAction,
    computeDynamicCliffs: computeDynamicCliffs,
    computeTargetTradeoffs: computeTargetTradeoffs,
    getTopMatchup: getTopMatchup,
    evaluateBoard: evaluateBoard,
    planBackToBack: planBackToBack,
    comparePlayersGameTheory: comparePlayersGameTheory,
    findNextAlt: findNextAlt,
    gradeDraft: gradeDraft,
    mulberry32: mulberry32,
    gaussian: gaussian,
    sampleNormalNoise: sampleNormalNoise,
    runMonteCarlo: runMonteCarlo,
    roundSurvivalProbabilities: roundSurvivalProbabilities
  };
});
