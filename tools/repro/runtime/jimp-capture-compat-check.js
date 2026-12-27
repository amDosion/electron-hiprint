"use strict";
// Actual Jimp and production capturePage logic, fake capture windows/lease/socket only.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path"),jimp=require("jimp"),{Jimp,intToRGBA}=jimp;
const root=path.resolve(__dirname,"../../.."),file=path.join(root,"src/render.js"),checks=[];
const colors=[0xff0000ff,0x00ff00ff,0x0000ffff],width=10,heights=[8,8,4];
async function main(){
 assert.equal(require("jimp/package.json").version,"1.7.0");
 const jpeg=await Promise.all(colors.map((color,i)=>new Jimp({width,height:heights[i],color}).getBuffer("image/jpeg",{quality:100})));
 async function scenario(bad){
  const emissions=[],captures=[],scrolls=[],finished=[];
  let imageIndex=0,leaseAlive=true;
  const w={setBounds(){},setContentSize(x,y){assert.deepEqual([x,y],[width,8]);},webContents:{
    async executeJavaScript(expr){if(expr==="window.innerWidth")return width;if(expr==="window.innerHeight")return 8;scrolls.push(expr);},
    async capturePage(rect){captures.push({...rect});const index=imageIndex++;return {resize({width:w}){assert.equal(w,width);return {toJPEG(){return bad&&index===1?Buffer.from("broken JPEG"):jpeg[index];}}}};}
  }};
  const lease={window:w,payload:{taskId:"fixture-jpeg"},isAlive:()=>leaseAlive,complete(){assert.ok(leaseAlive);leaseAlive=false;finished.push("finish");}};
  const electron={app:{isPackaged:true},BrowserWindow:null,ipcMain:{},screen:{}};
  const fakeSocket={id:"fixture-only",emit(event,payload){assert.ok(leaseAlive);emissions.push([event,payload]);}};
  const map={fs:{writeFile(){throw Error("real file write blocked")}},electron,path,jimp,dayjs:()=>({}),"./binary-transfer":require(path.join(root,"src/binary-transfer.js")),"./asset-url":{},"../tools/utils":{},"./printer-status":{},"./print-log-writer":{},"./print-submit":{},"./printer-readiness-resolver":{},"./print-page-size":{},"./print-task-lease":{claimTask:()=>lease,socketFor:()=>fakeSocket}};
  const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,"utf8")+"\nmodule.exports.captureFixture=capturePage;",{module:mod,exports:mod.exports,require:k=>{if(!Object.hasOwn(map,k))throw Error("blocked dependency "+k);return map[k]},global:{RENDER_RUNNER_DONE:{}},console:{log(){}},setTimeout,Buffer},{filename:file});
  await mod.exports.captureFixture({}, {width,height:20,templateId:"synthetic",replyId:"local-only",taskId:"fixture-jpeg"});
  assert.equal(finished.length,1);assert.equal(emissions.length,1);
  if(bad){assert.equal(emissions[0][0],"render-jpeg-error");return;}
  assert.equal(emissions[0][0],"render-jpeg-success");const img=await Jimp.fromBuffer(emissions[0][1].buffer);
  assert.deepEqual([img.bitmap.width,img.bitmap.height],[width,20]);
  for(let i=0;i<colors.length;i++){const c=intToRGBA(img.getPixelColor(5,[4,12,18][i])),channels=[c.r,c.g,c.b];assert.ok(channels[i]>=220&&channels.every((v,k)=>k===i||v<40));}
  assert.deepEqual(captures.map(r=>r.height),heights);assert.deepEqual(scrolls,["window.scrollTo(0, 8)","window.scrollTo(0, 16)"]);
 }
 await scenario(false);checks.push("real 1.7 JPEG fromBuffer/composite/getBuffer exact three segments and queue release");
 await scenario(true);checks.push("bad JPEG emits failure once and releases queue once");
 console.log(JSON.stringify({checks,passed:true,actualJimp:"1.7.0",realPrint:false}));
}
main().catch(e=>{console.error(e);process.exitCode=1});
