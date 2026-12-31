(function (global) {
  'use strict';

  // Completely independent layer-by-layer Set-based verification oracle.
  // Never calls RESQ.planner or imports production BFS, offsets, or ranking.
  var RESQ_TEST = global.RESQ_TEST = global.RESQ_TEST || {};

  var STATE_UNKNOWN = 0;
  var STATE_WALL = 1;
  var STATE_OPEN = 2;
  var STATE_PERSON = 3;

  function isPassable(state) {
    return state === STATE_OPEN || state === STATE_PERSON;
  }

  function packKey(x, y, width) {
    return y * width + x;
  }

  function oracleNeighbours(x, y, width, height) {
    var out = [];
    if (y - 1 >= 0) out.push([x, y - 1]);
    if (x + 1 < width) out.push([x + 1, y]);
    if (y + 1 < height) out.push([x, y + 1]);
    if (x - 1 >= 0) out.push([x - 1, y]);
    return out;
  }

  // Layer-by-layer shortest path distances using Sets.
  function layerDistances(knownMap, width, height, startX, startY) {
    var distances = new Map();
    if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
      return distances;
    }
    var startKey = packKey(startX, startY, width);
    if (!isPassable(knownMap[startKey])) {
      return distances;
    }

    var currentLayer = new Set([startKey]);
    distances.set(startKey, 0);
    var depth = 0;

    while (currentLayer.size > 0) {
      var nextLayer = new Set();
      depth += 1;
      currentLayer.forEach(function (cellKey) {
        var cx = cellKey % width;
        var cy = (cellKey - cx) / width;
        var nbs = oracleNeighbours(cx, cy, width, height);
        for (var i = 0; i < nbs.length; i += 1) {
          var nx = nbs[i][0];
          var ny = nbs[i][1];
          var nk = packKey(nx, ny, width);
          if (!distances.has(nk) && isPassable(knownMap[nk])) {
            distances.set(nk, depth);
            nextLayer.add(nk);
          }
        }
      });
      currentLayer = nextLayer;
    }
    return distances;
  }

  function analyzeFrontiers(knownMap, width, height, rx, ry, hx, hy, charge) {
    var fromHome = layerDistances(knownMap, width, height, hx, hy);
    var fromRobot = layerDistances(knownMap, width, height, rx, ry);
    var bestSafe = null;
    var bestRejected = null;
    var totalReachable = 0;
    var safeCount = 0;

    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        var key = packKey(x, y, width);
        if (!isPassable(knownMap[key])) continue;
        if (!fromHome.has(key) || !fromRobot.has(key)) continue;

        var nbs = oracleNeighbours(x, y, width, height);
        var bordersUnknown = false;
        for (var ni = 0; ni < nbs.length; ni += 1) {
          if (knownMap[packKey(nbs[ni][0], nbs[ni][1], width)] === STATE_UNKNOWN) {
            bordersUnknown = true;
            break;
          }
        }
        if (!bordersUnknown) continue;

        totalReachable += 1;
        var outDist = fromRobot.get(key);
        var backDist = fromHome.get(key);
        var cost = outDist + backDist + 1;
        var item = { id: key, x: x, y: y, outDist: outDist, backDist: backDist, required: cost };

        if (cost <= charge) {
          safeCount += 1;
          if (
            !bestSafe ||
            outDist < bestSafe.outDist ||
            (outDist === bestSafe.outDist && backDist < bestSafe.backDist) ||
            (outDist === bestSafe.outDist && backDist === bestSafe.backDist && key < bestSafe.id)
          ) {
            bestSafe = item;
          }
        } else if (
          !bestRejected ||
          cost < bestRejected.required ||
          (cost === bestRejected.required && outDist < bestRejected.outDist) ||
          (cost === bestRejected.required && outDist === bestRejected.outDist && backDist < bestRejected.backDist) ||
          (cost === bestRejected.required && outDist === bestRejected.outDist && backDist === bestRejected.backDist && key < bestRejected.id)
        ) {
          bestRejected = item;
        }
      }
    }

    return {
      totalReachable: totalReachable,
      safeCount: safeCount,
      bestSafe: bestSafe,
      bestRejected: bestRejected
    };
  }

  function sweepPublicWorld(world) {
    var width = world.width;
    var height = world.height;
    var discovered = new Uint8Array(width * height);
    var visited = new Set();
    var ex = world.entrance.x;
    var ey = world.entrance.y;
    var eKey = packKey(ex, ey, width);
    discovered[eKey] = STATE_OPEN;
    visited.add(eKey);
    var layer = new Set([eKey]);

    while (layer.size > 0) {
      var nextLayer = new Set();
      layer.forEach(function (k) {
        var cx = k % width;
        var cy = (k - cx) / width;
        var readings = world.sense(cx, cy);
        for (var i = 0; i < readings.length; i += 1) {
          var r = readings[i];
          var rk = packKey(r.x, r.y, width);
          discovered[rk] = r.cell;
          if (isPassable(r.cell) && !visited.has(rk)) {
            visited.add(rk);
            nextLayer.add(rk);
          }
        }
      });
      layer = nextLayer;
    }
    return discovered;
  }

  function verifyMissionRun(world, mission, maxTicksOverride) {
    var violations = [];
    var trace = [];
    var width = world.width;
    var height = world.height;
    var ex = world.entrance.x;
    var ey = world.entrance.y;
    var initBat = world.initialBattery;

    var expectedMap = new Uint8Array(width * height);
    expectedMap.fill(STATE_UNKNOWN);
    expectedMap[packKey(ex, ey, width)] = STATE_OPEN;

    var expectedPeople = new Map();

    function applyOracleScan(x, y, stepIndex) {
      var readings = world.sense(x, y);
      for (var i = 0; i < readings.length; i += 1) {
        var r = readings[i];
        var rk = packKey(r.x, r.y, width);
        expectedMap[rk] = r.cell;
        if (r.cell === STATE_PERSON && !expectedPeople.has(rk)) {
          expectedPeople.set(rk, stepIndex);
        }
      }
    }

    var decisionLog = [];

    function recordTrace(snap) {
      var d = snap.currentDecision;
      if (d) {
        decisionLog.push({
          step: d.step,
          action: d.action,
          phase: d.phase,
          reason: d.reason,
          nextCell: d.nextCell ? d.nextCell.x + ',' + d.nextCell.y : null
        });
        if (decisionLog.length > 6) decisionLog.shift();
      }
      var td = snap.savedTurnDecision;
      trace.push({
        step: snap.steps,
        x: snap.position.x,
        y: snap.position.y,
        battery: snap.battery,
        phase: snap.phase,
        survivors: snap.survivors.map(function (s) { return s.id + '@' + s.discoveredAtStep; }),
        known: Array.prototype.join.call(snap.knownCells, ''),
        decision: d ? [d.action, d.phase, d.reason, d.nextCell ? d.nextCell.id : '', d.selectedFrontier ? d.selectedFrontier.id : '', d.cheapestRejected ? d.cheapestRejected.id : ''].join('|') : '',
        turn: td ? [td.step, td.reason, td.formula || ''].join('|') : ''
      });
    }

    function checkState(snap, label) {
      // 1 & 2: Exact orthogonal scan match (no early visibility).
      if (snap.knownCells.length !== expectedMap.length) {
        violations.push(label + ': [inv1] knownCells length mismatch');
        return;
      }
      for (var i = 0; i < expectedMap.length; i += 1) {
        if (snap.knownCells[i] !== expectedMap[i]) {
          violations.push(label + ': [inv1/2] knownCells mismatch at id=' + i + ' got=' + snap.knownCells[i] + ' exp=' + expectedMap[i]);
          break;
        }
      }

      // 6: Battery + steps = initialBattery.
      if (snap.battery + snap.steps !== initBat) {
        violations.push(label + ': [inv6] battery+steps=' + (snap.battery + snap.steps) + ' != ' + initBat);
      }

      // 12: Displayed home distance equals independent layer distance.
      var fromHome = layerDistances(expectedMap, width, height, ex, ey);
      var pid = packKey(snap.position.x, snap.position.y, width);
      var expDist = fromHome.has(pid) ? fromHome.get(pid) : Infinity;
      var expMan = Math.abs(snap.position.x - ex) + Math.abs(snap.position.y - ey);

      if (snap.knownDistanceHome !== expDist) {
        violations.push(label + ': [inv12] knownDistanceHome got=' + snap.knownDistanceHome + ' exp=' + expDist);
      }
      if (snap.manhattanDistanceHome !== expMan) {
        violations.push(label + ': [inv12] manhattanDistanceHome got=' + snap.manhattanDistanceHome + ' exp=' + expMan);
      }

      // 7: Battery >= shortest known distance home + 1.
      if (snap.phase !== 'ERROR') {
        if (!Number.isFinite(expDist) || snap.battery < expDist + 1) {
          violations.push(label + ': [inv7] battery=' + snap.battery + ' < homeDist+1=' + (expDist + 1));
        }
      }

      if (Number.isFinite(expDist)) {
        if (snap.projectedBatteryAtHome !== snap.battery - expDist) {
          violations.push(label + ': projectedBatteryAtHome mismatch');
        }
        if (snap.spendableMargin !== snap.battery - expDist - 1) {
          violations.push(label + ': spendableMargin mismatch');
        }
        if (snap.knownReturnPath.length !== expDist + 1) {
          violations.push(label + ': return path length mismatch');
        } else {
          if (snap.knownReturnPath[0].x !== snap.position.x || snap.knownReturnPath[0].y !== snap.position.y) {
            violations.push(label + ': knownReturnPath[0] != position');
          }
          var lastRp = snap.knownReturnPath[snap.knownReturnPath.length - 1];
          if (lastRp.x !== ex || lastRp.y !== ey) {
            violations.push(label + ': knownReturnPath end != entrance');
          }
          for (var k = 0; k < snap.knownReturnPath.length; k += 1) {
            var rp = snap.knownReturnPath[k];
            if (fromHome.get(packKey(rp.x, rp.y, width)) !== expDist - k) {
              violations.push(label + ': return path not shortest at index ' + k);
              break;
            }
            if (k > 0) {
              var pp = snap.knownReturnPath[k - 1];
              if (Math.abs(rp.x - pp.x) + Math.abs(rp.y - pp.y) !== 1) {
                violations.push(label + ': return path jump at index ' + k);
                break;
              }
            }
          }
        }
      }

      // 11: Deduplicated survivors match independent observations.
      var unique = new Set();
      if (snap.survivors.length !== expectedPeople.size) {
        violations.push(label + ': [inv11] survivor count got=' + snap.survivors.length + ' exp=' + expectedPeople.size);
      }
      for (var s = 0; s < snap.survivors.length; s += 1) {
        var sv = snap.survivors[s];
        if (sv.y * width + sv.x !== sv.id) {
          violations.push(label + ': [inv11] survivor coords mismatch id=' + sv.id);
        }
        if (unique.has(sv.id)) {
          violations.push(label + ': [inv11] duplicate survivor id=' + sv.id);
        }
        unique.add(sv.id);
        if (expectedPeople.get(sv.id) !== sv.discoveredAtStep) {
          violations.push(label + ': [inv11] survivor step mismatch id=' + sv.id + ' got=' + sv.discoveredAtStep + ' exp=' + expectedPeople.get(sv.id));
        }
      }
    }

    var snap = mission.getSnapshot();
    applyOracleScan(ex, ey, 0);
    checkState(snap, 'init');
    recordTrace(snap);

    var maxX = snap.position.x;
    var sawReturn = snap.phase === 'RETURN' || snap.savedTurnDecision !== null;
    var turnChecked = false;
    var tickLimit = maxTicksOverride !== undefined ? maxTicksOverride : (initBat + 2);

    function checkTurnRecord(td) {
      var analysis = analyzeFrontiers(expectedMap, width, height, td.position.x, td.position.y, ex, ey, td.battery);
      // 13: Planner must explore whenever a safe frontier exists.
      if (analysis.safeCount > 0) {
        violations.push('turn@' + td.step + ': [inv13] safe frontier existed when planner turned');
      }
      if (analysis.totalReachable === 0 && td.reason !== 'NO_FRONTIER') {
        violations.push('turn@' + td.step + ': expected NO_FRONTIER got=' + td.reason);
      }
      if (analysis.totalReachable > 0 && td.reason !== 'INSUFFICIENT_BATTERY') {
        violations.push('turn@' + td.step + ': expected INSUFFICIENT_BATTERY got=' + td.reason);
      }
      if (td.candidateCount !== analysis.totalReachable || td.safeCandidateCount !== analysis.safeCount) {
        violations.push('turn@' + td.step + ': candidate counts mismatch');
      }
      if (Boolean(analysis.bestRejected) !== Boolean(td.cheapestRejected)) {
        violations.push('turn@' + td.step + ': cheapestRejected nullness mismatch');
      } else if (analysis.bestRejected && td.cheapestRejected) {
        var br = analysis.bestRejected;
        var tr = td.cheapestRejected;
        if (
          br.id !== tr.id ||
          br.required !== tr.required ||
          br.outDist !== tr.distFromRobot ||
          br.backDist !== tr.distFromHome ||
          tr.reserve !== 1 ||
          tr.deficit !== br.required - td.battery ||
          tr.formula !== (br.outDist + ' + ' + br.backDist + ' + 1 = ' + br.required)
        ) {
          violations.push('turn@' + td.step + ': cheapestRejected detail mismatch');
        }
      }
    }

    if (snap.savedTurnDecision) {
      turnChecked = true;
      checkTurnRecord(snap.savedTurnDecision);
    }

    // 15: Every mission must terminate within initialBattery + 2 logical ticks.
    for (var tick = 0; tick < tickLimit; tick += 1) {
      if (snap.phase === 'COMPLETE' || snap.phase === 'ERROR') {
        break;
      }

      var preMap = new Uint8Array(expectedMap);
      var preHome = layerDistances(preMap, width, height, ex, ey);
      var prePhase = snap.phase;
      var preX = snap.position.x;
      var preY = snap.position.y;
      var preBat = snap.battery;
      var preSteps = snap.steps;
      var preDistHome = preHome.get(packKey(preX, preY, width));

      // 13 & 14: Pre-move frontier optimality check.
      var preAnalysis = prePhase === 'EXPLORE'
        ? analyzeFrontiers(preMap, width, height, preX, preY, ex, ey, preBat)
        : null;

      snap = mission.step();

      // 4 & 17: Orthogonal move + no silent stall.
      var manhattanStep = Math.abs(snap.position.x - preX) + Math.abs(snap.position.y - preY);
      if (manhattanStep !== 1) {
        violations.push('tick ' + (tick + 1) + ': [inv4/17] move distance=' + manhattanStep);
      }
      if (snap.steps !== preSteps + 1) {
        violations.push('tick ' + (tick + 1) + ': [inv17] step did not advance by 1');
      }
      // 5: Battery decreases by exactly 1 per move.
      if (snap.battery !== preBat - 1) {
        violations.push('tick ' + (tick + 1) + ': [inv5] battery change != -1');
      }
      // 3: Destination was previously known and traversable.
      var destKey = packKey(snap.position.x, snap.position.y, width);
      if (!isPassable(preMap[destKey])) {
        violations.push('tick ' + (tick + 1) + ': [inv3] destination was not known traversable');
      }
      // 8: Pre-move reserve check.
      var preDestDist = preHome.has(destKey) ? preHome.get(destKey) : Infinity;
      if (!Number.isFinite(preDestDist) || preBat - 1 < preDestDist + 1) {
        violations.push('tick ' + (tick + 1) + ': [inv8] pre-move reserve violated');
      }
      // 9: RETURN strictly progresses home (including first return step).
      if ((prePhase === 'RETURN' || (snap.savedTurnDecision && snap.savedTurnDecision.step === preSteps)) && preDestDist !== preDistHome - 1) {
        violations.push('tick ' + (tick + 1) + ': [inv9] RETURN did not decrease home distance by 1');
      }
      // 10: RETURN cannot resume EXPLORE.
      if (sawReturn && snap.phase === 'EXPLORE') {
        violations.push('tick ' + (tick + 1) + ': [inv10] RETURN reverted to EXPLORE');
      }
      // 13 & 14: Verify chosen frontier ranking & shortest step toward it.
      if (preAnalysis && preAnalysis.bestSafe) {
        var win = preAnalysis.bestSafe;
        var fromWin = layerDistances(preMap, width, height, win.x, win.y);
        var dPre = fromWin.get(packKey(preX, preY, width));
        var dPost = fromWin.get(destKey);
        if (dPost !== dPre - 1) {
          violations.push('tick ' + (tick + 1) + ': [inv14] move did not step closer on shortest path to ranked frontier (' + win.x + ',' + win.y + ')');
        }
      }

      applyOracleScan(snap.position.x, snap.position.y, snap.steps);
      checkState(snap, 'step ' + snap.steps);
      recordTrace(snap);

      if (snap.position.x > maxX) maxX = snap.position.x;
      if (snap.phase === 'RETURN' || snap.savedTurnDecision !== null) {
        sawReturn = true;
      }
      if (!turnChecked && snap.savedTurnDecision) {
        turnChecked = true;
        checkTurnRecord(snap.savedTurnDecision);
      }
    }

    // 15 & 16: Termination checks.
    if (snap.phase !== 'COMPLETE' && snap.phase !== 'ERROR') {
      violations.push('[inv15] mission did not terminate within ' + tickLimit + ' ticks (phase=' + snap.phase + ')');
    }
    if (snap.phase === 'COMPLETE') {
      if (snap.position.x !== ex || snap.position.y !== ey) {
        violations.push('[inv16] COMPLETE away from entrance');
      }
      if (snap.battery < 1) {
        violations.push('[inv16] COMPLETE with battery < 1');
      }
    }

    return {
      finalSnapshot: snap,
      maxX: maxX,
      trace: trace,
      lastSixDecisions: decisionLog,
      violations: violations
    };
  }

  RESQ_TEST.oracle = Object.freeze({
    layerDistances: layerDistances,
    independentDistances: layerDistances,
    analyzeFrontiers: analyzeFrontiers,
    sweepPublicWorld: sweepPublicWorld,
    verifyMissionRun: verifyMissionRun
  });
})(typeof window !== 'undefined' ? window : globalThis);
