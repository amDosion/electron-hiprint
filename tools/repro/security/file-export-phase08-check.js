"use strict";
const assert = require("node:assert/strict"), fs=require("node:fs"), os=require("node:os"),
  path=require("node:path"), crypto=require("node:crypto"), cp=require("node:child_process");
const { handleFileExportTask, getExportCapability } = require("../../file-export");
const { bindRelaySession, relayEndpoint } = require("../../../src/relay-session");
const { EventEmitter }=require("node:events");
const digest = data => crypto.createHash("sha256").update(data).digest("hex");
const passed=[], skipped=[];
const checks = name => passed.push(name);
const bytes = Buffer.from([0, 0xff, 0x98, 0x80, 0, 1, 2]);
const base = { taskId: "task-default", fileName: "filename.pdf", mode: "binary", payload:bytes.toString("base64"), size:bytes.length };
const realTemp=fs.realpathSync.native(os.tmpdir());
function assertFixture(root, nonce){
  assert.equal(path.dirname(fs.realpathSync.native(root)).toLowerCase(),realTemp.toLowerCase());
  assert.ok(path.basename(root).startsWith("hiprint-export-phase08-"));
  assert.equal(fs.readFileSync(path.join(root,"marker"),"utf8"),nonce);
}
function cfg(root, other={}){return {path:root,enabled:true,displayName:"Shared",maxBytes:1024, allowedExtensions:[".pdf",".txt",".exe"],conflictPolicy:"rename",...other};}
const packet=(id,over={})=>({...base,taskId:id,fileName:id+".pdf",...over});
function exportOne(c, task, config, context={}) { const events=[];
  c ||= {emit:(event,body)=>events.push({event,body})};
  const result=handleFileExportTask(c,task,config,context);
  if(events.length)assert.deepEqual(events,[{event:(context.event||"file.export")+"."+result.kind,body:result.body}]);
  return result;
}
function ok(x){assert.equal(x.kind,"success",JSON.stringify(x.body));return x.body;}
function err(x,code){assert.equal(x.kind,"error",JSON.stringify(x.body));if(code)assert.equal(x.body.code,code);assert.ok(!Object.hasOwn(x.body,"stack"));return x.body;}
class Socket extends EventEmitter {
  constructor(){super();this.id="fixture-conn";this.connected=true;this.io={engine:{}};this.output=[];this.sendBuffer=[];}
  emit(event,...args){this.output.push([event,...args]);return this;}
  recv(...args){super.emit(...args);}
}
function withPatch(key,patch,fn){
 const original=fs[key];fs[key]=patch(original);
 try{return fn();}finally{fs[key]=original;}
}
if(process.argv[2]==="worker"){
 const r=process.argv[3]; assertFixture(r,process.argv[4]);const out=path.join(r,"concurrent");assert.ok(fs.lstatSync(out).isDirectory());
 const result=exportOne(null,packet("worker-"+process.argv[5],{fileName:"same.pdf"}),cfg(out));
 console.log(JSON.stringify(result));process.exit(result.kind==="success"?0:1);
}
(async()=>{
 const root=fs.mkdtempSync(path.join(realTemp,"hiprint-export-phase08-")),nonce=crypto.randomUUID();
 fs.writeFileSync(path.join(root,"marker"),nonce,{flag:"wx"});assertFixture(root,nonce);
 const target=path.join(root,"out"), outside=path.join(root,"outside"), con=path.join(root,"concurrent");
 for(const dir of [target,outside,con])fs.mkdirSync(dir);
 const conf=cfg(target);
 const currentFiles=()=>fs.readdirSync(target).sort();
 try{
   const first=ok(exportOne(null,packet("one",{size:bytes.length}),conf));
   assert.deepEqual(fs.readFileSync(path.join(target,first.fileName)),bytes);assert.equal(first.sha256,digest(bytes));assert.equal(first.bytes,bytes.length);
   assert.equal(first.displayPath,"Shared/one.pdf");checks("direct success actual binary and independent final SHA (absent from request)");
  const absent=packet("legacy-absent");delete absent.size;
  const legacy=ok(exportOne(null,absent,conf));assert.equal(legacy.bytes,bytes.length);checks("direct legacy size omitted computes actual length");
  const oldMissingId=packet("legacy-missing-id");delete oldMissingId.taskId;
  assert.match(ok(exportOne(null,oldMissingId,conf)).taskId,/^[0-9a-f-]{36}$/i);
  checks("legacy absent taskId generates exactly one result ID without promising replay dedup");
  err(exportOne(null,packet("direct-config-fail",{conflictPolicy:"rename"}),{...conf,conflictPolicy:"fail"}),"FORBIDDEN");
  checks("direct also cannot widen configured fail policy");
  const orig=currentFiles();
  const bad=[
    ["disabled",{}, {enabled:false},"FILE_EXPORT_DISABLED"],
    ["type",{fileName:12},{},"FILE_NAME_REQUIRED"],
    ["traversal",{fileName:"..\\bad.pdf"},{},"FILE_NAME_INVALID"],
    ["ads",{fileName:"valid.pdf:stream"},{},"FILE_NAME_INVALID"],
    ["separator",{fileName:"f/other.pdf"},{},"FILE_NAME_INVALID"],
    ["trailingDot",{fileName:"bad.pdf."},{},"FILE_NAME_INVALID"],
    ["trailingSpace",{fileName:"bad.pdf "},{},"FILE_NAME_INVALID"],
    ["dot",{fileName:"."},{},"FILE_NAME_INVALID"],
    ["reserved",{fileName:"CON.foo.pdf"},{},"FILE_NAME_RESERVED"],
    ["reserved-space",{fileName:"NUL .txt"},{},"FILE_NAME_RESERVED"],
    ["reserved-unicode",{fileName:"COM¹.txt"},{},"FILE_NAME_RESERVED"],
    ["blocked",{fileName:"run.exe"},{},"FILE_EXTENSION_BLOCKED"],
    ["ext",{fileName:"foo.webp"},{},"FILE_EXTENSION_NOT_ALLOWED"],
    ["unknownPolicy",{conflictPolicy:"oops"},{},"INVALID_CONFLICT_POLICY"],
    ["escalateOverwrite",{conflictPolicy:"overwrite"},{},"FORBIDDEN"],
    ["sizeString",{size:String(bytes.length)},{},"SIZE_MISMATCH"],
    ["sizeMismatch",{size:1},{},"SIZE_MISMATCH"],
    ["sizeZero",{size:0},{},"SIZE_MISMATCH"],
    ["badTask",{taskId:5},{},"INVALID_TASK_ID"],
    ["tooLarge",{}, {maxBytes:bytes.length-1},"FILE_TOO_LARGE"],
    ["blank",{payload:""},{},"PAYLOAD_REQUIRED"],
    ["double",{data:base.payload},{},"PAYLOAD_INVALID"],
    ["nonAlphabet",{payload:"YQ=!"},{},"PAYLOAD_INVALID"],
    ["nonCanonical",{payload:"YR==",size:1},{},"PAYLOAD_INVALID"],
    ["nonPadded",{payload:"YQ",size:1},{},"PAYLOAD_INVALID"],
    ["newLine",{payload:"YQ==\n"},{},"PAYLOAD_INVALID"],
    ["dataUrl",{payload:"data:image/png;base64,YQ==",size:1},{},"PAYLOAD_INVALID"],
    ["badChecksum",{sha256:"bad"},{},"CHECKSUM_MISMATCH"],
    ["wrongChecksum",{sha256:"0".repeat(64)},{},"CHECKSUM_MISMATCH"],
    ["mode",{mode:"text"},{},"UNSUPPORTED_MODE"],
  ];
  for(const [name,ch,c,code] of bad){err(exportOne(null,packet(name,ch),{...conf,...c}),code);assert.deepEqual(currentFiles(),orig);checks("reject "+name+" without file side effect");}
  assert.ok(!getExportCapability(conf).allowedExtensions.includes(".exe"));
  const label=getExportCapability({...conf,displayName:outside}).displayName;
  assert.ok(!label.includes(outside));assert.ok(!Object.hasOwn(getExportCapability(conf),"path"));checks("capability path redaction and actual extension eligibility");
  const socket=new Socket();global.SOCKET_CLIENT=socket;bindRelaySession(socket);
  socket.recv("serverInfo",{protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["file.export"]}});
  const route=(id)=>({requestId:"request-"+id,routeId:"route-"+id,replyId:"web-1"});
  function relay(evt,task,config=conf){
    const endpoint=relayEndpoint(socket,task,"file.export");
    return exportOne(endpoint,task,config,{event:evt,connection:endpoint.generation,v2:endpoint.v2,negotiated:endpoint.negotiated,transit:true});
  }
  const modern=packet("modern",route("modern"));modern.data=modern.payload;delete modern.payload;
  const modernResult=ok(relay("file.export",modern));
  assert.equal(socket.output.at(-1)[0],"file.export.success");
  assert.equal(socket.output.at(-1)[1].requestId,modern.requestId);assert.equal(socket.output.at(-1)[1].routeId,modern.routeId);assert.equal(socket.output.at(-1)[1].replyId,modern.replyId);
  assert.equal(modernResult.sha256,digest(fs.readFileSync(path.join(target,modernResult.fileName))));
  const snap=currentFiles();
  const replay={...modern,routeId:"other-route"};
  assert.deepEqual(ok(relay("file.export.v1",replay)),modernResult);
  assert.equal(socket.output.at(-1)[0],"file.export.v1.success");assert.equal(socket.output.at(-1)[1].routeId,"other-route");assert.deepEqual(currentFiles(),snap);checks("v2 same task/request content retry across event aliases returns same actual file; no extra commit");
  err(relay("file.export",{...modern,fileName:"different.pdf"}),"REQUEST_CONFLICT");
  err(relay("file.export",{...modern,taskId:"different-id"}),"REQUEST_CONFLICT");
  err(relay("file.export",{...modern,requestId:"different-request"}),"REQUEST_CONFLICT");assert.deepEqual(currentFiles(),snap);checks("task/request conflict checked independently");
  const old=packet("v1",{replyId:"old"});old.data=old.payload;delete old.payload;
  ok(relay("file.export.v1",old));const p=socket.output.at(-1);assert.equal(p[0],"file.export.v1.success");
  assert.ok(!Object.hasOwn(p[1],"routeId"));assert.ok(!Object.hasOwn(p[1],"requestId"));
  const oldMissing={...old,taskId:"old-size-missing"};delete oldMissing.size;
  err(relay("file.export.v1",oldMissing),"SIZE_MISMATCH");checks("legacy relay data alias, suffix and strict required size");
  const noTask=packet("bad-v2",route("bad-v2"));delete noTask.taskId;
  err(relay("file.export",noTask),"INVALID_TASK_ID");
  err(relay("file.export",{...packet("missing-route",route("missing-route")),requestId:undefined}),"PAYLOAD_INVALID");
  err(relay("file.export",{...packet("legacy-fail-override",{replyId:"legacy"}), conflictPolicy:"rename"},{...conf, conflictPolicy:"fail"}),"FORBIDDEN");checks("v2 rejects missing task/triple; remote cannot escape configured fail policy");

  fs.writeFileSync(path.join(target,"conflict.pdf"),"original",{flag:"wx"});
  const r=ok(exportOne(null,packet("rename",{fileName:"conflict.pdf"}),conf));
  assert.equal(r.fileName,"conflict (1).pdf");assert.equal(fs.readFileSync(path.join(target,"conflict.pdf"),"utf8"),"original");
  err(exportOne(null,packet("fail",{fileName:"conflict.pdf",conflictPolicy:"fail"}),conf),"FILE_EXISTS");
  ok(exportOne(null,packet("overwrite",{fileName:"conflict.pdf"}),{...conf, conflictPolicy:"overwrite"}));
  assert.deepEqual(fs.readFileSync(path.join(target,"conflict.pdf")),bytes);checks("user-authorized rename/fail/overwrite exact policy");
  const sentinel=path.join(outside,"sentinel.pdf");fs.writeFileSync(sentinel,"untouched",{flag:"wx"});
  fs.linkSync(sentinel,path.join(target,"hard.pdf"));
  err(exportOne(null,packet("hard",{fileName:"hard.pdf"}),{...conf,conflictPolicy:"overwrite"}),"FILE_NAME_INVALID");
  err(exportOne(null,packet("hard-rename",{fileName:"hard.pdf"}),conf),"FILE_NAME_INVALID");
  const competingStage=path.join(target,".hiprint-"+crypto.randomUUID()+".stage");
  fs.writeFileSync(competingStage,"simultaneous-original",{flag:"wx"});
  const competingTarget=path.join(target,"simultaneous.pdf");
  fs.linkSync(competingStage,competingTarget);
  const concurrent=ok(exportOne(null,packet("simultaneous"),conf));
  assert.equal(concurrent.fileName,"simultaneous (1).pdf");assert.equal(fs.readFileSync(competingTarget,"utf8"),"simultaneous-original");
  assert.equal(fs.readFileSync(competingStage,"utf8"),"simultaneous-original");
  err(exportOne(null,packet("simultaneous-overwrite",{fileName:"simultaneous.pdf"}),{...conf,conflictPolicy:"overwrite"}),"FILE_NAME_INVALID");
  fs.unlinkSync(competingStage);checks("verified transient same-directory stage link is occupied under RENAME only; external hardlink and overwrite still rejected");
  const eexist=path.join(target,"race-stage.pdf");
  const stage=path.join(target,".hiprint-"+crypto.randomUUID()+".stage");
  fs.writeFileSync(stage,"racer-original",{flag:"wx"});
  const collision=withPatch("linkSync", original=>(src,dst)=>{
    if(dst===eexist&&!fs.existsSync(dst))original(stage,dst);
    return original(src,dst);
  },()=>ok(exportOne(null,packet("race-stage"),conf)));
  assert.equal(collision.fileName,"race-stage (1).pdf");assert.equal(fs.readFileSync(eexist,"utf8"),"racer-original");
  assert.equal(fs.readFileSync(stage,"utf8"),"racer-original");fs.unlinkSync(stage);
  checks("atomic EEXIST during concurrent link publication revalidates occupied stage and renames only its own new file");
  fs.symlinkSync(outside,path.join(target,"dir.pdf"),"junction");
  err(exportOne(null,packet("junction-target",{fileName:"dir.pdf"}),conf),"FILE_NAME_INVALID");
  const linkRoot=path.join(root,"linked-root");fs.symlinkSync(outside,linkRoot,"junction");
  err(exportOne(null,packet("junction-root"),cfg(linkRoot)),"PATH_OUTSIDE_ROOT");
  fs.mkdirSync(path.join(outside,"nested"));
  err(exportOne(null,packet("junction-ancestor"),cfg(path.join(linkRoot,"nested"))),"PATH_OUTSIDE_ROOT");
  assert.equal(fs.readFileSync(sentinel,"utf8"),"untouched");checks("real hardlink and junction target/root/ancestor rejected; external sentinel unchanged");
  try {
    fs.symlinkSync(sentinel,path.join(target,"symbol.pdf"),"file");
    err(exportOne(null,packet("symbol",{fileName:"symbol.pdf"}),conf),"FILE_NAME_INVALID");checks("real file symlink rejected");
  } catch(e){if(!["EPERM","EACCES","ENOTSUP"].includes(e.code))throw e;skipped.push("file symlink privilege unavailable (junction tests passed)");}
  const swapping=path.join(root,"swap"), moved=path.join(root,"swap-moved");
  fs.mkdirSync(swapping);const outsideBefore=fs.readdirSync(outside).sort();
  let rootStats=0;
  const result=withPatch("lstatSync", original=>(file,...args)=>{
    if(file===swapping&&++rootStats===3){
      fs.renameSync(swapping,moved);fs.symlinkSync(outside,swapping,"junction");
    }
    return original(file,...args);
  },()=>err(exportOne(null,packet("root-swap"),cfg(swapping)),"PATH_OUTSIDE_ROOT"));
  assert.ok(!result.message.includes(outside));assert.deepEqual(fs.readdirSync(outside).sort(),outsideBefore);
  assert.deepEqual(fs.readdirSync(moved),[]);
  checks("detected directory substitution on pre-publication identity recheck; no external modification");
  const reconfig=path.join(root,"reconfigured"), priorDir=path.join(root,"previous-root");
  fs.mkdirSync(reconfig);const cached=packet("root-identity");
  ok(exportOne(null,cached,cfg(reconfig),{connection:socket}));
  fs.renameSync(reconfig,priorDir);fs.mkdirSync(reconfig);
  err(exportOne(null,cached,cfg(reconfig),{connection:socket}),"REQUEST_CONFLICT");
  assert.deepEqual(fs.readdirSync(reconfig),[]);assert.deepEqual(fs.readFileSync(path.join(priorDir,cached.fileName)),bytes);
  checks("same pathname with a different directory identity cannot reuse old receipt as new-directory success");
  const raceName=path.join(target,"race.pdf");
  const race=withPatch("linkSync", original=>(src,dst)=>{if(dst===raceName&&!fs.existsSync(dst))fs.writeFileSync(dst,"concurrent",{flag:"wx"});return original(src,dst);},
    ()=>ok(exportOne(null,packet("race"),conf)));
  assert.equal(race.fileName,"race (1).pdf");assert.equal(fs.readFileSync(raceName,"utf8"),"concurrent");checks("TOCTOU: actual competing creation at publication never clobbered");
  const failed=withPatch("writeFileSync", original=>(file,...args)=>{if(typeof file==="number")throw Object.assign(Error("fixture native path "+outside),{code:"EIO"});return original(file,...args);},
    ()=>err(exportOne(null,packet("bad-write"),conf),"FILE_EXPORT_FAILED"));
  assert.ok(!failed.message.includes(outside));assert.ok(!currentFiles().some(s=>s.endsWith(".stage")));assert.ok(!fs.existsSync(path.join(target,"bad-write.pdf")));checks("precommit native write failure redacts error path and cleans staging");
  const generation=socket;const deliver=packet("lost");
  const receiptResult=exportOne({emit(){throw Error("synthetic network fail");}},deliver,conf,{connection:generation});
  const again=ok(exportOne(null,deliver,conf,{connection:generation}));assert.equal(again.fileName,receiptResult.body.fileName);assert.ok(!fs.existsSync(path.join(target,"lost (1).pdf")));checks("receipt-send failure cannot turn successful write into failure or second file");
  const readBad=packet("verify-bad");
  let firstRead=true;
  const unknown=withPatch("readFileSync", original=>(file,...args)=>{if(typeof file==="number"&&firstRead){firstRead=false;throw Object.assign(Error("fixture read error "+outside),{code:"EIO"});}return original(file,...args);},
    ()=>err(exportOne(null,readBad,conf,{connection:generation}),"RESULT_UNKNOWN"));
  assert.ok(!unknown.message.includes(outside));assert.deepEqual(fs.readFileSync(path.join(target,"verify-bad.pdf")),bytes);
  err(exportOne(null,readBad,conf,{connection:generation}),"RESULT_UNKNOWN");assert.ok(!fs.existsSync(path.join(target,"verify-bad (1).pdf")));checks("on-disk commit then readback failure is RESULT_UNKNOWN and duplicate does not execute");
  // Capture old route, make the same socket object reconnect during synchronous publication.
  const dis=packet("disconnect",route("disconnect"));const before=socket.output.length;
  const endpoint=relayEndpoint(socket,dis,"file.export");
  withPatch("linkSync", original=>(...arg)=>{const v=original(...arg);socket.connected=false;socket.recv("disconnect");socket.connected=true;socket.io.engine={};return v;},
    ()=>ok(exportOne(endpoint,dis,conf,{connection:endpoint.generation,event:"file.export",transit:true,v2:true,negotiated:true})));
  assert.equal(socket.output.length,before);assert.ok(fs.existsSync(path.join(target,"disconnect.pdf")));checks("disconnect after commit: old-generation correlated terminal cannot enter new connection");
  const children=Array.from({length:6},(_,i)=>new Promise((yes,no)=>{
    const child=cp.spawn(process.execPath,[__filename,"worker",root,nonce,String(i)],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
    let stdout="",stderr="";child.stdout.on("data",x=>stdout+=x);child.stderr.on("data",x=>stderr+=x);
    child.on("error",no);child.on("exit",code=>code===0?yes(JSON.parse(stdout)):no(Error(stderr||stdout)));
  }));
  const results=await Promise.all(children);assert.equal(results.length,6);
  const names=fs.readdirSync(con);assert.equal(names.length,6);for(const n of names){assert.deepEqual(fs.readFileSync(path.join(con,n)),bytes);assert.ok(n.startsWith("same")&&n.endsWith(".pdf"));}
  assert.equal(new Set(results.map(r=>r.body.fileName)).size,6);checks("six truly concurrent isolated Node processes: six unique immutable results; no stage residue or overwrites");
  assert.ok(!currentFiles().some(n=>n.endsWith(".stage")));
  console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed,skipped},null,2));
 } finally {assertFixture(root,nonce);fs.rmSync(root,{recursive:true,force:false});}
})().catch(e=>{console.error(e);process.exitCode=1;});
