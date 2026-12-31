(function (global) {
  'use strict';

  var RESQ = global.RESQ = global.RESQ || {};
  var CELL = RESQ.CELL;
  var DIRS = RESQ.DIRS;

  function isTraversable(value) {
    return value === CELL.OPEN || value === CELL.PERSON;
  }

  function clonePoint(pt) {
    return pt ? { x: pt.x, y: pt.y, id: pt.id } : null;
  }

  function cloneCandidate(c) {
    if (!c) return null;
    return {
      id: c.id,
      x: c.x,
      y: c.y,
      distFromRobot: c.distFromRobot,
      distFromHome: c.distFromHome,
      reserve: c.reserve,
      required: c.required,
      battery: c.battery,
      deficit: c.deficit,
      formula: c.formula
    };
  }

  function cloneDecision(d) {
    if (!d) return null;
    return {
      step: d.step,
      action: d.action,
      phase: d.phase,
      nextPhase: d.nextPhase,
      reason: d.reason,
      latchedReturn: Boolean(d.latchedReturn),
      position: clonePoint(d.position),
      nextCell: clonePoint(d.nextCell),
      battery: d.battery,
      knownDistanceHome: d.knownDistanceHome,
      manhattanDistanceHome: d.manhattanDistanceHome,
      candidateCount: d.candidateCount || 0,
      safeCandidateCount: d.safeCandidateCount || 0,
      rejectedCandidateCount: d.rejectedCandidateCount || 0,
      selectedFrontier: cloneCandidate(d.selectedFrontier),
      cheapestRejected: cloneCandidate(d.cheapestRejected),
      knownReturnPath: Array.isArray(d.knownReturnPath) ? d.knownReturnPath.map(clonePoint) : [],
      formula: d.formula || null,
      fromPhase: d.fromPhase || null,
      toPhase: d.toPhase || null,
      returnNextCell: clonePoint(d.returnNextCell)
    };
  }

  // Independent BFS inside mission.js so guards never rely on planner distances.
  function computeGuardHomeDistances(knownCells, width, height, entranceId) {
    var size = width * height;
    var dist = new Int32Array(size);
    var parent = new Int32Array(size);
    var queue = new Int32Array(size);
    dist.fill(-1);
    parent.fill(-1);

    if (entranceId < 0 || entranceId >= size || !isTraversable(knownCells[entranceId])) {
      return { dist: dist, parent: parent };
    }

    var head = 0;
    var tail = 0;
    dist[entranceId] = 0;
    queue[tail] = entranceId;
    tail += 1;

    while (head < tail) {
      var cur = queue[head];
      head += 1;
      var cx = cur % width;
      var cy = (cur - cx) / width;
      var nextDist = dist[cur] + 1;

      for (var i = 0; i < DIRS.length; i += 1) {
        var nx = cx + DIRS[i].dx;
        var ny = cy + DIRS[i].dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
          continue;
        }
        var nid = ny * width + nx;
        if (dist[nid] !== -1 || !isTraversable(knownCells[nid])) {
          continue;
        }
        dist[nid] = nextDist;
        parent[nid] = cur;
        queue[tail] = nid;
        tail += 1;
      }
    }

    return { dist: dist, parent: parent };
  }

  function buildReturnPath(parent, entranceId, startId, width) {
    if (startId === entranceId) {
      var x0 = startId % width;
      return [{ x: x0, y: (startId - x0) / width, id: startId }];
    }
    var path = [];
    var cur = startId;
    while (cur !== -1) {
      var x = cur % width;
      path.push({ x: x, y: (cur - x) / width, id: cur });
      if (cur === entranceId) {
        return path;
      }
      cur = parent[cur];
    }
    return [];
  }

  function createMission(world, options) {
    if (!world || typeof world !== 'object' || typeof world.sense !== 'function' || !world.entrance) {
      throw new TypeError('valid world handle with entrance and sense() is required');
    }
    if (!Number.isInteger(world.width) || world.width < 1 || world.width > 40 ||
        !Number.isInteger(world.height) || world.height < 1 || world.height > 40) {
      throw new RangeError('world dimensions must be integers in 1..40');
    }
    if (!Number.isSafeInteger(world.initialBattery) || world.initialBattery < 1) {
      throw new RangeError('world initialBattery must be a safe positive integer');
    }
    if (!Number.isInteger(world.entrance.x) || !Number.isInteger(world.entrance.y) ||
        world.entrance.x < 0 || world.entrance.y < 0 ||
        world.entrance.x >= world.width || world.entrance.y >= world.height) {
      throw new RangeError('world entrance coordinates out of bounds');
    }

    var opts = options || {};
    var plannerImpl = opts.planner || RESQ.planner;
    var width = world.width;
    var height = world.height;
    var entrance = { x: world.entrance.x, y: world.entrance.y, id: world.entrance.y * width + world.entrance.x };
    var initialBattery = world.initialBattery;

    var knownCells = new Uint8Array(width * height);
    knownCells.fill(CELL.UNKNOWN);
    knownCells[entrance.id] = CELL.OPEN;

    var position = { x: entrance.x, y: entrance.y, id: entrance.id };
    var battery = initialBattery;
    var steps = 0;
    var phase = 'EXPLORE';
    var error = null;

    var survivorById = new Map();
    var knownDistanceHome = 0;
    var knownReturnPath = [clonePoint(entrance)];
    var currentDecision = null;
    var savedTurnDecision = null;
    var decisionHistory = [];

    function pushDecision(decision) {
      var copy = cloneDecision(decision);
      currentDecision = copy;
      decisionHistory.push(copy);
      if (decisionHistory.length > 3) {
        decisionHistory.shift();
      }
    }

    function recordError(code, message, proposedMove) {
      phase = 'ERROR';
      error = {
        code: code,
        message: message,
        proposedMove: proposedMove ? { x: proposedMove.x, y: proposedMove.y } : null
      };
      pushDecision({
        step: steps,
        action: 'ERROR',
        phase: 'ERROR',
        nextPhase: 'ERROR',
        reason: code,
        latchedReturn: false,
        position: clonePoint(position),
        nextCell: null,
        battery: battery,
        knownDistanceHome: knownDistanceHome,
        manhattanDistanceHome: Math.abs(position.x - entrance.x) + Math.abs(position.y - entrance.y),
        knownReturnPath: knownReturnPath.map(clonePoint)
      });
    }

    function scanCurrentCell() {
      var readings = world.sense(position.x, position.y);
      for (var i = 0; i < readings.length; i += 1) {
        var r = readings[i];
        var nx = r.x;
        var ny = r.y;
        if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < 0 || ny < 0 || nx >= width || ny >= height) {
          recordError('INVALID_SENSOR_READING', 'Sensor returned out-of-bounds cell', { x: nx, y: ny });
          return false;
        }
        if (Math.abs(nx - position.x) + Math.abs(ny - position.y) !== 1) {
          recordError('INVALID_SENSOR_READING', 'Sensor returned non-orthogonal cell', { x: nx, y: ny });
          return false;
        }
        if (r.cell !== CELL.WALL && r.cell !== CELL.OPEN && r.cell !== CELL.PERSON) {
          recordError('INVALID_SENSOR_READING', 'Sensor returned invalid cell value ' + String(r.cell), { x: nx, y: ny });
          return false;
        }
        var nid = ny * width + nx;
        knownCells[nid] = r.cell;
        if (r.cell === CELL.PERSON && !survivorById.has(nid)) {
          survivorById.set(nid, {
            id: nid,
            x: nx,
            y: ny,
            discoveredAtStep: steps
          });
        }
      }
      return true;
    }

    function refreshHomeRoute() {
      var home = computeGuardHomeDistances(knownCells, width, height, entrance.id);
      var dRaw = home.dist[position.id];
      knownDistanceHome = dRaw >= 0 ? dRaw : Infinity;
      knownReturnPath = dRaw >= 0 ? buildReturnPath(home.parent, entrance.id, position.id, width) : [];
      return home;
    }

    function callPlanner() {
      return plannerImpl.planNextStep({
        knownCells: new Uint8Array(knownCells),
        width: width,
        height: height,
        position: clonePoint(position),
        entrance: clonePoint(entrance),
        battery: battery,
        phase: phase
      });
    }

    function saveTurnEvidence(decision) {
      if (savedTurnDecision !== null) {
        return;
      }
      var rej = cloneCandidate(decision.cheapestRejected);
      savedTurnDecision = {
        step: steps,
        fromPhase: 'EXPLORE',
        toPhase: 'RETURN',
        reason: decision.reason,
        position: clonePoint(position),
        battery: battery,
        knownDistanceHome: knownDistanceHome,
        manhattanDistanceHome: Math.abs(position.x - entrance.x) + Math.abs(position.y - entrance.y),
        candidateCount: decision.candidateCount || 0,
        safeCandidateCount: decision.safeCandidateCount || 0,
        cheapestRejected: rej,
        formula: rej ? rej.formula + ' > ' + battery : null,
        knownReturnPath: knownReturnPath.map(clonePoint),
        returnNextCell: clonePoint(decision.nextCell)
      };
    }

    function evaluateAfterObservation() {
      refreshHomeRoute();
      if (!Number.isFinite(knownDistanceHome)) {
        recordError('NO_KNOWN_ROUTE_HOME', 'Robot has no known route home from current position', null);
        return;
      }

      if (phase === 'RETURN' && position.id === entrance.id) {
        phase = 'COMPLETE';
        pushDecision({
          step: steps,
          action: 'COMPLETE',
          phase: 'COMPLETE',
          nextPhase: 'COMPLETE',
          reason: 'REACHED_ENTRANCE',
          latchedReturn: false,
          position: clonePoint(position),
          nextCell: null,
          battery: battery,
          knownDistanceHome: 0,
          manhattanDistanceHome: 0,
          knownReturnPath: [clonePoint(entrance)]
        });
        return;
      }

      var decision = callPlanner();
      if (!decision || typeof decision.action !== 'string') {
        recordError('INVALID_PLANNER_OUTPUT', 'Planner did not return a valid decision object', null);
        return;
      }

      if (decision.action === 'ERROR') {
        recordError(decision.reason || 'PLANNER_ERROR', 'Planner reported error', decision.nextCell);
        return;
      }

      if (phase === 'EXPLORE' && (decision.latchedReturn || decision.nextPhase === 'RETURN')) {
        saveTurnEvidence(decision);
        phase = 'RETURN';
      }

      if (phase === 'RETURN' && position.id === entrance.id) {
        phase = 'COMPLETE';
        pushDecision({
          step: steps,
          action: 'COMPLETE',
          phase: 'COMPLETE',
          nextPhase: 'COMPLETE',
          reason: decision.reason || 'REACHED_ENTRANCE',
          latchedReturn: Boolean(decision.latchedReturn),
          position: clonePoint(position),
          nextCell: null,
          battery: battery,
          knownDistanceHome: 0,
          manhattanDistanceHome: 0,
          candidateCount: decision.candidateCount || 0,
          safeCandidateCount: decision.safeCandidateCount || 0,
          rejectedCandidateCount: decision.rejectedCandidateCount || 0,
          cheapestRejected: cloneCandidate(decision.cheapestRejected),
          knownReturnPath: [clonePoint(entrance)],
          formula: decision.cheapestRejected ? decision.cheapestRejected.formula + ' > ' + battery : null,
          fromPhase: 'EXPLORE',
          toPhase: 'RETURN'
        });
        return;
      }

      pushDecision({
        step: steps,
        action: decision.action,
        phase: phase,
        nextPhase: phase,
        reason: decision.reason,
        latchedReturn: Boolean(decision.latchedReturn),
        position: clonePoint(position),
        nextCell: clonePoint(decision.nextCell),
        battery: battery,
        knownDistanceHome: knownDistanceHome,
        manhattanDistanceHome: Math.abs(position.x - entrance.x) + Math.abs(position.y - entrance.y),
        candidateCount: decision.candidateCount || 0,
        safeCandidateCount: decision.safeCandidateCount || 0,
        rejectedCandidateCount: decision.rejectedCandidateCount || 0,
        selectedFrontier: cloneCandidate(decision.selectedFrontier),
        cheapestRejected: cloneCandidate(decision.cheapestRejected),
        knownReturnPath: knownReturnPath.map(clonePoint),
        formula: decision.latchedReturn && decision.cheapestRejected
          ? decision.cheapestRejected.formula + ' > ' + battery
          : (decision.selectedFrontier ? decision.selectedFrontier.formula + ' <= ' + battery : null),
        fromPhase: decision.latchedReturn ? 'EXPLORE' : null,
        toPhase: decision.latchedReturn ? 'RETURN' : null,
        returnNextCell: decision.latchedReturn ? clonePoint(decision.nextCell) : null
      });
    }

    function guardProposedMove(proposed, preMovePhase, preMoveHome) {
      if (!proposed || !Number.isInteger(proposed.x) || !Number.isInteger(proposed.y)) {
        return { ok: false, code: 'INVALID_MOVE_COORDS', message: 'Proposed move missing integer coordinates' };
      }
      var qx = proposed.x;
      var qy = proposed.y;
      if (qx < 0 || qy < 0 || qx >= width || qy >= height) {
        return { ok: false, code: 'OUT_OF_BOUNDS', message: 'Proposed move out of bounds' };
      }
      if (Math.abs(qx - position.x) + Math.abs(qy - position.y) !== 1) {
        return { ok: false, code: 'NOT_ORTHOGONALLY_ADJACENT', message: 'Proposed move is not orthogonally adjacent' };
      }
      var qid = qy * width + qx;
      if (!isTraversable(knownCells[qid])) {
        return { ok: false, code: 'NOT_KNOWN_TRAVERSABLE', message: 'Proposed move cell is not known traversable' };
      }
      var distHomeQ = preMoveHome.dist[qid];
      if (distHomeQ < 0) {
        return { ok: false, code: 'NO_KNOWN_ROUTE_HOME', message: 'Proposed move has no finite known route home' };
      }
      if (battery - 1 < distHomeQ + 1) {
        return { ok: false, code: 'BATTERY_RESERVE_VIOLATION', message: 'Move would violate one-unit home reserve' };
      }
      if (preMovePhase === 'RETURN') {
        var distHomeP = preMoveHome.dist[position.id];
        if (distHomeP < 0 || distHomeQ !== distHomeP - 1) {
          return { ok: false, code: 'RETURN_DISTANCE_NOT_DECREASING', message: 'RETURN move must reduce known home distance by exactly 1' };
        }
      }
      return { ok: true, id: qid, x: qx, y: qy };
    }

    function step() {
      if (phase === 'COMPLETE' || phase === 'ERROR') {
        return getSnapshot();
      }

      var preMoveHome = refreshHomeRoute();
      if (!Number.isFinite(knownDistanceHome)) {
        recordError('NO_KNOWN_ROUTE_HOME', 'No known route home before move', null);
        return getSnapshot();
      }

      if (phase === 'RETURN' && position.id === entrance.id) {
        phase = 'COMPLETE';
        pushDecision({
          step: steps,
          action: 'COMPLETE',
          phase: 'COMPLETE',
          nextPhase: 'COMPLETE',
          reason: 'REACHED_ENTRANCE',
          latchedReturn: false,
          position: clonePoint(position),
          nextCell: null,
          battery: battery,
          knownDistanceHome: 0,
          manhattanDistanceHome: 0,
          knownReturnPath: [clonePoint(entrance)]
        });
        return getSnapshot();
      }

      var proposal = callPlanner();
      if (!proposal || typeof proposal.action !== 'string') {
        recordError('INVALID_PLANNER_OUTPUT', 'Planner returned invalid output', null);
        return getSnapshot();
      }
      if (proposal.action === 'ERROR') {
        recordError(proposal.reason || 'PLANNER_ERROR', 'Planner reported error', proposal.nextCell);
        return getSnapshot();
      }
      if (phase === 'EXPLORE' && (proposal.latchedReturn || proposal.nextPhase === 'RETURN')) {
        saveTurnEvidence(proposal);
        phase = 'RETURN';
      }
      if (phase === 'RETURN' && position.id === entrance.id) {
        phase = 'COMPLETE';
        pushDecision({
          step: steps,
          action: 'COMPLETE',
          phase: 'COMPLETE',
          nextPhase: 'COMPLETE',
          reason: proposal.reason || 'REACHED_ENTRANCE',
          latchedReturn: Boolean(proposal.latchedReturn),
          position: clonePoint(position),
          nextCell: null,
          battery: battery,
          knownDistanceHome: 0,
          manhattanDistanceHome: 0,
          knownReturnPath: [clonePoint(entrance)]
        });
        return getSnapshot();
      }
      if (proposal.action !== 'MOVE') {
        recordError('UNEXPECTED_PLANNER_ACTION', 'Expected MOVE action, got ' + proposal.action, proposal.nextCell);
        return getSnapshot();
      }

      var check = guardProposedMove(proposal.nextCell, phase, preMoveHome);
      if (!check.ok) {
        recordError(check.code, check.message, proposal.nextCell);
        return getSnapshot();
      }

      // Commit exactly one move, one battery decrement, one step increment.
      position = { x: check.x, y: check.y, id: check.id };
      battery -= 1;
      steps += 1;

      if (!scanCurrentCell()) {
        return getSnapshot();
      }
      evaluateAfterObservation();
      return getSnapshot();
    }

    function run(maxSteps) {
      var limit = Number.isInteger(maxSteps) && maxSteps > 0 ? maxSteps : initialBattery + 10;
      var count = 0;
      while (phase !== 'COMPLETE' && phase !== 'ERROR' && count < limit) {
        step();
        count += 1;
      }
      return getSnapshot();
    }

    function getSnapshot() {
      var survivors = Array.from(survivorById.values())
        .sort(function (a, b) {
          if (a.discoveredAtStep !== b.discoveredAtStep) {
            return a.discoveredAtStep - b.discoveredAtStep;
          }
          return a.id - b.id;
        })
        .map(function (s) {
          return { id: s.id, x: s.x, y: s.y, discoveredAtStep: s.discoveredAtStep };
        });

      var finiteHome = Number.isFinite(knownDistanceHome);
      return {
        worldName: world.name,
        width: width,
        height: height,
        knownCells: new Uint8Array(knownCells),
        position: clonePoint(position),
        entrance: clonePoint(entrance),
        battery: battery,
        initialBattery: initialBattery,
        steps: steps,
        phase: phase,
        error: error ? { code: error.code, message: error.message, proposedMove: clonePoint(error.proposedMove) } : null,
        survivors: survivors,
        knownDistanceHome: knownDistanceHome,
        manhattanDistanceHome: Math.abs(position.x - entrance.x) + Math.abs(position.y - entrance.y),
        projectedBatteryAtHome: finiteHome ? battery - knownDistanceHome : null,
        spendableMargin: finiteHome ? battery - knownDistanceHome - 1 : null,
        knownReturnPath: knownReturnPath.map(clonePoint),
        currentDecision: cloneDecision(currentDecision),
        savedTurnDecision: cloneDecision(savedTurnDecision),
        lastThreeDecisions: decisionHistory.map(cloneDecision)
      };
    }

    // Initialization: sense entrance orthogonal neighbours and evaluate initial plan.
    if (scanCurrentCell()) {
      evaluateAfterObservation();
    }

    return Object.freeze({
      step: step,
      run: run,
      getSnapshot: getSnapshot
    });
  }

  RESQ.mission = Object.freeze({
    createMission: createMission
  });
})(typeof window !== 'undefined' ? window : globalThis);
