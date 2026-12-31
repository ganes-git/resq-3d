'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
// Only exempt this exact third-party build from first-party API lint.
// Its unused loaders and UUID generator reference fetch and Math.random.
const three=fs.readFileSync(path.join(__dirname,'../vendor/three.min.js'),'utf8');
if(crypto.createHash('sha256').update(three).digest('hex')!=='170c6789f43217c96b3170f4b42fafe135de7f7cd48497a4218f9757ee1d49fa')
  throw Error('Three r160 vendor digest mismatch');
function applicationCode(html){
  if(!html.includes(three)||!html.includes("connect-src 'none'"))throw Error('Missing pinned Three.js or network restriction');
  return html.replace(three,'');
}
module.exports={applicationCode};
