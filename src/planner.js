(function (global) {
  'use strict';

  var RESQ = global.RESQ = global.RESQ || {};
  var CELL = RESQ.CELL;
  var DIRS = RESQ.DIRS;

  function isTraversable(value) {
    return value === CELL.OPEN || value === CELL.PERSON;
  }

  function coordsOf(id, width) {
    var x = id % width;
    var y = (id - x) / width;
    return { x: x, y: y, id: id };
  }

  function bfsDistances(knownCells, width, height, startId) {
    var size = width * height;
    var dist = new Int32Array(size);
    var parent = new Int32Array(size);
    var queue = new Int32Array(size);
    dist.fill(-1);
    parent.fill(-1);

    if (startId < 0 || startId >= size || !isTraversable(knownCells[startId])) {
      return { dist: dist, parent: parent };
    }

    var head = 0;
    var tail = 0;
    dist[startId] = 0;
    queue[tail] = startId;
    tail += 1;

    while (head < tail) {
      var current = queue[head];
      head += 1;
      var cx = current % width;
      var cy = (current - cx) / width;
      var nextDist = dist[current] + 1;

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
        parent[nid] = current;
        queue[tail] = nid;
        tail += 1;
      }
    }

    return { dist: dist, parent: parent };
  }

  function reconstructPath(parent, startId, targetId) {
    if (startId === targetId) {
      return [startId];
    }
    var reversed = [];
    var cur = targetId;
    while (cur !== -1) {
      reversed.push(cur);
      if (cur === startId) {
        break;
      }
      cur = parent[cur];
    }
    if (reversed.length === 0 || reversed[reversed.length - 1] !== startId) {
      return [];
    }
    reversed.reverse();
    return reversed;
  }

  function hasUnknownNeighbour(knownCells, width, height, id) {
    var x = id % width;
    var y = (id - x) / width;
    for (var i = 0; i < DIRS.length; i += 1) {
      var nx = x + DIRS[i].dx;
      var ny = y + DIRS[i].dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
        continue;
      }
      if (knownCells[ny * width + nx] === CELL.UNKNOWN) {
        return true;
      }
    }
    return false;
  }

  function formatCandidate(id, width, dRobot, dHome, battery) {
    var pt = coordsOf(id, width);
    var required = dRobot + dHome + 1;
    return {
      id: pt.id,
      x: pt.x,
      y: pt.y,
      distFromRobot: dRobot,
      distFromHome: dHome,
      reserve: 1,
      required: required,
      battery: battery,
      deficit: required - battery,
      formula: dRobot + ' + ' + dHome + ' + 1 = ' + required
    };
  }

  function isBetterSafe(candidate, best) {
    if (!best) return true;
    if (candidate.distFromRobot !== best.distFromRobot) {
      return candidate.distFromRobot < best.distFromRobot;
    }
    if (candidate.distFromHome !== best.distFromHome) {
      return candidate.distFromHome < best.distFromHome;
    }
    return candidate.id < best.id;
  }

  function isCheaperRejected(candidate, best) {
    if (!best) return true;
    if (candidate.required !== best.required) {
      return candidate.required < best.required;
    }
    if (candidate.distFromRobot !== best.distFromRobot) {
      return candidate.distFromRobot < best.distFromRobot;
    }
    if (candidate.distFromHome !== best.distFromHome) {
      return candidate.distFromHome < best.distFromHome;
    }
    return candidate.id < best.id;
  }

  function planNextStep(input) {
    var knownCells = input.knownCells;
    var width = input.width;
    var height = input.height;
    var robotId = input.position.y * width + input.position.x;
    var entranceId = input.entrance.y * width + input.entrance.x;
    var battery = input.battery;
    var phase = input.phase;
    var size = width * height;

    var homeBfs = bfsDistances(knownCells, width, height, entranceId);
    var robotBfs = bfsDistances(knownCells, width, height, robotId);
    var dHomeRaw = homeBfs.dist[robotId];
    var knownDistanceHome = dHomeRaw >= 0 ? dHomeRaw : Infinity;
    var manhattanDistanceHome = Math.abs(input.position.x - input.entrance.x) + Math.abs(input.position.y - input.entrance.y);
    var returnIds = dHomeRaw >= 0 ? reconstructPath(homeBfs.parent, entranceId, robotId).reverse() : [];
    var knownReturnPath = returnIds.map(function (id) { return coordsOf(id, width); });

    var base = {
      phase: phase,
      position: coordsOf(robotId, width),
      battery: battery,
      knownDistanceHome: knownDistanceHome,
      manhattanDistanceHome: manhattanDistanceHome,
      knownReturnPath: knownReturnPath,
      latchedReturn: false,
      candidateCount: 0,
      safeCandidateCount: 0,
      rejectedCandidateCount: 0,
      selectedFrontier: null,
      cheapestRejected: null,
      nextCell: null
    };

    if (phase === 'COMPLETE' || phase === 'ERROR') {
      base.action = 'HALT';
      base.nextPhase = phase;
      base.reason = phase === 'COMPLETE' ? 'MISSION_COMPLETE' : 'MISSION_ERROR';
      return base;
    }

    if (dHomeRaw < 0) {
      base.action = 'ERROR';
      base.nextPhase = 'ERROR';
      base.reason = 'NO_KNOWN_ROUTE_HOME';
      return base;
    }

    if (phase === 'RETURN') {
      if (robotId === entranceId) {
        base.action = 'COMPLETE';
        base.nextPhase = 'COMPLETE';
        base.reason = 'REACHED_ENTRANCE';
        return base;
      }
      if (returnIds.length < 2) {
        base.action = 'ERROR';
        base.nextPhase = 'ERROR';
        base.reason = 'NO_KNOWN_ROUTE_HOME';
        return base;
      }
      base.action = 'MOVE';
      base.nextPhase = 'RETURN';
      base.reason = 'FOLLOW_RETURN_PATH';
      base.nextCell = coordsOf(returnIds[1], width);
      return base;
    }

    // EXPLORE phase: evaluate every reachable traversable frontier cell.
    var bestSafe = null;
    var cheapestRejected = null;
    var candidateCount = 0;
    var safeCount = 0;
    var rejectedCount = 0;

    for (var id = 0; id < size; id += 1) {
      if (!isTraversable(knownCells[id])) {
        continue;
      }
      var dRobot = robotBfs.dist[id];
      var dHome = homeBfs.dist[id];
      // Reject unreachable candidates before arithmetic.
      if (dRobot < 0 || dHome < 0) {
        continue;
      }
      if (!hasUnknownNeighbour(knownCells, width, height, id)) {
        continue;
      }

      candidateCount += 1;
      var candidate = formatCandidate(id, width, dRobot, dHome, battery);
      if (candidate.required <= battery) {
        safeCount += 1;
        if (isBetterSafe(candidate, bestSafe)) {
          bestSafe = candidate;
        }
      } else {
        rejectedCount += 1;
        if (isCheaperRejected(candidate, cheapestRejected)) {
          cheapestRejected = candidate;
        }
      }
    }

    base.candidateCount = candidateCount;
    base.safeCandidateCount = safeCount;
    base.rejectedCandidateCount = rejectedCount;
    base.cheapestRejected = cheapestRejected;

    if (bestSafe) {
      base.selectedFrontier = bestSafe;
      if (bestSafe.id === robotId) {
        base.action = 'ERROR';
        base.nextPhase = 'ERROR';
        base.reason = 'CURRENT_CELL_HAS_UNKNOWN_NEIGHBOUR';
        return base;
      }
      var exploreIds = reconstructPath(robotBfs.parent, robotId, bestSafe.id);
      if (exploreIds.length < 2) {
        base.action = 'ERROR';
        base.nextPhase = 'ERROR';
        base.reason = 'FRONTIER_PATH_UNAVAILABLE';
        return base;
      }
      base.action = 'MOVE';
      base.nextPhase = 'EXPLORE';
      base.reason = 'EXPLORE_FRONTIER';
      base.nextCell = coordsOf(exploreIds[1], width);
      return base;
    }

    // No safe frontier exists: permanently latch RETURN.
    base.latchedReturn = true;
    base.reason = candidateCount === 0 ? 'NO_FRONTIER' : 'INSUFFICIENT_BATTERY';
    if (robotId === entranceId) {
      base.action = 'COMPLETE';
      base.nextPhase = 'COMPLETE';
      return base;
    }
    if (returnIds.length < 2) {
      base.action = 'ERROR';
      base.nextPhase = 'ERROR';
      base.reason = 'NO_KNOWN_ROUTE_HOME';
      return base;
    }
    base.action = 'MOVE';
    base.nextPhase = 'RETURN';
    base.nextCell = coordsOf(returnIds[1], width);
    return base;
  }

  RESQ.planner = Object.freeze({
    bfsDistances: bfsDistances,
    planNextStep: planNextStep
  });
})(typeof window !== 'undefined' ? window : globalThis);
