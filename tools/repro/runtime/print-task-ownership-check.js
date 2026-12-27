"use strict";
// Fully synthetic. No real Electron, host printing, socket, store, network, customer data or database module.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict"),{EventEmitter}=require("node:events");
const {DatabaseSync}=require("node:sqlite"),TaskRunner=require("concurrent-tasks"),ts=require("typescript");
const root=path.resolve(__dirname,"../../.."),read=p=>fs.readFileSync(path.join(root,p),"utf8");
const cap=require(path.join(root,"src/reprint-capability")),replay=require(path.join(root,"src/reprint-service"));
const captures=[],logs=[],responses=[],windows=[],loads=[],images=[],templates=[],jobs=[],timers=new Map(),mem=new Map(),files=[],deferredWrites=[];
let seq=0,timerId=0,blockWrite=false,queueNotify=[], maxActive={print:0,render:0}, maxBeforeRelease={print:0,render:0};
const tick=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
const timerApi={setTimeout(fn,ms){const id=++timerId;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id)}};
function only(map){return k=>{if(Object.hasOwn(map,k))return map[k];throw Error("Denied unmocked dependency: "+k);};}
const safeErrors=[]; const fakeConsole={log(){},warn(){},error(...args){safeErrors.push(args)}};
const glob={PRINT_WINDOW:null,RENDER_WINDOW:null,PRINT_RUNNER:new TaskRunner({concurrency:1}),RENDER_RUNNER:new TaskRunner({concurrency:1}),PRINT_RUNNER_DONE:{},RENDER_RUNNER_DONE:{},
 SOCKET_CLIENT:null,SOCKET_SERVER:{sockets:{sockets:new Map([["socket-A",{id:"socket-A",emit:(e,p)=>responses.push([e,p])}]])}}};
const ctxBase={...glob,global:glob,console:fakeConsole,queueMicrotask,Buffer,setTimeout,clearTimeout};
function mod(name,map,context={},source=read(name)){let module={exports:{}};vm.runInNewContext(source,{...ctxBase,...context,require:only(map),module,exports:module.exports,__dirname:path.join(root,path.dirname(name))},{filename:name});return module.exports;}
const ipcMain=new EventEmitter(),electron={ipcMain,app:{isPackaged:true},screen:{}};
const {dispatchQueued,claimTask}=mod("src/print-task-lease.js",{});
const leases={dispatchQueued:opts=>dispatchQueued({...opts,timers:timerApi}),claimTask,socketFor:d=>glob.SOCKET_SERVER.sockets.sockets.get(d.socketId)};
const fmt=require(path.join(root,"src/print-page-size")), submit=require(path.join(root,"src/print-submit"));
const uuid={v7:()=>"task-"+(++seq)},store={get:k=>k==="rePrint"?true:null},utils={store,getCurrentPrintStatusByName(){}};
const fakeFs={existsSync:f=>mem.has(f),mkdirSync(){},writeFileSync(f,b){mem.set(f,b);},unlinkSync(f){mem.delete(f);},unlink(f,cb){mem.delete(f);cb(null);},
 writeFile(f,b,cb){const go=()=>{mem.set(f,b);cb(null);};blockWrite?deferredWrites.push(go):go();}};
const fakePdf=mod("src/pdf-print.js",{"pdf-to-printer":{print:(f,o)=>{
 files.push({content:mem.get(f).toString(),printer:o.printer,copies:o.copies,taskId:o.taskId});
 if(o.printer==="EXTERNAL-REJECT")return Promise.reject(Error("FAKE_SENSITIVE_DRIVER_ARGUMENT"));
 if(o.printer==="EXTERNAL-THROW")throw Error("FAKE_SENSITIVE_DRIVER_ARGUMENT");
 return Promise.resolve();
}},
 "unix-print":{},"path":path,"fs":fakeFs,"os":{tmpdir:()=>"SYNTHETIC"},"dns":{},"win32-pdf-printer":{getPaperSizeInfoAll(){return[];}},
 "../tools/utils":utils,"./print-page-size":fmt,dayjs:()=>({format:()=>"test"}),uuid},{process:{platform:"win32"},Uint8Array});
const writer=mod("src/print-log-writer.js",{"./reprint-capability":cap,"../tools/log-retention":require(path.join(root,"tools/log-retention")),"../tools/database":{whenPrintReady:()=>Promise.resolve(),run:(q,params,cb)=>{logs.push(params);cb?.(null)}}});
const common={"electron":electron,path,fs:fakeFs,"../tools/utils":utils,"./print-log-writer":writer,"./print-task-lease":leases,
 "./print-submit":submit,"./print-page-size":fmt,"./asset-url":{getFileAssetUrl:()=>"/test/print",getAssetUrl:()=>"/test/render"},
 "./printer-status":{formatPrinterStatus:()=>"failed"},"./printer-readiness-resolver":{resolvePrinterReadiness:async({data})=>{if(data.printer==="THROW")throw Error("synthetic readiness rejection");return{readiness:{ready:true},deviceName:data.printer}}}};
const templateJs=ts.transpileModule(read("src/renderer/app/windows/render/main.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function makeHtml(mark,n,slow=false){return '<article data-m="'+mark+'">'+Array(n).fill('<div class="hiprint-printPaper">x</div>').join('')+(slow?'<img src="https://synthetic.invalid/image">':'')+'</article>';}
function makeDom(){
 let content="";
 const elem={get children(){return content.includes("<")?[{}]:[]},get textContent(){return content.replace(/<[^>]*>/g,"");},
 get innerHTML(){return content},get firstElementChild(){return null},replaceChildren(...s){content=s.join("");},querySelectorAll(q){return doc.querySelectorAll(q);}};
 const doc={getElementById:()=>elem,createElement(){return {set innerHTML(s){this.content={childNodes:[s],querySelectorAll:()=>[]}}};},
 querySelectorAll(q){if(q==="img")return content.includes("<img")?[{getAttribute:k=>k==="src"?"fixture://image":""}]:[];
 return Array((content.match(/hiprint-printPaper/g)||[]).length).fill({});}};
 return {doc,elem,mark:()=>/data-m="([^"]+)"/.exec(content)?.[1]};
}
electron.BrowserWindow=class extends EventEmitter{
 constructor(){super();windows.push(this);this.dom=makeDom();this.w=new EventEmitter();this.webContents=this.w;
  this.w.loadURL=async url=>{const c={};const bridge={on:(ch,fn)=>{c[ch]=fn;},send:(ch,p)=>ipcMain.emit(ch,{sender:this.w},p)};
   this.w.send=(ch,p)=>{const key=ch==="print-new"?"print":"render",map=ch==="print-new"?glob.PRINT_RUNNER_DONE:glob.RENDER_RUNNER_DONE; maxActive[key]=Math.max(maxActive[key],Object.keys(map).length); this.task=p;jobs.push([p.taskId,ch]);return c[ch](p);};
   const window={hiprintPrintSanitizer:{sanitizePrintFragment(){}},hiprintRender:bridge};
   const globals={window,document:this.dom.doc,bwipjs:{toSVG(){}},crypto:{randomUUID:()=>"template-id"},console:fakeConsole,setTimeout:f=>queueMicrotask(f)};
   if(url.endsWith("render")){
    mod("src/renderer/app/windows/render/main.ts",{"./globals-setup":{},"@/shared/bridge":{requireBridge:v=>v},
      "@amdosion/vue3-print/print":{getPrintHtml:(t,o)=>{templates.push([t,o]);return makeHtml(o.data.mark,t.panels.length);}}},globals,templateJs);
   }else{
    window.hiprintPrint={onPrintNew:f=>{c["print-new"]=f;},done:p=>{this.reply=p;ipcMain.emit("do",{sender:this.w},p);}};
    vm.runInNewContext(read("assets/print-window.js"),{...globals,Image:class{constructor(){images.push(this);}}});
   }
  };
  this.w.print=(opts,rawCb)=>{
   assert.equal(this.inflight||0,0,"same window already has an unfinished host submission");
   this.inflight=1;
   const key=this===glob.PRINT_WINDOW?"print":"render";
   maxBeforeRelease[key]=Math.max(maxBeforeRelease[key],this.inflight);
   const cb=(...args)=>{this.inflight=0;return rawCb(...args)};
   captures.push({id:this.task.taskId,mark:this.dom.mark(),printer:opts.deviceName,copies:opts.copies,pages:this.dom.doc.querySelectorAll(".hiprint-printPaper").length,opts,owner:this,cb});};
  this.w.printToPDF=async opts=>Buffer.from("%PDF-1.5:"+this.dom.mark()+"\n%%EOF\n");
  this.w.executeJavaScript=async()=>null;
 }
 isDestroyed(){return !!this.dead;} destroy(){if(this.dead)return;this.dead=true;this.w.emit("destroyed");this.emit("closed");}
};
const host=mod("src/print.js",{...common,os:{tmpdir:()=>"SYNTHETIC"},"./pdf-print":fakePdf,uuid});
const render=mod("src/render.js",{...common,jimp:{},dayjs:()=>({})});
const us=read("tools/utils.js"),slice=us.slice(us.indexOf("function queueWindowTask"),us.indexOf("function bindRenderTaskHandlers"));
const queue=mod("tools/utils.js",{"../src/print-task-lease":leases,"../src/render":render,"../src/print":host,"../src/print-log-writer":writer},
 {uuidv7:uuid.v7,getAppWindow:()=>({webContents:{send:(c,b)=>queueNotify.push(b)}})},slice+"\nmodule.exports={enqueuePrintTask,enqueueRenderTask};");Object.assign(utils,queue);
const row=(html,n=2)=>({id:42,rePrintAble:1,printer:"PRN-B",data:JSON.stringify({html,copies:n,printer:"OLD",socketId:"socket-A",replyId:"old-reply",taskId:"OLD",clientType:"transit"})});
const play=r=>replay.queueReplayRow(r,utils),accept=async cb=>{cb(true);await tick();};
const db=new DatabaseSync(":memory:");db.exec("CREATE TABLE t(data TEXT,rePrintAble INTEGER,status TEXT)");
function checkCapability(data,expected,flag=1,status="success"){
 const v=typeof data==="string"?data:JSON.stringify(data);
 db.exec("DELETE FROM t");db.prepare("insert into t(data,rePrintAble,status) values (?,?,?)").run(v??null,flag,status);
 const sql=db.prepare("SELECT "+cap.replayCodeSql+" AS c FROM t").get().c;
 assert.equal(sql,expected);assert.equal(cap.inspectReplayRow({data:v,rePrintAble:flag,status}).code,expected);
}
(async()=>{
 await host();await render();
 const a=queue.enqueuePrintTask({pageNum:999,html:makeHtml("A",2,true),copies:3,printer:"PRN-A",replyId:"A"},"socket-A","local");
 const b=play({...row(makeHtml("B",1)),data:JSON.stringify({type:" HTML ",html:makeHtml("B",1),copies:2})}), b2=play(row(makeHtml("B2",3),4));
 assert(b.ok&&b2.ok&&b.taskId!==b2.taskId);await tick();assert.equal(captures.length,0);assert.equal(jobs.length,1);
 images.shift().onload();await tick();assert.equal(captures.length,1);
 let imgJob=captures[0];ipcMain.emit("do",{sender:new EventEmitter()},{taskId:a,pageNum:99});ipcMain.emit("do",{sender:imgJob.owner.w},{taskId:a,pageNum:2});await tick();assert.equal(captures.length,1);
 await accept(imgJob.cb);assert.equal(captures.length,2);await accept(captures[1].cb);await accept(captures[2].cb);
 assert.deepEqual(captures.map(x=>[x.id,x.mark,x.printer,x.copies,x.pages]),[[a,"A","PRN-A",3,2],[b.taskId,"B","PRN-B",2,1],[b2.taskId,"B2","PRN-B",4,3]]);
 assert.deepEqual(logs.map(l=>l[5]),[2,1,3]);assert.equal(responses.length,1);assert.equal(logs[1][0],null);
 const f=queue.enqueuePrintTask({html:makeHtml("F",1),printer:"P"});const c=play(row(makeHtml("C",2)));
 await tick();captures.at(-1).cb(false,"fixture failure");await tick();assert.equal(captures.at(-1).id,c.taskId);await accept(captures.at(-1).cb);
 const old=queue.enqueuePrintTask({html:makeHtml("LATE",1,true),printer:"One"});const after=play(row(makeHtml("AFTER",1)));await tick();
 const oldWin=glob.PRINT_WINDOW,lateImage=images.shift();[...timers.values()][0]();await tick();assert.notEqual(glob.PRINT_WINDOW,oldWin);assert.equal(captures.at(-1).id,after.taskId);
 const num=captures.length;lateImage.onload();await tick();assert.equal(captures.length,num);assert.equal(Object.keys(glob.PRINT_RUNNER_DONE).length,1);await accept(captures.at(-1).cb);
 const oldSubmitted=play(row(makeHtml("NATIVE",1))),after2=play(row(makeHtml("SAFE",1)));await tick();const oldCb=captures.at(-1).cb;
 [...timers.values()][0]();await tick();assert.equal(captures.at(-1).id,after2.taskId);oldCb(true);oldCb(false,"late");await tick();
 assert(logs.some(l=>JSON.parse(l[4]).taskId===oldSubmitted.taskId&&l[6]==="unknown"&&l[7]===0&&l[8].includes("结果未知")));await accept(captures.at(-1).cb);
 const killed=play(row(makeHtml("DESTROY",1,true)));await tick();glob.PRINT_WINDOW.destroy();await tick();
 const rejected=queue.enqueuePrintTask({html:makeHtml("ERR",1),printer:"THROW"});await tick();assert(logs.some(l=>JSON.parse(l[4]).taskId===rejected&&l[6]==="failed"));
 const t=play({id:5,rePrintAble:1,printer:"TPL",data:JSON.stringify({type:" Print ",template:JSON.stringify({panels:[{},{}]}),data:{mark:"TMPL"},copies:9})});
 await tick();assert.equal(captures.at(-1).id,t.taskId);assert.deepEqual([captures.at(-1).mark,captures.at(-1).pages,captures.at(-1).copies],["TMPL",2,9]);
 assert.equal(jobs.at(-1)[1],"print");assert.equal(templates.length,1);await accept(captures.at(-1).cb);
 const p=play({id:9,printer:"GENERATED",data:JSON.stringify({type:" PDF ",html:makeHtml("PDF",2),copies:4})});await tick();
 const bytes=Buffer.from("%PDF-1.5\n\0synthetic bytes\n%%EOF\n");
 const blob={id:9,printer:"BLOB",data:JSON.stringify({type:" BLOB_PDF ",pdf_blob:bytes,copies:6})};const bf=play(blob);await tick();
 assert.deepEqual(files.map(r=>[r.taskId,r.printer,r.copies,r.content]),[[p.taskId,"GENERATED",4,"%PDF-1.5:PDF\n%%EOF\n"],[bf.taskId,"BLOB",6,bytes.toString()]]);
 assert.equal(logs.at(-1)[5],null);assert(!logs.at(-1)[4].includes("synthetic bytes"));assert.equal(logs.at(-1)[7],0);assert.equal(JSON.parse(logs.at(-1)[4]).pdf_blob,"[omitted]");
 blockWrite=true;const stale=play(blob);await tick();assert.equal(deferredWrites.length,1);[...timers.values()][0]();await tick();deferredWrites.shift()();await tick();assert.equal(files.length,2);blockWrite=false;
 const uncertain=[];
 for (const printer of ["EXTERNAL-REJECT","EXTERNAL-THROW"]){
   const r=play({id:7,printer,data:JSON.stringify({type:" PDF ",html:makeHtml("PDF-ERROR",1)})});
   assert(r.ok); await tick();
   const latest=logs.at(-1);
   assert.equal(JSON.parse(latest[4]).taskId,r.taskId);
   assert.equal(latest[6],"unknown");assert.equal(latest[7],0);
   assert(!latest[8].includes("FAKE_SENSITIVE_DRIVER_ARGUMENT"));
   checkCapability(latest[4],"OUTCOME_UNKNOWN",latest[7],latest[6]);
   assert.equal(play({id:7,data:latest[4],status:latest[6],rePrintAble:latest[7]}).code,"OUTCOME_UNKNOWN");
   uncertain.push({printer,status:latest[6],rePrintAble:latest[7]});
 }
 const beforeMissing=files.length;
 const absent=queue.enqueuePrintTask({type:"url_pdf",pdf_path:"fixture-missing-no-network",printer:"MISSING"});
 await tick();assert.equal(files.length,beforeMissing);assert.equal(JSON.parse(logs.at(-1)[4]).taskId,absent);
 assert.equal(logs.at(-1)[6],"failed");
 assert.equal(mem.size,0);assert.equal(timers.size,0);assert.equal(Object.keys(glob.PRINT_RUNNER_DONE).length,0);assert.equal(Object.keys(glob.RENDER_RUNNER_DONE).length,0);
 // A synchronous dispatch failure must not wedge the real concurrent-tasks FIFO.
 const errRunner=new TaskRunner({concurrency:1});let failCount=0;let m={};
 dispatchQueued({runner:errRunner,doneMap:m,payload:{taskId:"sync-fail"},channel:"x",open(){throw Error("sync");},timers:timerApi,onFailure(){failCount++}});
 await tick();assert.equal(failCount,1);assert.equal(errRunner.tasks.running,0);assert.equal(errRunner.isBusy(),false);
 // An unavailable status/DB callback must not escape the timer/event emitter.
 const failingReporter=new TaskRunner({concurrency:1});const failureMap={};let reporterCalls=0;
 dispatchQueued({runner:failingReporter,doneMap:failureMap,payload:{taskId:"failure-reporter"},channel:"x",
   open(){const w=new electron.BrowserWindow();w.webContents.send=()=>{};return w;},timers:timerApi,onFailure(){reporterCalls++;throw Error("PRIVATE_FIXTURE_PAYLOAD");}});
 assert.doesNotThrow(()=>[...timers.values()][0]());
 await tick();assert.equal(reporterCalls,1);assert.equal(failingReporter.tasks.running,0);
 assert.equal(failingReporter.isBusy(),false);assert.equal(Object.keys(failureMap).length,0);
 assert.deepEqual(safeErrors.map(a=>Array.from(a)),[["Print task failure notification could not be delivered"]]);
 const noopJobs=jobs.length;
 const invalid=[["bad json","INVALID_DATA"],[{}, "NO_HTML"],[{type:"blob_pdf"},"NO_PDF"],[{type:"blob_pdf",pdf_blob:"[omitted]"},"NO_PDF"],
 [{type:"blob_pdf",pdf_blob:{type:"Buffer",data:[1,2,3]}},"NO_PDF"],[{type:"url_pdf",pdf_path:"fixture-only"},"PDF_REFERENCE"],[{type:"unknown",html:"x"},"UNSUPPORTED"],
 [{type:"html",html:"[omitted]"},"NO_HTML"],[{template:"{"},"BAD_TEMPLATE"],[{template:{panels:[]}},"BAD_TEMPLATE"],[{template:{panels:[2]}},"BAD_TEMPLATE"],[{html:"hi",rePrintAble:0},"DISABLED"]];
 for(const [d,code] of invalid){checkCapability(d,code);assert.equal(play({id:1,data:typeof d==="string"?d:JSON.stringify(d)}).code,code);}
 checkCapability({html:"x"},"OUTCOME_UNKNOWN",1,"unknown");assert.equal(play({...row("x"),status:"unknown"}).code,"OUTCOME_UNKNOWN");
 checkCapability({type:" BLOB_PDF ",pdf_blob:bytes},"READY");
 checkCapability({type:" HTML ",html:"x"},"READY");checkCapability({type:" PDF ",html:"x"},"READY");
 checkCapability({type:" Print ",template:{panels:[{}]}},"READY");checkCapability({html:"x"},"DISABLED",0);checkCapability({template:{panels:[{}]}},"READY");checkCapability({type:"pdf",html:"x"},"READY");
 assert.equal(play(null).code,"NOT_FOUND");assert.equal(replay.queueReplayRow(row("x"),{...utils,store:{get:()=>false}}).code,"OFF");assert.equal(jobs.length,noopJobs);
 for(const w of windows){assert.equal(w.w.listenerCount("destroyed"),0);assert.equal(w.w.listenerCount("render-process-gone"),0);}
 assert.deepEqual(maxActive,{print:1,render:1});assert.deepEqual(maxBeforeRelease,{print:1,render:1});
 for(const r of [glob.PRINT_RUNNER,glob.RENDER_RUNNER]){assert.equal(r.tasks.running,0);assert.equal(r.tasks.completed,r.tasks.total);}
 console.log(JSON.stringify({verdict:"PASS",captures:captures.map(({id,mark,printer,copies,pages})=>({id,mark,printer,copies,pages})),pdfCaptures:files.map(({taskId,printer,copies})=>({taskId,printer,copies})),
  crossReview:{normalizedTypes:[" HTML "," PDF "," BLOB_PDF "," Print "],externalDriverFailures:uncertain,noFileStatus:"failed",failureReporterEscaped:false},maxActiveLeasesPerLane:maxActive,maxNativeUnsettledOnOneWindow:maxBeforeRelease,callbacksRemaining:0,tempFilesRemaining:mem.size,queueTotals:[glob.PRINT_RUNNER.tasks.total,glob.RENDER_RUNNER.tasks.total],rejectedCases:invalid.length+3,realPrints:0,realSockets:0,network:0,sqlite:":memory:"},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
