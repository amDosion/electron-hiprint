"use strict";
// SQLite initialization on an existing, synthetic 200k-row DB, independent Node process per run.
const fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process"),sqlite=require("sqlite3"),sb=require("./log-fixture-sandbox"),{business,seed,close,ROOT}=require("./log-fixture-business"),{performance}=require("node:perf_hooks"),assert=require("node:assert/strict");
const stage="current",child=process.argv[3]==="worker";
async function main(){const s=child?sb.verify(process.env.HIPRINT_FIXTURE_ROOT,process.env.HIPRINT_FIXTURE_NONCE):sb.create();sb.installSqliteGuard(sqlite,s);
 const fake={app:{getAppPath:()=>ROOT,getPath:()=>s.root,setPath:(k,v)=>assert.equal(v,s.root)},ipcMain:{on(){},handle(){},removeHandler(){},removeAllListeners(){}}};
 const t=performance.now(),{db}=business({electron:fake,fixture:s,before:stage==="before"});
 await db.whenReady();if(db.whenSoftwareReady)await Promise.all([db.whenSoftwareReady(),db.whenPrintReady()]);
 const now=performance.now()-t;if(child){await close(db);console.log("INIT="+now);return;}
 await seed(db);await close(db);const samples=[];
 for(let i=0;i<20;i++){const r=cp.spawnSync(process.execPath,[__filename,stage,"worker"],{env:{...process.env,HIPRINT_FIXTURE_ROOT:s.root,HIPRINT_FIXTURE_NONCE:s.nonce},encoding:"utf8",windowsHide:true,timeout:15000});if(r.status!==0)throw Error(r.stderr||r.stdout);samples.push(+r.stdout.match(/INIT=([\d.]+)/)[1]);}
 s.clean();const xs=[...samples].sort((a,b)=>a-b);const info={stage,n:20,policyActive:false,retentionScope:"historical fixture disables retention timers/triggers; not a retention startup benchmark",ms:samples,medianMs:(xs[9]+xs[10])/2,p95Ms:xs[18],hardware:"same as 100k run",scope:"Fresh Node process each time, no DB singleton cache. Timer starts immediately before importing real fixture-bound DB/store/IPC code, stops at database/print/software schema ready; excludes process boot, data generation and Electron. Same persisted synthetic 100k+100k DB, OS cache not flushed."};fs.mkdirSync(path.join(ROOT,"out/repro"),{recursive:true});fs.writeFileSync(path.join(ROOT,"out/repro/log-startup.json"),JSON.stringify(info,null,2));console.log(stage,info.p95Ms);}
main().catch(e=>{console.error(e);process.exitCode=1;});
