"use strict";
// Old updater code path under an offline, deterministic GitHub responder, using
// an actual locally built Windows installer, not a fake success response or real installation.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),vm=require("node:vm"),{EventEmitter}=require("node:events"),{Readable}=require("node:stream");
const root=path.resolve(__dirname,"../../.."),given=process.argv[2];
if(!given)throw Error("Provide a real local verification NSIS artefact below this checkout's ignored out directory.");
const out=fs.realpathSync(path.join(root,"out")),installer=fs.realpathSync(given);
assert.ok(installer.toLowerCase().startsWith(out.toLowerCase()+path.sep)&&/^hiprint_win_x64-\d+\.\d+\.\d+.*\.exe$/.test(path.basename(installer)));
const candidateVersion=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8")).version;
const oldVersion=candidateVersion.replace(/(\.\d+)$/,(x)=>"."+Math.max(0,Number(x.slice(1))-1));
const size=fs.statSync(installer).size;
assert.ok(size>10e6&&size<350*1024*1024);
const shaFile=fp=>crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
const sha=shaFile(installer),temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"hiprint-upgrade-fixture-"));
const fixtureSettings=path.join(temp,"config.json"),configBytes=Buffer.from('{"port":17521,"mainTitle":"synthetic","keep":"settings-fixture"}');
fs.writeFileSync(fixtureSettings,configBytes);
const base="https://github.com/amDosion/electron-hiprint/releases/download/"+candidateVersion+"/";
const releaseApi="https://api.github.com/repos/amDosion/electron-hiprint/releases/latest",objectUrl="https://release-assets.githubusercontent.com/synthetic-upload";
const asset={name:path.basename(installer),size,state:"uploaded",digest:"sha256:"+sha,browser_download_url:base+path.basename(installer)};
const checks=[];
function mod(file,imports,extra={}){
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(root,file),"utf8"),{
  module,exports:module.exports,require:k=>{if(Object.hasOwn(imports,k))return imports[k];throw Error("blocked dependency "+k)},Buffer,URL,console:{log(){},error(){}},setTimeout,clearTimeout,...extra,
 },{filename:file});
 return module.exports;
}
function body(content,statusCode=200,headers={}) {
 const res=Buffer.isBuffer(content)?Readable.from([content]):content;
 res.statusCode=statusCode;res.headers=headers;return res;
}
function simulate(mode){
 const accesses=[],events=[],statuses=[],selectedPath=path.join(temp,asset.name);let confirmed=false;
 const chosen={...asset};
 if(mode==="invalid-url")chosen.browser_download_url="https://evil.invalid/installer.exe";
 if(mode==="digest-mismatch")chosen.digest="sha256:"+"0".repeat(64);
 const release={tag_name:mode==="already-current"?oldVersion:candidateVersion,assets:[
   {name:"hiprint_win_x32-0.0.1.exe",size:1,state:"uploaded",digest:chosen.digest,browser_download_url:base+"wrong.exe"},
   {name:chosen.name+".blockmap",size:10,state:"uploaded",digest:chosen.digest,browser_download_url:base+"ignored.blockmap"},chosen]};
 const https={get(url,opts,callback){
  accesses.push(String(url));const req=new EventEmitter();req.setTimeout=()=>req;req.destroy=e=>{if(e)queueMicrotask(()=>req.emit("error",e));};
  queueMicrotask(()=>{
    if(url===releaseApi){callback(body(Buffer.from(JSON.stringify(release))));return;}
    if(url===asset.browser_download_url){assert.ok(confirmed);callback(body(Buffer.alloc(0),302,{location:objectUrl}));return;}
    if(url===objectUrl){assert.ok(confirmed);callback(body(fs.createReadStream(installer),200,{"content-length":String(size)}));return;}
    req.emit("error",Error("network denied "+url));
  });
  return req;
 }};
 const update=mod("src/online-update.js",{"node:crypto":crypto,"node:fs":fs,"node:https":https,"node:path":path},{process:{pid:process.pid}});
 const runner=mod("src/online-upgrade-runner.js",{"electron":{app:{isPackaged:true,getVersion:()=>oldVersion,getPath:k=>{assert.equal(k,"temp");return temp}},
 dialog:{showMessageBox:async o=>{if(o.type==="question"){events.push("question");confirmed=mode!=="cancel";return{response:confirmed?0:1};}return{response:0};}}},"node:path":path,"./helper":{appQuit(){events.push("quit");}},"./deferred-installer-launcher":{async launchInstallerAfterProcessExit(fp){assert.equal(path.resolve(fp),selectedPath);assert.equal(shaFile(fp),sha);events.push("checked-launch-recorded");}},"./online-update":update},{process:{arch:"x64",platform:"win32"}});
 return {accesses,events,statuses,selectedPath,run:()=>runner.runOnlineUpgrade({onStatus:s=>statuses.push(s),silent:true})};
}
async function main(){
 for(const mode of ["cancel","already-current","invalid-url","digest-mismatch","success"]){
  const f=simulate(mode);const result=await f.run();
  if(mode==="cancel"){assert.equal(result.reason,"cancelled");assert.deepEqual(f.accesses,[releaseApi]);assert.deepEqual(f.events,["question"]);}
  if(mode==="already-current"){assert.equal(result.reason,"latest");assert.deepEqual(f.accesses,[releaseApi]);assert.equal(f.events.length,0);}
  if(mode==="invalid-url"){assert.ok(result.error);assert.deepEqual(f.accesses,[releaseApi]);assert.equal(f.events.length,0);}
  if(mode==="digest-mismatch"){assert.ok(result.error);assert.match(result.error.message,/SHA256/);assert.deepEqual(f.accesses,[releaseApi,asset.browser_download_url,objectUrl]);assert.ok(!fs.existsSync(f.selectedPath));assert.deepEqual(f.events,["question"]);}
  if(mode==="success"){assert.equal(result.installerLaunched,true);assert.equal(result.latestVersion,candidateVersion);assert.equal(shaFile(f.selectedPath),sha);assert.deepEqual(f.accesses,[releaseApi,asset.browser_download_url,objectUrl]);assert.deepEqual(f.events,["question","checked-launch-recorded","quit"]);assert.ok(f.statuses.some(s=>s.state==="installing"));}
  assert.deepEqual(fs.readFileSync(fixtureSettings),configBytes);
  assert.ok(!fs.readdirSync(temp).some(x=>x.endsWith(".tmp")),"no incomplete installer remains");
  checks.push({mode,selected:mode==="success"?asset.name:null,events:f.events});
 }
 console.log(JSON.stringify({passed:true,checks,actualInstallerBytes:size,actualInstallerSha256:sha,oldVersion,candidateVersion,actualNetwork:false,actualInstallerLaunched:false,actualSettingsChanged:false}));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 assert.equal(path.dirname(fs.realpathSync(temp)),fs.realpathSync(os.tmpdir()));
 assert.match(path.basename(temp),/^hiprint-upgrade-fixture-/);fs.rmSync(temp,{recursive:true,force:true});
});
