"use strict";
// Standalone: ONLY a unique new tmp folder + synthetic SQLite database. Refuse real module loads.
const assert=require("node:assert/strict"), fs=require("node:fs"),path=require("node:path"),os=require("node:os"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite"), sqlite3=require("sqlite3"), ts=require("typescript");
const {performance}=require("node:perf_hooks");
const root=path.resolve(__dirname,"../../.."), temp=fs.mkdtempSync(path.join(os.tmpdir(),"hiprint-query-test-")), filename=path.join(temp,"synthetic.sqlite");
const rep={isolation:"fresh mkdtemp file; production sqlite3 main handlers; synthetic data only; no app startup or printing",sqlite:sqlite3.VERSION,node:process.version,checks:{}};
const control=new DatabaseSync(filename);let db,ro;
control.exec("CREATE TABLE print_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp TEXT DEFAULT CURRENT_TIMESTAMP,socketId TEXT,clientType TEXT,printer TEXT,templateId TEXT,data TEXT,pageNum INTEGER,status TEXT,rePrintAble INTEGER,errorMessage TEXT); CREATE INDEX idx_print_logs_timestamp_id ON print_logs(timestamp DESC,id DESC);CREATE INDEX idx_print_logs_template_timestamp_id ON print_logs(templateId,timestamp DESC,id DESC)");
const add=control.prepare("INSERT INTO print_logs(timestamp,clientType,printer,templateId,data,pageNum,status,rePrintAble) VALUES(?,?,?,?,?,?,?,?)");
const common='{"html":"<p>synthetic</p>"}';function seed(date,failed=false,body=common){return add.run(date,"local","FAKE-PRINTER","TEST",body,1,failed?"failed":"success",1)}
function conn(mode){return new Promise((resolve,reject)=>{const d=new sqlite3.Database(filename,mode,e=>{if(e)return reject(e);d.whenPrintReady=()=>Promise.resolve();d.configure("busyTimeout",100);resolve(d)})})}
function loadCode(file,imports){const m={exports:{}};vm.runInNewContext(fs.readFileSync(file,"utf8"),{module:m,exports:m.exports,require:n=>{if(n in imports)return imports[n];throw Error("real module blocked: "+n)},console},{filename:file});return m.exports}
const modelFile=path.join(root,"src/renderer/app/windows/console/views/print-log-table-model.ts"),m={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(modelFile,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,{module:m,exports:m.exports,require:n=>{assert.equal(n,"dayjs");return require(n)}});
const model=m.exports;
const request=(f={},p=1,size=20)=>model.buildPrintLogsRequest({startTime:"",endTime:"",clientType:"",status:"",...f},p,size,{});
let queued=0;const realReplay=require(path.join(root,"src/reprint-service")).queueReplayRow;
function makeRuntime(connection){
 const handlers=new Map,oldHandlers=new Map;const mainFrame={url:"app://bundle/console.html#/print-log"};
 const sender={mainFrame};const ev={sender,senderFrame:mainFrame};const win={isDestroyed:()=>false,webContents:sender};let reprintEnabled=true;
 const host={store:{get:()=>reprintEnabled},enqueuePrintTask:p=>{assert.equal(p.printer,"FAKE-PRINTER");queued++;return "synthetic-no-print"},enqueueRenderTask:()=>{throw Error("not a template")}};
 const imports={"electron":{ipcMain:{on:(n,h)=>oldHandlers.set(n,h),removeAllListeners:n=>oldHandlers.delete(n),removeHandler:n=>handlers.delete(n),handle:(n,h)=>handlers.set(n,h)}},"node:fs":fs,"path":path,
 "./asset-url":{getAssetUrl:()=>"app://bundle/console.html"},"../tools/utils":host,"../tools/database":connection,"./print-log-store":require(path.join(root,"src/print-log-store")),"./software-log-store":{},"./helper":{},"./app-window":{getAppWindow:()=>win},"./reprint-service":{queueReplayRow:r=>realReplay(r,host)}};
 loadCode(path.join(root,"src/console-ipc.js"),imports).registerConsoleIpc();
 assert(!oldHandlers.has("clear-logs")&&!oldHandlers.has("reprint")&&!oldHandlers.has("request-logs"));
 return {call:(name,payload,context=ev)=>handlers.get("print-log:"+name)(context,payload),ev,setReprint:v=>{reprintEnabled=v;}};
}
const eq=(got,want)=>assert.deepEqual(JSON.parse(JSON.stringify(got)),want);
const assertOK=o=>{assert.equal(o.ok,true,o.error);return o},fail=o=>{assert.equal(o.ok,false);assert(o.error);return o.error};
async function main(){
 db=await conn(sqlite3.OPEN_READWRITE);ro=await conn(sqlite3.OPEN_READONLY);
 const runtime=makeRuntime(db),{call,ev}=runtime;
 for(let id=1;id<=100;id++)seed(id===1?"2026-07-21 02:25:59":id===2?"2026-07-21 10:25:00":id===3?"2026-07-21 02:26:00":"2026-07-20 23:59:59",id<=3,id===2?'{"type":"blob_pdf","pdf_blob":"[omitted]"}':id===3?"not-json":common);
 process.env.TZ="Asia/Shanghai";
 const query=async(f,p,sz)=>assertOK(await call("query",request(f,p,sz)));
 const match=await query({startTime:"2026-07-21T10:25",endTime:"2026-07-21T10:25"});
 eq(match.rows.map(r=>r.id),[1]);assert.equal(match.total,1);assert.equal(model.formatPrintLogTime(match.rows[0].timestamp),"2026/07/21 10:25:59");
 assert.equal((await query({startTime:"2026-07-21T10:26"})).total,2);
 assert.equal((await query({endTime:"2026-07-21T10:25"})).total,98);
 assert.equal((await query({startTime:"2026-07-21T10:25",endTime:"2026-07-21T10:25",status:"success"})).total,0);
 assert.throws(()=>request({startTime:"2026-07-22T12:00",endTime:"2026-07-21T12:00"}));
 assert.throws(()=>request({endTime:"2026-02-30T12:00"}));
 fail(await call("query",{condition:"wrong",params:[]}));
 fail(await call("query",{condition:["timestamp <= ?"],params:["bad timestamp"]}));
 rep.checks.utc8={id:match.rows[0].id,display:model.formatPrintLogTime(match.rows[0].timestamp),startOnly:2,endOnly:98,combinedZero:true};
 process.env.TZ="UTC";assert.equal((await query({endTime:"2026-07-21T02:25"})).total,98);assert.equal(model.formatPrintLogTime(match.rows[0].timestamp),"2026/07/21 02:25:59");
 process.env.TZ="America/Los_Angeles";assert.throws(()=>request({startTime:"2026-03-08T02:15"}));assert.equal(model.isRepeatedPrintTime("2026-11-01T01:30"),true);
 eq(request({startTime:"2026-11-01T01:30",endTime:"2026-11-01T01:30",endFold:"late"}).params,["2026-11-01 08:30:00","2026-11-01 09:30:59"]);
 for(const s of ["2026-11-01 08:30:10","2026-11-01 09:30:10"])seed(s);const f={startTime:"2026-11-01T01:30",endTime:"2026-11-01T01:30"};
 assert.equal((await query(f)).total,1);eq((await query({...f,startFold:"late",endFold:"late"})).rows.map(r=>r.id),[102]);assert.equal((await query({...f,endFold:"late"})).total,2);
 assert.equal((await query({startTime:"2026-10-31T23:59",endTime:"2026-11-02T00:01"})).total,2);
 control.prepare("DELETE FROM print_logs WHERE id>?").run(100);
 rep.checks.utcDst="UTC wall time correct; spring gap rejected; repeated hour selectable early/late; overnight boundaries validated in real SQLite";
 const filtered=await query({status:"failed"},5);assert.equal(filtered.total,3);assert.equal(filtered.currentPage,1);assert.equal(filtered.rows.length,3);assert(!filtered.rows.some(r=>"data" in r||"socketId" in r||"__total" in r));
 eq(filtered.rows.map(r=>r.replayCode),["NO_PDF","INVALID_DATA","READY"]);
 const empty=await query({status:"other"},5);eq([empty.total,empty.currentPage,empty.rows.length],[0,1,0]);
 control.prepare("UPDATE print_logs SET status=? WHERE id=?").run("unknown",4);
 const unknown=await query({status:"unknown"});assert.equal(unknown.rows.length,1);assert.equal(unknown.rows[0].rePrintAble,0);assert.equal(unknown.rows[0].replayCode,"OUTCOME_UNKNOWN");fail(await call("reprint",4));assert.equal(queued,0);
 rep.checks.unknown="unconfirmed physical result displayed separately; row metadata, query filter & real server-side replay reject";
 const last=await query({},5);assert.equal(last.currentPage,5);assert.equal(last.rows.length,20);
 let scope=assertOK(await call("count"));eq([scope.total,scope.maxId],[100,100]);
 fail(await call("query",request(),{sender:{},senderFrame:ev.senderFrame}));
 fail(await call("clear",scope,{sender:ev.sender,senderFrame:{url:"app://bundle/console.html"}}));
 assert.equal(control.prepare("SELECT count(*) n FROM print_logs").get().n,100); // cancel simply does not invoke clear.
 seed("2026-07-22 00:00:00");control.prepare("DELETE FROM print_logs WHERE id=?").run(100);
 const stale=fail(await call("clear",scope));assert.equal(control.prepare("SELECT count(*) n FROM print_logs").get().n,100);
 const utilFile=fs.readFileSync(path.join(root,"tools/utils.js"),"utf8");
 const func=utilFile.slice(utilFile.indexOf("const SQLITE_MAX_VARIABLE_NUMBER"),utilFile.indexOf("function withReplyId"));
 const so={exports:{}};vm.runInNewContext(func+"\nmodule.exports=queryPrintStatus",{module:so,db,Buffer,require:k=>{assert.equal(k,"../src/reprint-capability");return require(path.join(root,"src/reprint-capability"))}});
 const socket=ids=>new Promise((yes,no)=>so.exports(ids,yes,no));
 const sr=await socket(["TEST"]);assert.equal(sr.length,100);assert(!sr.some(r=>"data" in r));assert.equal(sr.find(r=>r.id===2).rePrintAble,0);assert.equal(sr.find(r=>r.id===1).rePrintAble,1);assert.equal(sr.find(r=>r.id===1).timestamp,"2026-07-21 02:25:59");assert.equal((await socket([])).length,20);assert.equal((await socket(["unknown"])).length,0);await assert.rejects(()=>socket(Array(1000).fill("TEST")));await assert.rejects(()=>socket("TEST"));await assert.rejects(()=>socket([null]));
 control.exec("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<201) INSERT INTO print_logs(templateId,status,data,errorMessage) SELECT 'LIMIT-TEST','failed','{}','' FROM n");
 await assert.rejects(()=>socket(["LIMIT-TEST"]),/超过安全上限/);
 control.exec("DELETE FROM print_logs WHERE templateId='LIMIT-TEST'");
 control.exec("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50) INSERT INTO print_logs(templateId,status,data,errorMessage) SELECT 'BYTE-TEST','failed','{}',hex(zeroblob(4096)) FROM n");
 await assert.rejects(()=>socket(["BYTE-TEST"]),/超过安全上限/);
 control.exec("DELETE FROM print_logs WHERE templateId='BYTE-TEST'");
 rep.checks.socket="actual queryPrintStatus; UTC, legacy latest20 and shape; bound 999 request IDs, filtered SQL limit+1 and 256KiB fail closed; malformed rejects; replay eligibility agrees with console";
 const readonly=makeRuntime(ro);const rScope=assertOK(await readonly.call("count"));
 const roMessage=fail(await readonly.call("clear",rScope));assert.match(roMessage,/readonly/i);
 scope=assertOK(await call("count"));
 let lockMessage;await withExternalWriterLock(filename,async()=>{lockMessage=fail(await call("clear",scope));assert.match(lockMessage,/locked|busy/i)});
 assert.equal(control.prepare("SELECT count(*) n FROM print_logs").get().n,100);
 assertOK(await call("reprint",1));assert.equal(queued,1);fail(await call("reprint",2));fail(await call("reprint",3));fail(await call("reprint",999));runtime.setReprint(false);fail(await call("reprint",1));assert.equal(queued,1);
 scope=assertOK(await call("count"));let [first,repeated]=await Promise.all([call("clear",scope),call("clear",scope)]);assert.equal(assertOK(first).affected,100);fail(repeated);assert.equal((await query({})).total,0);
 rep.checks.paging={shrink:[filtered.currentPage,filtered.total,filtered.rows.length],unfilteredPage:last.currentPage,emptyRows:0};
 rep.checks.clear={cancelRemaining:100,sameCountSwappedId:stale,readonly:roMessage,lock:lockMessage,firstAffected:first.affected,duplicateDenied:true,finalTotal:0};
 rep.checks.replay="row status, absent id, disabled setting, printer preserved; only injected test queue called (once)";
 rep.checks.vueLifecycle=await require("./print-log-view-race-fixture")(root,model,call,seed,control);
 await perf(call);
}
// A lock owned by a distinct process works on POSIX as well as Windows; two SQLite
// implementations loaded into the same process are not independent OS lock owners.
async function withExternalWriterLock(file,action){
 const {spawn}=require("node:child_process");
 const childCode="const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('BEGIN IMMEDIATE');let done=false;function stop(){if(done)return;done=true;d.exec('ROLLBACK');d.close();if(process.connected)process.disconnect();}process.once('message',stop);process.once('disconnect',stop);process.send('locked');";
 const p=spawn(process.execPath,["-e",childCode,file],{windowsHide:true,stdio:["ignore","ignore","ignore","ipc"]});
 const ended=new Promise(resolve=>p.once("exit",(code,signal)=>resolve({code,signal})));
 let timer;try{
   await Promise.race([new Promise((yes,no)=>{p.once("error",no);p.once("message",v=>v==="locked"?yes():no(Error("unexpected lock message")));}),ended.then(()=>{throw Error("lock helper exited before holding lock")}),new Promise((_,no)=>{timer=setTimeout(()=>no(Error("synthetic lock helper timeout")),5000);})]);
   return await action();
 }finally{
   clearTimeout(timer);if(p.connected)p.send("release",()=>{});
   const stopTimer=setTimeout(()=>{if(p.exitCode===null)p.kill();},2500);
   try{await ended;}finally{clearTimeout(stopTimer);}
 }
}
async function perf(call){
 control.exec("BEGIN");for(let i=0;i<100000;i++)seed("2026-07-"+String(1+(i%28)).padStart(2,"0")+" "+String(i%24).padStart(2,"0")+":30:00",i%7===0,i%1000===0?JSON.stringify({html:"synthetic："+("示例".repeat(1024))}):common);control.exec("COMMIT");
 const variants=[["first",request({},1)],["page",request({},500,100)],["filtered",request({status:"failed"},8)]];
 const summary=x=>{x.sort((a,b)=>a-b);return {medianMs:+((x[9]+x[10])/2).toFixed(3),p95Ms:+x[18].toFixed(3)}};
 rep.perf={rows:100000,runsPerVariant:20,results:{},reference:'independent parameterized SQLite COUNT and bounded ordered SELECT'};
 for(const [key,p] of variants){const now=[],where=key==='filtered'?' WHERE status = ?':'',params=key==='filtered'?['failed']:[];
  const expectedTotal=control.prepare('SELECT count(*) AS total FROM print_logs'+where).get(...params).total;
  const size=p.page.pageSize,offset=(p.page.currentPage-1)*size;
  const ids=control.prepare('SELECT id FROM print_logs'+where+' ORDER BY timestamp DESC,id DESC LIMIT ? OFFSET ?').all(...params,size,offset).map(r=>r.id);
  for(let i=0;i<20;i++){const t=performance.now(),after=assertOK(await call('query',p));now.push(performance.now()-t);assert.equal(after.total,expectedTotal);eq(after.rows.map(r=>r.id),ids);}
  rep.perf.results[key]={current:summary(now)};
 }
 let counted=false;const capture={whenPrintReady:()=>Promise.resolve(),all(sql,params,cb){rep.perf.plan=control.prepare("EXPLAIN QUERY PLAN "+sql).all(...params).map(r=>r.detail).filter(s=>!s.includes("CONSTANT"));counted=true;db.all(sql,params,cb)}};
 await require(path.join(root,"src/print-log-store")).makePrintLogStore(capture).query(request());assert(counted);
}
const close=d=>new Promise((res,rej)=>d.close(e=>e?rej(e):res()));
main().then(()=>console.log(JSON.stringify(rep,null,2))).catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(db)await close(db);if(ro)await close(ro);control.close();if(path.dirname(temp)!==os.tmpdir()||!path.basename(temp).startsWith("hiprint-query-test-"))throw Error("unexpected temp path");fs.rmSync(temp,{recursive:true,force:true})});
