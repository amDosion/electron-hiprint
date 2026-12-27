"use strict";
const path=require("node:path"),fs=require("node:fs"),Module=require("node:module"),assert=require("node:assert/strict");
const {loadIsolatedDb}=require("./log-fixture-sandbox");
const ROOT=path.resolve(__dirname,"../../..");
const settings={mainTitle:"Electron-hiprint",port:17521,token:"",nickName:"Fixture",openAtLogin:false,openAsHidden:false,connectTransit:false,transitUrl:"https://relay.example.invalid",transitToken:"fixture-only",allowNotify:false,closeType:"tray",pdfPath:"C:/Fixture/Pdf",defaultPrinter:"Fixture-01",disabledGpu:true,rePrint:1,bindHost:"127.0.0.1",exportDirectory:{enabled:false,path:"C:/Fixture/Export",displayName:"合成导出目录",maxBytes:52428800,allowedExtensions:[".pdf",".png"],conflictPolicy:"rename"}};
function business({electron,fixture,before,getWin=()=>null,policyActive=false}){
 if(before)throw Error("Only the current checked-out renderer and main process are tested");const root=ROOT;
 const load=Module._load,blocked=[];
 function deny(s){blocked.push(s);throw Error("fixture denies "+s);}
 const doubles={
  "../tools/utils":{store:{get:k=>settings[k],set:()=>deny("configuration write")},address:{all:async()=>({ip:"192.0.2.1",mac:"02:00:00:00:00:01"})},emitConnectionStatus:sender=>sender.send("connectionStatus",{transitConnected:false}),getMachineId:()=>"FIXTURE-DEVICE",enqueuePrintTask:()=>deny("printing")},
  "./helper":{showMessageBox:()=>deny("dialog")}, "./app-window":{getAppWindow:getWin,showConsole:()=>deny("external window")}
 };
 Module._load=function(request,parent,...rest){
  if(request==="electron")return electron;
  // Historical pre-retention functional/regression/performance tests require >24h synthetic
  // dates and deliberate quota-exceeding data. Only this test module may substitute
  // retention scheduling on the path-specific temporary DB import; live-policy probes do not.
  if(!policyActive && request==="./log-retention" && parent?.filename===path.join(root,"tools","database.js")){
   return {startDomain(_db,_name,initialize){const ready=Promise.resolve().then(initialize);return {whenReady:()=>ready};},monitorPhysicalSize(){}};
  }
  if(["socket.io-client","socket.io","electron-store","pdf-to-printer","ipp","electron-log","child_process","node:child_process","net","node:net","http","https","node:http","node:https"].includes(request))return deny("module "+request);
  if(Object.hasOwn(doubles,request) && parent?.filename===path.join(root,"src","console-ipc.js"))return doubles[request];
  return load.call(this,request,parent,...rest);
 };
 try{
  const db=loadIsolatedDb(path.join(root,"tools","database.js"),electron,fixture);
  const store=require(path.join(root,"src","software-log-store.js"));
  require(path.join(root,"src","console-ipc.js")).registerConsoleIpc();return {db,store,blocked};
 }finally{Module._load=load;}
}
const all=(db,sql,args=[])=>new Promise((yes,no)=>db.all(sql,args,(e,r)=>e?no(e):yes(r)));
const run=(db,sql,args=[])=>new Promise((yes,no)=>db.run(sql,args,function(e){e?no(e):yes(this.changes);}));
const close=db=>new Promise((yes,no)=>db.close(e=>e?no(e):yes()));
async function seed(db,n=100000){
 if(db.whenSoftwareReady)await Promise.all([db.whenPrintReady(),db.whenSoftwareReady()]);
 assert.ok(n>=100&&n<=100000);const c="WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<"+n+") ";
 await run(db,"BEGIN");
 try{
 await run(db,c+"INSERT INTO print_logs(timestamp,socketId,clientType,printer,templateId,data,pageNum,status,errorMessage,rePrintAble) SELECT datetime('2026-07-21',printf('+%d days',(i-1)%4),printf('+%d seconds',(i/40)%60)),'fixture',CASE WHEN i%2 THEN 'local' ELSE 'transit' END,CASE WHEN i%113=0 THEN '长打印机名-'||hex(zeroblob(60)) ELSE 'Fixture-01' END,CASE WHEN i<4 THEN 'RARE-3' ELSE 'Template-'||(i%58) END,CASE WHEN i%5=0 THEN '{}' ELSE '{\"html\":\"<p>Synthetic</p>\"}' END,1,CASE WHEN i%3=0 THEN 'failed' ELSE 'success' END,CASE WHEN i%3=0 THEN '合成错误：'||hex(zeroblob(28)) ELSE '' END,CASE WHEN i%5=0 THEN 0 ELSE 1 END FROM n");
 await run(db,c+"INSERT INTO software_logs(day,ts,level,msg) SELECT date('2026-07-21',printf('+%d days',(i-1)%4)),datetime('2026-07-21',printf('+%d days',(i-1)%4),printf('+%d seconds',(i/40)%60)),CASE i%6 WHEN 0 THEN 'silly' WHEN 1 THEN 'error' WHEN 2 THEN 'warn' WHEN 3 THEN 'info' WHEN 4 THEN 'verbose' ELSE 'debug' END,CASE WHEN i=1 THEN '唯一历史 hit-FIRST a < b lt' WHEN i%113=0 THEN '长堆栈 & < > 中文 % _ '||char(92)||char(10)||hex(zeroblob(1600)) ELSE '事件-'||i||' 示例文本 100%_完成' END FROM n");
 await run(db,"COMMIT");
 }catch(e){await run(db,"ROLLBACK");throw e;}
 const counts=await all(db,"SELECT (SELECT COUNT(*) FROM print_logs) p,(SELECT COUNT(*) FROM software_logs) s");assert.deepEqual(counts,[{p:n,s:n}]);return counts[0];
}
module.exports={business,seed,all,run,close,ROOT};
