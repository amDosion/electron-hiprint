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
const queue={add(fn){fn(()=>{});},isBusy(){return false;}};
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
global.setTimeout=(fn,ms,...a)=>{if(ms!==120000)return oldTimeout(fn,ms,...a);const timer={unref(){}};ticks.set(timer,fn);return timer;};
global.clearTimeout=t=>ticks.delete(t)||oldClear(t);
const turn=()=>new Promise(r=>setImmediate(r));
const tags=(key)=>({routeId:"route-"+key,requestId:"request-"+key,replyId:"web-"+key});
function checkTags(packet,t){for(const key of ["routeId","requestId","replyId"])assert.equal(packet[1][key],t[key]);}
const serverInfo={protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["news","render-print","render-pdf","render-jpeg","ippPrint","ippRequest"]}};
const forms={news:["do","success","error"],"render-print":["print","render-print-success","render-print-error"],"render-pdf":["printToPDF","render-pdf-success","render-pdf-error"],"render-jpeg":["capturePage","render-jpeg-success","render-jpeg-error"]};
async function run(){
  global.PRINT_RUNNER=global.RENDER_RUNNER=queue;global.PRINT_RUNNER_DONE={};global.RENDER_RUNNER_DONE={};
  global.RENDER_WINDOW=null;global.PRINT_WINDOW=null;
  const utils=require(path.join(root,"tools/utils")), relay=global.SOCKET_CLIENT=new Socket("relay-1");
  utils.initClientEvent();
  // Legacy T is not v2, even if it forwards unknown fields supplied by a Web client.
  relay.recv("ippRequest",{url:"ipp://fixture.invalid",...tags("legacy")});ippCallback(null,bytes);
  assert.deepEqual(relay.output.pop(),["ippRequestCallback",{replyId:"web-legacy"},bytes]);done("unnegotiated relay exact legacy callback ABI");
  relay.recv("serverInfo",serverInfo);
  relay.recv("getClientInfo");await turn();const caps=relay.output.pop()[1];
  assert.deepEqual(caps.protocolVersions,[1,2]);assert.equal(caps.capabilities.print.enabled,true);
  assert.equal(caps.capabilities.requestRouting,true);assert.equal(caps.capabilities.fileExport.event,"file.export");
  assert.equal(caps.capabilities.fileExport.enabled,false);done("relay advertises executable capabilities, disabled file remains disabled");
  async function enqueue(event,key){mode="success";const t=tags(key);relay.recv(event,{...t,html:"synthetic",templateId:"shared"});await turn();const work=deliveries.shift();assert.ok(work);return [work,t];}
  const ipcReply=(name,w)=>ipc.emit(name,{sender:w.sender},{taskId:w.data.taskId,templateId:"shared",replyId:"renderer-cannot-override",routeId:"renderer-cannot-override",requestId:"renderer-cannot-override",width:8,height:8,pageNum:1});
  for(const [evt,[entry,good,bad]] of Object.entries(forms)){
    for(const outcome of ["success","reject","timeout"]){
      const [w,t]=await enqueue(evt,evt+"-"+outcome);mode=outcome;
      if(outcome==="timeout"){assert.equal(ticks.size,1);[...ticks.values()][0]();}
      else {ipcReply(entry,w);await turn();}
      assert.equal(relay.output.length,1,evt+" "+outcome);const packet=relay.output.pop();checkTags(packet,t);
      assert.equal(packet[0],outcome==="success"?good:bad);
      if(outcome==="success"&&["render-jpeg","render-pdf"].includes(evt))assert.deepEqual(packet[1].buffer,bytes);
      assert.equal(ticks.size,0);done(evt+": "+outcome+" true production entry, one terminal");
    }
  }
  for(const event of Object.keys(forms)){
    mode="ipc-send-failed";const t=tags("failed-before-execution-"+event),n=submitted.length;
    relay.recv(event,{...t,html:"synthetic",templateId:"shared"});await turn();
    assert.deepEqual(deliveries,[]);assert.equal(submitted.length,n);const terminal=relay.output.pop();checkTags(terminal,t);
    assert.equal(terminal[0],forms[event][2]);assert.equal(ticks.size,0);assert.equal(relay.output.length,0);
    done(event+": queue/window IPC failed before operation; one routed terminal, no submission");
  }
  // Timeout *after* native submit. Late native completion must neither emit again nor resubmit.
  for(const event of ["news","render-print"]){
    const [w,t]=await enqueue(event,event+"-submitted");const before=submitted.length;mode="held";ipcReply(forms[event][0],w);await turn();
    assert.equal(submitted.length,before+1);[...ticks.values()][0]();await turn();const terminal=relay.output.pop();checkTags(terminal,t);
    assert.equal(terminal[1].code,"RESULT_UNKNOWN");assert.equal(logs.at(-1).status,"unknown");lastNative(true);await turn();
    assert.equal(submitted.length,before+1);assert.deepEqual(relay.output,[]);done(event+": post-submit timeout UNKNOWN; late completion cannot resubmit");
  }
  for(const event of ["ippPrint","ippRequest"]){
    const terminal=event==="ippPrint"?"ippPrinterCallback":"ippRequestCallback";
    for(const outcome of ["success","failure","denied"]){
      const t=tags(event+outcome);relay.recv(event,{...t,url:outcome==="denied"?"not-a-url":"ipp://fixture.invalid",action:"Get-Printer-Attributes",data:{},message:{}});
      if(event==="ippPrint"&&outcome!=="denied"){const progress=relay.output.shift();assert.equal(progress[0],"ippPrinterConnected");checkTags(progress,t);}
      if(outcome!=="denied")ippCallback(outcome==="failure"?Error("synthetic"):null,bytes);
      const end=relay.output.shift();assert.equal(end[0],terminal);checkTags(end,t);assert.equal(end.length,outcome==="denied"?2:3);
      if(outcome!=="denied")assert.deepEqual(end[2],bytes);assert.equal(relay.output.length,0);done(event+": "+outcome+", metadata and binary argument positions");
    }
  }
  const w0=(await enqueue("render-pdf","queued-reconnect"))[0];
  relay.recv("ippRequest",{...tags("ipp-reconnect"),url:"ipp://fixture.invalid",data:{}});const late=ippCallback;
  holdMac=true;relay.recv("getClientInfo");assert.ok(macCallback);relay.reconnect(true);relay.recv("serverInfo",serverInfo);
  ipcReply("printToPDF",w0);late(null,bytes);macCallback(null,"fixture-mac");holdMac=false;await turn();assert.deepEqual(relay.output,[]);
  done("same mutable Socket and same ID after reconnect: stale IPP, render and asynchronous clientInfo suppressed");
  // Socket.IO can append this receipt to its offline sendBuffer during emit. Do not touch unrelated data.
  const unrelated={data:["kept",1]};relay.sendBuffer=[unrelated];relay.recv("ippRequest",{...tags("offline-buffer"),url:"ipp://fixture.invalid"});
  relay.defer=true;ippCallback(null,bytes);relay.defer=false;assert.deepEqual(relay.sendBuffer,[unrelated]);done("offline send buffer cannot replay old receipt");
  relay.recv("ippRequest",{routeId:"r",requestId:"q",url:"ipp://fixture.invalid"});ippCallback(null,bytes);
  assert.deepEqual(relay.output.pop(),["ippRequestCallback",{replyId:undefined},bytes]);done("no partial-triple upgrade");
  const local=new Socket("direct");const server=global.SOCKET_SERVER=new EventEmitter();server.use=()=>{};server.engine={clientsCount:1};server.sockets={sockets:new Map([[local.id,local]])};
  utils.initServeEvent(server);server.emit("connect",local);await turn();const lc=local.output.find(x=>x[0]==="clientInfo")[1];
  assert.ok(!Object.hasOwn(lc,"protocolVersions"));assert.ok(!Object.hasOwn(lc.capabilities,"requestRouting"));assert.ok(!Object.hasOwn(lc.capabilities.fileExport,"event"));local.output=[];
  local.recv("ippRequest",{...tags("direct"),url:"ipp://fixture.invalid",data:{}});ippCallback(null,bytes);
  assert.deepEqual(local.output,[["ippRequestCallback",null,bytes]]);done("direct mode retains previous capabilities and (null,binary) even with injected route fields");
}
run().then(()=>console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed},null,2))).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  Module._load=load;global.setTimeout=oldTimeout;global.clearTimeout=oldClear;
  if(originalResources===undefined)delete process.resourcesPath;else process.resourcesPath=originalResources;
});
