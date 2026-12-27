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
class FakeStore{static initRenderer(){} get(key,def){if(key==="defaultPrinter")return "configured"; if(key==="allowedIppHosts")return ["fixture.invalid"]; if(key==="allowNotify")return false; return def;}}
class Pixel{static async fromBuffer(){return {};} composite(){} async getBuffer(){return Buffer.from(bytes);}}
const ipp={Printer:()=>({name:"fixture",execute:(op,msg,cb)=>{ippCallback=cb;}}),serialize:()=>bytes,request:(url,data,cb)=>{ippCallback=cb;}};
const queue={add(fn){fn(()=>{});},isBusy(){return false;}};
let fetchPrinters,win;
const modules={
  "electron":{app:{getPath:()=>"fixture-unused",isPackaged:true,getVersion:()=>"fixture"},BrowserWindow:Window,ipcMain:ipc},
  "address":{mac:(cb)=>{if(holdMac)macCallback=cb;else cb(null,"fixture-mac");},ip:()=>"192.0.2.1",ipv6:()=>"::"},
  "node-machine-id":{machineIdSync:()=>"fixture"},ipp,"electron-store":FakeStore,
  "win32-pdf-printer":{},uuid:{v7:()=>"task-"+ ++sequence},
  "../src/app-window":{getAppWindow:()=>win},"./database":new Proxy({},{get:()=>{throw Error("fixture forbids DB");}}),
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
 let fail=false,fetches=0;
 win={isDestroyed:()=>false,webContents:{isDestroyed:()=>false,send:()=>{},getPrintersAsync(){fetches++;return fail?Promise.reject(Error("synthetic")):new Promise(r=>fetchPrinters=r);}}};
 const utils=require(path.join(root,"tools/utils")),relay=global.SOCKET_CLIENT=new Socket("relay");utils.initClientEvent();
 relay.recv("refreshPrinterList");fetchPrinters([{name:"system",isDefault:true},{name:"configured"}]);await turn();assert.ok(Array.isArray(relay.output.at(-1)[1]));assert.equal(relay.output.at(-1)[1][1].configuredDefault,true);assert.equal(relay.output.at(-1)[1][0].isDefault,true);done("legacy relay array with manual/default printer provenance unchanged");
 const info={protocolVersions:[1,2],features:{requestRouting:true,routedEvents:["ippPrint","ippRequest"],refreshPrinterList:{requestRouting:true,timeoutMs:2000}}};
 relay.recv("serverInfo",info);relay.recv("getClientInfo");await turn();assert.deepEqual(relay.output.pop()[1].capabilities.print.refresh,{enabled:true,requestRouting:true});
 relay.recv("refreshPrinterList",{refreshId:"fresh"});fetchPrinters([{name:"configured"},{name:"system",isDefault:true}]);await turn();const r=relay.output.pop();assert.equal(r[1].refreshId,"fresh");assert.equal(r[1].printers.length,2);done("explicit negotiated refresh correlation and actual printer list");
 relay.output=[];relay.recv("refreshPrinterList",{refreshId:"old"});const old=fetchPrinters;relay.reconnect(true);relay.recv("serverInfo",info);old([{name:"stale"}]);await turn();assert.equal(relay.output.length,0);done("pending old socket result suppressed even same JS object and same ID reconnect");
 relay.recv("refreshPrinterList",{refreshId:"empty"});fetchPrinters([]);await turn();assert.deepEqual(relay.output.pop(),["printerList",{refreshId:"empty",printers:[]}]);done("genuine successful empty device list is not missing");
 fail=true;relay.recv("refreshPrinterList",{refreshId:"unavailable"});await turn();assert.equal(relay.output.length,0);fail=false;const original=win;win=null;relay.recv("refreshPrinterList",{refreshId:"not-ready"});await turn();assert.equal(relay.output.length,0);win=original;
 relay.recv("refreshPrinterList",{refreshId:"malformed-device"});fetchPrinters([{name:null}]);await turn();assert.equal(relay.output.length,0);done("fetch rejection/no ready window/malformed provider do not forge complete empty list");
 const before=fetches;relay.recv("refreshPrinterList",{refreshId:17});assert.equal(fetches,before);done("invalid strict refresh ID cannot start provider query");
 relay.recv("ippPrint",{...tags("ipp12"),url:"ipp://fixture.invalid",action:"Get-Printer-Attributes",message:{}});const progress=relay.output.shift();assert.equal(progress[0],"ippPrinterConnected");assert.equal(progress[1].verified,false);assert.equal(progress[1].stage,"IPP_CLIENT_CREATED");assert.equal(progress[1].requestId,"request-ipp12");
 ippCallback(null,bytes);const end=relay.output.shift();assert.equal(end[0],"ippPrinterCallback");assert.deepEqual(end[2],bytes);assert.equal(end[1].requestId,"request-ipp12");done("IPP v2 intermediate only says client constructed, native byte terminal preserved");
 console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Module._load=load;global.setTimeout=oldTimeout;global.clearTimeout=oldClear;});
