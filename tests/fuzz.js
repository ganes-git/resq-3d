(function (global) {
  'use strict';

  var RESQ = global.RESQ;
  var CELL = RESQ.CELL;
  var oracle = global.RESQ_TEST.oracle;

  var WALL_PROBS = [0.0, 0.15, 0.35, 0.60, 0.90];
  var SPECIAL_BATTERIES = [1, 2, 3, 10, 11, 12, 13];

  function seededRng(seed) {
    var s = seed >>> 0;
    return function next() {
      s = (s + 0x9E3779B9) >>> 0;
      var z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35) >>> 0;
      return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
    };
  }

  function generateFuzzSpec(seed) {
    var rng = seededRng(seed ^ 0xA5A5A5A5);
    var width = 1 + Math.floor(rng() * 15);
    var height = 1 + Math.floor(rng() * 15);
    var wallProb = WALL_PROBS[Math.floor(rng() * WALL_PROBS.length)];
    var entranceX = Math.floor(rng() * width);
    var entranceY = Math.floor(rng() * height);
    var entranceId = entranceY * width + entranceX;

    var cells = new Uint8Array(width * height);
    var openPool = [];
    for (var i = 0; i < cells.length; i += 1) {
      if (i === entranceId) {
        cells[i] = CELL.OPEN;
      } else if (rng() < wallProb) {
        cells[i] = CELL.WALL;
      } else {
        cells[i] = CELL.OPEN;
        openPool.push(i);
      }
    }

    // Place 0 to 5 distinct survivors on open non-entrance cells.
    for (var k = openPool.length - 1; k > 0; k -= 1) {
      var j = Math.floor(rng() * (k + 1));
      var tmp = openPool[k];
      openPool[k] = openPool[j];
      openPool[j] = tmp;
    }
    var peopleCount = Math.min(Math.floor(rng() * 6), openPool.length);
    for (var p = 0; p < peopleCount; p += 1) {
      cells[openPool[p]] = CELL.PERSON;
    }

    var area = width * height;
    var battery = rng() < 0.45
      ? SPECIAL_BATTERIES[Math.floor(rng() * SPECIAL_BATTERIES.length)]
      : 1 + Math.floor(rng() * (2 * area + 3));

    return {
      seed: seed,
      width: width,
      height: height,
      wallProb: wallProb,
      entrance: { x: entranceX, y: entranceY },
      battery: battery,
      peopleCount: peopleCount,
      cells: cells
    };
  }

  function tracesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) {
      var ta = a[i];
      var tb = b[i];
      if (
        ta.step !== tb.step ||
        ta.x !== tb.x ||
        ta.y !== tb.y ||
        ta.battery !== tb.battery ||
        ta.phase !== tb.phase ||
        ta.known !== tb.known ||
        ta.decision !== tb.decision ||
        ta.turn !== tb.turn ||
        ta.survivors.join(',') !== tb.survivors.join(',')
      ) {
        return false;
      }
    }
    return true;
  }

  function serializeFailureFixture(spec) {
    var rows = [];
    for (var y = 0; y < spec.height; y += 1) {
      var row = '';
      for (var x = 0; x < spec.width; x += 1) {
        if (x === spec.entrance.x && y === spec.entrance.y) {
          row += 'E';
        } else {
          var v = spec.cells[y * spec.width + x];
          row += v === CELL.WALL ? '#' : (v === CELL.PERSON ? 'P' : '.');
        }
      }
      rows.push(row);
    }
    return {
      width: spec.width,
      height: spec.height,
      entrance: spec.entrance,
      initialBattery: spec.battery,
      rows: rows
    };
  }

  function runSingleFuzzSeed(seed) {
    var spec = generateFuzzSpec(seed);
    var lastSix = [];
    try {
      var w1 = RESQ.world.createCustomWorld({
        name: 'fuzz-' + seed,
        width: spec.width,
        height: spec.height,
        entrance: spec.entrance,
        initialBattery: spec.battery,
        cells: spec.cells
      });
      var m1 = RESQ.mission.createMission(w1);
      var res1 = oracle.verifyMissionRun(w1, m1);

      var snapEnd = res1.finalSnapshot;
      if (Array.isArray(res1.lastSixDecisions)) {
        lastSix = res1.lastSixDecisions.slice(-6);
      }

      if (res1.violations.length > 0 || snapEnd.phase === 'ERROR') {
        return {
          ok: false,
          replayOk: false,
          failure: {
            seed: seed,
            width: spec.width,
            height: spec.height,
            battery: spec.battery,
            entrance: spec.entrance,
            tick: snapEnd.steps,
            assertion: res1.violations.length > 0 ? res1.violations[0] : ('phase ERROR: ' + (snapEnd.error ? snapEnd.error.code : 'unknown')),
            lastSixDecisions: lastSix,
            fixture: serializeFailureFixture(spec)
          }
        };
      }

      // Replay deterministically and compare full logical trace.
      var w2 = RESQ.world.createCustomWorld({
        name: 'fuzz-' + seed,
        width: spec.width,
        height: spec.height,
        entrance: spec.entrance,
        initialBattery: spec.battery,
        cells: spec.cells
      });
      var m2 = RESQ.mission.createMission(w2);
      var res2 = oracle.verifyMissionRun(w2, m2);
      var replayOk = res2.violations.length === 0 && tracesEqual(res1.trace, res2.trace);

      if (!replayOk) {
        return {
          ok: false,
          replayOk: false,
          failure: {
            seed: seed,
            width: spec.width,
            height: spec.height,
            battery: spec.battery,
            entrance: spec.entrance,
            tick: snapEnd.steps,
            assertion: 'Replay trace mismatch or violation: ' + res2.violations.join('; '),
            lastSixDecisions: lastSix,
            fixture: serializeFailureFixture(spec)
          }
        };
      }

      return { ok: true, replayOk: true, failure: null };
    } catch (err) {
      return {
        ok: false,
        replayOk: false,
        failure: {
          seed: seed,
          width: spec.width,
          height: spec.height,
          battery: spec.battery,
          entrance: spec.entrance,
          tick: -1,
          assertion: err && err.message ? err.message : String(err),
          lastSixDecisions: lastSix,
          fixture: serializeFailureFixture(spec)
        }
      };
    }
  }

  function runFuzz(seedCount, onProgress) {
    var total = Number.isInteger(seedCount) && seedCount > 0 ? seedCount : 100;
    var batchSize = 50;
    var startMs = performance.now();
    var idx = 0;
    var passed = 0;
    var replayPassed = 0;
    var failures = [];

    return new Promise(function (resolve) {
      function nextBatch() {
        var end = Math.min(idx + batchSize, total);
        while (idx < end) {
          var out = runSingleFuzzSeed(idx);
          if (out.ok) passed += 1;
          if (out.replayOk) replayPassed += 1;
          if (out.failure) failures.push(out.failure);
          idx += 1;
        }
        if (typeof onProgress === 'function') {
          onProgress(idx, total, failures.length);
        }
        if (idx < total) {
          setTimeout(nextBatch, 0);
        } else {
          resolve({
            seedsTotal: total,
            seedsPassed: passed,
            replayPassed: replayPassed,
            failures: failures,
            elapsedMs: Math.round(performance.now() - startMs)
          });
        }
      }
      nextBatch();
    });
  }

  // See-Through-Wall paired-world test (>= 100 pairs).
  function decisionsMatch(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    var ncA = a.nextCell ? a.nextCell.x + ',' + a.nextCell.y : 'null';
    var ncB = b.nextCell ? b.nextCell.x + ',' + b.nextCell.y : 'null';
    var sfA = a.selectedFrontier ? a.selectedFrontier.id : 'null';
    var sfB = b.selectedFrontier ? b.selectedFrontier.id : 'null';
    var crA = a.cheapestRejected ? a.cheapestRejected.id + ':' + a.cheapestRejected.required : 'null';
    var crB = b.cheapestRejected ? b.cheapestRejected.id + ':' + b.cheapestRejected.required : 'null';
    return (
      a.action === b.action &&
      a.phase === b.phase &&
      a.reason === b.reason &&
      ncA === ncB &&
      sfA === sfB &&
      crA === crB
    );
  }

  function runPairedWorldTests(pairCount) {
    var count = Number.isInteger(pairCount) && pairCount >= 100 ? pairCount : 120;
    var passed = 0;
    var multiMoveBeforeDiverge = 0;
    var failures = [];

    for (var i = 0; i < count; i += 1) {
      var rng = seededRng((i + 1) * 7919);
      var width = 9 + (i % 5);
      var height = 5 + ((i * 3) % 5);
      var entrance = { x: 0, y: Math.floor(height / 2) };
      var battery = 20 + (i % 25);

      var cellsA = new Uint8Array(width * height);
      var cellsB = new Uint8Array(width * height);
      cellsA.fill(CELL.WALL);
      cellsB.fill(CELL.WALL);

      // Guaranteed identical opening corridor so both missions make several identical moves first.
      var sharedLen = Math.min(width - 2, 4 + (i % 3));
      for (var x = 0; x < sharedLen; x += 1) {
        cellsA[entrance.y * width + x] = CELL.OPEN;
        cellsB[entrance.y * width + x] = CELL.OPEN;
      }

      // Fill everything beyond the shared opening corridor differently with walls/open/people.
      for (var y = 0; y < height; y += 1) {
        for (var cx = 0; cx < width; cx += 1) {
          if (y === entrance.y && cx < sharedLen) continue;
          if (Math.abs(y - entrance.y) === 1 && cx < sharedLen - 1) {
            // Keep immediately adjacent walls identical along the opening shaft.
            cellsA[y * width + cx] = CELL.WALL;
            cellsB[y * width + cx] = CELL.WALL;
            continue;
          }
          var rA = rng();
          var rB = rng();
          cellsA[y * width + cx] = rA < 0.35 ? CELL.WALL : (rA < 0.45 ? CELL.PERSON : CELL.OPEN);
          cellsB[y * width + cx] = rB < 0.35 ? CELL.WALL : (rB < 0.45 ? CELL.PERSON : CELL.OPEN);
        }
      }
      // Guarantee at least one explicit difference in unseen cells.
      var diffId = entrance.y * width + (width - 1);
      cellsA[diffId] = CELL.PERSON;
      cellsB[diffId] = CELL.WALL;

      var wA = RESQ.world.createCustomWorld({ width: width, height: height, entrance: entrance, initialBattery: battery, cells: cellsA });
      var wB = RESQ.world.createCustomWorld({ width: width, height: height, entrance: entrance, initialBattery: battery, cells: cellsB });
      var mA = RESQ.mission.createMission(wA);
      var mB = RESQ.mission.createMission(wB);

      var ok = true;
      var identicalSteps = 0;
      for (var step = 0; step < battery + 2; step += 1) {
        var sA = mA.getSnapshot();
        var sB = mB.getSnapshot();

        var sameObs = true;
        for (var k = 0; k < sA.knownCells.length; k += 1) {
          if (sA.knownCells[k] !== sB.knownCells[k]) {
            sameObs = false;
            break;
          }
        }
        if (!sameObs) {
          break;
        }
        if (!decisionsMatch(sA.currentDecision, sB.currentDecision)) {
          ok = false;
          failures.push({ pair: i, step: step, reason: 'Decision differed under identical observations' });
          break;
        }
        if (sA.phase === 'COMPLETE' || sA.phase === 'ERROR') {
          break;
        }
        var nA = mA.step();
        var nB = mB.step();
        if (
          nA.position.x !== nB.position.x ||
          nA.position.y !== nB.position.y ||
          nA.battery !== nB.battery ||
          nA.steps !== nB.steps
        ) {
          ok = false;
          failures.push({ pair: i, step: step + 1, reason: 'Committed move differed under identical pre-move observations' });
          break;
        }
        identicalSteps += 1;
      }

      if (identicalSteps >= 2) multiMoveBeforeDiverge += 1;
      if (ok) passed += 1;
    }

    return {
      pairsTotal: count,
      pairsPassed: passed,
      multiMoveBeforeDiverge: multiMoveBeforeDiverge,
      failures: failures
    };
  }

  global.RESQ_TEST.fuzz = Object.freeze({
    runFuzz: runFuzz,
    runPairedWorldTests: runPairedWorldTests
  });
})(typeof window !== 'undefined' ? window : globalThis);
