(function (T) {
'use strict';
function createView(canvas, wrap) {
  const gl = new T.WebGLRenderer({canvas,antialias:true,preserveDrawingBuffer:true});
  gl.setClearColor(0xf1efe8);
  const scene = new T.Scene(), camera = new T.OrthographicCamera(-1,1,1,-1,.1,100);
  const sun = new T.DirectionalLight(0xfff1d9,2.05);
  sun.position.set(-4,8,4);
  scene.add(new T.HemisphereLight(0xfffcf4,0xc2b7ab,1.79),sun);
  const plane = new T.PlaneGeometry().rotateX(-Math.PI/2);
  const cube = new T.BoxGeometry(), rock = new T.DodecahedronGeometry(.5),
    pipe = new T.CylinderGeometry(.5,.5,1,16), ball = new T.SphereGeometry(.5,14,10);
  const materials = new Map(), textures = new Set();
  const charcoal=0x262d2d, steel=0x646a67, orange=0xf26316, blue=0x166faa, green=0x107054;
  function rng(seed) {
    let n=seed+379;
    return () => ((n=Math.imul(n,1664525)+1013904223>>>0)/4294967296);
  }
  function texture(draw,size=256) {
    const c=document.createElement('canvas');
    c.width=c.height=size;
    draw(c.getContext('2d'),size);
    const tex=new T.CanvasTexture(c);
    tex.colorSpace=T.SRGBColorSpace;
    textures.add(tex);
    return tex;
  }
  const dust=texture(ctx=>{
    const r=rng(45);
    ctx.fillStyle='#ede8db';ctx.fillRect(0,0,256,256);
    for(let i=0;i<13000;i++){
      ctx.fillStyle='rgba(68,49,38,'+r()*.17+')';
      ctx.fillRect(r()*256,r()*256,r()*4,r()*3);
    }
    for(let i=0;i<22;i++){
      ctx.strokeStyle='rgba(57,45,32,'+(.08/(i+1)**.55)+')';
      ctx.strokeRect(i,i,256-i*2,256-i*2);
    }
  });
  const fog=texture(ctx=>{
    ctx.fillStyle='#394345';ctx.fillRect(0,0,256,256);
    ctx.strokeStyle='#465153';ctx.lineWidth=2;
    for(let i=-256;i<256;i+=32){ctx.beginPath();ctx.moveTo(i,256);ctx.lineTo(i+256,0);ctx.stroke()}
    ctx.fillStyle='#83908e';ctx.fillRect(116,127,24,2);ctx.fillRect(127,116,2,24);
  });
  const footprint=texture(ctx=>{
    ctx.shadowColor='#29231bc0';ctx.shadowBlur=9;ctx.fillStyle='#352f28';
    ctx.fillRect(18,18,220,220);
  });
  const shade=texture(ctx=>{
    const g=ctx.createRadialGradient(128,128,0,128,128,128);
    g.addColorStop(0,'#241c15bc');g.addColorStop(.55,'#241c1580');g.addColorStop(1,'#241c1500');
    ctx.fillStyle=g;ctx.fillRect(0,0,256,256);
  });
  function mat(color,map=null,flat=false) {
    const key=[color,map?.id,flat].join('/');
    if(!materials.has(key)){
      const Cls=flat?T.MeshBasicMaterial:T.MeshLambertMaterial;
      materials.set(key,new Cls({color,map,transparent:map===shade||map===footprint,depthWrite:map!==shade&&map!==footprint}));
    }
    return materials.get(key);
  }
  function part(parent,c,x,y,z,w,h,d,geo=cube) {
    const mesh=new T.Mesh(geo,c.isMaterial?c:mat(c));
    mesh.position.set(x,y,z);mesh.scale.set(w,h,d);parent.add(mesh);return mesh;
  }
  function group(parent,x=0,y=0,z=0){
    const g=new T.Group();parent.add(g);g.position.set(x,y,z);return g;
  }
  function rod(g,c,a,b,w) {
    const start=new T.Vector3(...a), end=new T.Vector3(...b), mid=start.clone().lerp(end,.5);
    const m=part(g,c,mid.x,mid.y,mid.z,w,start.distanceTo(end),w,pipe);
    m.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),end.sub(start).normalize());
    return m;
  }
  function shadow(g,x,z,w,d,y=.012){part(g,mat(0xffffff,shade,true),x,y,z,w,.001,d)}
  // Batch repeated parts, retaining local transforms for the cutaway and moving actors.
  function batch(g){
    const buckets=new Map();
    for(const m of g.children.slice()){
      if(!m.isMesh || m.material.transparent) continue;
      const key=m.geometry.id+'/'+m.material.id;
      if(!buckets.has(key)) buckets.set(key,[]);
      buckets.get(key).push(m);
    }
    for(const list of buckets.values()){
      if(list.length<3) continue;
      const mesh=new T.InstancedMesh(list[0].geometry,list[0].material,list.length);
      list.forEach((m,i)=>{m.updateMatrix();mesh.setMatrixAt(i,m.matrix);g.remove(m)});
      g.add(mesh);
    }
  }
  function clear(g){
    g.traverse(o=>{if(o.isInstancedMesh)o.dispose()});
    g.clear();
  }
  function ruin(g,id){
    const r=rng(id*8153), plaster=0xe2d8c4, cement=0x978e81;
    const brick=[0xac5b3f,0x955139,0xbf7551,0x854837];
    part(g,cement,0,.055,0,1,.11,1);
    part(g,0x746e64,0,.15,0,1,.13,.36);
    // Continuous masonry with a sheared parapet and exposed courses.
    const peak=.74+r()*.57;
    const breach=id%4===2;
    shadow(g,0,0,1,.91,.115);
    for(let i=0;i<10;i++){
      const x=i*.1-.45, h=peak*(breach?.18+Math.abs(x)*1.22+r()*.09:.79+.19*Math.sin(i*.55+id)+r()*.14);
      part(g,plaster,x,.10+h/2,0,.101,h,.262);
      part(g,cement,x,.10+h,0,.101,.043,.265).rotation.z=(r()-.5)*.44;
      if(r()<.4)part(g,cement,x,.12+h,0,.12,.075,.17,rock).rotation.z=r()-.5;
      for(const side of [-1,1]){
        if(i%2===0){
          for(let j=0;j<Math.min(Math.floor((h-.12)/.085),2+Math.floor(r()*5));j++){
            if(r()<.19)continue;
            part(g,brick[Math.floor(r()*4)],x+.045+(j%2)*.027,.23+j*.085,side*.14,.168,.076,.037);
          }
        }
        if(i===3||i===8){
          let p=[x,h+.09,side*.134];
          for(let j=0;j<5;j++){
            const q=[p[0]+(r()-.5)*.13,p[1]-h*.14,p[2]];
            rod(g,steel,p,q,.012);p=q;
          }
        }
      }
    }
    if(breach){
      const lintel=part(g,cement,0,.49,0,.94,.108,.32);
      lintel.rotation.z=-.34;
    }
    if(id%3===0){
      const h=peak+.17;
      part(g,cement,-.38,h/2,0,.22,h,.39);
      for(const z of [-.12,.12])rod(g,0x663b29,[-.4,h,z],[-.35,h+.16*r()+.06,z],.02);
    }else{
      rod(g,steel,[-.48,.29,.19],[.23,.29,.19],.039);
      rod(g,steel,[.23,.29,.19],[.29,.44,.19],.039);
    }
    for(let j=0;j<34;j++){
      const size=.045+r()*.195, x=(r()-.5)*.77,z=(j%2?1:-1)*(.19+r()*.17);
      const m=part(g,[cement,plaster,brick[1],0x6f685d][j%4],x,.115+size*.24,z,size,size*.76,size*.81,rock);
      m.rotation.set(r()*4,r()*5,r()*3);
    }
    batch(g);
  }
  const terrain=group(scene), overlay=group(scene), rover=group(scene);
  const cells=new Map(), walls=[], labels=new Map();
  function badge(parent,label,color,x,y,z,size){
    const key=color+'/'+label;
    if(!labels.has(key)){
      const map=texture((ctx,s)=>{
        ctx.beginPath();ctx.arc(s/2,s/2,s*.45,0,Math.PI*2);
        ctx.fillStyle=color;ctx.fill();ctx.lineWidth=6;ctx.strokeStyle='white';ctx.stroke();
        ctx.fillStyle='white';ctx.font='bold 76px Segoe UI';ctx.textAlign='center';ctx.fillText(label,64,90);
      },128);
      labels.set(key,new T.SpriteMaterial({map,depthTest:false,depthWrite:false}));
    }
    const m=new T.Sprite(labels.get(key));m.position.set(x,y,z);m.scale.setScalar(size);
    m.renderOrder=9;parent.add(m);return m;
  }
  function frame(g,c,x,z,width,y){
    for(const s of [-1,1]){
      part(g,c,x+s*width/2,y,z,.032,.008,width);
      part(g,c,x,y,z+s*width/2,width,.008,.032);
    }
  }
  function buildCell(s,id,value){
    const x=id%s.width,z=Math.floor(id/s.width),g=group(terrain,x,0,z);
    cells.set(id,{g,value});
    if(!value){
      part(g,mat(0xffffff,fog,true),0,-.05,0,.992,.09,.992);
      return;
    }
    if(value===1){
      const wall=group(g);
      ruin(wall,id);walls.push({wall,x,z});
      return;
    }
    part(g,mat(0xf4efea,dust),0,-.045,0,.997,.09,.997);
    if(id===s.entrance.id){
      frame(g,mat(blue,null,true),0,0,.91,.018);
      for(const sign of [-1,1]){
        part(g,blue,-.45,.34,sign*.43,.09,.68,.09);
        part(g,0xfff1c5,-.45,.55,sign*.43,.095,.08,.095);
      }
      part(g,blue,-.45,.69,0,.09,.087,.94);
    }
  }
  let last,metrics,az=-.29,el=.79,zoom=1,drag,focus;
  function updateMap(s){
    if(!last || last.worldName!==s.worldName || last.width!==s.width || last.height!==s.height ||
       last.entrance.id!==s.entrance.id || last.steps>s.steps){
      clear(terrain);cells.clear();walls.length=0;zoom=1;
      part(terrain,mat(0xffffff,footprint,true),(s.width-1)/2+.06,-.33,(s.height-1)/2-.03,s.width*1.18,1,s.height*1.23,plane);
      part(terrain,0x81796e,(s.width-1)/2,-.185,(s.height-1)/2,s.width+.035,.18,s.height+.035);
      part(terrain,0x474743,(s.width-1)/2,-.29,(s.height-1)/2,s.width+.04,.04,s.height+.04);
    }
    s.knownCells.forEach((value,id)=>{
      const old=cells.get(id);
      if(old?.value===value)return;
      if(old){clear(old.g);terrain.remove(old.g)}
      buildCell(s,id,value);
    });
    const at=(x,z)=>x>=0&&x<s.width&&z>=0&&z<s.height?s.knownCells[z*s.width+x]:0;
    for(const {wall,x,z} of walls){
      const vertical=Number(at(x,z-1)===1)+Number(at(x,z+1)===1);
      const horizontal=Number(at(x-1,z)===1)+Number(at(x+1,z)===1);
      wall.rotation.y=vertical>horizontal?Math.PI/2:0;
    }
    clear(overlay);
    drawMission(s);
    last=s;
  }
  function draw(){
    if(!last||!metrics)return;
    const {width:w,height:h}=last,{cssWidth:W,cssHeight:H}=metrics;
    const a=Math.abs(Math.sin(az)),b=Math.abs(Math.cos(az));
    const scale=Math.min(W/(w*b+h*a+.65),H/((w*a+h*b)*Math.sin(el)+1.75*Math.cos(el)+.48))*zoom;
    const cx=(w-1)/2,cz=(h-1)/2;
    const target=new T.Vector3(cx,.46,cz);
    if(zoom>1 && focus)target.lerp(focus,Math.min(1,(zoom-1)*1.4));
    camera.position.set(Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el)).multiplyScalar(38).add(target);
    camera.lookAt(target);
    Object.assign(camera,{left:-W/scale/2,right:W/scale/2,top:H/scale/2,bottom:-H/scale/2});
    camera.updateProjectionMatrix();
    for(const {wall,x,z} of walls){
      const side=wall.rotation.y?Math.sin(az):Math.cos(az);
      const coord=wall.rotation.y?x-cx:z-cz;
      const nearActor = last.height>3 && (Math.abs(x-focus.x)+Math.abs(z-focus.z)<2.5 ||
        last.survivors.some(p=>Math.abs(x-p.x)+Math.abs(z-p.y)<2));
      wall.scale.y=(coord*side>0 || coord===0 || nearActor) ? .29 : 1;
    }
    metrics.layout={cellSize:scale,mapW:w*scale,mapH:h*scale,originX:(W-w*scale)/2,originY:(H-h*scale)/2};
    metrics.rover={x:rover.position.x,y:rover.position.z,yaw:rover.rotation.y};
    metrics.observed=cells.size-last.knownCells.filter(v=>v===0).length;
    gl.render(scene,camera);
  }
  function resize(){
    const W=wrap.clientWidth,H=wrap.clientHeight,dpr=Math.min(devicePixelRatio,2);
    if(!W||!H)return;
    if(metrics&&metrics.cssWidth===W&&metrics.cssHeight===H&&metrics.dpr===dpr)return;
    metrics={cssWidth:W,cssHeight:H,dpr};
    gl.setPixelRatio(dpr);gl.setSize(W,H,false);draw();
  }
  // Windows can switch monitor density without changing the CSS viewport.
  let densityQuery;
  function watchDensity(){
    densityQuery=window.matchMedia('(resolution: '+window.devicePixelRatio+'dppx)');
    densityQuery.addEventListener('change',densityChanged,{once:true});
  }
  function densityChanged(){
    watchDensity();
    resize();
  }
  watchDensity();
  // The backing store can resize independently of layout under emulation.
  const pixels=new ResizeObserver(resize);
  pixels.observe(wrap,{box:'device-pixel-content-box'});
  function render(s,anim){
    resize();
    if(!last||s.steps!==last.steps||s.phase!==last.phase||s.worldName!==last.worldName||s.initialBattery!==last.initialBattery||s.knownCells.some((v,i)=>v!==last.knownCells[i]))updateMap(s);
    rover.position.set(anim.x,0,anim.y);rover.rotation.y=-anim.angle;
    focus=new T.Vector3(anim.x,.32,anim.y);
    draw();
  }
  function magnify(factor){zoom=T.MathUtils.clamp(zoom*factor,.65,4);draw()}
  canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY]};
  canvas.onlostpointercapture=()=>drag=null;
  canvas.onpointermove=e=>{
    if(!drag)return;
    az-=(e.clientX-drag[0])*.009;el=T.MathUtils.clamp(el+(e.clientY-drag[1])*.008,.52,Math.PI/2-.0001);
    drag=[e.clientX,e.clientY];draw();
  };
  canvas.onwheel=e=>{e.preventDefault();magnify(Math.exp(-e.deltaY*.001))};
  document.getElementById('top').onclick=()=>{az=0;el=Math.PI/2-.0001;zoom=1;draw()};
  document.getElementById('fit').onclick=()=>{az=-.29;el=.79;zoom=1;draw()};
  document.getElementById('plus').onclick=()=>magnify(1.25);
  document.getElementById('minus').onclick=()=>magnify(.8);
  window.addEventListener('pagehide',e=>{
    if(e.persisted)return;
    pixels.disconnect();
    densityQuery.removeEventListener('change',densityChanged);
    clear(scene);
    for(const item of [plane,cube,rock,pipe,ball,...materials.values(),...textures,...labels.values(),gl])item.dispose();
  });
  buildRobot();
  return Object.freeze({resize,render,getMetrics:()=>{resize();return metrics}});

  function buildRobot(){
    const g=rover;
    shadow(g,.03,-.03,1.13,.94);
    part(g,charcoal,0,.18,0,.69,.19,.55);
    part(g,orange,0,.294,0,.66,.17,.45);
    const decal=texture(ctx=>{
      ctx.fillStyle='#ee5a11';ctx.fillRect(0,0,256,256);
      ctx.fillStyle='white';ctx.font='900 84px Arial';ctx.fillText('RESQ',9,149);
      ctx.fillRect(15,35,225,11);ctx.fillRect(15,185,225,11);
    });
    part(g,mat(0xffffff,decal,true),-.09,.383,0,.4,.006,.32);
    for(const side of [-1,1]){
      const z=.303*side;
      part(g,charcoal,0,.149,z,.525,.248,.162);
      for(let i=-2;i<=2;i++){
        const x=i*.132;
        for(const [diam,color,offset] of [[.248,charcoal,0],[.172,steel,.02],[.111,0x151a19,.03],[.059,orange,.04]]){
          part(g,color,x,.149,z+side*offset,diam,.159,diam,pipe).rotation.x=Math.PI/2;
        }
      }
      for(let i=-5;i<=5;i++){
        part(g,0x444948,i*.052,.276,z,.033,.021,.168);
      }
      for(const end of [-1,1]){
        for(let i=-3;i<=3;i++){
          const a=i*.43;
          part(g,0x404444,end*(.264+.126*Math.cos(a)),.149+.126*Math.sin(a),z,.023,.037,.168).rotation.z=end*a;
        }
        rod(g,charcoal,[end*.295,.29,side*.207],[end*.295,.435,side*.207],.031);
      }
      rod(g,charcoal,[-.31,.435,side*.207],[.31,.435,side*.207],.03);
      part(g,steel,.34,.28,side*.14,.04,.105,.117);
      part(g,mat(0xfffbc8,null,true),.367,.28,side*.14,.019,.068,.086);
    }
    part(g,charcoal,.365,.161,0,.075,.064,.49);
    part(g,steel,.172,.504,0,.068,.29,.068,pipe);
    part(g,charcoal,.172,.65,0,.154,.131,.308);
    part(g,orange,.172,.728,0,.177,.033,.33);
    for(const z of [-.08,.08]){
      rod(g,steel,[.243,.65,z],[.27,.65,z],.106);
      rod(g,0x0c212d,[.27,.65,z],[.284,.65,z],.079);
    }
    rod(g,steel,[-.25,.4,-.17],[-.29,.69,-.17],.015);
    batch(g);
  }
  function person(p,i){
    const g=group(overlay,p.x,.012,p.y-.31);
    const skin=i%2?0x8e5339:0xc98257,pants=0x283946;
    shadow(g,0,0,.67,.47);
    part(g,green,0,.262,0,.286,.348,.192,ball);
    part(g,skin,0,.474,.01,.185,.218,.19,ball);
    part(g,0x39281f,0,.534,-.012,.198,.131,.208,ball);
    for(const side of [-1,1]){
      const knee=[side*.119,.164,.144],boot=[side*.125,.05,.276];
      rod(g,pants,[side*.06,.11,0],knee,.098);rod(g,pants,knee,boot,.079);
      part(g,charcoal,boot[0],.044,.291,.09,.088,.143,ball);
      const elbow=side===1?[.194,.45,.03]:[-.17,.225,.09];
      const hand=side===1?[.254,.65,.03]:[-.124,.18,.183];
      rod(g,green,[side*.079,.35,0],elbow,.088);
      rod(g,skin,elbow,hand,.056);part(g,skin,...hand,.077,.092,.064,ball);
    }
    badge(g,String(i+1),'#086449',-.12,.91,0,.36);
  }
  function drawMission(s){
    const td=s.savedTurnDecision, route=s.phase==='COMPLETE'&&td?td.knownReturnPath:s.knownReturnPath;
    const ink=mat(blue,null,true),warn=mat(0xcf4714,null,true);
    for(let i=1;i<route.length;i++){
      const p=route[i-1],q=route[i];
      const g=group(overlay,p.x,.03,p.y);
      g.rotation.y=-Math.atan2(q.y-p.y,q.x-p.x);
      part(g,ink,.5,0,0,1,.009,.057);
      for(const sign of [-1,1])part(g,ink,.5,.009,sign*.053,.178,.01,.054).rotation.y=sign*.68;
    }
    if(td){
      const p=td.position,r=td.cheapestRejected;
      frame(group(overlay,p.x,0,p.y),warn,0,0,.56,.046);
      if(r){
        frame(overlay,warn,r.x,r.y,.859,.05);
        badge(overlay,'!','#c23f0d',r.x+.28,.16,r.y+.29,.345);
      }
    }
    s.survivors.forEach(person);
    for(const [dx,dz] of [[1,0],[0,1],[-1,0],[0,-1]]){
      const x=s.position.x+dx,z=s.position.y+dz;
      if(x>=0&&x<s.width&&z>=0&&z<s.height)
        frame(overlay,mat(0x299899,null,true),x,z,.958,s.knownCells[z*s.width+x]===1?.118:.026);
    }
  }
}
window.RESQ.view=Object.freeze({createView});
})(window.THREE);
