(function (global) {
  'use strict';

  var RESQ_TEST = global.RESQ_TEST = global.RESQ_TEST || {};

  RESQ_TEST.fixtures = Object.freeze({
    corridor10: {
      label: 'Corridor b=10',
      makeWorld: function () { return global.RESQ.world.createCorridorWorld(10); },
      expected: {
        furthestX: 4,
        moves: 8,
        finalBattery: 2,
        people: 1,
        phase: 'COMPLETE'
      }
    },
    corridor11: {
      label: 'Corridor b=11',
      makeWorld: function () { return global.RESQ.world.createCorridorWorld(11); },
      expected: {
        furthestX: 5,
        moves: 10,
        finalBattery: 1,
        people: 1,
        phase: 'COMPLETE',
        turnBattery: 6,
        turnHomeDist: 5,
        turnRequired: 8,
        turnFormulaParts: [1, 6, 1, 8],
        unknownCell: { x: 7, y: 1 }
      }
    },
    corridor12: {
      label: 'Corridor b=12',
      makeWorld: function () { return global.RESQ.world.createCorridorWorld(12); },
      expected: {
        furthestX: 5,
        moves: 10,
        finalBattery: 2,
        people: 1,
        phase: 'COMPLETE'
      }
    },
    corridor13: {
      label: 'Corridor b=13',
      makeWorld: function () { return global.RESQ.world.createCorridorWorld(13); },
      expected: {
        furthestX: 6,
        moves: 12,
        finalBattery: 1,
        people: 2,
        phase: 'COMPLETE',
        secondPersonStep: 6,
        secondPersonCoords: { x: 7, y: 1 }
      }
    },
    aroundWall23: {
      label: 'Around the Wall b=23',
      makeWorld: function () { return global.RESQ.world.createAroundWallWorld(23); },
      expected: {
        turnPos: { x: 1, y: 3 },
        turnHomeDist: 11,
        turnManhattan: 3,
        moves: 22,
        finalBattery: 1,
        people: 1,
        phase: 'COMPLETE'
      }
    },
    battery1: {
      label: 'Battery 1',
      makeWorld: function () { return global.RESQ.world.createCorridorWorld(1); },
      expected: {
        moves: 0,
        finalBattery: 1,
        people: 0,
        phase: 'COMPLETE'
      }
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
