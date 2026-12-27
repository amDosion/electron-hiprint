"use strict";
// Run with Node, never Electron. Production handlers, leases, IPC and Socket event shapes;
// only the native execution / windows / DB / transport boundaries are replaced.
// No user directories, real print jobs, network I/O, or installed app.
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const root = path.resolve(__dirname, "../../..");
const passed = [];
const done = name => passed.push(name);
const ipc = new EventEmitter();
const ticks = new Map();
const oldTimeout = global.setTimeout, oldClear = global.clearTimeout, load = Module._load;
const bytes = Buffer.from([0,250,127,255,0]);
let sequence = 0, logs = [], deliveries = [], submitted = [], ippCallback, macCallback, holdMac = false;
let mode = "success", lastNative;
class Socket {
  constructor(id) { this.id=id; this.connected=true; this.input = new EventEmitter(); this.output=[]; this.io={engine:{}}; this.sendBuffer=[]; }
  on(...a){this.input.on(...a); return this;}
  emit(evt,...a){ if(this.defer) this.sendBuffer.push({data:[evt,...a]}); else this.output.push([evt,...a]); return this; }
  recv(...a){this.input.emit(...a);}
  reconnect(sameId = false){this.connected=false;this.recv("disconnect");this.connected=true;if(!sameId)this.id+="+";this.io.engine={};}
}
class Window extends EventEmitter {
  constructor(){super();const w=this.webContents=new EventEmitter();w.loadURL=async()=>true;
    w.send=(channel,data)=>{if(mode==="ipc-send-failed")throw Error("fixture IPC dispatch refused");deliveries.push({channel,data,sender:w});};
    w.print=(opts,cb)=>{submitted.push(opts);lastNative=cb;if(mode!=="held")cb(mode!=="reject","fixture printer refused");};
    w.printToPDF=async()=>{if(mode==="reject")throw Error("fixture pdf refused");return Buffer.from(bytes);};
    w.executeJavaScript=async()=>12;
    w.capturePage=async()=>{if(mode==="reject")throw Error("fixture jpeg refused");return {resize(){return {toJPEG:()=>Buffer.from(bytes)}}};};
  }
  isDestroyed(){return !!this.closed;}
  destroy(){if(!this.closed){this.closed=true;this.emit("closed");}}
  setContentSize(){} setBounds(){}
}
class FakeStore{static initRenderer(){} get(key,def){if(key==="allowedIppHosts")return ["fixture.invalid"]; if(key==="allowNotify")return false; return def;}}
class Pixel{static async fromBuffer(){return {};} composite(){} async getBuffer(){return Buffer.from(bytes);}}
const ipp={Printer:()=>({name:"fixture",execute:(op,msg,cb)=>{ippCallback=cb;}}),serialize:()=>bytes,request:(url,data,cb)=>{ippCallback=cb;}};
const TaskRunner=require("concurrent-tasks");
const modules={
  "electron":{app:{getPath:()=>"fixture-unused",isPackaged:true,getVersion:()=>"fixture"},BrowserWindow:Window,ipcMain:ipc},
  "address":{mac:(cb)=>{if(holdMac)macCallback=cb;else cb(null,"fixture-mac");},ip:()=>"192.0.2.1",ipv6:()=>"::"},
  "node-machine-id":{machineIdSync:()=>"fixture"},ipp,"electron-store":FakeStore,
  "win32-pdf-printer":{},uuid:{v7:()=>"task-"+ ++sequence},
  "../src/app-window":{getAppWindow:()=>null},"./database":new Proxy({},{get:()=>{throw Error("fixture forbids DB");}}),
  "../src/print-log-writer":{writePrintLog:row=>logs.push(row)},"./print-log-writer":{writePrintLog:row=>logs.push(row)},
  "./asset-url":{getAssetUrl:()=>"fixture-url",getFileAssetUrl:()=>"fixture-url"},
  "./pdf-print":{printPdf:()=>{throw Error("fixture forbids PDF spool");}},
  "./printer-readiness-resolver":{resolvePrinterReadiness:async()=>({deviceName:"synthetic",readiness:{ready:true}})},
  "./print-page-size":{resolvePrintPageSize:async()=>({width:100,height:100}),withResolvedPageSize:d=>d},
  "jimp":{Jimp:Pixel},
};
const originalResources = process.resourcesPath;
if(!originalResources) process.resourcesPath=root;
Module._load=function(req,parent,...rest){
  if(parent?.filename?.startsWith(root+path.sep) && !parent.filename.includes(path.sep+"node_modules"+path.sep)){
    if(Object.hasOwn(modules,req))return modules[req];
    if(req==="fs" && ["utils.js","render.js","print.js"].includes(path.basename(parent.filename)))return {existsSync:()=>false,writeFile:()=>{throw Error("fixture forbids file write");}};
  }
  return load.call(this,req,parent,...rest);
};
global.setTimeout=(fn,ms,...a)=>{if(ms!==120000&&ms!==30000)return oldTimeout(fn,ms,...a);const timer={unref(){}};ticks.set(timer,{fn,ms});return timer;};
global.clearTimeout=t=>ticks.delete(t)||oldClear(t);
const turn=()=>new Promise(r=>setImmediate(r));

const serverInfo={protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["news","printByFragments","file.export"],fragments:{enabled:true}}};
const route=(key,replyId="web")=>({requestId:"q-"+key,routeId:"r-"+key,replyId});
const send=(s,id,index,htmlFragment,meta={},total=3)=>s.recv("printByFragments",{id,total,index,htmlFragment,templateId:"shared-template",printer:"fixture",...meta});
const whole=(s,id,html,meta)=>[2,0,1].forEach(i=>send(s,id,i,html[i],meta));
const tick=ms=>{const found=[...ticks.values()].filter(t=>t.ms===ms);assert.equal(found.length,1,"expected exactly one timer for "+ms);found[0].fn();};
function checkTags(packet,task,id){ assert.equal(packet[1].id,id);for(const [k,v] of Object.entries(task))assert.equal(packet[1][k],v);}
const events=(s,name)=>s.output.filter(x=>x[0]===name);
async function finishNext(html,clientType){await turn();assert.ok(deliveries.length>0);const w=deliveries.shift();assert.equal(w.channel,"print-new");assert.equal(w.data.html,html);assert.equal(w.data.clientType,clientType);assert.ok(!Object.hasOwn(w.data,"htmlFragment"));assert.ok(!Object.hasOwn(w.data,"index"));assert.ok(!Object.hasOwn(w.data,"total"));
 ipc.emit("do",{sender:w.sender},{taskId:w.data.taskId,pageNum:1,templateId:"forged",printer:"forged",routeId:"forged"});await turn();return w;
}
async function run(){
 global.PRINT_RUNNER=new TaskRunner({concurrency:1});global.RENDER_RUNNER=new TaskRunner({concurrency:1});global.PRINT_RUNNER_DONE={};global.RENDER_RUNNER_DONE={};
 global.RENDER_WINDOW=null;global.PRINT_WINDOW=null;
 const utils=require(path.join(root,"tools/utils"));
 const server=global.SOCKET_SERVER=new EventEmitter();server.use=()=>{};server.engine={clientsCount:2};server.sockets={sockets:new Map()};
 utils.initServeEvent(server);
 const a=new Socket("A"),b=new Socket("B");
 const addLocal=async(s)=>{server.sockets.sockets.set(s.id,s);server.emit("connect",s);await turn();return s;};
 await addLocal(a);await addLocal(b);
 assert.equal(a.output.find(x=>x[0]==="clientInfo")[1].capabilities.print.fragments,undefined);a.output=[];b.output=[];
 send(a,"same",0,"A");send(b,"same",2,"Z");send(a,"same",2,"C");
 await turn();assert.equal(deliveries.length,0);
 send(a,"same",1,"B");send(b,"same",0,"X");send(b,"same",1,"Y");
 mode="held";await finishNext("ABC","local");assert.equal(deliveries.length,0);assert.equal(submitted.length,1);
 mode="success";lastNative(true);await turn();await finishNext("XYZ","local");assert.equal(submitted.length,2);
 assert.deepEqual(a.output,[["success",{msg:"打印成功",templateId:"shared-template",replyId:undefined}]]);
 assert.equal(b.output.length,1);assert.equal(b.output[0][0],"success");
 done("two direct sockets same ID no mixed fragments; actual concurrent-tasks FIFO only next native after previous callback; legacy shape");
 whole(a,"same","ABC");whole(b,"same","XYZ");await turn();assert.equal(deliveries.length,0);assert.equal(submitted.length,2);done("completed direct full replay no second print");
 a.output=[];send(a,"drift",0,"X",{printer:"approved"});send(a,"drift",1,"Y",{printer:"bad"});send(a,"drift",2,"Z",{printer:"approved"});await turn();
 assert.equal(a.output.length,1);assert.equal(a.output[0][1].code,"REQUEST_CONFLICT");assert.equal(deliveries.length,0);done("actual ingress changing printer metadata fails entire group");
 a.output=[];send(a,"changed",0,"A");send(a,"changed",0,"B");whole(a,"changed","ABC");await turn();assert.equal(a.output.length,1);assert.equal(a.output[0][1].code,"REQUEST_CONFLICT");assert.equal(deliveries.length,0);done("actual ingress changed duplicate terminal once and tombstone");
 a.output=[];send(a,"abort-direct",0,"A");a.recv("fragmentAbort",{id:"abort-direct"});send(a,"abort-direct",1,"B");send(a,"abort-direct",2,"C");await finishNext("ABC","local");assert.equal(a.output[0][0],"success");done("direct Web cannot invoke relay-only fragmentAbort");
 a.output=[];const html="a".repeat(49999)+"😀"+"Z".repeat(12),chunks=[html.slice(0,50000),html.slice(50000)];
 send(a,"utf16",1,chunks[1],{},2);send(a,"utf16",0,chunks[0],{},2);await finishNext(html,"local");assert.ok(!html.includes("\uFFFD"));done("JS Web 50,000 UTF16 chars split through emoji preserved exactly through real queue");
 a.output=[];a.recv("news",{id:"normal",html:"normal html",templateId:"normal"});await turn();const ordinary=deliveries.shift();assert.equal(ordinary.data.html,"normal html");ipc.emit("do",{sender:ordinary.sender},{taskId:ordinary.data.taskId,pageNum:1});await turn();assert.equal(a.output[0][1].templateId,"normal");done("ordinary news path preserved");
 const relay=global.SOCKET_CLIENT=new Socket("relay");utils.initClientEvent();
 relay.recv("getClientInfo");await turn();const cap=relay.output.pop()[1].capabilities.print.fragments;
 assert.deepEqual(cap,{enabled:true,requestRouting:true,maxFragments:1024,maxBytes:52428800,idleTimeoutMs:30000});
 whole(relay,"same-relay","ABC",{replyId:"web-A"});whole(relay,"same-relay","XYZ",{replyId:"web-B"});
 await finishNext("ABC","transit");await finishNext("XYZ","transit");
 assert.equal(events(relay,"success").length,2);for(const [i,p] of events(relay,"success").entries()){assert.equal(p[1].id,"same-relay");assert.equal(p[1].replyId,["web-A","web-B"][i]);assert.ok(!Object.hasOwn(p[1],"routeId"));assert.ok(!Object.hasOwn(p[1],"requestId"));}
 done("old relay no negotiation: replyId isolates two callers, terminal carries id and old replyId only");
 relay.output=[];relay.recv("serverInfo",serverInfo);
 const r=route("v2");whole(relay,"v2","ABC",r);const w=await finishNext("ABC","transit");
 assert.equal(w.data.routeId,r.routeId);assert.equal(w.data.requestId,r.requestId);
 assert.equal(relay.output[0][0],"success");checkTags(relay.output[0],r,"v2");done("strict T operation routes full immutable triple/id through actual renderer IPC/native completion");
 relay.output=[];const ab=route("abort");send(relay,"abort",0,"A",ab);relay.recv("fragmentAbort",{id:"abort",...ab});whole(relay,"abort","ABC",ab);await turn();
 assert.equal(deliveries.length,0);assert.equal(relay.output.length,0);done("trusted relay abort/tombstone cleans incomplete group without synthetic result or later queue");
 relay.output=[];const won=route("already-queued");whole(relay,"already-queued","ABC",won);relay.recv("fragmentAbort",{id:"already-queued",...won});await finishNext("ABC","transit");checkTags(relay.output[0],won,"already-queued");done("abort cannot cancel already queued real FIFO task");
 relay.output=[];const late=route("late");send(relay,"late",0,"A",late);tick(30000);whole(relay,"late","ABC",late);await turn();
 assert.equal(relay.output.length,1);assert.equal(relay.output[0][0],"error");assert.equal(relay.output[0][1].code,"TIMEOUT");checkTags(relay.output[0],late,"late");assert.equal(deliveries.length,0);done("real 30-second idle timer terminal and late-tail suppression");
 relay.output=[];const disconnected=route("disconnected");send(relay,"disconnected",0,"X",disconnected);relay.reconnect(true);relay.recv("serverInfo",serverInfo);
 assert.equal([...ticks.values()].filter(t=>t.ms===30000).length,0);send(relay,"disconnected",1,"B",disconnected);send(relay,"disconnected",2,"C",disconnected);await turn();assert.equal(deliveries.length,0);send(relay,"disconnected",0,"A",disconnected);await finishNext("ABC","transit");checkTags(relay.output[0],disconnected,"disconnected");done("same JS Socket + same socket.id after new generation starts empty, no stale timer/cross-generation fragments");
 relay.output=[];const old=route("submitted-then-reconnect"),count=submitted.length;whole(relay,"submitted-then-reconnect","ABC",old);mode="held";await finishNext("ABC","transit");assert.equal(submitted.length,count+1);
 relay.reconnect(true);relay.recv("serverInfo",serverInfo);mode="success";lastNative(true);await turn();assert.equal(relay.output.length,0);assert.equal(submitted.length,count+1);done("submitted operation disconnect: old correlated reply suppressed on new socket, no automatic second native");
 const fail=route("preflight-queue");mode="ipc-send-failed";whole(relay,"preflight-queue","ABC",fail);await turn();assert.equal(relay.output.length,1);assert.equal(relay.output[0][0],"error");checkTags(relay.output[0],fail,"preflight-queue");assert.equal(deliveries.length,0);assert.equal(submitted.length,count+1);done("pre-execution true window/IPC queue failure correlated with exact fragment route");
 relay.output=[];const timeout=route("postsubmit-timeout");mode="held";whole(relay,"postsubmit-timeout","ABC",timeout);await finishNext("ABC","transit");tick(120000);await turn();
 assert.equal(relay.output.length,1);checkTags(relay.output[0],timeout,"postsubmit-timeout");assert.equal(relay.output[0][1].code,"RESULT_UNKNOWN");assert.equal(logs.at(-1).status,"unknown");mode="success";lastNative(true);await turn();assert.equal(relay.output.length,1);done("native submitted but timed out: RESULT_UNKNOWN terminal, late callback cannot reprint");
 relay.output=[];whole(relay,"__proto__","ABC",route("reserved-id"));await finishNext("ABC","transit");assert.equal(relay.output[0][1].id,"__proto__");done("Map-backed identifier avoids prototype-key injection");
 a.output=[];whole(a,"old-local-generation","ABC");mode="held";await finishNext("ABC","local");
 a.connected=false;a.recv("disconnect");const replacement=new Socket("A");await addLocal(replacement);replacement.output=[];mode="success";lastNative(true);await turn();assert.equal(replacement.output.length,0);
 done("old direct native callback cannot go to later object reusing same local socket ID");
 assert.equal(deliveries.length,0);assert.equal(ticks.size,0);assert.equal(Object.keys(global.PRINT_RUNNER_DONE).length,0);assert.equal(global.PRINT_RUNNER.isBusy(),false);
}
run().then(()=>console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed},null,2))).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
 Module._load=load;global.setTimeout=oldTimeout;global.clearTimeout=oldClear;
 if(originalResources===undefined)delete process.resourcesPath;else process.resourcesPath=originalResources;
});
