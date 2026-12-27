"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict"),sqlite=require("sqlite3").verbose(),{performance}=require("node:perf_hooks");
const sb=require("./log-fixture-sandbox"),{business,seed,all,run,close,ROOT}=require("./log-fixture-business");
const stage="current",before=false;
const OUT=path.join(ROOT,"out/repro/log-100k.json");fs.mkdirSync(path.dirname(OUT),{recursive:true});
const opt={day:"2026-07-21",keyword:"hit-FIRST"},payload=n=>({condition:[],params:[],sort:{},page:{currentPage:n,pageSize:20}});
function newHost(fixture){
 const handlers=new Map(),events=new Map();let udir;const dialogs=[];
 const electron={app:{getAppPath:()=>ROOT,getPath:()=>udir,setPath:(name,p)=>{assert.equal(p,fixture.root);udir=p;}},ipcMain:{on:(k,v)=>events.set(k,v),removeAllListeners:k=>events.delete(k),handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)},dialog:{showMessageBox:(_w,v)=>{dialogs.push(v.message);return Promise.resolve({response:1});}}};
 return{electron,handlers,events,dialogs};
}
async function main(){
 const fixture=sb.create(),opened=sb.installSqliteGuard(sqlite,fixture),host=newHost(fixture),wc={send(){},getURL:()=>"app://bundle/console.html#/print-log",mainFrame:{url:"app://bundle/console.html#/print-log"}},{db,store,blocked}=business({electron:host.electron,fixture,before,getWin:()=>({webContents:wc,isDestroyed:()=>false})});await db.whenReady();
 const counts=await seed(db);let sample=null;const statements=new Map();
 for(const method of ["all","get"]){
 const original=db[method];db[method]=function(sql,...args){if(sample&&typeof sql==="string"&&/^\s*(SELECT|WITH)\b/i.test(sql)){
 const params=args[0] && typeof args[0]==='object'?args[0]:[]; const key=sample+"|"+sql;if(!statements.has(key))statements.set(key,{series:sample,sql,params});}return original.call(this,sql,...args);};
 }
 const env={sender:wc,senderFrame:wc.mainFrame};env.senderFrame.top=env.senderFrame;
 const q=p=>host.handlers.get("print-log:query")(env,p);
 const read=(day,options={})=>host.handlers.get("software-log:read")(env,day,options);
 const hits=async()=>{const r=await read(opt.day,{keyword:opt.keyword,page:1,pageSize:100});return {found:r.lines.filter(x=>x.msg.includes(opt.keyword)).length,fetched:r.lines.length,matched:r.matched};};
 async function failure(){await run(db,"ALTER TABLE software_logs RENAME TO synthetic_software_unavailable");let visible=false,detail;try{const r=await read(opt.day);detail={lines:r?.lines?.length,ok:r?.ok};visible=r?.ok===false;}catch(e){visible=true;detail=e.message;}finally{await run(db,"ALTER TABLE synthetic_software_unavailable RENAME TO software_logs");}const restored=await read(opt.day);return {visible,detail,recovered:restored.lines.length>0};}
 const scenarios={
 initialPair:async()=>{const a=await Promise.all([q(payload(1)),read(opt.day)]);assert.equal(a[0].total,100000);assert.ok(a[1].lines.length);},
 printPage50:async()=>{assert.equal((await q(payload(50))).rows.length,20);},
 printFiltered:async()=>{const r=await q({...payload(1),condition:["templateId = ?"],params:["RARE-3"]});assert.equal(r.total,3);},
 softwareDay:async()=>{assert.ok((await read(opt.day)).lines.length);},
 softwareSearch:async()=>{assert.equal((await hits()).found,1);},
 simultaneous8:async()=>{await Promise.all(Array.from({length:8},(_,i)=>i%2?q(payload(i+1)):read(opt.day,{page:1,pageSize:100})));},
 failureRecovery:async()=>{const r=await failure();assert.equal(r.recovered,true);assert.equal(r.visible,true);}
 };
 const stats={};for(const [name,f]of Object.entries(scenarios)){const ms=[];for(let i=0;i<20;i++){sample=i===0?name:null;const t=performance.now();await f();ms.push(Number((performance.now()-t).toFixed(3)));}sample=null;const sorted=[...ms].sort((a,b)=>a-b);stats[name]={n:20,unit:"ms",median:(sorted[9]+sorted[10])/2,p95:sorted[18],samples:ms};}
 const evidence={lateKeyword:await hits(),queryFailure:await failure()};const plans=[];for(const stmt of statements.values()){plans.push({...stmt,plan:await all(db,"EXPLAIN QUERY PLAN "+stmt.sql,stmt.params)});}
 const info={stage,policyActive:false,retentionScope:"historical stress test only; when the production retention module exists its timers/triggers are substituted by a fixture-local initialize gate",shape:"actual current main handlers + production SQLite; mock Electron ipcMain and external/device/config surfaces; no renderer in this measurement",scopeNote:"initialPair is first-page queries on pre-seeded open connection, not startup. Simultaneous8 shares a SQLite connection. Each failureRecovery includes synthetic DDL rename and restore.",versions:{node:process.version,sqlite:sqlite.VERSION,os:os.release(),arch:os.arch,cpu:os.cpus()[0]?.model},seed:"deterministic 1..100000 per table, 4 days, repeated timestamps, six levels, literal %, _, Chinese, multiline and 3200-char text, success/failure",databaseBytes:fs.statSync(fixture.dbPath).size,counts,stats,plans,evidence,dbHandles:opened.map(()=>"<generated synthetic fixture>"),blocked};
 assert.equal(blocked.length,0);assert.ok(opened.length>=1);await close(db);fixture.clean();fs.writeFileSync(OUT,JSON.stringify(info,null,2));console.log(JSON.stringify({stage,evidence,stats:Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,v.p95])),plans:plans.length}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
