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

  /**
   * Standard normal cumulative distribution function (CDF)
   * Abramowitz & Stegun formula 7.1.26 (error < 1.5e-7)
   */
  function normalCDF(x, mean, std) {
    if (!std || std <= 0) std = 7.0;
    if (x === null || x === undefined || isNaN(x)) return 0.5;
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
   * P(Survive) = 1 - NORM.DIST(targetTurn, ADP, std, TRUE)
   */
  function pSurvive(targetPick, adp, std, offset, availableAt) {
    if (!adp || isNaN(adp)) return 0.5;
    std = std || 7.0;
    var mu = adp + (offset || 0);
    var gone = Math.max(0, Math.min(1, 1.0 - normalCDF(targetPick, mu, std)));
    if (availableAt === undefined) return gone;
    // Already on the board at availableAt: condition on that. A player long past
    // his expected slot has shown this room is passing on him.
    var stillHere = 1.0 - normalCDF(availableAt, mu, std);
    if (stillHere < 1e-6) return Math.exp(-Math.max(0, targetPick - availableAt) / std);
    return Math.max(0, Math.min(1, gone / stillHere));
  }

  function rowAdp(r) {
    var v = (r.adp && typeof r.adp === "object")
      ? (r.adp.espn || r.adp.average || r.adp.yahoo || r.adp.fantrax)
      : r.adp;
    return parseFloat(v) || 999;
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
      var r = byName[h.name];
      if (!r) return;
      var adp = rowAdp(r);
      if (adp >= 900) return;
      var d = h.pickNumber - adp;
      var g = (r.pos || r.p || [])[0];
      all.push(d);
      (groups[g] = groups[g] || []).push(d);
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
    slot = parseInt(slot, 10) || 1;
    teams = parseInt(teams, 10) || 8;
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
    teams = parseInt(teams, 10) || 8;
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

  /**
   * Graded Positional Diminishing Returns Curve
   * - Under starter limit: 1.0 (100% utility)
   * - At starter limit (1st bench): 0.85
   * - 1 over limit (2nd bench): 0.65
   * - 2+ over limit (excess): 0.35
   * Multi-position players use the most favorable open slot.
   */
  // Value of a player who only makes the bench, relative to a starter
  var BENCH_VALUE = 0.3;

  /**
   * Starter groups (C/F/D/G) that must be filled with every remaining pick.
   * Once remaining picks <= unfilled starter slots, only those groups matter.
   * Returns null while there is slack, or when the roster size is unknown.
   */
  function getMustFillGroups(counts, limits) {
    if (!limits || !limits.FLEX) return null;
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

  function getDiminishingMultiplier(positions, myRosterCounts, limits) {
    limits = limits || { C: 3, F: 5, D: 4, G: 2 };
    if (!positions || !positions.length) return 1.0;

    // Starter overflow goes to the shared flex pool: UTIL (one skater, full
    // value) then bench (BENCH_VALUE: cover for injuries and byes, but it never
    // scores). Past the whole roster the value collapses. Without FLEX info the
    // old graded discount by overflow count applies.
    var flexTotal = limits.FLEX || 0;
    var flexUsed = getFlexUsed(myRosterCounts, limits);

    // In leagues with C and F slots, all Centers (C) are eligible for Forward (F) slots
    var effectivePositions = positions.slice();
    if (effectivePositions.indexOf('C') !== -1 && effectivePositions.indexOf('F') === -1 && limits.F) {
      effectivePositions.push('F');
    }

    var bestMultiplier = 0.0;
    for (var i = 0; i < effectivePositions.length; i++) {
      var p = effectivePositions[i];
      var count = (myRosterCounts && myRosterCounts[p]) || 0;
      var limit = limits[p] || 4;

      var mult = 1.0;
      if (count < limit) {
        mult = 1.0;
      } else if (flexTotal > 0) {
        if (p !== 'G' && flexUsed < (limits.UTIL || 0)) mult = 1.0;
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

  /** Diminishing-returns multiplier, further crushed for players who cannot fill a must-fill starter slot. */
  function getPositionMultiplier(positions, counts, limits, mustFill) {
    var mult = getDiminishingMultiplier(positions, counts, limits);
    if (mustFill) {
      // Only players who fill an open starter slot still matter
      var fillsOpen = positions.some(function (g) { return mustFill.indexOf(g) !== -1; }) ||
        (positions.indexOf('C') !== -1 && mustFill.indexOf('F') !== -1);
      if (!fillsOpen) mult = Math.min(mult, 0.05);
    }
    return mult;
  }

  /**
   * True when a player has no starter slot left and would land in the open UTIL
   * slot. VORP (measured against his own position's replacement) is not the
   * right value there: UTIL competes with every skater, so he is worth his
   * fantasy points above a replacement-level forward.
   */
  function fillsOnlyUtil(positions, counts, limits) {
    if (!limits || !limits.FLEX || !positions || !positions.length) return false;
    if (getFlexUsed(counts, limits) >= (limits.UTIL || 0)) return false;
    var eligible = positions.slice();
    if (eligible.indexOf('C') !== -1 && eligible.indexOf('F') === -1 && limits.F) eligible.push('F');
    return eligible.every(function (p) {
      return p !== 'G' && ((counts && counts[p]) || 0) >= (limits[p] || 4);
    });
  }

  /** Forward replacement level in fantasy points (FP - VORP is constant per position). */
  function getSkaterReplacement(rows) {
    var repl = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var pos = r.pos || r.p || [];
      var v = r.vorp !== undefined ? r.vorp : r.rawVorp;
      if (!r.fp || v === undefined || (pos.indexOf('F') === -1 && pos.indexOf('C') === -1)) continue;
      if (repl === null || r.fp - v > repl) repl = r.fp - v;
    }
    return repl;
  }

  /** Value of a player for my roster now: VORP, or FP over a forward when he would only fill UTIL. */
  function valueForRoster(positions, rawVorp, fp, counts, limits, mustFill, skaterRepl) {
    var base = rawVorp;
    if (skaterRepl !== null && skaterRepl !== undefined && fp && fillsOnlyUtil(positions, counts, limits)) {
      var utilValue = fp - skaterRepl;
      base = rawVorp >= 0 ? Math.max(0, Math.min(rawVorp, utilValue)) : rawVorp;
    }
    return applyMultiplier(base, getPositionMultiplier(positions, counts, limits, mustFill));
  }

  // A discount only ever lowers value: scaling a negative VORP toward zero would reward it
  function applyMultiplier(rawVorp, mult) {
    return rawVorp >= 0 ? rawVorp * mult : rawVorp;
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
      dynamicCliffMap[pl.name] = maxCliff > 0 ? maxCliff : (pl.dropoff || 0);
    }
    return dynamicCliffMap;
  }

  /**
   * Back-to-back picks (snake turn): nobody picks between my two selections, so
   * they are one decision. Scores every pair among the most urgent candidates as
   *   EV = V(first) + V(second | first) + E[best player still there at my next turn]
   * where the last term is the survival-weighted best of the pool left after
   * both picks, re-priced for the roster those two picks create (taking two
   * defensemen makes a third worth less). Row survival is already measured to
   * that next turn. Returns the best pair plus the runner-up, or null.
   */
  function planBackToBack(availableRows, rosterCounts, rosterLimits, skaterRepl) {
    var mustFill = getMustFillGroups(rosterCounts, rosterLimits);
    var candidates = availableRows.slice().sort(function (a, b) {
      return b.urgencyScore - a.urgencyScore;
    }).slice(0, 16);
    if (candidates.length < 2) return null;
    var pool = availableRows.slice().sort(function (a, b) {
      return b.rawVorp - a.rawVorp;
    }).slice(0, 40);

    function counted(counts, players) {
      var c = {};
      for (var k in counts) c[k] = counts[k];
      players.forEach(function (p) { tallyPlayer(c, p.pos || [], rosterLimits); });
      return c;
    }
    function valueOf(p, counts) {
      return valueForRoster(p.pos || [], p.rawVorp, p.fp, counts, rosterLimits, getMustFillGroups(counts, rosterLimits), skaterRepl);
    }
    function expectedNext(taken, counts) {
      var left = pool.filter(function (p) { return taken.indexOf(p) === -1; })
        .map(function (p) { return { v: valueOf(p, counts), s: p.survivalProb }; })
        .sort(function (a, b) { return b.v - a.v; }).slice(0, 12);
      var expected = 0;
      var mass = 1.0;
      for (var i = 0; i < left.length; i++) {
        expected += mass * left[i].s * left[i].v;
        mass *= (1.0 - left[i].s);
      }
      return left.length ? expected + mass * left[left.length - 1].v : expected;
    }

    var plans = [];
    for (var i = 0; i < candidates.length; i++) {
      for (var j = i + 1; j < candidates.length; j++) {
        var a = candidates[i];
        var b = candidates[j];
        var after = counted(rosterCounts, [a, b]);
        var aFirst = a.adjVorp + valueOf(b, counted(rosterCounts, [a]));
        var bFirst = b.adjVorp + valueOf(a, counted(rosterCounts, [b]));
        var bothNow = Math.max(aFirst, bFirst);
        plans.push({
          first: aFirst >= bFirst ? a : b,
          second: aFirst >= bFirst ? b : a,
          ev: bothNow + expectedNext([a, b], after)
        });
      }
    }
    plans.sort(function (x, y) { return y.ev - x.ev; });
    var best = plans[0];
    best.runnerUp = plans[1] || null;
    return best;
  }

  /**
   * Step-by-Step Decision Protocol on the Clock
   */
  function evaluateBoard(rows, options) {
    var currentPick = options.currentPick || 1;
    var slot = options.slot || 8;
    var teams = options.teams || 8;
    var stdDev = options.stdDev || 7.0;
    var draftedSet = options.drafted || {};
    var mineSet = options.mine || {};
    var rosterCounts = options.rosterCounts || { C: 0, LW: 0, RW: 0, D: 0, G: 0 };
    var rosterLimits = options.rosterLimits || { C: 3, F: 5, D: 4, G: 2 };

    // Total picks are known when the roster size is (starters + flex pool)
    var rosterSize = rosterLimits.FLEX
      ? (rosterLimits.C || 0) + (rosterLimits.F || 0) + (rosterLimits.D || 0) + (rosterLimits.G || 0) + rosterLimits.FLEX
      : 0;
    var totalPicks = rosterSize * teams;
    var draftComplete = totalPicks > 0 && currentPick > totalPicks;

    var onTheClock = !draftComplete && isMyTurn(currentPick, slot, teams);
    var targetTurn = onTheClock
      ? getNextSnakePick(currentPick + 1, slot, teams)
      : getNextSnakePick(currentPick, slot, teams);

    var picksUntilTurn = onTheClock ? 0 : Math.max(0, targetTurn - currentPick);

    // Initial pass: identify available players for dynamic cliff calculation
    var rawAvailable = [];
    for (var rIdx = 0; rIdx < rows.length; rIdx++) {
      var rowItem = rows[rIdx];
      var pName = rowItem.name || rowItem.n;
      if (!mineSet[pName] && !draftedSet[pName]) {
        rawAvailable.push({
          id: rowItem.id !== undefined ? rowItem.id : rIdx,
          name: pName,
          pos: rowItem.pos || rowItem.p || [],
          rawVorp: rowItem.vorp !== undefined ? rowItem.vorp : (rowItem.rawVorp || 0),
          dropoff: rowItem.dropoff || 0
        });
      }
    }

    var dynamicCliffs = computeDynamicCliffs(rawAvailable);

    var evaluatedRows = [];
    var availableRows = [];

    var mustFill = getMustFillGroups(rosterCounts, rosterLimits);
    var skaterRepl = getSkaterReplacement(rows);
    var calibration = options.pickHistory ? calibrateRoom(options.pickHistory, rows) : null;

    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var name = r.name || r.n;
      var isMine = !!mineSet[name];
      var isDrafted = isMine || !!draftedSet[name];

      var adpNum = rowAdp(r);
      var posArray = r.pos || r.p || [];
      var room = calibration ? (calibration.byPos[posArray[0]] || calibration.all) : null;
      var surv = isDrafted ? 0 : (room
        ? pSurvive(targetTurn, adpNum, room.sd, room.mean, currentPick)
        : pSurvive(targetTurn, adpNum, stdDev));
      var mult = getPositionMultiplier(posArray, rosterCounts, rosterLimits, mustFill);
      var rawVorp = r.vorp !== undefined ? r.vorp : (r.rawVorp || 0);
      var adjVorp = valueForRoster(posArray, rawVorp, r.fp, rosterCounts, rosterLimits, mustFill, skaterRepl);

      // Use dynamic cliff if available, else static dropoff
      var drop = (!isDrafted && dynamicCliffs[name] !== undefined)
        ? dynamicCliffs[name]
        : (r.dropoff !== undefined ? r.dropoff : 0);

      var cliff = getCliffAlert(drop);
      var action = classifyAction(isDrafted, isMine, surv, drop);
      var adpDelta = (adpNum < 900 && r.rank) ? (adpNum - r.rank) : 0;

      // Continuous urgency score: Intrinsic Value * (1 + Urgency) + Cliff * Urgency
      var urgency = 1.0 - surv;
      var urgencyScore = adjVorp * (1.0 + 0.6 * urgency) + (drop * urgency * 0.4);

      var evalRow = {
        id: r.id !== undefined ? r.id : i,
        name: name,
        team: r.team || r.t || "",
        pos: posArray,
        posLabel: r.posLabel || posArray.join("/"),
        age: r.age,
        adp: adpNum < 900 ? adpNum : null,
        adpDelta: adpDelta,
        rawVorp: rawVorp,
        adjVorp: adjVorp,
        dropoff: drop,
        cliffAlert: cliff,
        survivalProb: surv,
        action: action,
        isDrafted: isDrafted,
        isMine: isMine,
        tier: r.tier || 1,
        rank: r.rank || (i + 1),
        isDiminished: mult < 1.0,
        urgencyScore: urgencyScore,
        fp: r.fp || 0,
        fpg: r.fpg || 0
      };

      evaluatedRows.push(evalRow);
      if (!isDrafted) {
        availableRows.push(evalRow);
      }
    }

    // Step 1: Automated Game Theory Multi-Candidate Trade-Off Analysis
    var gtData = computeTargetTradeoffs(availableRows, targetTurn, stdDev);
    for (var g = 0; g < availableRows.length; g++) {
      var avRow = availableRows[g];
      avRow.gtTradeoff = (gtData && gtData.tradeoffs) ? gtData.tradeoffs[avRow.name] : null;
    }

    // Step 2: Red Alerts (MUST REACH Cliff)
    var redAlerts = availableRows.filter(function (p) {
      return p.action === "MUST REACH (Cliff)" && !p.isDiminished;
    });

    // Step 3: Safe Sleepers
    var waitSafePlayers = availableRows.filter(function (p) {
      return p.action === "WAIT (ADP Safe)" && p.adjVorp >= 15;
    }).sort(function (a, b) {
      return b.adjVorp - a.adjVorp;
    });

    // Step 4: Rank Shortlist according to 2-Round EV & Decision Protocol
    // Safe players are normally left for later, but not when one is worth more
    // than everything urgent: deferring him forever is how a team ends the
    // draft without a goalie while burning picks on replacement-level players.
    var bestUrgentVorp = -Infinity;
    availableRows.forEach(function (p) {
      if (p.action !== "WAIT (ADP Safe)" && p.adjVorp > bestUrgentVorp) bestUrgentVorp = p.adjVorp;
    });
    var shortlistCandidates = availableRows.filter(function (p) {
      return p.action !== "WAIT (ADP Safe)" || p.adjVorp > bestUrgentVorp;
    });
    // Players with no open slot (a third goalie, a seventh D once UTIL is used)
    // are bench-only, and a D whose UTIL value is nil adds nothing: keep both off the list while anyone useful remains.
    var usefulCandidates = shortlistCandidates.filter(function (p) { return !p.isDiminished && p.adjVorp > 0; });
    if (usefulCandidates.length) shortlistCandidates = usefulCandidates;

    // A strict total order on a precomputed key. (The earlier chain of thresholded
    // tie-breaks was not transitive, so near-ties could sort differently
    // depending on input order.) Order: decisive 2-round EV edge (>= 2.0 pts),
    // then composite score (EV2 + expected cliff loss), then VORP, then name.
    shortlistCandidates.forEach(function (c) {
      var gtAdv = (c.gtTradeoff && typeof c.gtTradeoff.netGain === "number") ? c.gtTradeoff.netGain : 0;
      c._decisive = gtAdv >= 2.0 ? 1 : 0;
      c._score = (c.gtTradeoff && c.gtTradeoff.ev2 ? c.gtTradeoff.ev2 : c.adjVorp) + (1.0 - c.survivalProb) * c.dropoff;
    });

    shortlistCandidates.sort(function (a, b) {
      if (a._decisive !== b._decisive) return b._decisive - a._decisive;
      if (a._score !== b._score) return b._score - a._score;
      if (a.adjVorp !== b.adjVorp) return b.adjVorp - a.adjVorp;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });

    shortlistCandidates.forEach(function (c) { delete c._decisive; delete c._score; });

    var shortlist = shortlistCandidates.slice(0, 8);

    var pair = null;
    if (onTheClock && isMyTurn(currentPick + 1, slot, teams) && (!totalPicks || currentPick + 1 <= totalPicks)) {
      pair = planBackToBack(availableRows, rosterCounts, rosterLimits, skaterRepl);
      if (pair) {
        shortlist = [pair.first, pair.second].concat(shortlistCandidates.filter(function (c) {
          return c !== pair.first && c !== pair.second;
        })).slice(0, 8);
      }
    }

    // Live directions
    var liveProtocol = {
      step: 1,
      alertType: "info",
      headline: "",
      subtext: "",
      bestPick: shortlist[0] || null,
      onTheClock: onTheClock,
      currentPick: currentPick,
      targetTurn: targetTurn,
      picksUntilTurn: picksUntilTurn,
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
          ". " + (targetTurn - currentPick - 2) + " picks pass before your next turn (#" + targetTurn + ").";
      } else if (shortlist.length > 0 && shortlist[0].gtTradeoff && shortlist[0].gtTradeoff.netGain >= 2.0) {
        liveProtocol.alertType = "turn";
        liveProtocol.step = 3;
        liveProtocol.headline = "🎯 GAME THEORY PICK: Draft " + shortlist[0].name + " (" + shortlist[0].posLabel + ")";
        liveProtocol.subtext = shortlist[0].gtTradeoff.advice;
      } else if (redAlerts.length > 0) {
        liveProtocol.alertType = "critical";
        liveProtocol.step = 1;
        liveProtocol.headline = "🚨 CRITICAL CLIFF DETECTED: MUST REACH NOW";
        liveProtocol.subtext = redAlerts[0].gtTradeoff ? redAlerts[0].gtTradeoff.advice : (redAlerts[0].name + " (" + redAlerts[0].posLabel + ") sits atop a +" +
          redAlerts[0].dropoff.toFixed(1) + " VORP cliff with only " + (redAlerts[0].survivalProb * 100).toFixed(0) +
          "% odds to reach your next pick (#" + targetTurn + "). Passing forfeits irreplaceable value.");
      } else if (shortlist.length > 0 && shortlist[0].action === "NOW OR NEVER") {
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

    if (draftComplete) {
      liveProtocol.alertType = "info";
      liveProtocol.headline = "✅ Draft complete";
      liveProtocol.subtext = "All " + totalPicks + " picks are in. Open the Draft Report for your grade.";
      liveProtocol.picksUntilTurn = 0;
    }

    var topMatchup = getTopMatchup(availableRows, targetTurn, stdDev);

    return {
      draftComplete: draftComplete,
      allRows: evaluatedRows,
      availableRows: availableRows,
      shortlist: shortlist,
      redAlerts: redAlerts,
      waitSafePlayers: waitSafePlayers.slice(0, 5),
      liveProtocol: liveProtocol,
      topMatchup: topMatchup,
      onTheClock: onTheClock,
      targetTurn: targetTurn,
      currentPick: currentPick,
      picksUntilTurn: picksUntilTurn,
      pair: pair,
      calibration: calibration
    };
  }

  /**
   * Generalized EVONA Head-to-Head Trade-Off Evaluator
   * Fully accounts for cross-positional alternatives and dual survival odds:
   * EV(Pick B) = VORP(B) + P(A)*VORP(A) + (1-P(A))*VORP(A')
   * EV(Pick A) = VORP(A) + P(B)*VORP(B) + (1-P(B))*VORP(B')
   */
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

  function comparePlayersGameTheory(playerA, playerB, nextAltA, nextAltB, targetTurn, stdDev, availableRows) {
    if (!playerA || !playerB) return null;
    stdDev = stdDev || 7.0;

    if (availableRows) {
      nextAltA = nextAltA || findNextAlt(availableRows, playerA, [playerB.name]);
      nextAltB = nextAltB || findNextAlt(availableRows, playerB, [playerA.name]);
    }

    var vorpA = playerA.adjVorp || playerA.rawVorp || playerA.vorp || 0;
    var vorpB = playerB.adjVorp || playerB.rawVorp || playerB.vorp || 0;

    var altVorpA = nextAltA
      ? (nextAltA.adjVorp || nextAltA.rawVorp || 0)
      : Math.max(0, vorpA - (playerA.dropoff || 10));

    var altVorpB = nextAltB
      ? (nextAltB.adjVorp || nextAltB.rawVorp || 0)
      : Math.max(0, vorpB - (playerB.dropoff || 10));

    var lossA = Math.max(0.1, vorpA - altVorpA);
    var lossB = Math.max(0.1, vorpB - altVorpB);

    var adpA = playerA.adp || 100;
    var adpB = playerB.adp || 100;

    var pA = typeof playerA.survivalProb === "number" ? playerA.survivalProb : pSurvive(targetTurn, adpA, stdDev);
    var pB = typeof playerB.survivalProb === "number" ? playerB.survivalProb : pSurvive(targetTurn, adpB, stdDev);

    // Option 1: Pick B now, gamble on A reaching your next turn
    var evOption1 = vorpB + (pA * vorpA) + ((1.0 - pA) * altVorpA);

    // Option 2: Pick A now, gamble on B reaching your next turn (usually pB ~ 0 if imminent)
    var evOption2 = vorpA + (pB * vorpB) + ((1.0 - pB) * altVorpB);

    var deltaEV = evOption1 - evOption2;
    var waitOnA = deltaEV >= 0;

    var threshold = lossA > 0 ? (lossB / lossA) : 1.0;

    var verdict = waitOnA
      ? "EXPLOIT MARKET: Take " + playerB.name + " now. Wait on " + playerA.name + " (ΔEV: +" + deltaEV.toFixed(1) + " pts, " + (pA * 100).toFixed(0) + "% survival)."
      : "LOCK IN VALUE: Draft " + playerA.name + " now. Do not gamble on ADP (ΔEV: +" + Math.abs(deltaEV).toFixed(1) + " pts for Option 2).";

    return {
      playerA: playerA,
      playerB: playerB,
      lossA: lossA,
      lossB: lossB,
      pSurviveA: pA,
      pSurviveB: pB,
      threshold: threshold,
      evOption1: evOption1,
      evOption2: evOption2,
      deltaEV: deltaEV,
      waitOnA: waitOnA,
      verdict: verdict
    };
  }

  /**
   * Evaluates Game Theory Trade-Offs automatically across all available targets.
   * Compares each candidate against the board's top VORP anchor (pTop) or the top challenger.
   */
  function computeTargetTradeoffs(availableRows, targetTurn, stdDev) {
    if (!availableRows || !availableRows.length) return { tradeoffs: {}, pTop: null, pChallenger: null, bestGTCandidate: null, topNetGain: -999 };
    stdDev = stdDev || 7.0;

    var sorted = availableRows.slice().sort(function (a, b) {
      return b.adjVorp - a.adjVorp;
    });

    var pTop = sorted[0];
    if (!pTop) return { tradeoffs: {}, pTop: null, pChallenger: null, bestGTCandidate: null, topNetGain: -999 };

    // Identify top cliff / urgency challenger among top 15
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
    if (!pChallenger && sorted.length > 1) {
      pChallenger = sorted[1];
    }

    var tradeoffs = {};
    var topNetGain = -999;
    var bestGTCandidate = null;

    for (var j = 0; j < availableRows.length; j++) {
      var cand = availableRows[j];
      var isTop = (cand.name === pTop.name);
      var refPlayer = isTop ? pChallenger : pTop;

      var netGain = 0;
      var ev2 = cand.adjVorp;
      var cmp = null;

      if (refPlayer) {
        var cmpPlayerA = isTop ? pTop : pTop;
        var cmpPlayerB = isTop ? pChallenger : cand;
        cmp = comparePlayersGameTheory(cmpPlayerA, cmpPlayerB, null, null, targetTurn, stdDev, availableRows);

        if (cmp) {
          if (isTop) {
            // Picking pTop gives evOption2; net gain over challenger is -cmp.deltaEV
            ev2 = cmp.evOption2;
            netGain = -cmp.deltaEV;
          } else {
            // Picking candidate gives evOption1; net gain over pTop is cmp.deltaEV
            ev2 = cmp.evOption1;
            netGain = cmp.deltaEV;
          }
        }
      }

      if (!isTop && netGain > topNetGain) {
        topNetGain = netGain;
        bestGTCandidate = cand;
      }

      // Format plain-English advice & badge
      var badgeText = "";
      var badgeClass = "";
      var advice = "";

      var survPct = (cand.survivalProb * 100).toFixed(0) + "%";
      var cliffText = cand.dropoff > 0 ? ("+" + cand.dropoff.toFixed(1)) : "0.0";

      if (!isTop && netGain >= 2.0) {
        badgeText = "🏆 GT WINNER (+" + netGain.toFixed(1) + " EV)";
        badgeClass = "badge-gt-winner";
        advice = "Locks in " + cliffText + " " + cand.posLabel + " cliff. " + pTop.name +
          " (" + (pTop.survivalProb * 100).toFixed(0) + "% surv) is likely to slide to Turn #" + targetTurn +
          " (+" + netGain.toFixed(1) + " net EV advantage over drafting " + pTop.name + " now).";
      } else if (isTop) {
        if (pChallenger && netGain < -2.0) {
          badgeText = "🛡️ SAFE TO WAIT (" + survPct + " Surv)";
          badgeClass = "badge-wait";
          advice = pTop.name + " has " + survPct + " survival to Turn #" + targetTurn + " with a small " + cliffText +
            " cliff. Prioritizing " + pChallenger.name + " locks in their +" + pChallenger.dropoff.toFixed(1) +
            " cliff with +" + Math.abs(netGain).toFixed(1) + " net EV gain.";
        } else {
          badgeText = "🏆 TOP VALUE (VORP " + cand.adjVorp.toFixed(1) + ")";
          badgeClass = "badge-gt-winner";
          advice = "Locks in dominant overall board value (" + cand.adjVorp.toFixed(1) + " VORP). Miss him now and he will not survive to Turn #" + targetTurn + ".";
        }
      } else if (cand.action === "MUST REACH (Cliff)") {
        badgeText = "🚨 MUST REACH (" + cliffText + " Cliff)";
        badgeClass = "badge-must-reach";
        advice = "Critical cliff: only " + survPct + " survival to Turn #" + targetTurn + " with a " + cliffText +
          " dropoff. Passing forfeits irreplaceable tier value at " + cand.posLabel + ".";
      } else if (cand.action === "NOW OR NEVER") {
        badgeText = "⚡ NOW OR NEVER";
        badgeClass = "badge-now-or-never";
        advice = "High snipe risk: only " + survPct + " survival to Turn #" + targetTurn + ". Draft now if prioritizing " + cand.posLabel + " before opponents strike.";
      } else if (cand.survivalProb > 0.65) {
        badgeText = "🛡️ SAFE SLEEPER (" + survPct + " Surv)";
        badgeClass = "badge-wait";
        advice = "High survival (" + survPct + " to Turn #" + targetTurn + "). Let fall to your next turn; drafting now forfeits urgent cliff value.";
      } else {
        badgeText = "🎯 SOLID TARGET (" + cand.adjVorp.toFixed(1) + " VORP)";
        badgeClass = "badge-target";
        advice = "Steady " + cand.adjVorp.toFixed(1) + " VORP at " + cand.posLabel + ". Moderate survival (" + survPct + ") to Turn #" + targetTurn + ".";
      }

      // Always say who the advice is about (the banner shows it without the row)
      if (advice.indexOf(cand.name) !== 0) {
        advice = cand.name + " (" + cand.posLabel + "): " + advice;
      }

      tradeoffs[cand.name] = {
        name: cand.name,
        ev2: ev2,
        netGain: netGain,
        vsPlayer: refPlayer ? refPlayer.name : "",
        vsPos: refPlayer ? refPlayer.posLabel : "",
        vsSurv: refPlayer ? refPlayer.survivalProb : 0,
        badgeText: badgeText,
        badgeClass: badgeClass,
        advice: advice,
        cmp: cmp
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
  function getTopMatchup(availableRows, targetTurn, stdDev) {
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
  function gradeDraft(pickHistory, players, options) {
    options = options || {};
    var rosterLimits = options.rosterLimits || { C: 3, F: 5, D: 4, G: 2 };
    if (!pickHistory) pickHistory = [];
    if (!players) players = [];

    /* Player lookup by name */
    var byName = {};
    for (var i = 0; i < players.length; i++) {
      var pl = players[i];
      var nm = pl.name || pl.n;
      if (!nm) continue;
      var adpVal = (pl.adp && typeof pl.adp === "object")
        ? (pl.adp.yahoo || pl.adp.average || pl.adp.fantrax)
        : pl.adp;
      var adpNum = parseFloat(adpVal) || 999;
      var posArr = pl.pos || pl.p || [];
      byName[nm] = {
        name: nm,
        vorp: pl.vorp !== undefined ? pl.vorp : (pl.rawVorp || 0),
        adp: adpNum,
        pos: posArr,
        posLabel: pl.posLabel || posArr.join("/")
      };
    }

    /* Expected board: every player with a usable ADP, ordered by ADP */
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

    /* Grade every recorded pick */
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

    var totalSurplus = totalCaptured - totalExpected;
    var picksCount = myPicks.length;
    var avgSurplus = picksCount ? totalSurplus / picksCount : 0;
    var captureRatio = totalExpected > 0 ? totalCaptured / totalExpected : null;

    /* Letter grade from capture ratio (captured / expected) */
    var grade = null;
    var gradeLabel = "No picks recorded";
    if (picksCount > 0 && captureRatio !== null) {
      if (captureRatio >= 1.05) { grade = "A"; gradeLabel = "Elite draft - beat the board"; }
      else if (captureRatio >= 0.95) { grade = "B"; gradeLabel = "Solid draft - at or above expectation"; }
      else if (captureRatio >= 0.88) { grade = "C"; gradeLabel = "Average draft - roughly ADP-fair"; }
      else if (captureRatio >= 0.78) { grade = "D"; gradeLabel = "Below expectation - too many reaches"; }
      else { grade = "F"; gradeLabel = "Poor draft - significant value left behind"; }
    }

    /* Best value steals across the entire draft, ranked by ADP Delta.
     * Tiebreak on captured VORP so ordering is deterministic. */
    var steals = picks
      .filter(function (x) { return x.adpDelta > 0; })
      .sort(function (a, b) { return (b.adpDelta - a.adpDelta) || (b.vorp - a.vorp); })
      .slice(0, 10);


    /* Positional balance of my roster (mirrors app.js flex logic:
     * C-only and dual C,F players fill C first, then flex to F). */
    var counts = { C: 0, F: 0, D: 0, G: 0 };
    for (var m = 0; m < myPicks.length; m++) {
      var mp = myPicks[m];
      var positions = mp.pos || [];
      if (!positions.length) continue;
      if (positions.length === 1 && positions[0] === "C") {
        if (counts.C < (rosterLimits.C || 3)) counts.C++;
        else counts.F++;
      } else if (positions.indexOf("C") !== -1 && positions.indexOf("F") !== -1) {
        if (counts.C < (rosterLimits.C || 3)) counts.C++;
        else counts.F++;
      } else {
        for (var q = 0; q < positions.length; q++) {
          if (counts[positions[q]] !== undefined) counts[positions[q]]++;
        }
      }
    }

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
      if (bCount === 0) { status = "EMPTY (critical)"; hasEmpty = true; }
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
      graded: picksCount > 0,
      picks: picks,
      myPicks: myPicks,
      summary: {
        totalCapturedVorp: totalCaptured,
        totalExpectedVorp: totalExpected,
        totalSurplus: totalSurplus,
        picksCount: picksCount,
        avgSurplusPerPick: avgSurplus,
        captureRatio: captureRatio,
        grade: grade,
        gradeLabel: gradeLabel
      },
      steals: steals,
      positionalBalance: {
        counts: counts,
        slots: balanceSlots,
        fillRatio: fillRatio,
        verdict: balanceVerdict
      }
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
    var s = (std === undefined || std === null || std <= 0) ? 7.0 : std;
    return mean + gaussian(rng) * s;
  }

  function resolveAdpValue(row) {
    var adpVal = (row.adp && typeof row.adp === "object")
      ? (row.adp.yahoo || row.adp.average || row.adp.fantrax)
      : row.adp;
    var adpNum = parseFloat(adpVal);
    return isNaN(adpNum) ? null : adpNum;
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
  function runMonteCarlo(players, draftOrder, rounds, simulations, options) {
    options = options || {};
    var cfg = (draftOrder && typeof draftOrder === "object") ? draftOrder : {};

    var teams = parseInt(cfg.teams || draftOrder, 10) || 8;
    var slot = parseInt(cfg.slot || options.slot, 10) || 1;
    rounds = parseInt(rounds, 10) || 10;
    simulations = Math.max(1, parseInt(simulations, 10) || 500);
    var currentPick = parseInt(cfg.currentPick || options.currentPick, 10) || 1;
    var noiseStd = parseFloat(
      (cfg.noiseStd !== undefined ? cfg.noiseStd : undefined) ||
      (options.noiseStd !== undefined ? options.noiseStd : undefined) ||
      (cfg.stdDev !== undefined ? cfg.stdDev : undefined) ||
      (options.stdDev !== undefined ? options.stdDev : undefined)
    );
    if (isNaN(noiseStd) || noiseStd <= 0) noiseStd = 7.0;

    var draftedSet = cfg.drafted || options.drafted || {};
    var mineSet = cfg.mine || options.mine || {};
    var seed = (cfg.seed !== undefined) ? cfg.seed : options.seed;
    var rng = (seed !== undefined && seed !== null) ? mulberry32(seed) : Math.random;

    /* Targets: array of player names or ids */
    var requestedTargets = cfg.targets || options.targets || [];
    if (!Array.isArray(requestedTargets)) requestedTargets = [requestedTargets];
    var targetNames = [];
    for (var t = 0; t < requestedTargets.length; t++) {
      var reqName = (requestedTargets[t] && typeof requestedTargets[t] === "object")
        ? (requestedTargets[t].name || requestedTargets[t].n)
        : requestedTargets[t];
      if (reqName && targetNames.indexOf(reqName) === -1) targetNames.push(reqName);
    }

    /* Build the pool of REMAINING players (drafted & mine excluded) */
    var rows = players || [];
    var pool = [];
    var nameSet = {};
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var name = row.name || row.n;
      if (!name || nameSet[name]) continue;
      nameSet[name] = true;

      var adp = resolveAdpValue(row);
      if (adp === null) continue;
      if (draftedSet[name] || mineSet[name]) continue;

      pool.push({
        name: name,
        id: row.id !== undefined ? row.id : i,
        adp: adp,
        vorp: row.vorp !== undefined ? row.vorp : (row.rawVorp || 0),
        pos: row.pos || row.p || [],
        isTarget: targetNames.indexOf(name) !== -1
      });
    }

    /* Targets missing from the pool (already drafted / mine) */
    var missingTargets = [];
    for (var m = 0; m < targetNames.length; m++) {
      var found = false;
      for (var f = 0; f < pool.length; f++) {
        if (pool[f].isTarget && pool[f].name === targetNames[m]) { found = true; break; }
      }
      if (!found) missingTargets.push(targetNames[m]);
    }

    var maxPick = teams * rounds;
    var myPicks = {};
    for (var r = 1; r <= rounds; r++) {
      var pickNo = snakePickNumber(r, slot, teams);
      if (pickNo >= currentPick && pickNo <= maxPick) myPicks[r] = pickNo;
    }

    var n = pool.length;
    var nadp = new Float64Array(n);
    var taken = new Uint8Array(n);
    var order = new Int32Array(n);
    var perTargetHits = {};
    for (var h = 0; h < targetNames.length; h++) {
      perTargetHits[targetNames[h]] = {};
    }

    for (var sim = 0; sim < simulations; sim++) {
      /* 1. Sample noisy ADPs: N(base ADP, noiseStd^2), clamped to >= 1 */
      for (var a = 0; a < n; a++) {
        nadp[a] = Math.max(1, sampleNormalNoise(pool[a].adp, noiseStd, rng));
        taken[a] = 0;
      }

      /* 2. Rebuild the board: every drafter takes the best available
       *    player according to their own noisy ADP observation. */
      for (var o = 0; o < n; o++) order[o] = o;
      Array.prototype.sort.call(order, function (x, y) {
        var d = nadp[x] - nadp[y];
        if (d !== 0) return d;
        d = pool[x].adp - pool[y].adp;
        if (d !== 0) return d;
        return pool[y].vorp - pool[x].vorp;
      });

      /* 3. Walk the draft from currentPick to the final pick */
      var head = 0;
      var simTaken = {};
      var takenTargets = 0;
      for (var pick = currentPick; pick <= maxPick; pick++) {
        var details = getPickDetails(pick, teams);
        if (details.ownerSlot === slot) {
          /* My turn: record which targets are still on the board, then
           * proxy-pick the best available NON-target (I am waiting on the
           * sleeper, so I never draft the target myself in the sim). */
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

    /* 4. Aggregate survival probabilities per target per round */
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
    for (var mi = 0; mi < missingTargets.length; mi++) {
      var missRs = {};
      for (var mr = 1; mr <= rounds; mr++) missRs[mr] = 0;
      targetResults.push({
        name: missingTargets[mi],
        id: null,
        adp: null,
        pos: [],
        drafted: true,
        roundSurvival: missRs
      });
    }
    targetResults.sort(function (x, y) {
      return targetNames.indexOf(x.name) - targetNames.indexOf(y.name);
    });

    return {
      simulations: simulations,
      teams: teams,
      rounds: rounds,
      currentPick: currentPick,
      slot: slot,
      noiseStd: noiseStd,
      poolSize: n,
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
      if (counts.C < (limits.C || 3)) counts.C++;
      else counts.F++;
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
    limits = limits || { C: 3, F: 5, D: 4, G: 2 };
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
