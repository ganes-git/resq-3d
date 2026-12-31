'use strict';
const {withPage,navigateFile}=require('./cdp.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
withPage({},async({session,events})=>{
  const run=expr=>session.evaluate(expr);
  const size=(width,height)=>session.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const click=id=>run("document.getElementById('"+id+"').click()");
  const capture=async file=>{
    await wait(250);
    const shot=await session.send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(file,Buffer.from(shot.data,'base64'));
  };
  await session.send('Network.setCacheDisabled',{cacheDisabled:true});
  await session.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await size(1600,900);
  await navigateFile(session,'release/RESQ_3D.html');
  await capture('reports/3d-start.png');
  await run(`document.querySelector('[data-preset="corridor13"]').click(); document.getElementById('btn-reset').click()`);
  for(let i=0;i<6;i++) await click('btn-step');
  await capture('RESQ_3D_Preview.png');
  const frame=()=>run("document.getElementById('sim-canvas').toDataURL()");
  const base=await frame();
  await click('top');assert((await frame())!==base);
  await capture('reports/3d-plan.png');
  await click('fit');assert((await frame())===base);
  await click('plus');assert((await frame())!==base);
  await click('minus');assert((await frame())===base);
  for(const [type,x,y] of [['mousePressed',360,320],['mouseMoved',505,250],['mouseReleased',505,250]])
    await session.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  assert((await frame())!==base);await click('fit');assert((await frame())===base);
  const stats=await run("['val-steps','val-battery','val-survivors'].map(id=>document.getElementById(id).textContent)");
  assert.deepEqual(stats,['6','7','2']);
  const rail=[];
  for(const [w,h] of [[1280,720],[1366,768],[1600,900],[1920,1080]]){
    await size(w,h);await wait(180);
    rail.push([w,h,await run("document.querySelector('.instrument-rail').scrollHeight-document.querySelector('.instrument-rail').clientHeight")]);
  }
  await size(1280,720);
  await navigateFile(session,'index.html');
  const positions=[];
  for(let i=0;i<=10;i++){
    if(i)await click('btn-step');
    const {snapshot:s,viewMetrics:m}=await run('RESQ_DEBUG_STATE');
    assert.equal(m.rover.x,s.position.x);assert.equal(m.rover.y,s.position.y);
    assert.equal(s.steps+s.battery,11);
    positions.push([m.rover.x,m.rover.y,s.battery]);
  }
  await capture('reports/3d-final-small.png');
  await click('btn-replay');
  let settled;
  for(let i=0;i<90;i++){
    await wait(100);
    settled=await run('RESQ_DEBUG_STATE');
    if(settled.snapshot.phase==='COMPLETE' && settled.viewMetrics.rover.x===0)break;
  }
  assert.equal(settled.snapshot.steps,10);assert.equal(settled.viewMetrics.rover.x,0);
  assert(Object.values(events).every(a=>!a.length),JSON.stringify(events));
  const report={stats,rail,positions,camera:'orbit, zoom, plan and pixel-identical reset passed',events};
  fs.writeFileSync('reports/scene.json',JSON.stringify(report,null,2));console.log(report);
}).catch(err=>{console.error(err);process.exitCode=1});
