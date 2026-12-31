'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { detectBrowser, getBrowserVersion, withPage, navigateFile } = require('./cdp.cjs');

const ROOT = path.resolve(__dirname, '..');

async function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitComplete(session, maxPolls = 120) {
  for (let i = 0; i < maxPolls; i += 1) {
    await sleepMs(100);
    const st = await session.evaluate('window.RESQ_DEBUG_STATE');
    if (st.snapshot.phase === 'COMPLETE' || st.snapshot.phase === 'ERROR') return st;
  }
  return session.evaluate('window.RESQ_DEBUG_STATE');
}

async function waitHold(session, maxPolls = 60) {
  for (let i = 0; i < maxPolls; i += 1) {
    await sleepMs(60);
    const st = await session.evaluate('window.RESQ_DEBUG_STATE');
    if (st.inDecisionHold || st.snapshot.phase === 'COMPLETE') return st;
  }
  return session.evaluate('window.RESQ_DEBUG_STATE');
}

async function saveShot(session, name) {
  const shot = await session.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, 'reports', name), Buffer.from(shot.data, 'base64'));
}

async function checkResolution(session, w, h) {
  await session.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleepMs(140);
  return session.evaluate(`(function(){
    var d = document.documentElement, b = document.body;
    var aside = document.querySelector('.instrument-rail').getBoundingClientRect();
    var outcome = document.getElementById('outcome-panel');
    var oRect = outcome.getBoundingClientRect();
    var legend = document.querySelector('.legend');
    var clippedBtns = Array.prototype.slice.call(document.querySelectorAll('button, input')).filter(function(el){
      var r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1);
    }).length;
    return {
      w: window.innerWidth, h: window.innerHeight,
      scrollW: Math.max(d.scrollWidth, b.scrollWidth),
      scrollH: Math.max(d.scrollHeight, b.scrollHeight),
      clippedBtns: clippedBtns,
      asideGap: Math.round(aside.bottom - oRect.bottom),
      outcomeClipped: outcome.scrollHeight > outcome.clientHeight + 1,
      legendClipped: legend.scrollWidth > legend.clientWidth + 1,
      cellSize: window.RESQ_DEBUG_STATE.viewMetrics.layout.cellSize
    };
  })()`);
}

async function runSingleRehearsal(session, indexHtmlPath, captureShots) {
  const t0 = Date.now();
  // 1. Cold-open application.
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await navigateFile(session, indexHtmlPath);
  await sleepMs(140);
  const cold = await session.evaluate('window.RESQ_DEBUG_STATE');
  if (cold.presetId !== 'corridor11' || cold.isRunning || cold.snapshot.steps !== 0 || cold.snapshot.battery !== 11) {
    throw new Error('Cold open did not land paused on Corridor 11 at entrance.');
  }
  if (captureShots) await saveShot(session, 'final-01-initial.png');

  // 2. Run 11-unit corridor (3x for crisp rehearsal timing).
  await session.evaluate('document.getElementById("btn-speed-3x").click(); document.getElementById("btn-run").click();');
  // 3. Observe return calculation hold & final report.
  const hold = await waitHold(session);
  if (!hold.inDecisionHold || hold.snapshot.battery !== 6 || hold.snapshot.knownDistanceHome !== 5) {
    throw new Error('11-unit hold state mismatch.');
  }
  if (captureShots) await saveShot(session, 'final-02-11unit-rejection.png');
  const done11 = await waitComplete(session);
  if (done11.snapshot.steps !== 10 || done11.snapshot.battery !== 1 || done11.snapshot.survivors.length !== 1) {
    throw new Error('11-unit completion mismatch.');
  }

  // 4. Select 12 units.
  await session.evaluate('document.querySelector(\'[data-preset="corridor12"]\').click();');
  const done12 = await waitComplete(session);
  if (done12.snapshot.steps !== 10 || done12.snapshot.battery !== 2 || done12.snapshot.survivors.length !== 1) {
    throw new Error('12-unit completion mismatch.');
  }

  // 5. Select 13 units.
  await session.evaluate('document.querySelector(\'[data-preset="corridor13"]\').click();');
  const done13 = await waitComplete(session);
  if (done13.snapshot.steps !== 12 || done13.snapshot.battery !== 1 || done13.snapshot.survivors.length !== 2) {
    throw new Error('13-unit completion mismatch.');
  }

  // 6. Show completed comparison.
  await sleepMs(100);
  if (captureShots) await saveShot(session, 'final-03-comparison-complete.png');

  // 7. Select Around the Wall.
  await session.evaluate('document.querySelector(\'[data-preset="aroundWall23"]\').click();');
  const doneWall = await waitComplete(session);
  if (doneWall.snapshot.steps !== 22 || doneWall.snapshot.battery !== 1) {
    throw new Error('Around the Wall completion mismatch.');
  }
  // 8. Show calculated distances + Decision details Turn bar at 1280x720.
  await session.evaluate('document.getElementById("btn-proof-toggle").click();');
  const res1280 = await checkResolution(session, 1280, 720);
  if (captureShots) await saveShot(session, 'final-04-around-wall.png');
  await session.evaluate('document.getElementById("btn-proof-toggle").click();');

  // 9. Select One Unit.
  await session.evaluate('document.querySelector(\'[data-preset="battery1"]\').click();');
  await sleepMs(80);
  const done1 = await session.evaluate('window.RESQ_DEBUG_STATE');
  if (done1.snapshot.phase !== 'COMPLETE' || done1.snapshot.steps !== 0 || done1.snapshot.battery !== 1) {
    throw new Error('One Unit preset mismatch.');
  }

  // 10. Generate judge-selected seeded world (seed=2026, b=70) and inspect at 1920x1080.
  await session.evaluate('document.getElementById("input-judge-seed").value = "2026"; document.getElementById("input-judge-bat").value = "70"; document.querySelector(\'[data-preset="judgeSeed"]\').click();');
  await sleepMs(600);

  // 11. Pause, Step, Resume, and Reset.
  await session.evaluate('document.getElementById("btn-pause").click();');
  await sleepMs(60);
  const pA = await session.evaluate('window.RESQ_DEBUG_STATE');
  await session.evaluate('document.getElementById("btn-step").click();');
  await sleepMs(60);
  const pB = await session.evaluate('window.RESQ_DEBUG_STATE');
  if (pB.snapshot.steps !== pA.snapshot.steps + 1 || pB.snapshot.battery !== pA.snapshot.battery - 1) {
    throw new Error('Pause/Step failed during seeded rehearsal.');
  }
  await session.evaluate('document.getElementById("btn-pause").click();'); // Resume
  await sleepMs(350);
  const res1920 = await checkResolution(session, 1920, 1080);
  if (captureShots) await saveShot(session, 'final-05-seeded-mission.png');
  const doneSeed = await waitComplete(session, 160);
  if (doneSeed.snapshot.phase !== 'COMPLETE' || doneSeed.activeTimerCount !== 0) {
    throw new Error('Seeded mission did not stop cleanly.');
  }

  // Verify 1366x768 layout as well.
  const res1366 = await checkResolution(session, 1366, 768);

  // 12. Restore 11-unit starting screen (paused at entrance).
  await session.evaluate('document.getElementById("btn-speed-1x").click(); document.querySelector(\'[data-preset="corridor11"]\').click(); document.getElementById("btn-reset").click();');
  await sleepMs(80);
  const restored = await session.evaluate('window.RESQ_DEBUG_STATE');
  if (restored.presetId !== 'corridor11' || restored.isRunning || restored.snapshot.steps !== 0 || restored.snapshot.battery !== 11 || restored.activeTimerCount !== 0) {
    throw new Error('Failed to restore 11-unit starting screen.');
  }

  // Check browser DPR zoom (deviceScaleFactor=1.25 typical Windows desktop scaling).
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1.25, mobile: false });
  await sleepMs(100);
  const scaled = await session.evaluate('window.RESQ_DEBUG_STATE.viewMetrics.dpr');

  return {
    durationMs: Date.now() - t0,
    resolutions: { '1280x720': res1280, '1366x768': res1366, '1920x1080': res1920 },
    dpr125: scaled
  };
}

async function main() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const browserPath = detectBrowser();
  if (!browserPath) throw new Error('Browser not found');

  let r1 = null;
  let r2 = null;
  let eventsOut = null;

  await withPage({ executablePath: browserPath, width: 1366, height: 768 }, async ({ session, events }) => {
    r1 = await runSingleRehearsal(session, indexHtmlPath, true);
    r2 = await runSingleRehearsal(session, indexHtmlPath, false);
    eventsOut = events;
  });

  const resOk = [r1, r2].every((r) =>
    Object.values(r.resolutions).every((m) =>
      m.scrollW <= m.w + 1 &&
      m.scrollH <= m.h + 1 &&
      m.clippedBtns === 0 &&
      m.asideGap >= -1 &&
      !m.outcomeClipped &&
      !m.legendClipped
    )
  );
  const clean = eventsOut.pageErrors.length === 0 && eventsOut.consoleErrors.length === 0 && eventsOut.externalRequests.length === 0;
  const report = {
    phase: 'rehearsal',
    timestamp: new Date().toISOString(),
    browserPath,
    browserVersion: getBrowserVersion(browserPath),
    rehearsalsPassed: (r1 && r2 && resOk && clean) ? 2 : 0,
    rehearsal1Ms: r1.durationMs,
    rehearsal2Ms: r2.durationMs,
    resolutions: r1.resolutions,
    dpr125Verified: r1.dpr125 === 1.25 && r2.dpr125 === 1.25,
    browserEvents: eventsOut
  };
  fs.writeFileSync(path.join(ROOT, 'reports', 'rehearsal.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`REHEARSAL 1: ${r1.durationMs}ms`);
  console.log(`REHEARSAL 2: ${r2.durationMs}ms`);
  console.log(`RESOLUTIONS: ${JSON.stringify(r1.resolutions)}`);
  console.log(`DPR125: ${report.dpr125Verified}`);
  console.log(`ERRORS: ${eventsOut.pageErrors.length + eventsOut.consoleErrors.length} EXTERNAL: ${eventsOut.externalRequests.length}`);
  if (!resOk || !clean) {
    console.error('REHEARSAL: FAIL');
    process.exitCode = 1;
  } else {
    console.log('REHEARSAL: PASS (2/2)');
  }
}

main().catch((err) => {
  console.error(`FATAL: ${err.message}`);
  process.exitCode = 1;
});
