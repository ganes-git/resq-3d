(function (global) {
  'use strict';

  var RESQ = global.RESQ;

  var MAX_SEED = 4294967295;
  var MAX_JUDGE_BATTERY = 10000;
  var DECISION_HOLD_MS = 2000;

  var SPEED_MOVES_PER_SEC = Object.freeze({
    1: 3,
    3: 8
  });

  function $(id) {
    return document.getElementById(id);
  }

  var els = {
    canvas: $('sim-canvas'),
    canvasWrap: $('canvas-wrap'),
    hdrScenario: $('hdr-scenario'),
    hdrPhase: $('hdr-phase'),
    mapDims: $('map-dims'),
    btnRun: $('btn-run'),
    btnPause: $('btn-pause'),
    btnStep: $('btn-step'),
    btnReset: $('btn-reset'),
    btnReplay: $('btn-replay'),
    btnSpeed1x: $('btn-speed-1x'),
    btnSpeed3x: $('btn-speed-3x'),
    btnProofToggle: $('btn-proof-toggle'),
    proofDrawer: $('proof-drawer'),
    proofTabLive: $('proof-tab-live'),
    proofTabTurn: $('proof-tab-turn'),
    proofFields: $('proof-fields'),
    btnClearCompare: $('btn-clear-compare'),
    compareTable: $('compare-table'),
    valBattery: $('val-battery'),
    valHome: $('val-home'),
    valChargeHome: $('val-charge-home'),
    valPhase: $('val-phase'),
    valSurvivors: $('val-survivors'),
    valSteps: $('val-steps'),
    valMargin: $('val-margin'),
    valDecision: $('val-decision'),
    valDecisionFormula: $('val-decision-formula'),
    turnBlock: $('turn-block'),
    holdIndicator: $('hold-indicator'),
    turnEquation: $('turn-equation'),
    valTurnReason: $('val-turn-reason'),
    valTurnBreakdown: $('val-turn-breakdown'),
    valTurnCompare: $('val-turn-compare'),
    segReturn: $('seg-return'),
    segReserve: $('seg-reserve'),
    segSpare: $('seg-spare'),
    budgetCaption: $('budget-caption'),
    valLog: $('val-log'),
    outcomePanel: $('outcome-panel'),
    outcomeTitle: $('outcome-title'),
    outcomeBody: $('outcome-body'),
    footerDetail: $('footer-detail'),
    formCorridor: $('form-corridor'),
    inputCorridorBat: $('input-corridor-bat'),
    formJudge: $('form-judge'),
    inputJudgeSeed: $('input-judge-seed'),
    inputJudgeBat: $('input-judge-bat'),
    inputError: $('input-error')
  };

  var presetButtons = Array.prototype.slice.call(document.querySelectorAll('.btn-preset'));
  var view = RESQ.view.createView(els.canvas, els.canvasWrap);
  var reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  // Active scenario configuration (immutable descriptor used for Reset and Replay).
  var activeConfig = {
    presetId: 'corridor11',
    type: 'corridor',
    battery: 11,
    seed: null,
    label: 'Corridor · b=11'
  };

  var speedMode = 1;
  var mission = null;
  var isRunning = false;
  var hasStarted = false;
  var inDecisionHold = false;
  var holdSeen = false;
  var proofOpen = false;
  var proofTab = 'live';

  // Single scheduler with explicit cancellation and generation ID.
  var generationId = 0;
  var tickTimerId = null;
  var animRafId = null;
  var activeTimerCount = 0;

  var roverAngle = 0;
  var animState = null;

  // Per-run tracking strictly from live snapshots.
  var furthestPos = { x: 0, y: 0 };
  var runTrace = [];
  // Comparison table for completed fixed-corridor runs (11, 12, 13); starts empty.
  var comparisonResults = { 11: null, 12: null, 13: null };

  function buildWorld(cfg) {
    if (cfg.type === 'aroundWall') {
      return RESQ.world.createAroundWallWorld(cfg.battery);
    }
    if (cfg.type === 'judge') {
      return RESQ.world.createJudgeWorld(cfg.seed, cfg.battery);
    }
    return RESQ.world.createCorridorWorld(cfg.battery);
  }

  function presetConfig(presetId) {
    if (presetId === 'corridor11') {
      return { presetId: presetId, type: 'corridor', battery: 11, seed: null, label: 'Corridor · b=11' };
    }
    if (presetId === 'corridor12') {
      return { presetId: presetId, type: 'corridor', battery: 12, seed: null, label: 'Corridor · b=12' };
    }
    if (presetId === 'corridor13') {
      return { presetId: presetId, type: 'corridor', battery: 13, seed: null, label: 'Corridor · b=13' };
    }
    if (presetId === 'aroundWall23') {
      return { presetId: presetId, type: 'aroundWall', battery: 23, seed: null, label: 'Around Wall · b=23' };
    }
    if (presetId === 'battery1') {
      return { presetId: presetId, type: 'corridor', battery: 1, seed: null, label: 'Corridor · b=1' };
    }
    return null;
  }

  function clearValidation() {
    els.inputError.textContent = '';
    els.inputCorridorBat.classList.remove('is-invalid');
    els.inputJudgeSeed.classList.remove('is-invalid');
    els.inputJudgeBat.classList.remove('is-invalid');
  }

  function showValidation(message, badInput) {
    clearValidation();
    els.inputError.textContent = message;
    if (badInput) {
      badInput.classList.add('is-invalid');
    }
  }

  function parseStrictInteger(raw, min, max, label, inputEl) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (s.length === 0) {
      showValidation(label + ' cannot be empty.', inputEl);
      return null;
    }
    if (s === '-0' || !/^-?(0|[1-9]\d*)$/.test(s)) {
      showValidation(label + ' must be a whole integer without leading zeros.', inputEl);
      return null;
    }
    var n = Number(s);
    if (!Number.isFinite(n) || !Number.isSafeInteger(n)) {
      showValidation(label + ' must be a finite safe integer.', inputEl);
      return null;
    }
    if (n < min || n > max) {
      showValidation(label + ' must be between ' + min + ' and ' + max + '.', inputEl);
      return null;
    }
    return n === 0 ? 0 : n;
  }

  function dirName(from, to) {
    if (!from || !to) return '';
    if (to.x > from.x) return 'East';
    if (to.x < from.x) return 'West';
    if (to.y > from.y) return 'South';
    if (to.y < from.y) return 'North';
    return '';
  }

  function angleBetween(from, to) {
    if (!from || !to) return roverAngle;
    if (to.x > from.x) return 0;
    if (to.x < from.x) return Math.PI;
    if (to.y > from.y) return Math.PI / 2;
    if (to.y < from.y) return -Math.PI / 2;
    return roverAngle;
  }

  function phaseLabel(phase) {
    if (phase === 'EXPLORE') return 'Explore';
    if (phase === 'RETURN') return 'Return';
    if (phase === 'COMPLETE') return 'RETURNED';
    return 'Error';
  }

  function phaseClass(phase) {
    if (phase === 'EXPLORE') return 'phase-tag phase-explore';
    if (phase === 'RETURN') return 'phase-tag phase-return';
    if (phase === 'COMPLETE') return 'phase-tag phase-complete';
    return 'phase-tag phase-error';
  }

  function recordTracePoint(snap) {
    runTrace.push({
      step: snap.steps,
      x: snap.position.x,
      y: snap.position.y,
      battery: snap.battery,
      phase: snap.phase
    });
    var distFromStart = Math.abs(snap.position.x - snap.entrance.x) + Math.abs(snap.position.y - snap.entrance.y);
    var bestDist = Math.abs(furthestPos.x - snap.entrance.x) + Math.abs(furthestPos.y - snap.entrance.y);
    if (distFromStart > bestDist || (distFromStart === bestDist && snap.position.x > furthestPos.x)) {
      furthestPos = { x: snap.position.x, y: snap.position.y };
    }
  }

  function recordComparisonIfEligible(snap) {
    if (snap.phase !== 'COMPLETE') return;
    if (activeConfig.type !== 'corridor') return;
    if (snap.initialBattery !== 11 && snap.initialBattery !== 12 && snap.initialBattery !== 13) return;
    comparisonResults[snap.initialBattery] = {
      initialBattery: snap.initialBattery,
      furthestPos: '(' + furthestPos.x + ',' + furthestPos.y + ')',
      located: snap.survivors.length,
      returnedWith: snap.battery
    };
  }

  function renderComparisonTable() {
    var rows = els.compareTable.querySelectorAll('tbody tr');
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var bat = Number(row.getAttribute('data-bat'));
      var entry = comparisonResults[bat];
      row.classList.toggle('is-filled', Boolean(entry));
      row.querySelector('.c-furthest').textContent = entry ? entry.furthestPos : '—';
      row.querySelector('.c-located').textContent = entry ? String(entry.located) : '—';
      row.querySelector('.c-returned').textContent = entry ? String(entry.returnedWith) : '—';
    }
  }

  function formatDecisionSentence(snap) {
    var d = snap.currentDecision;
    if (!d) return 'Ready at entrance.';
    if (snap.phase === 'ERROR') {
      return 'Halted before move: ' + (snap.error ? snap.error.message : 'safety guard triggered') + '.';
    }
    if (snap.phase === 'COMPLETE') {
      if (snap.steps === 0) {
        if (snap.savedTurnDecision && snap.savedTurnDecision.reason === 'NO_FRONTIER') {
          return 'Stayed at the entrance — no reachable unknown frontier exists.';
        }
        return 'Stayed at the entrance — not enough charge for a safe trip.';
      }
      return 'Returned to the entrance in ' + snap.steps + ' moves with ' + snap.battery + ' left.';
    }
    if (inDecisionHold && isRunning && snap.savedTurnDecision) {
      return 'Not enough charge for another trip. Holding at (' + snap.position.x + ',' + snap.position.y + ').';
    }
    if (d.action === 'MOVE' && d.nextCell) {
      var dir = dirName(d.position, d.nextCell);
      if (snap.phase === 'RETURN') {
        return 'Returning ' + dir + ' to (' + d.nextCell.x + ',' + d.nextCell.y + '). ' + snap.knownDistanceHome + ' steps to entrance.';
      }
      if (d.selectedFrontier) {
        if (d.selectedFrontier.id === d.nextCell.id) {
          return 'Exploring ' + dir + ' to (' + d.nextCell.x + ',' + d.nextCell.y + ').';
        }
        return 'Exploring ' + dir + ' to (' + d.nextCell.x + ',' + d.nextCell.y + ') toward (' + d.selectedFrontier.x + ',' + d.selectedFrontier.y + ').';
      }
      return 'Moving ' + dir + ' to (' + d.nextCell.x + ',' + d.nextCell.y + ').';
    }
    return 'Waiting at (' + snap.position.x + ',' + snap.position.y + ').';
  }

  function formatLogLine(d) {
    if (!d) return '';
    var stepStr = 'S' + d.step;
    if (d.phase === 'ERROR') return stepStr + ' ERROR: ' + (d.reason || 'guard failed');
    if (d.phase === 'COMPLETE') return stepStr + ' COMPLETE (' + d.position.x + ',' + d.position.y + ') b=' + d.battery;
    if (d.latchedReturn && d.reason === 'NO_FRONTIER') return stepStr + ' TURN->RETURN: no frontier';
    if (d.latchedReturn && d.cheapestRejected) return stepStr + ' TURN->RETURN: ' + d.cheapestRejected.formula + ' > ' + d.battery;
    if (d.phase === 'RETURN' && d.nextCell) return stepStr + ' RETURN ' + dirName(d.position, d.nextCell) + ' -> (' + d.nextCell.x + ',' + d.nextCell.y + ') h=' + d.knownDistanceHome;
    if (d.nextCell && d.selectedFrontier) return stepStr + ' EXPLORE ' + dirName(d.position, d.nextCell) + ' -> (' + d.selectedFrontier.x + ',' + d.selectedFrontier.y + ') r=' + d.selectedFrontier.required;
    return stepStr + ' ' + d.phase + ' b=' + d.battery;
  }

  function formatTurnReason(td) {
    if (!td) return '';
    if (td.reason === 'NO_FRONTIER') {
      return 'No reachable unknown frontier remains (at (' + td.position.x + ',' + td.position.y + '), step ' + td.step + ').';
    }
    var cr = td.cheapestRejected;
    if (cr) {
      return cr.distFromRobot + ' outward + ' + cr.distFromHome + ' home + ' + cr.reserve + ' reserve = ' + cr.required + ' required · ' + td.battery + ' available · ' + cr.deficit + ' units short';
    }
    return 'Entered RETURN at (' + td.position.x + ',' + td.position.y + '), step ' + td.step + '.';
  }

  function renderProofDrawer(snap) {
    els.proofDrawer.hidden = !proofOpen;
    els.btnProofToggle.setAttribute('aria-expanded', String(proofOpen));
    if (!proofOpen) return;

    var hasTurn = Boolean(snap.savedTurnDecision);
    els.proofTabTurn.disabled = !hasTurn;
    if (proofTab === 'turn' && !hasTurn) {
      proofTab = 'live';
    }
    els.proofTabLive.classList.toggle('is-active', proofTab === 'live');
    els.proofTabLive.setAttribute('aria-pressed', String(proofTab === 'live'));
    els.proofTabTurn.classList.toggle('is-active', proofTab === 'turn');
    els.proofTabTurn.setAttribute('aria-pressed', String(proofTab === 'turn'));

    var src = proofTab === 'turn' && hasTurn ? snap.savedTurnDecision : snap.currentDecision;
    var rows = [];
    if (proofTab === 'turn' && hasTurn) {
      var cr = src.cheapestRejected;
      rows = [
        ['Snapshot', 'Turn @ step ' + src.step],
        ['Coords', '(' + src.position.x + ',' + src.position.y + ')'],
        ['Reachable', String(src.candidateCount)],
        ['Affordable', String(src.safeCandidateCount)],
        ['Rejected', cr ? '(' + cr.x + ',' + cr.y + ')' : 'none'],
        ['Route cost', cr ? cr.distFromRobot + '+' + cr.distFromHome + '+' + cr.reserve + '=' + cr.required : 'n/a'],
        ['Inequality', cr ? cr.required + ' > ' + src.battery + ' (-' + cr.deficit + ')' : 'NO_FRONTIER'],
        ['Reserve margin', String(src.battery - src.knownDistanceHome - 1)]
      ];
    } else if (src) {
      var cand = src.selectedFrontier || src.cheapestRejected;
      var ineq = 'n/a';
      if (cand) {
        ineq = cand.required <= src.battery
          ? cand.required + ' <= ' + src.battery + ' (ok)'
          : cand.required + ' > ' + src.battery + ' (-' + cand.deficit + ')';
      } else if (snap.phase === 'RETURN') {
        ineq = 'RETURN h=' + snap.knownDistanceHome;
      }
      rows = [
        ['Snapshot', 'Live @ step ' + snap.steps],
        ['Coords', '(' + snap.position.x + ',' + snap.position.y + ')'],
        ['Reachable', String(src.candidateCount || 0)],
        ['Affordable', String(src.safeCandidateCount || 0)],
        [src.selectedFrontier ? 'Chosen' : 'Rejected', cand ? '(' + cand.x + ',' + cand.y + ')' : 'none'],
        ['Route cost', cand ? cand.distFromRobot + '+' + cand.distFromHome + '+' + cand.reserve + '=' + cand.required : 'h=' + snap.knownDistanceHome],
        ['Inequality', ineq],
        ['Reserve margin', snap.spendableMargin === null ? '—' : String(snap.spendableMargin)]
      ];
    }

    els.proofFields.innerHTML = '';
    for (var i = 0; i < rows.length; i += 1) {
      var pair = document.createElement('div');
      pair.className = 'proof-pair';
      var dt = document.createElement('dt');
      dt.textContent = rows[i][0];
      var dd = document.createElement('dd');
      dd.textContent = rows[i][1];
      pair.appendChild(dt);
      pair.appendChild(dd);
      els.proofFields.appendChild(pair);
    }
  }

  function cancelScheduler() {
    generationId += 1;
    if (tickTimerId !== null) {
      clearTimeout(tickTimerId);
      tickTimerId = null;
      activeTimerCount = 0;
    }
    if (animRafId !== null) {
      cancelAnimationFrame(animRafId);
      animRafId = null;
    }
  }

  function isTerminal(snap) {
    return snap.phase === 'COMPLETE' || snap.phase === 'ERROR';
  }

  function updateControls(snap) {
    var terminal = isTerminal(snap);
    els.btnRun.disabled = isRunning && !terminal;
    els.btnRun.textContent = terminal ? 'Run again' : '▶ Run';

    if (isRunning) {
      els.btnPause.disabled = false;
      els.btnPause.textContent = 'Pause';
      els.btnPause.setAttribute('aria-pressed', 'false');
    } else if (hasStarted && !terminal) {
      els.btnPause.disabled = false;
      els.btnPause.textContent = 'Resume';
      els.btnPause.setAttribute('aria-pressed', 'true');
    } else {
      els.btnPause.disabled = true;
      els.btnPause.textContent = 'Pause';
      els.btnPause.setAttribute('aria-pressed', 'false');
    }

    els.btnStep.disabled = isRunning || terminal;

    els.btnSpeed1x.classList.toggle('is-active', speedMode === 1);
    els.btnSpeed1x.setAttribute('aria-pressed', String(speedMode === 1));
    els.btnSpeed3x.classList.toggle('is-active', speedMode === 3);
    els.btnSpeed3x.setAttribute('aria-pressed', String(speedMode === 3));

    for (var i = 0; i < presetButtons.length; i += 1) {
      var btn = presetButtons[i];
      var selected = btn.getAttribute('data-preset') === activeConfig.presetId;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }
  }

  function renderTelemetry(snap) {
    els.hdrScenario.textContent = activeConfig.label;
    els.hdrPhase.textContent = phaseLabel(snap.phase);
    els.hdrPhase.className = phaseClass(snap.phase);
    els.mapDims.textContent = snap.width + ' × ' + snap.height + ' · Entrance (' + snap.entrance.x + ',' + snap.entrance.y + ') · Reserve 1';

    els.valBattery.textContent = String(snap.battery);
    els.valBattery.className = 'metric-value' + (snap.phase === 'ERROR' ? ' tone-red' : (snap.phase === 'RETURN' ? ' tone-orange' : ''));

    var finiteHome = Number.isFinite(snap.knownDistanceHome);
    els.valHome.textContent = finiteHome ? String(snap.knownDistanceHome) : '—';
    els.valHome.className = 'metric-value ' + (snap.phase === 'RETURN' ? 'tone-orange' : 'tone-blue');

    var chargeAtHome = finiteHome ? snap.battery - snap.knownDistanceHome : null;
    els.valChargeHome.textContent = chargeAtHome === null ? '—' : String(chargeAtHome);
    els.valChargeHome.className = 'metric-value ' + (
      chargeAtHome === null
        ? 'tone-red'
        : (snap.phase === 'COMPLETE' && chargeAtHome >= 1
            ? 'tone-green'
            : (chargeAtHome <= 1 ? 'tone-orange' : 'tone-green'))
    );

    // Energy budget segmented bar driven strictly by snapshot values.
    var denom = Math.max(1, snap.initialBattery);
    var retVal = finiteHome ? Math.max(0, snap.knownDistanceHome) : 0;
    var resVal = finiteHome ? Math.min(1, Math.max(0, snap.battery - retVal)) : 0;
    var spareVal = finiteHome ? Math.max(0, snap.spendableMargin) : 0;
    els.segReturn.style.width = ((retVal / denom) * 100).toFixed(2) + '%';
    els.segReserve.style.width = ((resVal / denom) * 100).toFixed(2) + '%';
    els.segSpare.style.width = ((spareVal / denom) * 100).toFixed(2) + '%';
    els.budgetCaption.textContent = finiteHome
      ? 'Return ' + retVal + ' · Reserve ' + resVal + ' · Spare ' + spareVal + ' (of ' + snap.initialBattery + ')'
      : 'Route home unavailable';

    els.valPhase.textContent = phaseLabel(snap.phase);
    els.valSurvivors.textContent = String(snap.survivors.length);
    els.valSteps.textContent = String(snap.steps);
    els.valMargin.textContent = snap.spendableMargin === null ? '—' : String(snap.spendableMargin);

    renderComparisonTable();

    els.valDecision.textContent = formatDecisionSentence(snap);
    var d = snap.currentDecision;
    els.valDecisionFormula.textContent = (d && d.formula)
      ? d.formula
      : (finiteHome ? snap.battery + ' − ' + snap.knownDistanceHome + ' = ' + chargeAtHome + ' at home' : 'No known route');

    var td = snap.savedTurnDecision;
    els.valTurnBreakdown.innerHTML = '';
    els.holdIndicator.hidden = !inDecisionHold;
    els.holdIndicator.textContent = isRunning ? 'HOLD 2.0s' : 'HOLD PAUSED';

    if (td) {
      els.turnBlock.className = 'instrument-section decision-section turn-active';
      els.valTurnReason.textContent = formatTurnReason(td);
      els.valTurnReason.className = td.cheapestRejected ? 'turn-text turn-text-strong' : 'turn-text';
      if (td.cheapestRejected) {
        var cr = td.cheapestRejected;
        els.turnEquation.hidden = false;
        els.turnEquation.textContent = 'Skipping (' + cr.x + ',' + cr.y + ') preserves the reserve.';
        els.valTurnBreakdown.textContent = 'Turned at (' + td.position.x + ',' + td.position.y + ') on step ' + td.step + '.';
      } else {
        els.turnEquation.hidden = false;
        els.turnEquation.textContent = 'No unknown cells left to check';
      }
      els.valTurnCompare.innerHTML = '';
      var dPrefix = document.createTextNode('Grid-coord dist: ');
      var dMan = document.createElement('strong');
      dMan.className = 'compare-emph';
      dMan.textContent = String(td.manhattanDistanceHome);
      var dMid = document.createTextNode(' · Known walkable dist: ');
      var dBfs = document.createElement('strong');
      dBfs.className = 'compare-emph';
      dBfs.textContent = String(td.knownDistanceHome);
      els.valTurnCompare.appendChild(dPrefix);
      els.valTurnCompare.appendChild(dMan);
      els.valTurnCompare.appendChild(dMid);
      els.valTurnCompare.appendChild(dBfs);
    } else {
      els.turnBlock.className = 'instrument-section decision-section turn-idle';
      els.turnEquation.hidden = true;
      els.turnEquation.textContent = '';
      els.valTurnReason.className = 'turn-text';
      els.valTurnReason.textContent = 'Still exploring within reserve.';
      els.valTurnCompare.textContent = finiteHome
        ? 'Return route: ' + snap.knownDistanceHome + (snap.knownDistanceHome === 1 ? ' step' : ' steps')
        : '—';
    }

    // Last three decisions.
    els.valLog.innerHTML = '';
    var history = snap.lastThreeDecisions || [];
    for (var i = 0; i < history.length; i += 1) {
      var entry = history[i];
      var li = document.createElement('li');
      if (i === history.length - 1) li.className = 'log-latest';
      var tag = document.createElement('span');
      var tagClass = 'log-tag-explore';
      if (entry.phase === 'RETURN') tagClass = 'log-tag-return';
      else if (entry.phase === 'COMPLETE') tagClass = 'log-tag-complete';
      else if (entry.phase === 'ERROR') tagClass = 'log-tag-error';
      tag.className = 'log-tag ' + tagClass;
      tag.textContent = '•';
      var txt = document.createElement('span');
      txt.textContent = formatLogLine(entry);
      li.appendChild(tag);
      li.appendChild(txt);
      els.valLog.appendChild(li);
    }

    // Integrated completion / error report while keeping final map visible.
    els.outcomeBody.innerHTML = '';
    if (snap.phase === 'COMPLETE') {
      els.outcomePanel.className = 'instrument-section outcome-complete';
      els.outcomeTitle.textContent = 'RETURNED SAFELY';
      var grid = document.createElement('div');
      grid.className = 'report-grid';
      var coordsText = snap.survivors.length > 0
        ? snap.survivors.map(function (s, idx) { return '#' + (idx + 1) + ' (' + s.x + ',' + s.y + ')@' + s.discoveredAtStep; }).join(', ')
        : 'None observed';
      var pairs = [
        ['Survivors located', String(snap.survivors.length)],
        ['Movements', String(snap.steps)],
        ['Remaining battery', String(snap.battery)],
        ['Initial battery', String(snap.initialBattery)]
      ];
      for (var p = 0; p < pairs.length; p += 1) {
        var row = document.createElement('div');
        var k = document.createElement('span');
        k.className = 'k';
        k.textContent = pairs[p][0] + ': ';
        var v = document.createElement('span');
        v.className = 'v';
        v.textContent = pairs[p][1];
        row.appendChild(k);
        row.appendChild(v);
        grid.appendChild(row);
      }
      var coordLine = document.createElement('div');
      coordLine.className = 'report-line';
      coordLine.textContent = 'Coords: ' + coordsText;
      var reasonLine = document.createElement('div');
      reasonLine.className = 'report-line';
      reasonLine.textContent = 'Turn reason: ' + (td ? (td.reason === 'NO_FRONTIER' ? 'NO_FRONTIER' : (td.formula || td.reason)) : 'NONE');
      els.outcomeBody.appendChild(grid);
      els.outcomeBody.appendChild(coordLine);
      els.outcomeBody.appendChild(reasonLine);
    } else if (snap.phase === 'ERROR') {
      els.outcomePanel.className = 'instrument-section outcome-error';
      els.outcomeTitle.textContent = 'Error — halted';
      var errLine = document.createElement('div');
      errLine.className = 'report-line';
      errLine.textContent = snap.error ? snap.error.code + ': ' + snap.error.message : 'Safety guard rejected move.';
      var hintLine = document.createElement('div');
      hintLine.className = 'report-line';
      hintLine.textContent = 'No invalid move was committed. Press Reset to restore.';
      els.outcomeBody.appendChild(errLine);
      els.outcomeBody.appendChild(hintLine);
    } else {
      els.outcomePanel.className = 'instrument-section outcome-active';
      els.outcomeTitle.textContent = inDecisionHold
        ? (isRunning ? 'Decision hold' : 'Paused at turn decision')
        : (isRunning ? (snap.phase === 'RETURN' ? 'Returning to entrance' : 'Exploring') : (snap.steps === 0 ? 'Paused at entrance' : 'Paused at (' + snap.position.x + ',' + snap.position.y + ')'));
      var info = document.createElement('span');
      info.textContent = 'Scans four adjacent cells. Each move costs 1 unit. Keeps 1 in reserve.';
      var info2 = document.createElement('span');
      info2.className = 'report-line';
      info2.textContent = snap.survivors.length > 0
        ? 'Located so far: ' + snap.survivors.map(function (s, idx) { return '#' + (idx + 1) + ' (' + s.x + ',' + s.y + ')'; }).join(', ')
        : 'Located so far: none';
      els.outcomeBody.appendChild(info);
      els.outcomeBody.appendChild(info2);
    }

    var rate = SPEED_MOVES_PER_SEC[speedMode];
    els.footerDetail.textContent = 'Pos (' + snap.position.x + ',' + snap.position.y + ') · ' + rate + ' moves/s';
    renderProofDrawer(snap);
    updateControls(snap);
  }

  function renderFrame(snap, anim) {
    view.render(snap, anim || { x: snap.position.x, y: snap.position.y, angle: roverAngle });
  }

  function startMoveAnimation(myGen, fromPos, toPos, snap, durationMs) {
    roverAngle = angleBetween(fromPos, toPos);
    if (animRafId !== null) {
      cancelAnimationFrame(animRafId);
      animRafId = null;
    }
    var reduceMotion = reducedMotionQuery && reducedMotionQuery.matches;
    if (reduceMotion || durationMs <= 0 || (fromPos.x === toPos.x && fromPos.y === toPos.y)) {
      animState = { x: toPos.x, y: toPos.y, angle: roverAngle };
      renderFrame(snap, animState);
      return;
    }
    var startTime = performance.now();
    function frame(now) {
      if (myGen !== generationId) return;
      var t = Math.min(1, (now - startTime) / durationMs);
      var eased = 1 - (1 - t) * (1 - t);
      animState = {
        x: fromPos.x + (toPos.x - fromPos.x) * eased,
        y: fromPos.y + (toPos.y - fromPos.y) * eased,
        angle: roverAngle
      };
      renderFrame(snap, animState);
      if (t < 1) {
        animRafId = requestAnimationFrame(frame);
      } else {
        animRafId = null;
      }
    }
    animRafId = requestAnimationFrame(frame);
  }

  function scheduleHoldThenResume(myGen, delayMs) {
    if (myGen !== generationId || !isRunning) return;
    if (tickTimerId !== null) return;
    activeTimerCount = 1;
    tickTimerId = setTimeout(function () {
      tickTimerId = null;
      activeTimerCount = 0;
      if (myGen !== generationId || !isRunning) return;
      inDecisionHold = false;
      var snap = mission.getSnapshot();
      renderTelemetry(snap);
      if (isTerminal(snap)) {
        isRunning = false;
        renderTelemetry(snap);
        return;
      }
      scheduleNextTick(myGen);
    }, delayMs);
  }

  function scheduleNextTick(myGen) {
    if (myGen !== generationId || !isRunning) return;
    if (tickTimerId !== null) return;
    var intervalMs = Math.round(1000 / SPEED_MOVES_PER_SEC[speedMode]);
    activeTimerCount = 1;
    tickTimerId = setTimeout(function () {
      tickTimerId = null;
      activeTimerCount = 0;
      if (myGen !== generationId || !isRunning) return;

      var preSnap = mission.getSnapshot();
      if (isTerminal(preSnap)) {
        isRunning = false;
        recordComparisonIfEligible(preSnap);
        renderTelemetry(preSnap);
        renderFrame(preSnap, { x: preSnap.position.x, y: preSnap.position.y, angle: roverAngle });
        return;
      }

      var fromPos = { x: preSnap.position.x, y: preSnap.position.y };
      var postSnap = mission.step();
      recordTracePoint(postSnap);
      var durationMs = Math.min(140, Math.round(intervalMs * 0.55));
      startMoveAnimation(myGen, fromPos, postSnap.position, postSnap, durationMs);

      if (isTerminal(postSnap)) {
        isRunning = false;
        inDecisionHold = false;
        recordComparisonIfEligible(postSnap);
        renderTelemetry(postSnap);
        return;
      }

      // First genuine transition from EXPLORE to RETURN triggers ~2s decision hold.
      if (!holdSeen && postSnap.savedTurnDecision && postSnap.phase === 'RETURN') {
        holdSeen = true;
        inDecisionHold = true;
        renderTelemetry(postSnap);
        scheduleHoldThenResume(myGen, DECISION_HOLD_MS);
        return;
      }

      renderTelemetry(postSnap);
      scheduleNextTick(myGen);
    }, intervalMs);
  }

  function loadScenario(cfg, autoStart) {
    cancelScheduler();
    activeConfig = {
      presetId: cfg.presetId,
      type: cfg.type,
      battery: cfg.battery,
      seed: cfg.seed,
      label: cfg.label
    };
    isRunning = false;
    hasStarted = false;
    inDecisionHold = false;
    holdSeen = false;
    proofTab = 'live';
    roverAngle = 0;

    mission = RESQ.mission.createMission(buildWorld(activeConfig));
    var snap = mission.getSnapshot();
    furthestPos = { x: snap.position.x, y: snap.position.y };
    runTrace = [];
    recordTracePoint(snap);
    animState = { x: snap.position.x, y: snap.position.y, angle: roverAngle };

    if (isTerminal(snap)) {
      recordComparisonIfEligible(snap);
      renderTelemetry(snap);
      renderFrame(snap, animState);
      return;
    }

    if (autoStart) {
      isRunning = true;
      hasStarted = true;
      var myGen = generationId;
      renderTelemetry(snap);
      renderFrame(snap, animState);
      scheduleNextTick(myGen);
    } else {
      renderTelemetry(snap);
      renderFrame(snap, animState);
    }
  }

  function handleRun() {
    clearValidation();
    var snap = mission.getSnapshot();
    if (isTerminal(snap)) {
      loadScenario(activeConfig, true);
      return;
    }
    if (isRunning) {
      return;
    }
    cancelScheduler();
    inDecisionHold = false;
    isRunning = true;
    hasStarted = true;
    var myGen = generationId;
    renderTelemetry(snap);
    renderFrame(snap, { x: snap.position.x, y: snap.position.y, angle: roverAngle });
    scheduleNextTick(myGen);
  }

  function handlePauseResume() {
    clearValidation();
    var snap = mission.getSnapshot();
    if (isTerminal(snap)) return;
    if (isRunning) {
      cancelScheduler();
      isRunning = false;
      hasStarted = true;
      animState = { x: snap.position.x, y: snap.position.y, angle: roverAngle };
      renderTelemetry(snap);
      renderFrame(snap, animState);
    } else if (hasStarted) {
      cancelScheduler();
      inDecisionHold = false;
      isRunning = true;
      var myGen = generationId;
      renderTelemetry(snap);
      scheduleNextTick(myGen);
    }
  }

  function handleStep() {
    clearValidation();
    if (isRunning) return;
    var preSnap = mission.getSnapshot();
    if (isTerminal(preSnap)) return;
    hasStarted = true;
    inDecisionHold = false;
    var fromPos = { x: preSnap.position.x, y: preSnap.position.y };
    var postSnap = mission.step();
    recordTracePoint(postSnap);
    if (!holdSeen && postSnap.savedTurnDecision) {
      holdSeen = true;
    }
    recordComparisonIfEligible(postSnap);
    roverAngle = angleBetween(fromPos, postSnap.position);
    animState = { x: postSnap.position.x, y: postSnap.position.y, angle: roverAngle };
    renderTelemetry(postSnap);
    renderFrame(postSnap, animState);
  }

  function handleReset() {
    clearValidation();
    loadScenario(activeConfig, false);
  }

  function handleReplay() {
    clearValidation();
    loadScenario(activeConfig, true);
  }

  function handleSpeed(mode) {
    if (mode !== 1 && mode !== 3) return;
    if (speedMode === mode) return;
    speedMode = mode;
    var snap = mission.getSnapshot();
    if (isRunning && !isTerminal(snap) && !inDecisionHold) {
      cancelScheduler();
      var myGen = generationId;
      renderTelemetry(snap);
      scheduleNextTick(myGen);
    } else {
      renderTelemetry(snap);
    }
  }

  function handlePresetClick(presetId) {
    if (presetId === 'judgeSeed') {
      var seed = parseStrictInteger(els.inputJudgeSeed.value, 0, MAX_SEED, 'Seed', els.inputJudgeSeed);
      if (seed === null) return;
      var bat = parseStrictInteger(els.inputJudgeBat.value, 1, MAX_JUDGE_BATTERY, 'Judge battery', els.inputJudgeBat);
      if (bat === null) return;
      clearValidation();
      loadScenario({
        presetId: 'judgeSeed',
        type: 'judge',
        seed: seed,
        battery: bat,
        label: 'Judge s=' + seed + ' · b=' + bat
      }, true);
      return;
    }
    var cfg = presetConfig(presetId);
    if (!cfg) return;
    clearValidation();
    if (cfg.type === 'corridor') {
      els.inputCorridorBat.value = String(cfg.battery);
    }
    loadScenario(cfg, true);
  }

  // Event wiring.
  els.btnRun.addEventListener('click', handleRun);
  els.btnPause.addEventListener('click', handlePauseResume);
  els.btnStep.addEventListener('click', handleStep);
  els.btnReset.addEventListener('click', handleReset);
  els.btnReplay.addEventListener('click', handleReplay);
  els.btnSpeed1x.addEventListener('click', function () { handleSpeed(1); });
  els.btnSpeed3x.addEventListener('click', function () { handleSpeed(3); });

  for (var i = 0; i < presetButtons.length; i += 1) {
    (function (btn) {
      btn.addEventListener('click', function () {
        handlePresetClick(btn.getAttribute('data-preset'));
      });
    })(presetButtons[i]);
  }

  els.formCorridor.addEventListener('submit', function (e) {
    e.preventDefault();
    var bat = parseStrictInteger(els.inputCorridorBat.value, 1, MAX_JUDGE_BATTERY, 'Corridor battery', els.inputCorridorBat);
    if (bat === null) return;
    clearValidation();
    var presetId = (bat === 11 || bat === 12 || bat === 13) ? 'corridor' + bat : (bat === 1 ? 'battery1' : 'customCorridor');
    loadScenario({
      presetId: presetId,
      type: 'corridor',
      battery: bat,
      seed: null,
      label: 'Corridor · b=' + bat
    }, true);
  });

  els.formJudge.addEventListener('submit', function (e) {
    e.preventDefault();
    handlePresetClick('judgeSeed');
  });

  els.btnClearCompare.addEventListener('click', function () {
    comparisonResults = { 11: null, 12: null, 13: null };
    renderComparisonTable();
  });

  els.btnProofToggle.addEventListener('click', function () {
    proofOpen = !proofOpen;
    if (proofOpen && mission && mission.getSnapshot().savedTurnDecision) {
      proofTab = 'turn';
    }
    renderProofDrawer(mission.getSnapshot());
    view.resize();
  });

  els.proofTabLive.addEventListener('click', function () {
    proofTab = 'live';
    renderProofDrawer(mission.getSnapshot());
  });

  els.proofTabTurn.addEventListener('click', function () {
    proofTab = 'turn';
    renderProofDrawer(mission.getSnapshot());
  });

  window.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(active.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      var snap = mission ? mission.getSnapshot() : null;
      if (!snap) return;
      if (isRunning || (hasStarted && !isTerminal(snap))) {
        handlePauseResume();
      } else {
        handleRun();
      }
    } else if (e.code === 'ArrowRight') {
      if (!isRunning) {
        e.preventDefault();
        handleStep();
      }
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      handleReset();
    }
  });

  window.addEventListener('resize', function () {
    view.resize();
  });

  if (typeof ResizeObserver === 'function') {
    var ro = new ResizeObserver(function () {
      view.resize();
    });
    ro.observe(els.canvasWrap);
  }

  // Read-only diagnostic snapshot for automated verification (no mutators exposed).
  Object.defineProperty(global, 'RESQ_DEBUG_STATE', {
    enumerable: false,
    configurable: false,
    get: function () {
      return Object.freeze({
        presetId: activeConfig.presetId,
        config: Object.freeze({
          presetId: activeConfig.presetId,
          type: activeConfig.type,
          battery: activeConfig.battery,
          seed: activeConfig.seed,
          label: activeConfig.label
        }),
        isRunning: isRunning,
        hasStarted: hasStarted,
        inDecisionHold: inDecisionHold,
        speedMode: speedMode,
        generationId: generationId,
        activeTimerCount: activeTimerCount,
        comparison: Object.freeze({
          11: comparisonResults[11] ? Object.assign({}, comparisonResults[11]) : null,
          12: comparisonResults[12] ? Object.assign({}, comparisonResults[12]) : null,
          13: comparisonResults[13] ? Object.assign({}, comparisonResults[13]) : null
        }),
        trace: runTrace.map(function (pt) { return Object.assign({}, pt); }),
        viewMetrics: view.getMetrics(),
        snapshot: mission ? mission.getSnapshot() : null
      });
    }
  });

  // Initial load: paused on Corridor b=11 so judge can step or press Run / any preset.
  loadScenario(activeConfig, false);
})(typeof window !== 'undefined' ? window : globalThis);
