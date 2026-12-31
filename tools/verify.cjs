'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { detectBrowser, getBrowserVersion, withPage, navigateFile } = require('./cdp.cjs');

const ROOT = path.resolve(__dirname, '..');
const REQUIRED_DIRS = ['src', 'tests', 'tools', 'reports', 'release', 'backup'];
const REQUIRED_FILES = ['AGENTS.md', 'STATUS.md', 'README.md', 'tools/cdp.cjs', 'tools/verify.cjs'];
const UNIMPLEMENTED = new Set([]);

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exitCode = 1;
}

async function runBootstrap() {
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
  };

  // 1. Directory layout.
  const missingDirs = REQUIRED_DIRS.filter((d) => !fs.existsSync(path.join(ROOT, d)));
  record('workspace-dirs', missingDirs.length === 0, missingDirs.length === 0 ? REQUIRED_DIRS.join(', ') : `missing: ${missingDirs.join(', ')}`);

  // 2. Core governance and tooling files.
  const missingFiles = REQUIRED_FILES.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  record('core-files', missingFiles.length === 0, missingFiles.length === 0 ? REQUIRED_FILES.join(', ') : `missing: ${missingFiles.join(', ')}`);

  // 3. AGENTS.md rule presence check.
  const agentsPath = path.join(ROOT, 'AGENTS.md');
  const agentsText = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : '';
  const requiredPhrases = [
    'file://',
    'No runtime network requests',
    'hidden world data',
    'one battery unit',
    'orthogonal neighbours',
    'one unit reserved',
    'STATUS.md'
  ];
  const missingPhrases = requiredPhrases.filter((p) => !agentsText.includes(p));
  record('agents-rules', missingPhrases.length === 0, missingPhrases.length === 0 ? `${requiredPhrases.length} key clauses verified` : `missing clauses: ${missingPhrases.join(', ')}`);

  // 4. Zero production runtime dependencies.
  const forbiddenDeps = ['package.json', 'package-lock.json', 'node_modules', 'yarn.lock', 'pnpm-lock.yaml']
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
  record('zero-runtime-deps', forbiddenDeps.length === 0, forbiddenDeps.length === 0 ? 'no package manifest or node_modules' : `found: ${forbiddenDeps.join(', ')}`);

  // 5. Runtime and browser detection.
  const hasWebSocket = typeof WebSocket === 'function';
  record('node-websocket', hasWebSocket, `node ${process.version}`);

  const browserPath = detectBrowser();
  const browserVersion = browserPath ? getBrowserVersion(browserPath) : 'none';
  record('browser-detected', Boolean(browserPath), browserPath ? `${browserPath} (${browserVersion})` : 'no Chrome/Edge executable found');

  if (!browserPath || !hasWebSocket) {
    fail('Browser or WebSocket runtime missing.');
    return;
  }

  // 6. Temporary file:// HTML smoke test via CDP.
  const smokePath = path.join(ROOT, 'reports', '_bootstrap_smoke.html');
  const smokeHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <title>RESQ Bootstrap Smoke</title>
</head>
<body>
  <div id="status">PENDING</div>
  <canvas id="c" width="32" height="32"></canvas>
  <script>
    (function () {
      var canvas = document.getElementById('c');
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0f766e';
      ctx.fillRect(0, 0, 16, 16);
      var px = Array.prototype.slice.call(ctx.getImageData(4, 4, 1, 1).data);
      window.__SMOKE__ = {
        protocol: location.protocol,
        sum: 21 + 21,
        pixel: px
      };
      document.getElementById('status').textContent = 'OK';
    })();
  </script>
</body>
</html>
`;

  let smokeResult = null;
  let smokeUrl = '';
  let smokeEvents = null;
  let smokeRemoved = false;

  try {
    fs.writeFileSync(smokePath, smokeHtml, 'utf8');
    await withPage({ executablePath: browserPath }, async ({ session, events }) => {
      smokeUrl = await navigateFile(session, smokePath);
      smokeResult = await session.evaluate('({ status: document.getElementById("status").textContent, data: window.__SMOKE__ })');
      smokeEvents = events;
    });
  } finally {
    if (fs.existsSync(smokePath)) {
      fs.unlinkSync(smokePath);
    }
    smokeRemoved = !fs.existsSync(smokePath);
  }

  const smokeOk = Boolean(
    smokeResult &&
    smokeResult.status === 'OK' &&
    smokeResult.data &&
    smokeResult.data.protocol === 'file:' &&
    smokeResult.data.sum === 42 &&
    Array.isArray(smokeResult.data.pixel) &&
    smokeResult.data.pixel[3] === 255 &&
    smokeEvents &&
    smokeEvents.pageErrors.length === 0 &&
    smokeEvents.consoleErrors.length === 0 &&
    smokeEvents.externalRequests.length === 0
  );

  record(
    'file-js-smoke',
    smokeOk,
    smokeOk
      ? `executed classic JS + Canvas 2D over ${smokeUrl}, 0 errors, 0 external requests`
      : JSON.stringify({ smokeResult, smokeEvents })
  );
  record('smoke-cleaned', smokeRemoved, smokeRemoved ? 'temporary smoke HTML removed' : 'temporary smoke HTML still present');

  const allOk = checks.every((c) => c.ok);
  const report = {
    phase: 'bootstrap',
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    browserPath,
    browserVersion,
    allPassed: allOk,
    checks
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'bootstrap.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allOk) {
    fail('One or more bootstrap checks failed.');
  } else {
    console.log('BOOTSTRAP: PASS');
  }
}

function stripComments(code) {
  // Preserve string literals while stripping line and block comments.
  return code.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (match, str) => str ? str : '');
}

function runStaticEngineChecks() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  const files = ['src/world.js', 'src/planner.js', 'src/mission.js'];
  const missing = files.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  check('engine-files', missing.length === 0, missing.length === 0 ? files.join(', ') : `missing: ${missing.join(', ')}`);
  if (missing.length > 0) return checks;

  const worldSrc = stripComments(fs.readFileSync(path.join(ROOT, 'src/world.js'), 'utf8'));
  const plannerSrc = stripComments(fs.readFileSync(path.join(ROOT, 'src/planner.js'), 'utf8'));
  const missionSrc = stripComments(fs.readFileSync(path.join(ROOT, 'src/mission.js'), 'utf8'));

  const plannerForbidden = [
    ['RESQ.world', /RESQ\.world|\[['"]world['"]\]/],
    ['RESQ.mission', /RESQ\.mission|\[['"]mission['"]\]/],
    ['bracket global RESQ', /\[\s*['"]RESQ['"]\s*\]/],
    ['sense()', /\bsense\s*\(/],
    ['world identifier', /\bworld\b/],
    ['Math.random', /Math\.random/],
    ['DOM access', /\b(window|document)\./],
    ['network/storage', /\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/],
    ['fixture strings', /corridor|around-the-wall|createJudgeWorld|createCorridorWorld|createAroundWallWorld/i],
    ['ES module syntax', /^\s*(import|export)\s/m],
    ['external URL', /https?:\/\//i]
  ];
  const plannerHits = plannerForbidden.filter(([, re]) => re.test(plannerSrc)).map(([label]) => label);
  check('planner-isolation', plannerHits.length === 0, plannerHits.length === 0 ? 'zero hidden-world, DOM, random, network, or fixture refs' : `hits: ${plannerHits.join(', ')}`);

  const sharedForbidden = [
    ['Math.random', /Math\.random/],
    ['network/storage', /\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/],
    ['ES module syntax', /^\s*(import|export)\s/m],
    ['external URL', /https?:\/\//i]
  ];
  const worldHits = sharedForbidden.filter(([, re]) => re.test(worldSrc)).map(([label]) => label);
  if (/\b(getCell|getSeed|getGroundTruth|getPeople|getPersonCount)\b/.test(worldSrc)) {
    worldHits.push('ground-truth getter');
  }
  check('world-privacy', worldHits.length === 0, worldHits.length === 0 ? 'no backdoor getters, random, network, or module imports' : `hits: ${worldHits.join(', ')}`);

  const missionHits = sharedForbidden.filter(([, re]) => re.test(missionSrc)).map(([label]) => label);
  if (/corridor|around-the-wall|createJudgeWorld|createCorridorWorld|createAroundWallWorld/i.test(missionSrc)) {
    missionHits.push('fixture references');
  }
  check('mission-generality', missionHits.length === 0, missionHits.length === 0 ? 'no fixture logic, random, network, or module imports' : `hits: ${missionHits.join(', ')}`);

  return checks;
}

async function runEngine() {
  const staticChecks = runStaticEngineChecks();
  for (const c of staticChecks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'} [${c.name}] ${c.detail}`);
  }

  const testsHtmlPath = path.join(ROOT, 'tests', 'tests.html');
  if (!fs.existsSync(testsHtmlPath)) {
    fail('tests/tests.html missing.');
    return;
  }

  const browserPath = detectBrowser();
  if (!browserPath) {
    fail('No supported browser found for engine test run.');
    return;
  }

  let testPayload = null;
  let testEvents = null;
  let testUrl = '';

  await withPage({ executablePath: browserPath }, async ({ session, events }) => {
    testUrl = await navigateFile(session, testsHtmlPath);
    testPayload = await session.evaluate('window.__TEST_RESULTS__');
    testEvents = events;
  });

  const browserClean = Boolean(
    testEvents &&
    testEvents.pageErrors.length === 0 &&
    testEvents.consoleErrors.length === 0 &&
    testEvents.externalRequests.length === 0
  );
  console.log(`${browserClean ? 'PASS' : 'FAIL'} [browser-runtime] ${testUrl} errors=${testEvents ? testEvents.pageErrors.length + testEvents.consoleErrors.length : -1} external=${testEvents ? testEvents.externalRequests.length : -1}`);

  const testsOk = Boolean(
    testPayload &&
    testPayload.total > 0 &&
    testPayload.failed === 0 &&
    testPayload.passed === testPayload.total &&
    testPayload.invariantViolations === 0
  );

  const pairedOk = Boolean(
    testPayload &&
    testPayload.paired &&
    testPayload.paired.pairsTotal >= 100 &&
    testPayload.paired.pairsPassed === testPayload.paired.pairsTotal &&
    testPayload.paired.failures.length === 0
  );

  if (testPayload && Array.isArray(testPayload.results)) {
    for (const r of testPayload.results) {
      if (!r.ok) {
        console.log(`FAIL [test] ${r.name}: ${r.error}`);
      }
    }
    console.log(`${testsOk ? 'PASS' : 'FAIL'} [engine-tests] ${testPayload.passed}/${testPayload.total} passed, invariantViolations=${testPayload.invariantViolations}`);
    console.log(`${pairedOk ? 'PASS' : 'FAIL'} [paired-world] ${testPayload.paired ? `${testPayload.paired.pairsPassed}/${testPayload.paired.pairsTotal} passed (${testPayload.paired.multiMoveBeforeDiverge} multi-move)` : 'missing'}`);
    if (Array.isArray(testPayload.fixtureSummary)) {
      console.log('--- FIXTURE SUMMARY ---');
      for (const row of testPayload.fixtureSummary) {
        console.log(JSON.stringify(row));
      }
    }
  } else {
    console.log('FAIL [engine-tests] window.__TEST_RESULTS__ missing');
  }

  const allPassed = staticChecks.every((c) => c.ok) && browserClean && testsOk && pairedOk;
  const report = {
    phase: 'engine',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    allPassed,
    staticChecks,
    browserEvents: testEvents,
    results: testPayload
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'engine.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail('Engine verification failed.');
  } else {
    console.log('ENGINE: PASS');
  }
}

async function runUi() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
  };

  if (!fs.existsSync(indexHtmlPath)) {
    fail('index.html missing.');
    return;
  }

  // Static check: no external refs or ES modules in UI files.
  const uiFiles = ['index.html', 'styles.css', 'src/view.js', 'src/main.js'];
  const missingUi = uiFiles.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  record('ui-files', missingUi.length === 0, missingUi.length === 0 ? uiFiles.join(', ') : `missing: ${missingUi.join(', ')}`);
  if (missingUi.length > 0) {
    fail('Missing UI files.');
    return;
  }

  const externalHits = [];
  for (const f of uiFiles) {
    const raw = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const txt = f.endsWith('.js') ? stripComments(raw) : raw;
    if (/https?:\/\//i.test(txt)) externalHits.push(`${f}:url`);
    if (/type\s*=\s*["']module["']/i.test(txt)) externalHits.push(`${f}:esm`);
    if (f.endsWith('.js')) {
      if (/\beval\s*\(/.test(txt) || /\bnew\s+Function\b/.test(txt)) externalHits.push(`${f}:dynamic-eval`);
      if (/\bset(?:Timeout|Interval)\s*\(\s*['"]/.test(txt)) externalHits.push(`${f}:string-timer`);
      if (/\b(localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest|WebSocket|Math\.random)\b/.test(txt)) externalHits.push(`${f}:forbidden-api`);
      const innerAssignments = txt.match(/\.innerHTML\s*=\s*([^;\n]+)/g) || [];
      for (const expr of innerAssignments) {
        if (!/\.innerHTML\s*=\s*['"]['"]/.test(expr)) externalHits.push(`${f}:unsafe-innerHTML`);
      }
    }
    if (f === 'src/view.js' && (/\bRESQ\.world\b/.test(txt) || /\bRESQ\.mission\b/.test(txt) || /\bRESQ\.planner\b/.test(txt) || /\bsense\s*\(/.test(txt))) {
      externalHits.push('src/view.js:engine-access');
    }
  }
  record('ui-offline-and-view-isolation', externalHits.length === 0, externalHits.length === 0 ? 'zero external URLs, zero ESM, view snapshot-only' : externalHits.join(', '));

  const browserPath = detectBrowser();
  if (!browserPath) {
    fail('No supported browser found.');
    return;
  }

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const saveShot = async (session, fileName) => {
    const shot = await session.send('Page.captureScreenshot', { format: 'png' });
    const fullPath = path.join(ROOT, 'reports', fileName);
    fs.writeFileSync(fullPath, Buffer.from(shot.data, 'base64'));
    return fullPath;
  };

  const inspectLayout = async (session, w, h) => {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false
    });
    await sleepMs(160);
    return session.evaluate(`(function () {
      var doc = document.documentElement;
      var body = document.body;
      var scrollW = Math.max(doc.scrollWidth, body.scrollWidth);
      var scrollH = Math.max(doc.scrollHeight, body.scrollHeight);
      var heroEls = ['val-battery', 'val-home', 'val-charge-home'].map(function (id) {
        var el = document.getElementById(id);
        return { id: id, fontSize: parseFloat(getComputedStyle(el).fontSize), rect: el.getBoundingClientRect().toJSON() };
      });
      var btns = Array.prototype.slice.call(document.querySelectorAll('button')).map(function (b) {
        var r = b.getBoundingClientRect();
        return {
          text: b.textContent.trim(),
          id: b.id || b.getAttribute('data-preset') || '',
          w: Math.round(r.width),
          h: Math.round(r.height),
          clipped: r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1 || r.left < -1 || r.top < -1
        };
      });
      var canvas = document.getElementById('sim-canvas');
      var cr = canvas.getBoundingClientRect();
      var ctx = canvas.getContext('webgl2') || canvas.getContext('webgl');
      var img = new Uint8Array(canvas.width * canvas.height * 4);
      ctx.readPixels(0,0,canvas.width,canvas.height,ctx.RGBA,ctx.UNSIGNED_BYTE,img);
      if(ctx.getError() || ctx.isContextLost() || new Set(new Uint32Array(img.buffer)).size < 64) throw Error('Blank or invalid WebGL frame');
      var nonBgPixels = 0;
      for (var i = 0; i < img.length; i += 4) {
        if (img[i] !== 241 || img[i+1] !== 239 || img[i+2] !== 232) nonBgPixels += 1;
      }
      var m = window.RESQ_DEBUG_STATE.viewMetrics;
      // Verify right telemetry panel cards do not overflow vertically past instrument rail.
      var aside = document.querySelector('.instrument-rail');
      var ar = aside.getBoundingClientRect();
      var outcomeEl = document.getElementById('outcome-panel');
      var outcome = outcomeEl.getBoundingClientRect();
      var outcomeClipped = outcomeEl.scrollHeight > outcomeEl.clientHeight + 1;
      var legendEl = document.querySelector('.legend');
      var legendClipped = legendEl.scrollWidth > legendEl.clientWidth + 1;
      var topbar = document.querySelector('.topbar');
      var topOverflow = topbar.scrollWidth > topbar.clientWidth + 1;
      var footer = document.querySelector('.preset-bar');
      var footerOverflow = footer.scrollWidth > footer.clientWidth + 1;
      var presetWrap = document.querySelector('.preset-buttons');
      var presetOverflow = presetWrap.scrollWidth > presetWrap.clientWidth + 1;
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        scrollW: scrollW,
        scrollH: scrollH,
        canvasW: Math.round(cr.width),
        canvasH: Math.round(cr.height),
        nonBgPixels: nonBgPixels,
        cellSize: m && m.layout ? m.layout.cellSize : 0,
        heroMinFont: Math.min.apply(null, heroEls.map(function (h) { return h.fontSize; })),
        clippedButtons: btns.filter(function (b) { return b.clipped; }),
        asideBottomGap: Math.round(ar.bottom - outcome.bottom),
        outcomeClipped: outcomeClipped,
        legendClipped: legendClipped,
        topOverflow: topOverflow,
        footerOverflow: footerOverflow,
        presetOverflow: presetOverflow
      };
    })()`);
  };

  let eventsOut = null;
  let screenshots = [];
  let layout1366 = null;
  let layout1280 = null;

  await withPage({ executablePath: browserPath, width: 1366, height: 768 }, async ({ session, events }) => {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1366,
      height: 768,
      deviceScaleFactor: 1,
      mobile: false
    });
    const url = await navigateFile(session, indexHtmlPath);
    await sleepMs(180);

    // 1. Initial load & canvas rendering check.
    const init = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, bat: document.getElementById("val-battery").textContent, home: document.getElementById("val-home").textContent, ch: document.getElementById("val-charge-home").textContent, bodyText: document.body.innerText })');
    const noFakeStats = !/\b\d+%\b/.test(init.bodyText) && !/SURVIVORS[\s\S]{0,12}\//.test(init.bodyText);
    record('ui-file-open', url.startsWith('file:///') && init.state.presetId === 'corridor11' && init.bat === '11' && noFakeStats, `loaded ${url}, preset=${init.state.presetId}, bat=${init.bat}, noFakeStats=${noFakeStats}`);

    // 2. Step while paused (Corridor 11 -> 1 move).
    await session.evaluate('document.getElementById("btn-step").click()');
    await sleepMs(60);
    const afterStep = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('ui-step-paused', afterStep.snapshot.steps === 1 && afterStep.snapshot.battery === 10 && afterStep.snapshot.position.x === 1, `step=${afterStep.snapshot.steps}, bat=${afterStep.snapshot.battery}, x=${afterStep.snapshot.position.x}`);

    // 3. Double Run (must not create duplicate timers or double-step).
    await session.evaluate('document.getElementById("btn-speed-3x").click(); document.getElementById("btn-run").click(); document.getElementById("btn-run").click();');
    await sleepMs(450);
    const midRun = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, stepDisabled: document.getElementById("btn-step").disabled })');
    record('ui-double-run-safe', midRun.state.activeTimerCount <= 1 && midRun.stepDisabled === true && midRun.state.snapshot.steps > 1, `activeTimers=${midRun.state.activeTimerCount}, stepDisabled=${midRun.stepDisabled}, steps=${midRun.state.snapshot.steps}`);

    // 4. Pause & verify no movement while paused.
    await session.evaluate('document.getElementById("btn-pause").click()');
    await sleepMs(80);
    const pausedA = await session.evaluate('window.RESQ_DEBUG_STATE');
    await sleepMs(380);
    const pausedB = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('ui-pause-halts', !pausedB.isRunning && pausedA.snapshot.steps === pausedB.snapshot.steps && pausedA.snapshot.battery === pausedB.snapshot.battery, `steps stayed ${pausedB.snapshot.steps}, bat stayed ${pausedB.snapshot.battery}`);

    // Capture mid-run / paused 1366x768 screenshot (showing exploration & dashed path).
    layout1366 = await inspectLayout(session, 1366, 768);
    screenshots.push(path.basename(await saveShot(session, 'ui-1366x768-midrun.png')));

    // 5. Resume until RETURN phase, then Reset during RETURN.
    await session.evaluate('document.getElementById("btn-pause").click()'); // Resume
    let sawReturn = false;
    for (let i = 0; i < 40; i += 1) {
      await sleepMs(90);
      const s = await session.evaluate('window.RESQ_DEBUG_STATE');
      if (s.snapshot.phase === 'RETURN') {
        sawReturn = true;
        break;
      }
      if (s.snapshot.phase === 'COMPLETE') break;
    }
    await session.evaluate('document.getElementById("btn-reset").click()');
    await sleepMs(260);
    const afterReset = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('ui-reset-during-return', sawReturn && !afterReset.isRunning && afterReset.snapshot.steps === 0 && afterReset.snapshot.battery === 11 && afterReset.snapshot.phase === 'EXPLORE', `sawReturn=${sawReturn}, resetSteps=${afterReset.snapshot.steps}, resetBat=${afterReset.snapshot.battery}, running=${afterReset.isRunning}`);

    // 6. Run Corridor 11 to completion and verify exact DOM metrics + Run after completion.
    await session.evaluate('document.getElementById("btn-speed-3x").click(); document.getElementById("btn-run").click();');
    let comp = null;
    for (let i = 0; i < 75; i += 1) {
      await sleepMs(100);
      comp = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, title: document.getElementById("outcome-title").textContent, bat: document.getElementById("val-battery").textContent, steps: document.getElementById("val-steps").textContent, turn: document.getElementById("val-turn-reason").textContent })');
      if (comp.state.snapshot.phase === 'COMPLETE') break;
    }
    const compOk = Boolean(
      comp &&
      comp.state.snapshot.phase === 'COMPLETE' &&
      comp.state.snapshot.steps === 10 &&
      comp.state.snapshot.battery === 1 &&
      comp.state.snapshot.survivors.length === 1 &&
      comp.bat === '1' &&
      comp.steps === '10' &&
      comp.title.includes('RETURNED SAFELY') &&
      comp.turn.includes('1 outward + 6 home + 1 reserve = 8 required')
    );
    record('ui-corridor11-complete', compOk, comp ? `phase=${comp.state.snapshot.phase}, steps=${comp.steps}, bat=${comp.bat}, title=${comp.title}` : 'null');

    // Run after completion restarts the same scenario.
    await session.evaluate('document.getElementById("btn-run").click()');
    await sleepMs(260);
    const restarted = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('ui-run-after-complete', restarted.isRunning && restarted.snapshot.phase !== 'COMPLETE' && restarted.snapshot.steps >= 1 && restarted.snapshot.steps < 10, `restarted running=${restarted.isRunning}, steps=${restarted.snapshot.steps}, phase=${restarted.snapshot.phase}`);

    // 7. Around the Wall preset (auto-starts in Phase 3) -> run to complete & capture 1280x720 screenshot.
    await session.evaluate('document.getElementById("btn-speed-3x").click(); document.querySelector(\'[data-preset="aroundWall23"]\').click()');
    let wallComp = null;
    for (let i = 0; i < 85; i += 1) {
      await sleepMs(100);
      wallComp = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, turnCompare: document.getElementById("val-turn-compare").textContent })');
      if (wallComp.state.snapshot.phase === 'COMPLETE') break;
    }
    const wallOk = wallComp && wallComp.state.snapshot.steps === 22 && wallComp.state.snapshot.battery === 1 && wallComp.turnCompare.includes('Grid-coord dist: 3') && wallComp.turnCompare.includes('Known walkable dist: 11');
    record('ui-around-wall', wallOk, wallComp ? `steps=${wallComp.state.snapshot.steps}, bat=${wallComp.state.snapshot.battery}, ${wallComp.turnCompare}` : 'null');
    layout1280 = await inspectLayout(session, 1280, 720);
    screenshots.push(path.basename(await saveShot(session, 'ui-1280x720-aroundwall.png')));

    // 8. Judge Seed 0 snapshot screenshot at 1366x768 (showing larger 15x11 map).
    await session.evaluate('document.getElementById("input-judge-seed").value = "0"; document.getElementById("input-judge-bat").value = "80"; document.querySelector(\'[data-preset="judgeSeed"]\').click(); document.getElementById("btn-reset").click();');
    await sleepMs(60);
    for (let s = 0; s < 25; s += 1) {
      await session.evaluate('document.getElementById("btn-step").click()');
    }
    await sleepMs(100);
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await sleepMs(150);
    screenshots.push(path.basename(await saveShot(session, 'ui-1366x768-judge0.png')));

    eventsOut = events;
  });

  const checkLayoutObj = (label, l) => {
    const ok = Boolean(
      l &&
      l.scrollW <= l.innerW + 1 &&
      l.scrollH <= l.innerH + 1 &&
      l.canvasW >= 400 &&
      l.canvasH >= 300 &&
      l.nonBgPixels > 5000 &&
      l.cellSize >= 18 &&
      l.heroMinFont >= 32 &&
      l.clippedButtons.length === 0 &&
      l.asideBottomGap >= -1 &&
      !l.outcomeClipped &&
      !l.legendClipped &&
      !l.topOverflow &&
      !l.footerOverflow &&
      !l.presetOverflow
    );
    record(label, ok, JSON.stringify(l));
    return ok;
  };
  checkLayoutObj('layout-1366x768', layout1366);
  checkLayoutObj('layout-1280x720', layout1280);

  const browserClean = Boolean(
    eventsOut &&
    eventsOut.pageErrors.length === 0 &&
    eventsOut.consoleErrors.length === 0 &&
    eventsOut.externalRequests.length === 0
  );
  record('ui-browser-clean', browserClean, `errors=${eventsOut ? eventsOut.pageErrors.length + eventsOut.consoleErrors.length : -1}, external=${eventsOut ? eventsOut.externalRequests.length : -1}`);

  const allPassed = checks.every((c) => c.ok);
  const report = {
    phase: 'ui',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    allPassed,
    screenshots,
    layout1366,
    layout1280,
    browserEvents: eventsOut,
    checks
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'ui.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail('UI verification failed.');
  } else {
    console.log('UI: PASS');
  }
}

async function runJudge() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const browserPath = detectBrowser();
  const checks = [];
  const screenshots = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
  };

  if (!fs.existsSync(indexHtmlPath) || !browserPath) {
    fail('index.html or browser executable missing.');
    return;
  }

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const saveShot = async (session, fileName) => {
    const shot = await session.send('Page.captureScreenshot', { format: 'png' });
    const fullPath = path.join(ROOT, 'reports', fileName);
    fs.writeFileSync(fullPath, Buffer.from(shot.data, 'base64'));
    screenshots.push(fileName);
  };

  const waitForComplete = async (session, maxPolls = 120) => {
    for (let i = 0; i < maxPolls; i += 1) {
      await sleepMs(100);
      const st = await session.evaluate('window.RESQ_DEBUG_STATE');
      if (st.snapshot.phase === 'COMPLETE' || st.snapshot.phase === 'ERROR') {
        return st;
      }
    }
    return session.evaluate('window.RESQ_DEBUG_STATE');
  };

  const waitForHold = async (session, maxPolls = 60) => {
    for (let i = 0; i < maxPolls; i += 1) {
      await sleepMs(60);
      const st = await session.evaluate('window.RESQ_DEBUG_STATE');
      if (st.inDecisionHold) return st;
      if (st.snapshot.phase === 'COMPLETE') return st;
    }
    return session.evaluate('window.RESQ_DEBUG_STATE');
  };

  let eventsOut = null;
  let comparisonOut = null;

  await withPage({ executablePath: browserPath, width: 1366, height: 768 }, async ({ session, events }) => {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1366, height: 768, deviceScaleFactor: 1, mobile: false
    });
    await navigateFile(session, indexHtmlPath);
    await sleepMs(120);

    // 1. Comparison table starts empty (dashes only, no prefilled values).
    const initTable = await session.evaluate('Array.prototype.slice.call(document.querySelectorAll("#compare-table tbody tr")).map(function(tr){ return Array.prototype.slice.call(tr.querySelectorAll("td")).map(function(td){ return td.textContent.trim(); }); })');
    const allDashes = initTable.length === 3 && initTable.every((r) => r[1] === '—' && r[2] === '—' && r[3] === '—');
    record('judge-no-prefilled-comparison', allDashes, JSON.stringify(initTable));

    // Set fast speed for crisp test execution.
    await session.evaluate('document.getElementById("btn-speed-3x").click()');

    // 2. 11 UNITS preset -> auto-starts -> verify ~2s hold, decision proof, screenshot, no hidden leakage!
    await session.evaluate('document.querySelector(\'[data-preset="corridor11"]\').click()');
    const hold11A = await waitForHold(session);
    await saveShot(session, 'judge-11-decision-hold.png');
    await sleepMs(450);
    const hold11B = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, reason: document.getElementById("val-turn-reason").textContent, bd: document.getElementById("val-turn-breakdown").textContent })');
    const holdOk = Boolean(
      hold11A.inDecisionHold &&
      hold11B.state.inDecisionHold &&
      hold11A.snapshot.steps === hold11B.state.snapshot.steps &&
      hold11A.snapshot.battery === hold11B.state.snapshot.battery &&
      hold11A.snapshot.battery === 6 &&
      hold11A.snapshot.knownDistanceHome === 5 &&
      hold11A.snapshot.knownCells[1 * 9 + 7] === 0 &&
      hold11B.reason.includes('1 outward + 6 home + 1 reserve = 8 required') &&
      hold11B.reason.includes('6 available') &&
      hold11B.reason.includes('2 units short')
    );
    record('judge-11-hold-and-proof', holdOk, `hold=${hold11A.inDecisionHold}->${hold11B.state.inDecisionHold}, steps=${hold11B.state.snapshot.steps}, bat=${hold11B.state.snapshot.battery}, cell7_1=${hold11A.snapshot.knownCells[16]}`);

    // Verify Pause + Step during hold advances exactly 1 RETURN move without double deduction.
    await session.evaluate('document.getElementById("btn-pause").click()');
    await sleepMs(80);
    const preHoldStep = await session.evaluate('window.RESQ_DEBUG_STATE');
    await session.evaluate('document.getElementById("btn-step").click()');
    await sleepMs(80);
    const postHoldStep = await session.evaluate('window.RESQ_DEBUG_STATE');
    const stepHoldOk = Boolean(
      !postHoldStep.inDecisionHold &&
      postHoldStep.snapshot.steps === preHoldStep.snapshot.steps + 1 &&
      postHoldStep.snapshot.battery === preHoldStep.snapshot.battery - 1 &&
      postHoldStep.snapshot.position.x === 4
    );
    record('judge-pause-step-during-hold', stepHoldOk, `steps=${preHoldStep.snapshot.steps}->${postHoldStep.snapshot.steps}, bat=${preHoldStep.snapshot.battery}->${postHoldStep.snapshot.battery}, x=${postHoldStep.snapshot.position.x}`);

    // Reset during a new hold cancels cleanly.
    await session.evaluate('document.querySelector(\'[data-preset="corridor11"]\').click()');
    await waitForHold(session);
    await session.evaluate('document.getElementById("btn-reset").click()');
    await sleepMs(250);
    const afterHoldReset = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('judge-reset-during-hold', !afterHoldReset.isRunning && !afterHoldReset.inDecisionHold && afterHoldReset.snapshot.steps === 0 && afterHoldReset.snapshot.battery === 11, `running=${afterHoldReset.isRunning}, hold=${afterHoldReset.inDecisionHold}, steps=${afterHoldReset.snapshot.steps}`);

    // 3. Complete 11 -> 12 -> 13 One-Unit Challenge via real preset buttons!
    await session.evaluate('document.querySelector(\'[data-preset="corridor11"]\').click()');
    const end11 = await waitForComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="corridor12"]\').click()');
    const end12 = await waitForComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="corridor13"]\').click()');
    const end13 = await waitForComplete(session);
    await sleepMs(120);
    await saveShot(session, 'judge-13-complete.png');

    const compRows = await session.evaluate('({ cmp: window.RESQ_DEBUG_STATE.comparison, rows: Array.prototype.slice.call(document.querySelectorAll("#compare-table tbody tr")).map(function(tr){ return Array.prototype.slice.call(tr.querySelectorAll("td")).map(function(td){ return td.textContent.trim(); }); }) })');
    comparisonOut = compRows.cmp;
    const noLeak11 = end11.snapshot.knownCells[1 * 9 + 7] === 0 && end11.snapshot.survivors.length === 1;
    const noLeak12 = end12.snapshot.knownCells[1 * 9 + 7] === 0 && end12.snapshot.survivors.length === 1;
    const compChallengeOk = Boolean(
      noLeak11 && noLeak12 &&
      end13.snapshot.survivors.length === 2 &&
      compRows.cmp[11] && compRows.cmp[11].located === 1 && compRows.cmp[11].furthestPos === '(5,1)' && compRows.cmp[11].returnedWith === 1 &&
      compRows.cmp[12] && compRows.cmp[12].located === 1 && compRows.cmp[12].furthestPos === '(5,1)' && compRows.cmp[12].returnedWith === 2 &&
      compRows.cmp[13] && compRows.cmp[13].located === 2 && compRows.cmp[13].furthestPos === '(6,1)' && compRows.cmp[13].returnedWith === 1
    );
    record('judge-11-12-13-comparison', compChallengeOk, JSON.stringify(compRows.rows));

    // Clear comparison button works.
    await session.evaluate('document.getElementById("btn-clear-compare").click()');
    const cleared = await session.evaluate('Array.prototype.slice.call(document.querySelectorAll("#compare-table tbody tr td.c-located")).every(function(td){ return td.textContent.trim() === "—"; })');
    record('judge-clear-comparison', cleared, `cleared=${cleared}`);

    // 4. ONE UNIT preset.
    await session.evaluate('document.querySelector(\'[data-preset="battery1"]\').click()');
    await sleepMs(100);
    const end1 = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('judge-one-unit-preset', end1.snapshot.phase === 'COMPLETE' && end1.snapshot.steps === 0 && end1.snapshot.battery === 1 && end1.snapshot.survivors.length === 0, `phase=${end1.snapshot.phase}, steps=${end1.snapshot.steps}, bat=${end1.snapshot.battery}`);

    // 5. AROUND THE WALL preset + Decision details disclosure (Turn tab) + 1280x720 screenshot.
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await session.evaluate('document.querySelector(\'[data-preset="aroundWall23"]\').click()');
    const endWall = await waitForComplete(session);
    await session.evaluate('document.getElementById("btn-proof-toggle").click()');
    await sleepMs(140);
    await saveShot(session, 'judge-aroundwall-proof.png');
    const proofText = await session.evaluate('document.getElementById("proof-drawer").innerText');
    const wallProofOk = Boolean(
      endWall.snapshot.phase === 'COMPLETE' &&
      endWall.snapshot.steps === 22 &&
      endWall.snapshot.battery === 1 &&
      endWall.snapshot.savedTurnDecision.manhattanDistanceHome === 3 &&
      endWall.snapshot.savedTurnDecision.knownDistanceHome === 11 &&
      proofText.includes('(1,3)') &&
      proofText.includes('14 > 12')
    );
    record('judge-around-wall-and-proof-drawer', wallProofOk, `steps=${endWall.snapshot.steps}, bat=${endWall.snapshot.battery}, proofOpen=${proofText.includes('14 > 12')}`);
    await session.evaluate('document.getElementById("btn-proof-toggle").click()');

    // 6. Invalid inputs must reject cleanly and preserve the active mission.
    const beforeInvalid = await session.evaluate('window.RESQ_DEBUG_STATE');
    const invalidCases = [
      { type: 'corridor', val: '' },
      { type: 'corridor', val: '12.5' },
      { type: 'corridor', val: '-5' },
      { type: 'corridor', val: 'Infinity' },
      { type: 'corridor', val: 'NaN' },
      { type: 'corridor', val: '0' },
      { type: 'corridor', val: '10001' },
      { type: 'seed', seed: '', bat: '40' },
      { type: 'seed', seed: '1.5', bat: '40' },
      { type: 'seed', seed: '-1', bat: '40' },
      { type: 'seed', seed: '4294967296', bat: '40' },
      { type: 'seed', seed: 'Infinity', bat: '40' },
      { type: 'seed', seed: '0', bat: '10001' },
      { type: 'seed', seed: '0', bat: '0' }
    ];
    let invalidPassed = 0;
    for (const tc of invalidCases) {
      let msg = '';
      if (tc.type === 'corridor') {
        msg = await session.evaluate(`(function(){
          document.getElementById("input-corridor-bat").value = ${JSON.stringify(tc.val)};
          document.getElementById("btn-corridor-custom").click();
          return document.getElementById("input-error").textContent;
        })()`);
      } else {
        msg = await session.evaluate(`(function(){
          document.getElementById("input-judge-seed").value = ${JSON.stringify(tc.seed)};
          document.getElementById("input-judge-bat").value = ${JSON.stringify(tc.bat)};
          document.getElementById("btn-judge-run").click();
          return document.getElementById("input-error").textContent;
        })()`);
      }
      if (msg && msg.trim().length > 0) invalidPassed += 1;
    }
    const afterInvalid = await session.evaluate('window.RESQ_DEBUG_STATE');
    const invalidOk = invalidPassed === invalidCases.length &&
      afterInvalid.presetId === beforeInvalid.presetId &&
      afterInvalid.snapshot.steps === beforeInvalid.snapshot.steps &&
      afterInvalid.snapshot.battery === beforeInvalid.snapshot.battery &&
      afterInvalid.generationId === beforeInvalid.generationId;
    record('judge-invalid-inputs-preserve-mission', invalidOk, `rejected=${invalidPassed}/${invalidCases.length}, presetPreserved=${afterInvalid.presetId === beforeInvalid.presetId}`);

    // 7. Seed 0 and Max Seed (4294967295) with Battery 10000 accepted cleanly.
    await session.evaluate('document.getElementById("input-judge-seed").value = "0"; document.getElementById("input-judge-bat").value = "40"; document.querySelector(\'[data-preset="judgeSeed"]\').click()');
    const seed0RunA = await waitForComplete(session);
    const mapA = await session.evaluate('Array.from(window.RESQ_DEBUG_STATE.snapshot.knownCells)');
    // Replay identical seed & battery -> exact identical trace and knownCells!
    await session.evaluate('document.getElementById("btn-replay").click()');
    const seed0RunB = await waitForComplete(session);
    const mapB = await session.evaluate('Array.from(window.RESQ_DEBUG_STATE.snapshot.knownCells)');
    const traceMatch = JSON.stringify(seed0RunA.trace) === JSON.stringify(seed0RunB.trace);
    const mapMatch = mapA.length === 165 && JSON.stringify(mapA) === JSON.stringify(mapB);
    record('judge-seed0-and-replay', seed0RunA.snapshot.phase === 'COMPLETE' && seed0RunB.snapshot.phase === 'COMPLETE' && seed0RunA.trace.length > 1 && traceMatch && mapMatch, `steps=${seed0RunA.snapshot.steps}, traceLen=${seed0RunA.trace.length}, traceMatch=${traceMatch}, mapMatch=${mapMatch} (${mapA.length} cells)`);

    await session.evaluate('document.getElementById("input-judge-seed").value = "4294967295"; document.getElementById("input-judge-bat").value = "10000"; document.querySelector(\'[data-preset="judgeSeed"]\').click()');
    await sleepMs(260);
    const maxSeedState = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, err: document.getElementById("input-error").textContent })');
    const maxSeedOk = maxSeedState.err === '' && maxSeedState.state.config.seed === 4294967295 && maxSeedState.state.config.battery === 10000 && maxSeedState.state.snapshot.initialBattery === 10000;
    record('judge-max-seed-and-battery', maxSeedOk, `seed=${maxSeedState.state.config.seed}, bat=${maxSeedState.state.config.battery}, err=${JSON.stringify(maxSeedState.err)}`);

    // 8. Twenty rapid scenario switches (no stale callbacks, no duplicate timers).
    const sequence = ['corridor11', 'corridor12', 'corridor13', 'aroundWall23', 'battery1'];
    for (let i = 0; i < 20; i += 1) {
      const p = sequence[i % sequence.length];
      await session.evaluate(`document.querySelector('[data-preset="${p}"]').click()`);
      if (i % 4 === 0) await sleepMs(25);
    }
    await sleepMs(550);
    const rapidFinal = await session.evaluate('window.RESQ_DEBUG_STATE');
    // 20th item (i=19) is sequence[4] = 'battery1'.
    record('judge-20-rapid-switches', rapidFinal.presetId === 'battery1' && rapidFinal.activeTimerCount === 0 && rapidFinal.snapshot.phase === 'COMPLETE' && rapidFinal.snapshot.steps === 0, `finalPreset=${rapidFinal.presetId}, timers=${rapidFinal.activeTimerCount}, phase=${rapidFinal.snapshot.phase}`);

    // 9. Confirm no overflow/clipping at both resolutions with full Judge UI.
    for (const [w, h] of [[1366, 768], [1280, 720]]) {
      await session.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await sleepMs(120);
      const lay = await session.evaluate(`(function(){
        var doc = document.documentElement, b = document.body;
        var aside = document.querySelector('.instrument-rail').getBoundingClientRect();
        var outcome = document.getElementById('outcome-panel').getBoundingClientRect();
        var clipped = Array.prototype.slice.call(document.querySelectorAll('button, input')).filter(function(el){
          var r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1);
        }).length;
        return { scrollW: Math.max(doc.scrollWidth, b.scrollWidth), scrollH: Math.max(doc.scrollHeight, b.scrollHeight), innerW: window.innerWidth, innerH: window.innerHeight, clipped: clipped, asideGap: Math.round(aside.bottom - outcome.bottom) };
      })()`);
      record(`judge-layout-${w}x${h}`, lay.scrollW <= lay.innerW + 1 && lay.scrollH <= lay.innerH + 1 && lay.clipped === 0 && lay.asideGap >= -1, JSON.stringify(lay));
    }

    eventsOut = events;
  });

  const clean = Boolean(eventsOut && eventsOut.pageErrors.length === 0 && eventsOut.consoleErrors.length === 0 && eventsOut.externalRequests.length === 0);
  record('judge-browser-clean', clean, `errors=${eventsOut ? eventsOut.pageErrors.length + eventsOut.consoleErrors.length : -1}, external=${eventsOut ? eventsOut.externalRequests.length : -1}`);

  const allPassed = checks.every((c) => c.ok);
  const report = {
    phase: 'judge',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    allPassed,
    comparison: comparisonOut,
    screenshots,
    browserEvents: eventsOut,
    checks
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'judge.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail('Judge verification failed.');
  } else {
    console.log('JUDGE: PASS');
  }
}

async function runFuzzCmd(rawCount) {
  const count = Number(rawCount || 100);
  if (!Number.isInteger(count) || count < 1 || count > 10000) {
    fail(`Invalid fuzz seed count: ${rawCount}`);
    return;
  }
  const testsHtmlPath = path.join(ROOT, 'tests', 'tests.html');
  const browserPath = detectBrowser();
  if (!fs.existsSync(testsHtmlPath) || !browserPath) {
    fail('tests/tests.html or browser executable missing.');
    return;
  }

  const t0 = Date.now();
  let detPayload = null;
  let fuzzPayload = null;
  let eventsOut = null;

  await withPage({ executablePath: browserPath, timeoutMs: 25000 }, async ({ session, events }) => {
    await navigateFile(session, testsHtmlPath);
    detPayload = await session.evaluate('window.__TEST_RESULTS__');
    fuzzPayload = await session.evaluate(`window.RESQ_TEST.fuzz.runFuzz(${count})`, {
      awaitPromise: true,
      timeoutMs: 180000
    });
    eventsOut = events;
  });

  const elapsedMs = Date.now() - t0;
  const detOk = Boolean(detPayload && detPayload.failed === 0 && detPayload.invariantViolations === 0);
  const pairedOk = Boolean(detPayload && detPayload.paired && detPayload.paired.pairsTotal >= 100 && detPayload.paired.pairsPassed === detPayload.paired.pairsTotal);
  const fuzzOk = Boolean(fuzzPayload && fuzzPayload.seedsPassed === count && fuzzPayload.replayPassed === count && fuzzPayload.failures.length === 0);
  const browserClean = Boolean(eventsOut && eventsOut.pageErrors.length === 0 && eventsOut.consoleErrors.length === 0 && eventsOut.externalRequests.length === 0);

  console.log(`${detOk ? 'PASS' : 'FAIL'} [deterministic] ${detPayload ? `${detPayload.passed}/${detPayload.total}` : 'missing'} passed, invariantViolations=${detPayload ? detPayload.invariantViolations : -1}`);
  console.log(`${pairedOk ? 'PASS' : 'FAIL'} [paired-world] ${detPayload && detPayload.paired ? `${detPayload.paired.pairsPassed}/${detPayload.paired.pairsTotal} (${detPayload.paired.multiMoveBeforeDiverge} multi-move before diverge)` : 'missing'}`);
  console.log(`${fuzzOk ? 'PASS' : 'FAIL'} [fuzz-${count}] seeds=${fuzzPayload ? `${fuzzPayload.seedsPassed}/${fuzzPayload.seedsTotal}` : 'missing'}, replay=${fuzzPayload ? `${fuzzPayload.replayPassed}/${fuzzPayload.seedsTotal}` : 'missing'}, failures=${fuzzPayload ? fuzzPayload.failures.length : -1}, browserElapsed=${fuzzPayload ? fuzzPayload.elapsedMs : -1}ms`);
  console.log(`${browserClean ? 'PASS' : 'FAIL'} [fuzz-browser-clean] errors=${eventsOut ? eventsOut.pageErrors.length + eventsOut.consoleErrors.length : -1}, external=${eventsOut ? eventsOut.externalRequests.length : -1}`);

  if (fuzzPayload && fuzzPayload.failures.length > 0) {
    console.log('FIRST FAILURE:', JSON.stringify(fuzzPayload.failures[0], null, 2));
  }

  const allPassed = detOk && pairedOk && fuzzOk && browserClean;
  const report = {
    phase: 'verification',
    timestamp: new Date().toISOString(),
    command: `node tools/verify.cjs fuzz ${count}`,
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      browserPath,
      browserVersion: getBrowserVersion(browserPath)
    },
    elapsedMs,
    allPassed,
    deterministic: {
      passed: detPayload ? detPayload.passed : 0,
      total: detPayload ? detPayload.total : 0,
      failed: detPayload ? detPayload.failed : 0,
      invariantViolations: detPayload ? detPayload.invariantViolations : -1
    },
    pairedWorld: detPayload ? detPayload.paired : null,
    fuzz: fuzzPayload,
    browserEvents: eventsOut
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'verification.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail(`Fuzz ${count} verification failed.`);
  } else {
    console.log(`FUZZ ${count}: PASS`);
  }
}

async function runAudit() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const browserPath = detectBrowser();
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
  };
  if (!fs.existsSync(indexHtmlPath) || !browserPath) {
    fail('index.html or browser executable missing.');
    return;
  }

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitDone = async (session, maxPolls = 140) => {
    for (let i = 0; i < maxPolls; i += 1) {
      await sleepMs(90);
      const st = await session.evaluate('window.RESQ_DEBUG_STATE');
      if (st.snapshot.phase === 'COMPLETE' || st.snapshot.phase === 'ERROR') return st;
    }
    return session.evaluate('window.RESQ_DEBUG_STATE');
  };

  let eventsOut = null;
  await withPage({ executablePath: browserPath, width: 1366, height: 768 }, async ({ session, events }) => {
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await navigateFile(session, indexHtmlPath);
    await sleepMs(120);

    // 1. Sealed Judge seed 107 (NO_FRONTIER at step 0) displays truthful copy (audit P1 fix).
    await session.evaluate('document.getElementById("input-judge-seed").value = "107"; document.getElementById("input-judge-bat").value = "80"; document.querySelector(\'[data-preset="judgeSeed"]\').click();');
    await sleepMs(120);
    const sealed = await session.evaluate('({ dec: document.getElementById("val-decision").textContent, reason: window.RESQ_DEBUG_STATE.snapshot.savedTurnDecision.reason })');
    record('audit-sealed-seed-copy', sealed.reason === 'NO_FRONTIER' && sealed.dec.includes('no reachable unknown frontier') && !sealed.dec.includes('exceeded battery'), JSON.stringify(sealed));

    // 2. 50 rapid preset changes + exact DOM node count stability (same terminal state before & after).
    await session.evaluate('document.querySelector(\'[data-preset="battery1"]\').click()');
    await sleepMs(60);
    const nodesBefore = await session.evaluate('document.getElementsByTagName("*").length');
    const presets = ['corridor11', 'corridor12', 'corridor13', 'aroundWall23', 'battery1'];
    for (let i = 0; i < 50; i += 1) {
      const p = presets[i % presets.length];
      await session.evaluate(`document.querySelector('[data-preset="${p}"]').click()`);
      if (i % 5 === 0) await sleepMs(15);
    }
    await sleepMs(550);
    const after50 = await session.evaluate('({ state: window.RESQ_DEBUG_STATE, nodes: document.getElementsByTagName("*").length })');
    const nodeDelta = Math.abs(after50.nodes - nodesBefore);
    record('audit-50-rapid-presets', after50.state.presetId === 'battery1' && after50.state.activeTimerCount === 0 && after50.state.snapshot.phase === 'COMPLETE' && nodeDelta === 0, `preset=${after50.state.presetId}, timers=${after50.state.activeTimerCount}, nodeDelta=${nodeDelta}`);

    // 3. 20 repeated Reset operations.
    await session.evaluate('document.querySelector(\'[data-preset="corridor11"]\').click()');
    await sleepMs(150);
    for (let r = 0; r < 20; r += 1) {
      await session.evaluate('document.getElementById("btn-reset").click()');
    }
    await sleepMs(200);
    const afterResets = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('audit-20-resets', !afterResets.isRunning && afterResets.activeTimerCount === 0 && afterResets.snapshot.steps === 0 && afterResets.snapshot.battery === 11, `running=${afterResets.isRunning}, timers=${afterResets.activeTimerCount}, steps=${afterResets.snapshot.steps}`);

    // 4. Step 10 times while paused on Corridor 11.
    let stepExact = true;
    for (let s = 1; s <= 10; s += 1) {
      await session.evaluate('document.getElementById("btn-step").click()');
      const st = await session.evaluate('window.RESQ_DEBUG_STATE.snapshot');
      if (st.steps !== s || st.battery !== 11 - s) stepExact = false;
    }
    const endPaused = await session.evaluate('window.RESQ_DEBUG_STATE.snapshot');
    record('audit-10-paused-steps', stepExact && endPaused.phase === 'COMPLETE' && endPaused.battery === 1, `stepExact=${stepExact}, phase=${endPaused.phase}, bat=${endPaused.battery}`);

    // 5. Run pressed 5 times repeatedly + Run after completion.
    await session.evaluate('document.getElementById("btn-speed-3x").click();');
    await session.evaluate('for (var k = 0; k < 5; k++) document.getElementById("btn-run").click();');
    await sleepMs(280);
    const runSpam = await session.evaluate('window.RESQ_DEBUG_STATE');
    record('audit-run-spam-and-restart', runSpam.isRunning && runSpam.activeTimerCount <= 1 && runSpam.snapshot.steps + runSpam.snapshot.battery === 11 && runSpam.snapshot.steps >= 1, `timers=${runSpam.activeTimerCount}, steps=${runSpam.snapshot.steps}, bat=${runSpam.snapshot.battery}`);

    // 6. Pause & Resume during decision hold (verifies HOLD PAUSED badge fix).
    let hitHold = false;
    for (let i = 0; i < 60; i += 1) {
      await sleepMs(55);
      const st = await session.evaluate('window.RESQ_DEBUG_STATE');
      if (st.inDecisionHold) { hitHold = true; break; }
      if (st.snapshot.phase === 'COMPLETE') break;
    }
    await session.evaluate('document.getElementById("btn-pause").click()');
    await sleepMs(100);
    const pausedHold = await session.evaluate('({ badge: document.getElementById("hold-indicator").textContent, running: window.RESQ_DEBUG_STATE.isRunning, bat: window.RESQ_DEBUG_STATE.snapshot.battery, steps: window.RESQ_DEBUG_STATE.snapshot.steps })');
    await session.evaluate('document.getElementById("btn-pause").click()'); // Resume
    const resumedDone = await waitDone(session);
    record('audit-hold-pause-resume', hitHold && !pausedHold.running && pausedHold.badge === 'HOLD PAUSED' && resumedDone.snapshot.phase === 'COMPLETE' && resumedDone.snapshot.steps === 10 && resumedDone.snapshot.battery === 1, `hitHold=${hitHold}, badge=${pausedHold.badge}, final=${resumedDone.snapshot.steps}/${resumedDone.snapshot.battery}`);

    // 7. Resize while moving + tab hide/show simulation.
    await session.evaluate('document.querySelector(\'[data-preset="aroundWall23"]\').click()');
    for (const [w, h] of [[1280, 720], [1024, 680], [1366, 768]]) {
      await session.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await sleepMs(120);
    }
    // Simulate tab switch away and back.
    await session.evaluate('document.dispatchEvent(new Event("visibilitychange"));');
    await sleepMs(120);
    const midResize = await session.evaluate('window.RESQ_DEBUG_STATE');
    // Invalid input during active run must NOT disturb active run.
    await session.evaluate('document.getElementById("input-judge-seed").value = "-0"; document.getElementById("btn-judge-run").click();');
    const errNegZero = await session.evaluate('document.getElementById("input-error").textContent');
    await session.evaluate('document.getElementById("input-corridor-bat").value = "0011"; document.getElementById("btn-corridor-custom").click();');
    const errLeadingZero = await session.evaluate('document.getElementById("input-error").textContent');
    const resizeDone = await waitDone(session);
    record('audit-resize-tab-and-invalid-midrun', midResize.presetId === 'aroundWall23' && errNegZero.length > 0 && errLeadingZero.length > 0 && resizeDone.snapshot.phase === 'COMPLETE' && resizeDone.snapshot.steps === 22 && resizeDone.snapshot.battery === 1, `negZeroRejected=${errNegZero.length > 0}, leadingZeroRejected=${errLeadingZero.length > 0}, final=${resizeDone.snapshot.steps}/${resizeDone.snapshot.battery}`);

    // 8. Three consecutive replays of Judge seed=77, b=50 must produce identical traces and maps.
    const runs = [];
    for (let rep = 0; rep < 3; rep += 1) {
      if (rep === 0) {
        await session.evaluate('document.getElementById("input-judge-seed").value = "77"; document.getElementById("input-judge-bat").value = "50"; document.querySelector(\'[data-preset="judgeSeed"]\').click();');
      } else {
        await session.evaluate('document.getElementById("btn-replay").click();');
      }
      const st = await waitDone(session);
      const mapArr = await session.evaluate('Array.from(window.RESQ_DEBUG_STATE.snapshot.knownCells)');
      runs.push({ trace: JSON.stringify(st.trace), map: JSON.stringify(mapArr), steps: st.snapshot.steps, phase: st.snapshot.phase });
    }
    const tripleOk = runs.every((r) => r.phase === 'COMPLETE' && r.trace === runs[0].trace && r.map === runs[0].map);
    record('audit-3x-seeded-replay', tripleOk, `steps=${runs[0].steps}, allIdentical=${tripleOk}`);

    eventsOut = events;
  });

  const clean = Boolean(eventsOut && eventsOut.pageErrors.length === 0 && eventsOut.consoleErrors.length === 0 && eventsOut.externalRequests.length === 0);
  record('audit-browser-clean', clean, `errors=${eventsOut ? eventsOut.pageErrors.length + eventsOut.consoleErrors.length : -1}, external=${eventsOut ? eventsOut.externalRequests.length : -1}`);

  const allPassed = checks.every((c) => c.ok);
  const report = {
    phase: 'audit',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    allPassed,
    browserEvents: eventsOut,
    checks
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'audit.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail('Audit verification failed.');
  } else {
    console.log('AUDIT: PASS');
  }
}

async function runRelease() {
  const releaseHtml = path.join(ROOT, 'release', 'RESQ_3D.html');
  const backupHtml = path.join(ROOT, 'backup', 'RESQ_3D_BACKUP.html');
  const sourceHtml = path.join(ROOT, 'index.html');
  const browserPath = detectBrowser();
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
  };

  if (!fs.existsSync(releaseHtml) || !fs.existsSync(backupHtml) || !browserPath) {
    fail('release/RESQ.html, backup/RESQ_BACKUP.html, or browser missing.');
    return;
  }

  // 1. Static bundle hygiene & backup hash equality.
  const relBuf = fs.readFileSync(releaseHtml);
  const bakBuf = fs.readFileSync(backupHtml);
  const relHash = crypto.createHash('sha256').update(relBuf).digest('hex');
  const bakHash = crypto.createHash('sha256').update(bakBuf).digest('hex');
  const relText = relBuf.toString('utf8');
  const app=require('./vendor.cjs').applicationCode(relText);
  const relStripped = stripComments(app);
  const staticViolations = [];
  if (/<link[^>]+rel=["']stylesheet["']/i.test(relText)) staticViolations.push('external-css');
  if (/<script[^>]+src=/i.test(relText)) staticViolations.push('external-script');
  if (/RESQ_DEBUG_STATE/.test(relText)) staticViolations.push('debug-hook');
  if (/(https?|wss?):\/\//i.test(app)) staticViolations.push('remote-url');
  if (/type\s*=\s*["']module["']/i.test(relText)) staticViolations.push('esm-module');
  if (/\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|sendBeacon|EventSource|Math\.random)\b/.test(relStripped)) staticViolations.push('network-or-storage-api');
  if (/\beval\s*\(|\bnew\s+Function\b/.test(relStripped)) staticViolations.push('dynamic-exec');
  if (/^\s*(import|export)\s/m.test(relStripped)) staticViolations.push('module-syntax');

  record('release-static-and-hash', relHash === bakHash && staticViolations.length === 0, `bytes=${relBuf.length}, hashMatch=${relHash === bakHash}, sha256=${relHash.slice(0, 16)}..., violations=${staticViolations.length}`);

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const prepOffline = async (session) => {
    await session.send('Network.setCacheDisabled', { cacheDisabled: true });
    await session.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0
    });
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  };
  const readDomState = async (session) => session.evaluate(`({
    scenario: document.getElementById("hdr-scenario").textContent,
    phase: document.getElementById("val-phase").textContent,
    battery: document.getElementById("val-battery").textContent,
    home: document.getElementById("val-home").textContent,
    chargeHome: document.getElementById("val-charge-home").textContent,
    survivors: document.getElementById("val-survivors").textContent,
    steps: document.getElementById("val-steps").textContent,
    margin: document.getElementById("val-margin").textContent,
    decision: document.getElementById("val-decision").textContent,
    turnReason: document.getElementById("val-turn-reason").textContent,
    turnCompare: document.getElementById("val-turn-compare").textContent,
    outcomeTitle: document.getElementById("outcome-title").textContent,
    outcomeBody: document.getElementById("outcome-body").innerText,
    log: Array.prototype.slice.call(document.querySelectorAll("#val-log li")).map(function(li){ return li.textContent.trim(); }),
    table: Array.prototype.slice.call(document.querySelectorAll("#compare-table tbody tr")).map(function(tr){ return Array.prototype.slice.call(tr.querySelectorAll("td")).map(function(td){ return td.textContent.trim(); }); }),
    hasDebugHook: typeof window.RESQ_DEBUG_STATE !== "undefined"
  })`);
  const waitDomComplete = async (session, maxPolls = 140) => {
    for (let i = 0; i < maxPolls; i += 1) {
      await sleepMs(90);
      const st = await readDomState(session);
      if (st.phase.includes('RETURNED') || st.phase.includes('ERROR')) return st;
    }
    return readDomState(session);
  };
  const runFixtureSequence = async (session) => {
    await session.evaluate('document.getElementById("btn-speed-3x").click();');
    await session.evaluate('document.querySelector(\'[data-preset="corridor11"]\').click();');
    const c11 = await waitDomComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="corridor12"]\').click();');
    const c12 = await waitDomComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="corridor13"]\').click();');
    const c13 = await waitDomComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="aroundWall23"]\').click();');
    const wall = await waitDomComplete(session);
    await session.evaluate('document.querySelector(\'[data-preset="battery1"]\').click();');
    await sleepMs(80);
    const b1 = await readDomState(session);
    await session.evaluate('document.getElementById("input-judge-seed").value = "77"; document.getElementById("input-judge-bat").value = "50"; document.querySelector(\'[data-preset="judgeSeed"]\').click();');
    const sA = await waitDomComplete(session);
    await session.evaluate('document.getElementById("btn-replay").click();');
    const sB = await waitDomComplete(session);
    return {
      c11: { steps: c11.steps, battery: c11.battery, survivors: c11.survivors, turnReason: c11.turnReason },
      c12: { steps: c12.steps, battery: c12.battery, survivors: c12.survivors },
      c13: { steps: c13.steps, battery: c13.battery, survivors: c13.survivors, table: c13.table },
      wall: { steps: wall.steps, battery: wall.battery, survivors: wall.survivors, turnCompare: wall.turnCompare },
      b1: { steps: b1.steps, battery: b1.battery, survivors: b1.survivors, title: b1.outcomeTitle },
      seed77A: { steps: sA.steps, battery: sA.battery, survivors: sA.survivors, log: sA.log, turnReason: sA.turnReason },
      seed77B: { steps: sB.steps, battery: sB.battery, survivors: sB.survivors, log: sB.log, turnReason: sB.turnReason }
    };
  };

  let totalExternal = 0;
  let totalErrors = 0;
  const accumulateEvents = (ev) => {
    totalExternal += ev.externalRequests.length;
    totalErrors += ev.pageErrors.length + ev.consoleErrors.length;
  };

  // 2. Capture source reference outcomes.
  let srcResults = null;
  await withPage({ executablePath: browserPath }, async ({ session, events }) => {
    await prepOffline(session);
    await navigateFile(session, sourceHtml);
    await sleepMs(100);
    srcResults = await runFixtureSequence(session);
    accumulateEvents(events);
  });

  // 3. Primary offline/no-cache run on bundled release/RESQ.html + Pause/Step/Reset/Replay.
  let relResults = null;
  let relCold = null;
  let relPauseStepResetOk = false;
  await withPage({ executablePath: browserPath }, async ({ session, events }) => {
    await prepOffline(session);
    await navigateFile(session, releaseHtml);
    await sleepMs(120);
    relCold = await readDomState(session);
    relResults = await runFixtureSequence(session);

    // Pause, Step, Reset, Replay on seeded world (seed=42, bat=50).
    await session.evaluate('document.getElementById("input-judge-seed").value = "42"; document.getElementById("input-judge-bat").value = "50"; document.querySelector(\'[data-preset="judgeSeed"]\').click();');
    await sleepMs(350);
    await session.evaluate('document.getElementById("btn-pause").click();');
    await sleepMs(80);
    const p1 = await readDomState(session);
    await session.evaluate('document.getElementById("btn-step").click();');
    await sleepMs(80);
    const p2 = await readDomState(session);
    await session.evaluate('document.getElementById("btn-reset").click();');
    await sleepMs(80);
    const p3 = await readDomState(session);
    relPauseStepResetOk = (
      Number(p2.steps) === Number(p1.steps) + 1 &&
      Number(p2.battery) === Number(p1.battery) - 1 &&
      p3.steps === '0' &&
      p3.battery === '50'
    );
    accumulateEvents(events);
  });

  const coldOk = Boolean(relCold && relCold.scenario.includes('11') && relCold.steps === '0' && relCold.battery === '11' && relCold.home === '0' && !relCold.hasDebugHook);
  record('release-offline-cold-start', coldOk, `scenario=${relCold ? relCold.scenario : 'null'}, bat=${relCold ? relCold.battery : 'null'}, debugHook=${relCold ? relCold.hasDebugHook : 'unknown'}`);

  const matchSrc = JSON.stringify(srcResults) === JSON.stringify(relResults);
  const replayExact = JSON.stringify(relResults.seed77A) === JSON.stringify(relResults.seed77B);
  const outcomesOk = Boolean(
    relResults.c11.steps === '10' && relResults.c11.battery === '1' && relResults.c11.survivors === '1' &&
    relResults.c11.turnReason.includes('1 outward + 6 home + 1 reserve = 8 required') &&
    relResults.c12.steps === '10' && relResults.c12.battery === '2' && relResults.c12.survivors === '1' &&
    relResults.c13.steps === '12' && relResults.c13.battery === '1' && relResults.c13.survivors === '2' &&
    relResults.wall.steps === '22' && relResults.wall.battery === '1' &&
    relResults.wall.turnCompare.includes('Grid-coord dist: 3') && relResults.wall.turnCompare.includes('Known walkable dist: 11') &&
    relResults.b1.steps === '0' && relResults.b1.battery === '1' && relResults.b1.survivors === '0' &&
    replayExact && matchSrc && relPauseStepResetOk
  );
  record('release-matches-source-and-controls', outcomesOk, `matchesSource=${matchSrc}, replayExact=${replayExact}, pauseStepReset=${relPauseStepResetOk}, table=${JSON.stringify(relResults.c13.table)}`);

  // 4. Close and reopen in fresh isolated offline profile.
  let reopenOk = false;
  await withPage({ executablePath: browserPath }, async ({ session, events }) => {
    await prepOffline(session);
    await navigateFile(session, releaseHtml);
    await sleepMs(100);
    const st = await readDomState(session);
    reopenOk = st.steps === '0' && st.battery === '11' && !st.hasDebugHook;
    accumulateEvents(events);
  });
  record('release-reopen-fresh-profile', reopenOk, `reopenOk=${reopenOk}`);

  // 5. Copy ONLY RESQ.html into a separate temp dir with SPACES in path and verify standalone run.
  const spaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'RESQ Standalone Dir '));
  const spaceCopy = path.join(spaceDir, 'RESQ.html');
  let spaceOk = false;
  try {
    fs.copyFileSync(releaseHtml, spaceCopy);
    await withPage({ executablePath: browserPath }, async ({ session, events }) => {
      await prepOffline(session);
      await navigateFile(session, spaceCopy);
      await sleepMs(100);
      await session.evaluate('document.getElementById("btn-speed-3x").click(); document.querySelector(\'[data-preset="corridor11"]\').click();');
      const done = await waitDomComplete(session);
      spaceOk = done.steps === '10' && done.battery === '1' && done.survivors === '1' && done.outcomeTitle.includes('RETURNED SAFELY');
      accumulateEvents(events);
    });
  } finally {
    fs.rmSync(spaceDir, { recursive: true, force: true });
  }
  record('release-isolated-space-dir', spaceOk, `spaceOk=${spaceOk}, cleaned=${!fs.existsSync(spaceDir)}`);

  // 6. Independently verify backup/RESQ_BACKUP.html offline.
  let backupOk = false;
  await withPage({ executablePath: browserPath }, async ({ session, events }) => {
    await prepOffline(session);
    await navigateFile(session, backupHtml);
    await sleepMs(100);
    await session.evaluate('document.getElementById("btn-speed-3x").click(); document.querySelector(\'[data-preset="corridor13"]\').click();');
    const done = await waitDomComplete(session);
    backupOk = done.steps === '12' && done.battery === '1' && done.survivors === '2' && done.outcomeTitle.includes('RETURNED SAFELY');
    accumulateEvents(events);
  });
  record('backup-independent-offline', backupOk, `backupOk=${backupOk}`);

  // 7. Zero external requests & zero browser errors across all isolated runs.
  record('release-zero-network-zero-errors', totalExternal === 0 && totalErrors === 0, `externalRequests=${totalExternal}, browserErrors=${totalErrors}`);

  const allPassed = checks.every((c) => c.ok);
  const report = {
    phase: 'release',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    releasePath: releaseHtml,
    backupPath: backupHtml,
    bytes: relBuf.length,
    sha256: relHash,
    allPassed,
    totalExternalRequests: totalExternal,
    totalBrowserErrors: totalErrors,
    results: relResults,
    checks
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'release.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (!allPassed) {
    fail('Release verification failed.');
  } else {
    console.log('RELEASE: PASS');
  }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'bootstrap') {
    await runBootstrap();
    return;
  }
  if (cmd === 'engine') {
    await runEngine();
    return;
  }
  if (cmd === 'ui') {
    await runUi();
    return;
  }
  if (cmd === 'judge') {
    await runJudge();
    return;
  }
  if (cmd === 'fuzz') {
    await runFuzzCmd(process.argv[3]);
    return;
  }
  if (cmd === 'audit') {
    await runAudit();
    return;
  }
  if (cmd === 'release') {
    await runRelease();
    return;
  }
  if (UNIMPLEMENTED.has(cmd)) {
    console.error(`NOT IMPLEMENTED: verify ${cmd} (not yet implemented for this phase)`);
    process.exitCode = 2;
    return;
  }
  console.error('Usage: node tools/verify.cjs <bootstrap|engine|ui|judge|fuzz|audit|release>');
  process.exitCode = 2;
}

main().catch((err) => {
  console.error(`FATAL: ${err.message}`);
  process.exitCode = 1;
});
