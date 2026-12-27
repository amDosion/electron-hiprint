"use strict";
// Current checkout only. Dedicated synthetic SQLite DBs/profiles. Never calls the application's main,
// real customer DB, printer, socket server, installer, or publishing commands.
const fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process");
const root=path.resolve(__dirname,"../../.."),out=path.join(root,"out/repro/log-regression");fs.mkdirSync(out,{recursive:true});
const nodeChecks=[
 "build/build-pipeline-check","build/renderer-build-warning-check","runtime/runner-task-check",
 "runtime/print-log-writer-contract-check","runtime/print-log-table-model-check",
 "security/log-query-guard-check","security/software-log-view-model-check","runtime/software-log-sqlite-contract-check",
 "runtime/tray-log-window-contract-check","security/print-html-boundary-check","runtime/print-task-ownership-check",
 "runtime/print-log-query-sqlite-check","runtime/software-log-isolated-regression","runtime/software-log-view-races-check",
 "runtime/console-log-lifecycle-check","runtime/confirm-dialog-interaction-check","runtime/log-retention-check",
 "runtime/log-fixture-measure","runtime/log-fixture-startup",
 "runtime/tar8-compat-security-check","runtime/electron-restore-security-check","runtime/jimp-capture-compat-check",
 "updater/github-online-upgrade-check"
];
const electronModes=["smoke-print","smoke-software","layout","six","store","legacy-perf","retention","retained-print-layout","status","render","print-sanitize","render-sanitize","ui"];
const tests=[...nodeChecks.map(n=>[n,["tools/repro/"+n+".js"]]),...electronModes.map(n=>[n,["tools/repro/runtime/log-fixture-launch.js",n]])];
const results=[];
for(const [name,args]of tests){
 const env={...process.env};for(const k of Object.keys(env))if(/^(?:HIPRINT_CAPTURE_|HIPRINT_RETAINED_LAYOUT_PHASE|HIPRINT_FIXTURE_BEFORE|HIPRINT_FIXTURE_EVIDENCE|ELECTRON_RUN_AS_NODE)/.test(k)) delete env[k];
 const r=cp.spawnSync(process.execPath,args,{cwd:root,encoding:"utf8",env,windowsHide:true,maxBuffer:10e6,timeout:240000});
 const file=name.replaceAll("/","-")+".txt";fs.writeFileSync(path.join(out,file),(r.stdout||"")+"\n"+(r.stderr||""));
 results.push({name,exit:r.status,signal:r.signal,err:r.error?.message,file});console.log(name,r.status);
 fs.writeFileSync(path.join(out,"results.json"),JSON.stringify(results,null,2));
}
process.exitCode=results.every(r=>r.exit===0)?0:1;
