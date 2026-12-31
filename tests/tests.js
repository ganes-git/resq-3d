(function (global) {
  'use strict';

  var RESQ = global.RESQ;
  var CELL = RESQ.CELL;
  var fixtures = global.RESQ_TEST.fixtures;
  var oracle = global.RESQ_TEST.oracle;

  var tests = [];
  var fixtureSummary = [];
  var totalInvariantViolations = 0;

  function test(name, fn) {
    tests.push({ name: name, fn: fn });
  }

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  function assertEqual(actual, expected, message) {
    if (actual !== expected) {
      throw new Error(message + ' (got ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected) + ')');
    }
  }

  function assertThrows(fn, label) {
    var threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    if (!threw) {
      throw new Error('Expected error to be thrown for: ' + label);
    }
  }

  function recordFixtureRow(label, result) {
    var snap = result.finalSnapshot;
    var td = snap.savedTurnDecision;
    fixtureSummary.push({
      fixture: label,
      phase: snap.phase,
      moves: snap.steps,
      finalBattery: snap.battery,
      furthestX: result.maxX,
      people: snap.survivors.length,
      turnPos: td ? '(' + td.position.x + ',' + td.position.y + ')' : 'none',
      turnHomeDist: td ? td.knownDistanceHome : null,
      turnManhattan: td ? td.manhattanDistanceHome : null,
      turnReason: td ? td.reason : null,
      violations: result.violations.length
    });
    totalInvariantViolations += result.violations.length;
  }

  // --- Mandatory Story Fixtures ---

  test('Corridor battery 10', function () {
    var f = fixtures.corridor10;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.phase, 'COMPLETE', 'phase');
    assertEqual(res.maxX, f.expected.furthestX, 'furthest x');
    assertEqual(res.finalSnapshot.steps, f.expected.moves, 'moves');
    assertEqual(res.finalSnapshot.battery, f.expected.finalBattery, 'final battery');
    assertEqual(res.finalSnapshot.survivors.length, f.expected.people, 'people count');
  });

  test('Corridor battery 11 (exact turn evidence + (7,1) UNKNOWN)', function () {
    var f = fixtures.corridor11;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    var snap = res.finalSnapshot;
    var td = snap.savedTurnDecision;

    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(snap.phase, 'COMPLETE', 'phase');
    assertEqual(res.maxX, 5, 'furthest x');
    assertEqual(snap.steps, 10, 'moves');
    assertEqual(snap.battery, 1, 'final battery');
    assertEqual(snap.survivors.length, 1, 'people count');
    assertEqual(td.battery, 6, 'turn battery');
    assertEqual(td.knownDistanceHome, 5, 'turn home distance');
    assertEqual(td.cheapestRejected.formula, '1 + 6 + 1 = 8', 'turn formula');
    assertEqual(snap.knownCells[1 * w.width + 7], CELL.UNKNOWN, '(7,1) must remain UNKNOWN');
  });

  test('Corridor battery 12', function () {
    var f = fixtures.corridor12;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.maxX, 5, 'furthest x');
    assertEqual(res.finalSnapshot.steps, 10, 'moves');
    assertEqual(res.finalSnapshot.battery, 2, 'final battery');
    assertEqual(res.finalSnapshot.survivors.length, 1, 'people count');
  });

  test('Corridor battery 13 (2nd person discovered exact step 6)', function () {
    var f = fixtures.corridor13;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.maxX, 6, 'furthest x');
    assertEqual(res.finalSnapshot.steps, 12, 'moves');
    assertEqual(res.finalSnapshot.battery, 1, 'final battery');
    assertEqual(res.finalSnapshot.survivors.length, 2, 'people count');
    assertEqual(res.finalSnapshot.survivors[1].discoveredAtStep, 6, '2nd person step');
  });

  test('Around the Wall battery 23 (BFS 11 vs Manhattan 3)', function () {
    var f = fixtures.aroundWall23;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    var td = res.finalSnapshot.savedTurnDecision;
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(td.position.x, 1, 'turn x');
    assertEqual(td.position.y, 3, 'turn y');
    assertEqual(td.knownDistanceHome, 11, 'turn known home distance');
    assertEqual(td.manhattanDistanceHome, 3, 'turn manhattan distance');
    assertEqual(res.finalSnapshot.steps, 22, 'moves');
    assertEqual(res.finalSnapshot.battery, 1, 'final battery');
    assertEqual(res.finalSnapshot.survivors.length, 1, 'people count');
  });

  test('Battery 1 (immediate safe completion, zero movement)', function () {
    var f = fixtures.battery1;
    var w = f.makeWorld();
    var m = RESQ.mission.createMission(w);
    var res = oracle.verifyMissionRun(w, m);
    recordFixtureRow(f.label, res);
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.steps, 0, 'moves');
    assertEqual(res.finalSnapshot.battery, 1, 'final battery');
    assertEqual(res.finalSnapshot.survivors.length, 0, 'people count');
    var after = m.step();
    assertEqual(after.steps, 0, 'terminal tick steps');
    assertEqual(after.battery, 1, 'terminal tick battery');
  });

  // --- Extended Deterministic Edge Cases (Phase 4) ---

  test('Corridor battery 2, 3, and 10000', function () {
    [2, 3, 10000].forEach(function (bat) {
      var w = RESQ.world.createCorridorWorld(bat);
      var m = RESQ.mission.createMission(w);
      var res = oracle.verifyMissionRun(w, m);
      assertEqual(res.violations.length, 0, 'b=' + bat + ': ' + res.violations.join('; '));
      assertEqual(res.finalSnapshot.phase, 'COMPLETE', 'b=' + bat + ' phase');
    });
    var wMax = RESQ.world.createCorridorWorld(10000);
    var mMax = RESQ.mission.createMission(wMax);
    var rMax = oracle.verifyMissionRun(wMax, mMax);
    assertEqual(rMax.finalSnapshot.savedTurnDecision.reason, 'NO_FRONTIER', 'b=10000 explores full corridor');
    assertEqual(rMax.finalSnapshot.survivors.length, 2, 'b=10000 finds both people');
  });

  test('1x1 map (b=1 and b=10)', function () {
    [1, 10].forEach(function (bat) {
      var w = RESQ.world.createCustomWorld({ width: 1, height: 1, entrance: { x: 0, y: 0 }, initialBattery: bat, rows: ['E'] });
      var m = RESQ.mission.createMission(w);
      var res = oracle.verifyMissionRun(w, m);
      assertEqual(res.violations.length, 0, res.violations.join('; '));
      assertEqual(res.finalSnapshot.steps, 0, '1x1 steps');
      assertEqual(res.finalSnapshot.battery, bat, '1x1 battery');
      assertEqual(res.finalSnapshot.savedTurnDecision.reason, 'NO_FRONTIER', '1x1 reason');
    });
  });

  test('1x9 vertical and 9x1 horizontal maps', function () {
    var wV = RESQ.world.createCustomWorld({ width: 1, height: 9, entrance: { x: 0, y: 0 }, initialBattery: 25, rows: ['E', '.', '.', 'P', '.', '.', '.', 'P', '.'] });
    var rV = oracle.verifyMissionRun(wV, RESQ.mission.createMission(wV));
    assertEqual(rV.violations.length, 0, rV.violations.join('; '));
    assertEqual(rV.finalSnapshot.survivors.length, 2, '1x9 survivors');

    var wH = RESQ.world.createCustomWorld({ width: 9, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 25, rows: ['E..P...P.'] });
    var rH = oracle.verifyMissionRun(wH, RESQ.mission.createMission(wH));
    assertEqual(rH.violations.length, 0, rH.violations.join('; '));
    assertEqual(rH.finalSnapshot.survivors.length, 2, '9x1 survivors');
  });

  test('Rectangular maps and every corner entrance', function () {
    var corners = [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 0, y: 3 },
      { x: 5, y: 3 }
    ];
    corners.forEach(function (ent) {
      var rows = ['......', '.#..#.', '......', '......'];
      var w = RESQ.world.createCustomWorld({ width: 6, height: 4, entrance: ent, initialBattery: 80, rows: rows });
      var r = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
      assertEqual(r.violations.length, 0, 'corner ' + ent.x + ',' + ent.y + ': ' + r.violations.join('; '));
      assertEqual(r.finalSnapshot.phase, 'COMPLETE', 'corner complete');
    });
  });

  test('Sealed entrance completes immediately with NO_FRONTIER', function () {
    var w = RESQ.world.createCustomWorld({
      width: 3, height: 3, entrance: { x: 1, y: 1 }, initialBattery: 20,
      rows: ['.#.', '#E#', '.#.']
    });
    var r = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
    assertEqual(r.violations.length, 0, r.violations.join('; '));
    assertEqual(r.finalSnapshot.steps, 0, 'sealed steps');
    assertEqual(r.finalSnapshot.battery, 20, 'sealed battery');
    assertEqual(r.finalSnapshot.savedTurnDecision.reason, 'NO_FRONTIER', 'sealed reason');
  });

  test('Walled-off person never visible and no-survivor map clean', function () {
    var wWalled = RESQ.world.createCustomWorld({
      width: 5, height: 3, entrance: { x: 0, y: 1 }, initialBattery: 40,
      rows: ['#####', 'E..#P', '#####']
    });
    var rW = oracle.verifyMissionRun(wWalled, RESQ.mission.createMission(wWalled));
    assertEqual(rW.violations.length, 0, rW.violations.join('; '));
    assertEqual(rW.finalSnapshot.survivors.length, 0, 'walled-off person must stay invisible');
    assertEqual(rW.finalSnapshot.knownCells[1 * 5 + 4], CELL.UNKNOWN, 'walled-off cell must remain UNKNOWN');

    var wNone = RESQ.world.createCustomWorld({
      width: 4, height: 4, entrance: { x: 0, y: 0 }, initialBattery: 50,
      rows: ['E...', '....', '.##.', '....']
    });
    var rN = oracle.verifyMissionRun(wNone, RESQ.mission.createMission(wNone));
    assertEqual(rN.violations.length, 0, rN.violations.join('; '));
    assertEqual(rN.finalSnapshot.survivors.length, 0, 'no survivors');
  });

  test('Open 5x5 and 7x7 maps (b = 2*N*N+1) reveal every reachable cell', function () {
    var w5 = RESQ.world.createCustomWorld({
      width: 5, height: 5, entrance: { x: 2, y: 2 }, initialBattery: 2 * 25 + 1,
      rows: ['.....', '.....', '..E..', '.....', '.....']
    });
    var r5 = oracle.verifyMissionRun(w5, RESQ.mission.createMission(w5));
    assertEqual(r5.violations.length, 0, r5.violations.join('; '));
    var sweep5 = oracle.sweepPublicWorld(w5);
    for (var i = 0; i < sweep5.length; i += 1) {
      assertEqual(r5.finalSnapshot.knownCells[i], sweep5[i], '5x5 cell ' + i + ' not revealed');
    }

    var map7s = [
      { name: 'open7', rows: ['.......', '.......', '.......', '...E...', '.......', '.......', '.......'], ent: { x: 3, y: 3 } },
      { name: 'maze7', rows: ['E.#....', '.#.#.#.', '...#...', '.###.##', '.....#P', '#.##.#.', '.......'], ent: { x: 0, y: 0 } },
      { name: 'pillar7', rows: ['E..P...', '.#.#.#.', '.......', '.#.#.#.', '.......', '.#.#.#.', '......P'], ent: { x: 0, y: 0 } }
    ];
    map7s.forEach(function (def) {
      var w7 = RESQ.world.createCustomWorld({ width: 7, height: 7, entrance: def.ent, initialBattery: 2 * 49 + 1, rows: def.rows });
      var r7 = oracle.verifyMissionRun(w7, RESQ.mission.createMission(w7));
      assertEqual(r7.violations.length, 0, def.name + ': ' + r7.violations.join('; '));
      var sw7 = oracle.sweepPublicWorld(w7);
      for (var c = 0; c < sw7.length; c += 1) {
        if (sw7[c] !== CELL.UNKNOWN) {
          assertEqual(r7.finalSnapshot.knownCells[c], sw7[c], def.name + ' reachable cell ' + c + ' missed');
        }
      }
    });
  });

  test('Candidate selection: A(out=1,home=6) vs B(out=2,home=3) at b=6 chooses B', function () {
    // Home (0,1), Robot (5,1), A=(6,1) with (7,1) UNKNOWN, B=(3,1) with (3,0) UNKNOWN.
    var w = 8;
    var h = 3;
    var known = new Uint8Array(w * h);
    known.fill(CELL.WALL);
    for (var x = 0; x <= 6; x += 1) known[1 * w + x] = CELL.OPEN;
    known[1 * w + 7] = CELL.UNKNOWN; // makes A=(6,1) frontier
    known[0 * w + 3] = CELL.UNKNOWN; // makes B=(3,1) frontier

    var d = RESQ.planner.planNextStep({
      knownCells: known,
      width: w,
      height: h,
      position: { x: 5, y: 1, id: 1 * w + 5 },
      entrance: { x: 0, y: 1, id: 1 * w + 0 },
      battery: 6,
      phase: 'EXPLORE'
    });
    assertEqual(d.action, 'MOVE', 'action');
    assertEqual(d.selectedFrontier.x, 3, 'must pick B x=3');
    assertEqual(d.selectedFrontier.y, 1, 'must pick B y=1');
    assertEqual(d.selectedFrontier.required, 6, 'B required=6');
    assertEqual(d.cheapestRejected.x, 6, 'A rejected x=6');
    assertEqual(d.cheapestRejected.required, 8, 'A required=8');
    assertEqual(d.nextCell.x, 4, 'first step West toward B');
  });

  test('Unreachable frontier island rejected before arithmetic', function () {
    var known = new Uint8Array(5 * 3);
    known.fill(CELL.WALL);
    known[1 * 5 + 0] = CELL.OPEN; // robot/home
    known[1 * 5 + 3] = CELL.OPEN; // unreachable open pocket
    known[1 * 5 + 4] = CELL.UNKNOWN; // touches unknown, must NOT enter arithmetic!
    var d = RESQ.planner.planNextStep({
      knownCells: known,
      width: 5,
      height: 3,
      position: { x: 0, y: 1, id: 5 },
      entrance: { x: 0, y: 1, id: 5 },
      battery: 100,
      phase: 'EXPLORE'
    });
    assertEqual(d.candidateCount, 0, 'unreachable pocket must not be counted');
    assertEqual(d.reason, 'NO_FRONTIER', 'reason');
    assertEqual(d.cheapestRejected, null, 'unreachable must not become cheapestRejected');
  });

  test('Invalid world specs: malformed rows, blocked entrance, bad symbols, dims outside 1..40, bad bat/seed', function () {
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 2, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: ['E..'] }); }, 'wrong row count');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 2, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: ['E.', '...'] }); }, 'short row');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: ['#..'] }); }, 'blocked entrance');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: ['E?X'] }); }, 'invalid symbol');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: ['E..'], people: [{ x: 0, y: 0 }] }); }, 'person on entrance');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, cells: [2, 2.9, '3'] }); }, 'coerced non-int cells');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 0, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: [''] }); }, 'width 0');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 41, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: [new Array(42).join('.')] }); }, 'width 41');
    assertThrows(function () { RESQ.world.createCustomWorld({ width: 1, height: 41, entrance: { x: 0, y: 0 }, initialBattery: 5, rows: new Array(41).fill('.') }); }, 'height 41');
    assertThrows(function () { RESQ.world.createCorridorWorld(0); }, 'battery 0');
    assertThrows(function () { RESQ.world.createCorridorWorld(-3); }, 'negative battery');
    assertThrows(function () { RESQ.world.createCorridorWorld(1.5); }, 'float battery');
    assertThrows(function () { RESQ.world.createCorridorWorld(Infinity); }, 'Infinity battery');
    assertThrows(function () { RESQ.world.createCorridorWorld(NaN); }, 'NaN battery');
    assertThrows(function () { RESQ.world.createCorridorWorld(1e20); }, 'unsafe integer battery');
    assertThrows(function () { RESQ.world.createJudgeWorld(-1, 10); }, 'negative seed');
    assertThrows(function () { RESQ.world.createJudgeWorld(4294967296, 10); }, 'seed > uint32 max');
    assertThrows(function () { RESQ.world.createJudgeWorld(1.5, 10); }, 'float seed');
    assertThrows(function () { RESQ.world.createJudgeWorld(NaN, 10); }, 'NaN seed');
    assertThrows(function () { RESQ.world.createJudgeWorld('0', 10); }, 'string seed');
  });

  test('Mission rejects invalid world handles and bad sensor readings (audit regression)', function () {
    assertThrows(function () {
      RESQ.mission.createMission({ name: 'bad', width: 3, height: 3, entrance: { x: 0, y: 0 }, initialBattery: 0, sense: function () { return []; } });
    }, 'initialBattery 0');
    var badSensorWorld = {
      name: 'bad-sensor', width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5,
      sense: function () { return [{ x: -1, y: 0, cell: CELL.WALL }]; }
    };
    var sm = RESQ.mission.createMission(badSensorWorld).getSnapshot();
    assertEqual(sm.phase, 'ERROR', 'out-of-bounds sensor must enter ERROR');
    assertEqual(sm.error.code, 'INVALID_SENSOR_READING', 'sensor error code');

    var badCellWorld = {
      name: 'bad-cell', width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 5,
      sense: function () { return [{ x: 1, y: 0, cell: 99 }]; }
    };
    var bm = RESQ.mission.createMission(badCellWorld).getSnapshot();
    assertEqual(bm.phase, 'ERROR', 'invalid cell sensor must enter ERROR');
  });

  test('Step completion at entrance pushes COMPLETE currentDecision (audit regression)', function () {
    var calls = 0;
    var w = RESQ.world.createCorridorWorld(5);
    var p = {
      planNextStep: function () {
        calls += 1;
        if (calls === 1) return { action: 'MOVE', nextPhase: 'EXPLORE', nextCell: { x: 1, y: 1 } };
        return { action: 'COMPLETE', nextPhase: 'RETURN', latchedReturn: true, reason: 'NO_FRONTIER' };
      }
    };
    var m = RESQ.mission.createMission(w, { planner: p });
    var snap = m.step();
    assertEqual(snap.phase, 'COMPLETE', 'phase COMPLETE');
    assertEqual(snap.currentDecision.phase, 'COMPLETE', 'currentDecision must not stay stale EXPLORE');
    assertEqual(snap.currentDecision.action, 'COMPLETE', 'currentDecision action COMPLETE');
  });

  // --- Original Phase 1 Sensing, Determinism & Guard Tests ---

  test('Adjacent survivor discovery at initialization (step 0)', function () {
    var w = RESQ.world.createCustomWorld({ width: 3, height: 3, entrance: { x: 1, y: 1 }, initialBattery: 1, rows: ['###', '#EP', '###'] });
    var res = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.survivors.length, 1, 'survivors');
    assertEqual(res.finalSnapshot.survivors[0].discoveredAtStep, 0, 'step 0');
  });

  test('Diagonal invisibility until orthogonally sensed', function () {
    var w = RESQ.world.createCustomWorld({ width: 3, height: 3, entrance: { x: 0, y: 0 }, initialBattery: 2, rows: ['E.#', '.P#', '###'] });
    var initSnap = RESQ.mission.createMission(w).getSnapshot();
    assertEqual(initSnap.knownCells[1 * 3 + 1], CELL.UNKNOWN, 'diagonal UNKNOWN');
    assertEqual(initSnap.survivors.length, 0, 'diagonal unseen');
  });

  test('Repeated survivor discovery deduplicated with earliest step', function () {
    var w = RESQ.world.createCustomWorld({ width: 3, height: 3, entrance: { x: 0, y: 0 }, initialBattery: 20, rows: ['E.#', '.P#', '###'] });
    var res = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.survivors.length, 1, 'dedup count');
    assertEqual(res.finalSnapshot.survivors[0].discoveredAtStep, 1, 'earliest step');
  });

  test('NO_FRONTIER distinguished from INSUFFICIENT_BATTERY', function () {
    var w = RESQ.world.createCustomWorld({ width: 3, height: 1, entrance: { x: 0, y: 0 }, initialBattery: 20, rows: ['E.#'] });
    var res = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.savedTurnDecision.reason, 'NO_FRONTIER', 'reason');
  });

  test('Crossing entrance allowed during EXPLORE when safe frontier exists', function () {
    var w = RESQ.world.createCustomWorld({ width: 5, height: 1, entrance: { x: 2, y: 0 }, initialBattery: 15, rows: ['..E..'] });
    var res = oracle.verifyMissionRun(w, RESQ.mission.createMission(w));
    assertEqual(res.violations.length, 0, res.violations.join('; '));
    assertEqual(res.finalSnapshot.knownCells[0], CELL.OPEN, 'west');
    assertEqual(res.finalSnapshot.knownCells[4], CELL.OPEN, 'east');
  });

  test('Fixed neighbour order tie-breaking (N, E, S, W then dHome then cell ID)', function () {
    var known = new Uint8Array(9);
    known.fill(CELL.UNKNOWN);
    known[4] = CELL.OPEN; known[1] = CELL.OPEN; known[5] = CELL.OPEN; known[7] = CELL.OPEN; known[3] = CELL.OPEN;
    var d = RESQ.planner.planNextStep({
      knownCells: known, width: 3, height: 3,
      position: { x: 1, y: 1, id: 4 }, entrance: { x: 1, y: 1, id: 4 }, battery: 10, phase: 'EXPLORE'
    });
    assertEqual(d.selectedFrontier.id, 1, 'lowest id (1,0)');
  });

  test('Judge World seed 0 works and terrain/people ignore battery', function () {
    var wA = RESQ.world.createJudgeWorld(0, 15);
    var wB = RESQ.world.createJudgeWorld(0, 80);
    var wC = RESQ.world.createJudgeWorld(42, 30);
    var sweepA = oracle.sweepPublicWorld(wA);
    var sweepB = oracle.sweepPublicWorld(wB);
    var sweepC = oracle.sweepPublicWorld(wC);
    var sameAB = true, sameAC = true;
    for (var i = 0; i < sweepA.length; i += 1) {
      if (sweepA[i] !== sweepB[i]) sameAB = false;
      if (sweepA[i] !== sweepC[i]) sameAC = false;
    }
    assert(sameAB, 'same seed different battery mismatch');
    assert(!sameAC, 'different seeds matched');
    var res0 = oracle.verifyMissionRun(wB, RESQ.mission.createMission(wB));
    recordFixtureRow('Judge seed=0 b=80', res0);
    assertEqual(res0.violations.length, 0, res0.violations.join('; '));
  });

  test('World handle hides ground truth, seed, and people', function () {
    var w = RESQ.world.createJudgeWorld(0, 25);
    assertEqual(Object.keys(w).sort().join(','), 'entrance,height,initialBattery,name,sense,width', 'keys');
    assert(Object.isFrozen(w) && Object.isFrozen(w.entrance), 'frozen');
  });

  test('Guard rejects non-adjacent, wall/unknown, reserve violation, and non-decreasing RETURN moves', function () {
    var m1 = RESQ.mission.createMission(RESQ.world.createCorridorWorld(10), {
      planner: { planNextStep: function () { return { action: 'MOVE', nextPhase: 'EXPLORE', nextCell: { x: 2, y: 1 } }; } }
    });
    assertEqual(m1.step().error.code, 'NOT_ORTHOGONALLY_ADJACENT', 'jump');
    assertEqual(m1.step().phase, 'ERROR', 'ERROR inert');

    var m2 = RESQ.mission.createMission(RESQ.world.createCorridorWorld(10), {
      planner: { planNextStep: function () { return { action: 'MOVE', nextPhase: 'EXPLORE', nextCell: { x: 0, y: 0 } }; } }
    });
    assertEqual(m2.step().error.code, 'NOT_KNOWN_TRAVERSABLE', 'wall');

    var m3 = RESQ.mission.createMission(RESQ.world.createCorridorWorld(2), {
      planner: { planNextStep: function () { return { action: 'MOVE', nextPhase: 'EXPLORE', nextCell: { x: 1, y: 1 } }; } }
    });
    var s3 = m3.step();
    assertEqual(s3.error.code, 'BATTERY_RESERVE_VIOLATION', 'reserve');
    assertEqual(s3.battery, 2, 'battery unchanged');

    var m4 = RESQ.mission.createMission(RESQ.world.createCorridorWorld(10), {
      planner: {
        planNextStep: function (inp) {
          if (inp.phase === 'EXPLORE' && inp.position.x < 2) {
            return { action: 'MOVE', nextPhase: 'EXPLORE', nextCell: { x: inp.position.x + 1, y: 1 } };
          }
          return { action: 'MOVE', nextPhase: 'RETURN', latchedReturn: true, nextCell: { x: 3, y: 1 } };
        }
      }
    });
    m4.step(); m4.step();
    var s4 = m4.step();
    assertEqual(s4.error.code, 'RETURN_DISTANCE_NOT_DECREASING', 'non-decreasing return');
    assertEqual(s4.position.x, 2, 'position unchanged');
  });

  test('Snapshot immutability and lastThreeDecisions rolling window', function () {
    var m = RESQ.mission.createMission(RESQ.world.createCorridorWorld(11));
    var s0 = m.getSnapshot();
    s0.knownCells[10] = CELL.WALL; s0.position.x = 99; s0.survivors.push({ id: 999 });
    var s1 = m.getSnapshot();
    assertEqual(s1.knownCells[10], CELL.OPEN, 'knownCells');
    assertEqual(s1.position.x, 0, 'position');
    assertEqual(s1.survivors.length, 0, 'survivors');
    m.run();
    assertEqual(m.getSnapshot().lastThreeDecisions.length, 3, 'lastThreeDecisions');
  });

  // --- Runner ---

  function runDeterministic() {
    fixtureSummary = [];
    totalInvariantViolations = 0;
    var results = [];
    var passed = 0;
    var failed = 0;

    for (var i = 0; i < tests.length; i += 1) {
      try {
        tests[i].fn();
        passed += 1;
        results.push({ name: tests[i].name, ok: true, error: null });
      } catch (err) {
        failed += 1;
        results.push({ name: tests[i].name, ok: false, error: err && err.message ? err.message : String(err) });
      }
    }

    var paired = global.RESQ_TEST.fuzz ? global.RESQ_TEST.fuzz.runPairedWorldTests(120) : { pairsTotal: 0, pairsPassed: 0, multiMoveBeforeDiverge: 0, failures: [] };

    var payload = {
      passed: passed,
      failed: failed,
      total: tests.length,
      invariantViolations: totalInvariantViolations,
      fixtureSummary: fixtureSummary,
      paired: paired,
      results: results
    };
    global.__TEST_RESULTS__ = payload;
    renderSummary(payload, null);
    return payload;
  }

  function renderSummary(det, fuzzRes) {
    var outEl = document.getElementById('results');
    if (!outEl) return;
    var lines = [
      'RESQ Verification Harness (Offline)',
      'Deterministic: ' + det.passed + '/' + det.total + ' passed | invariant violations: ' + det.invariantViolations,
      'See-Through-Wall paired worlds: ' + det.paired.pairsPassed + '/' + det.paired.pairsTotal + ' passed (' + det.paired.multiMoveBeforeDiverge + ' diverged after >=2 identical moves)'
    ];
    if (fuzzRes) {
      lines.push('Fuzz: ' + fuzzRes.seedsPassed + '/' + fuzzRes.seedsTotal + ' passed | replay: ' + fuzzRes.replayPassed + '/' + fuzzRes.seedsTotal + ' | failures: ' + fuzzRes.failures.length + ' | elapsed: ' + fuzzRes.elapsedMs + 'ms');
      if (fuzzRes.failures.length > 0) {
        lines.push('FIRST FAILURE: ' + JSON.stringify(fuzzRes.failures[0]));
      }
    }
    for (var i = 0; i < det.results.length; i += 1) {
      if (!det.results[i].ok) {
        lines.push('FAIL ' + det.results[i].name + ' -> ' + det.results[i].error);
      }
    }
    outEl.textContent = lines.join('\n');
  }

  function wireButtons() {
    var bDet = document.getElementById('btn-run-det');
    var b100 = document.getElementById('btn-run-fuzz-100');
    var b1000 = document.getElementById('btn-run-fuzz-1000');
    var st = document.getElementById('fuzz-status');

    if (bDet) {
      bDet.addEventListener('click', function () {
        var d = runDeterministic();
        if (st) st.textContent = 'Deterministic complete: ' + d.passed + '/' + d.total;
      });
    }
    function startFuzz(n) {
      if (!global.RESQ_TEST.fuzz) return;
      if (st) st.textContent = 'Running ' + n + ' seeds...';
      global.RESQ_TEST.fuzz.runFuzz(n, function (done, total, fails) {
        if (st) st.textContent = 'Fuzz progress: ' + done + '/' + total + ' (failures: ' + fails + ')';
      }).then(function (res) {
        renderSummary(global.__TEST_RESULTS__, res);
        if (st) st.textContent = 'Fuzz ' + n + ' complete: ' + res.seedsPassed + '/' + res.seedsTotal + ' passed (' + res.elapsedMs + 'ms)';
      });
    }
    if (b100) b100.addEventListener('click', function () { startFuzz(100); });
    if (b1000) b1000.addEventListener('click', function () { startFuzz(1000); });
  }

  global.RESQ_TEST.runDeterministic = runDeterministic;
  runDeterministic();
  wireButtons();
})(typeof window !== 'undefined' ? window : globalThis);
