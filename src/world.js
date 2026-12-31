(function (global) {
  'use strict';

  var RESQ = global.RESQ = global.RESQ || {};

  var CELL = Object.freeze({
    UNKNOWN: 0,
    WALL: 1,
    OPEN: 2,
    PERSON: 3
  });

  // Fixed orthogonal neighbour order: North, East, South, West.
  var DIRS = Object.freeze([
    Object.freeze({ name: 'N', dx: 0, dy: -1 }),
    Object.freeze({ name: 'E', dx: 1, dy: 0 }),
    Object.freeze({ name: 'S', dx: 0, dy: 1 }),
    Object.freeze({ name: 'W', dx: -1, dy: 0 })
  ]);

  function assertIntRange(value, min, max, label) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new RangeError(label + ' must be an integer between ' + min + ' and ' + max);
    }
  }

  function assertPositiveInt(value, label) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(label + ' must be a safe positive integer');
    }
  }

  function assertInBounds(x, y, width, height) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      throw new RangeError('Coordinates out of bounds: (' + x + ',' + y + ')');
    }
  }

  function mulberry32(seed) {
    var state = seed >>> 0;
    return function nextRandom() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function createWorld(spec) {
    if (!spec || typeof spec !== 'object' || !spec.entrance) {
      throw new TypeError('world spec and entrance are required');
    }
    var width = spec.width;
    var height = spec.height;
    var battery = spec.initialBattery;
    var entranceX = spec.entrance.x;
    var entranceY = spec.entrance.y;
    var name = spec.name || 'custom';

    assertIntRange(width, 1, 40, 'width');
    assertIntRange(height, 1, 40, 'height');
    assertPositiveInt(battery, 'initialBattery');
    assertInBounds(entranceX, entranceY, width, height);

    var size = width * height;
    if (!(spec.cells instanceof Uint8Array) || spec.cells.length !== size) {
      throw new TypeError('cells must be a Uint8Array of length width * height');
    }

    // Copy private terrain into an isolated closure array.
    var terrain = new Uint8Array(size);
    for (var ci = 0; ci < size; ci += 1) {
      var cv = spec.cells[ci];
      if (cv !== CELL.WALL && cv !== CELL.OPEN && cv !== CELL.PERSON) {
        throw new RangeError('Invalid cell value ' + cv + ' at index ' + ci);
      }
      terrain[ci] = cv;
    }
    var entranceId = entranceY * width + entranceX;
    if (terrain[entranceId] === CELL.WALL) {
      throw new RangeError('Entrance cell (' + entranceX + ',' + entranceY + ') cannot be a wall');
    }
    terrain[entranceId] = CELL.OPEN;

    var entranceObj = Object.freeze({ x: entranceX, y: entranceY, id: entranceId });

    function sense(x, y) {
      assertInBounds(x, y, width, height);
      var currentCell = terrain[y * width + x];
      if (currentCell !== CELL.OPEN && currentCell !== CELL.PERSON) {
        throw new Error('Cannot sense from non-traversable cell (' + x + ',' + y + ')');
      }
      var readings = [];
      for (var i = 0; i < DIRS.length; i += 1) {
        var dir = DIRS[i];
        var nx = x + dir.dx;
        var ny = y + dir.dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) {
          var nid = ny * width + nx;
          readings.push({
            dir: dir.name,
            x: nx,
            y: ny,
            id: nid,
            cell: terrain[nid]
          });
        }
      }
      return readings;
    }

    return Object.freeze({
      name: name,
      width: width,
      height: height,
      entrance: entranceObj,
      initialBattery: battery,
      sense: sense
    });
  }

  function createCorridorWorld(battery) {
    var width = 9;
    var height = 3;
    var initialBattery = battery === undefined ? 11 : battery;
    assertPositiveInt(initialBattery, 'battery');

    var cells = new Uint8Array(width * height);
    cells.fill(CELL.WALL);
    for (var x = 0; x < width; x += 1) {
      cells[1 * width + x] = CELL.OPEN;
    }
    cells[1 * width + 3] = CELL.PERSON;
    cells[1 * width + 7] = CELL.PERSON;

    return createWorld({
      name: 'corridor',
      width: width,
      height: height,
      entrance: { x: 0, y: 1 },
      initialBattery: initialBattery,
      cells: cells
    });
  }

  function createAroundWallWorld(battery) {
    var width = 7;
    var height = 5;
    var initialBattery = battery === undefined ? 23 : battery;
    assertPositiveInt(initialBattery, 'battery');

    var cells = new Uint8Array(width * height);
    cells.fill(CELL.WALL);
    for (var x = 0; x <= 5; x += 1) {
      cells[1 * width + x] = CELL.OPEN;
      cells[3 * width + x] = CELL.OPEN;
    }
    cells[2 * width + 5] = CELL.OPEN;
    cells[3 * width + 0] = CELL.PERSON;

    return createWorld({
      name: 'around-the-wall',
      width: width,
      height: height,
      entrance: { x: 0, y: 1 },
      initialBattery: initialBattery,
      cells: cells
    });
  }

  function createJudgeWorld(seed, battery) {
    assertIntRange(seed, 0, 4294967295, 'seed');
    var initialBattery = battery === undefined ? 30 : battery;
    assertPositiveInt(initialBattery, 'battery');

    var width = 15;
    var height = 11;
    var entranceX = 0;
    var entranceY = 5;
    var entranceId = entranceY * width + entranceX;
    var rng = mulberry32(seed);
    var cells = new Uint8Array(width * height);
    var openNonEntrance = [];

    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        var id = y * width + x;
        if (id === entranceId) {
          cells[id] = CELL.OPEN;
        } else if (rng() < 0.25) {
          cells[id] = CELL.WALL;
        } else {
          cells[id] = CELL.OPEN;
          openNonEntrance.push(id);
        }
      }
    }

    // Fisher-Yates shuffle to pick distinct open non-entrance survivor cells.
    for (var i = openNonEntrance.length - 1; i > 0; i -= 1) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = openNonEntrance[i];
      openNonEntrance[i] = openNonEntrance[j];
      openNonEntrance[j] = tmp;
    }

    var survivorCount = Math.min(5, openNonEntrance.length);
    for (var s = 0; s < survivorCount; s += 1) {
      cells[openNonEntrance[s]] = CELL.PERSON;
    }

    return createWorld({
      name: 'judge',
      width: width,
      height: height,
      entrance: { x: entranceX, y: entranceY },
      initialBattery: initialBattery,
      cells: cells
    });
  }

  function createCustomWorld(config) {
    if (!config || typeof config !== 'object') {
      throw new TypeError('custom world config must be an object');
    }
    var width = config.width;
    var height = config.height;
    assertIntRange(width, 1, 40, 'width');
    assertIntRange(height, 1, 40, 'height');
    var cells = new Uint8Array(width * height);
    cells.fill(CELL.WALL);

    if (config.cells) {
      if (config.cells.length !== width * height) {
        throw new RangeError('custom cells length mismatch');
      }
      for (var i = 0; i < cells.length; i += 1) {
        var rawCell = config.cells[i];
        if (!Number.isInteger(rawCell) || (rawCell !== CELL.WALL && rawCell !== CELL.OPEN && rawCell !== CELL.PERSON)) {
          throw new RangeError('Invalid cell value ' + String(rawCell) + ' at index ' + i);
        }
        cells[i] = rawCell;
      }
    } else if (Array.isArray(config.rows)) {
      if (config.rows.length !== height) {
        throw new RangeError('custom rows length mismatch');
      }
      for (var y = 0; y < height; y += 1) {
        var row = config.rows[y];
        if (typeof row !== 'string' || row.length !== width) {
          throw new RangeError('custom row width mismatch at y=' + y);
        }
        for (var x = 0; x < width; x += 1) {
          var ch = row[x];
          if (ch === '#') cells[y * width + x] = CELL.WALL;
          else if (ch === 'P') cells[y * width + x] = CELL.PERSON;
          else if (ch === '.' || ch === 'E') cells[y * width + x] = CELL.OPEN;
          else throw new RangeError('Unknown custom map char: ' + ch);
        }
      }
    } else {
      throw new TypeError('custom world requires rows or cells');
    }

    if (Array.isArray(config.people)) {
      for (var p = 0; p < config.people.length; p += 1) {
        var pt = config.people[p];
        assertInBounds(pt.x, pt.y, width, height);
        if (config.entrance && pt.x === config.entrance.x && pt.y === config.entrance.y) {
          throw new RangeError('Person cannot be placed on entrance (' + pt.x + ',' + pt.y + ')');
        }
        cells[pt.y * width + pt.x] = CELL.PERSON;
      }
    }

    return createWorld({
      name: config.name || 'custom',
      width: width,
      height: height,
      entrance: config.entrance,
      initialBattery: config.initialBattery,
      cells: cells
    });
  }

  RESQ.CELL = CELL;
  RESQ.DIRS = DIRS;
  RESQ.world = Object.freeze({
    createCorridorWorld: createCorridorWorld,
    createAroundWallWorld: createAroundWallWorld,
    createJudgeWorld: createJudgeWorld,
    createCustomWorld: createCustomWorld
  });
})(typeof window !== 'undefined' ? window : globalThis);
