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
let opted=false,dbReads=0;
class FakeStore{static initRenderer(){} get(key,def){if(key==="allowRemotePrintStatus")return opted; if(key==="allowedIppHosts")return ["fixture.invalid"]; if(key==="allowNotify")return false; return def;}}
class Pixel{static async fromBuffer(){return {};} composite(){} async getBuffer(){return Buffer.from(bytes);}}
const ipp={Printer:()=>({name:"fixture",execute:(op,msg,cb)=>{ippCallback=cb;}}),serialize:()=>bytes,request:(url,data,cb)=>{ippCallback=cb;}};
const queue={add(fn){fn(()=>{});},isBusy(){return false;}};
const modules={
  "electron":{app:{getPath:()=>"fixture-unused",isPackaged:true,getVersion:()=>"fixture"},BrowserWindow:Window,ipcMain:ipc},
  "address":{mac:(cb)=>{if(holdMac)macCallback=cb;else cb(null,"fixture-mac");},ip:()=>"192.0.2.1",ipv6:()=>"::"},
  "node-machine-id":{machineIdSync:()=>"fixture"},ipp,"electron-store":FakeStore,
  "win32-pdf-printer":{},uuid:{v7:()=>"task-"+ ++sequence},
  "../src/app-window":{getAppWindow:()=>null},"./database":{whenPrintReady:()=>Promise.resolve(),all:(sql,args,cb)=>{dbReads++;cb(null,[{id:7,templateId:"historical",status:"success"}]);}},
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

(async()=>{
 global.PRINT_RUNNER=global.RENDER_RUNNER=queue;global.PRINT_RUNNER_DONE={};global.RENDER_RUNNER_DONE={};
 global.RENDER_WINDOW=null;global.PRINT_WINDOW=null;
 const utils=require(path.join(root,"tools/utils"));const relay=global.SOCKET_CLIENT=new Socket("relay");utils.initClientEvent();
 relay.recv("serverInfo",{protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["news","render-pdf","getPrintStatus"]}});
 relay.recv("getClientInfo");await turn();assert.equal(relay.output.pop()[1].capabilities.print.status.enabled,false);
 const query=(ids,who="web",more={})=>relay.recv("getPrintStatus",{...tags("status-query"),replyId:who,requestIds:ids,...more});
 query(["owned"]);assert.equal(relay.output.pop()[1].code,"FORBIDDEN");assert.equal(dbReads,0);
 done("remote default disabled even when routed v2, no database touched");
 opted=true;relay.recv("getClientInfo");await turn();assert.equal(relay.output.pop()[1].capabilities.print.status.enabled,true);
 relay.recv("news",{routeId:"r-owned",requestId:"owned",replyId:"web",templateId:"secret-template",html:"secret-content"});await turn();
 const work=deliveries.shift();assert.ok(work);
 query(["owned"]);let row=relay.output.pop();assert.equal(row[0],"printStatus");assert.deepEqual(row[1].rows,[{requestId:"owned",operation:"news",status:"RUNNING"}]);assert.equal(dbReads,0);
 for(const [ids,who] of [[["owned"],"other"],[["owned","missing"],"web"],[["historical"],"web"]]){
  query(ids,who);assert.equal(relay.output.pop()[1].code,"FORBIDDEN");
 }
 query(["owned"],"web",{templateIds:["secret-template"]});assert.equal(relay.output.pop()[1].code,"INVALID_PAYLOAD");
 query([]);assert.equal(relay.output.pop()[1].code,"INVALID_PAYLOAD");query(["owned","owned"]);assert.equal(relay.output.pop()[1].code,"INVALID_PAYLOAD");
 assert.equal(dbReads,0);done("local opt-in allows only exact current owned request, rejects otherWeb/history/mixed/duplicate/template filters without DB");
 ipc.emit("do",{sender:work.sender},{taskId:work.data.taskId,pageNum:1});await turn();relay.output=[];
 query(["owned"]);assert.deepEqual(relay.output.pop()[1].rows,[{requestId:"owned",operation:"news",status:"SUCCESS"}]);
 relay.recv("render-pdf",{routeId:"r-export",requestId:"not-print",replyId:"web",templateId:"other",html:"not-a-print"});
 await turn();query(["not-print"]);assert.equal(relay.output.pop()[1].code,"FORBIDDEN");const render=deliveries.shift();assert.ok(render);ipc.emit("printToPDF",{sender:render.sender},{taskId:render.data.taskId,replyId:"web",templateId:"other"});await turn();relay.output=[];
 done("render-only PDF/JPEG immutable request receipts not authorized as printing history");
 relay.reconnect(true);relay.recv("serverInfo",{protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["news","render-pdf","getPrintStatus"]}});
 query(["owned"]);assert.equal(relay.output.pop()[1].code,"FORBIDDEN");assert.equal(dbReads,0);done("terminal actual status safe compact; same JS relay socket new generation cannot read old own request");
 const local=new Socket("local"),server=global.SOCKET_SERVER=new EventEmitter();server.use=()=>{};server.engine={clientsCount:1};server.sockets={sockets:new Map([[local.id,local]])};
 utils.initServeEvent(server);server.emit("connect",local);await turn();local.output=[];
 local.recv("getPrintStatus",{templateIds:"bad"});await turn();assert.equal(local.output.pop()[0],"printStatusError");assert.equal(dbReads,0);
 local.recv("getPrintStatus",{templateIds:[]});await turn();assert.deepEqual(local.output.pop(),["printStatus",[{id:7,templateId:"historical",status:"success"}]]);assert.equal(dbReads,1);done("direct legacy array works; malformed filter rejected before DB");
 console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Module._load=load;global.setTimeout=oldTimeout;global.clearTimeout=oldClear;});
