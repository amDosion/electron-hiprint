"use strict";
// Exercise actual Vue SFC setup + actual lifecycle composable. Only hooks/IPC timing are controlled;
// all functional query/count/clear responses come from the injected temporary SQLite controller.
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript"),vm=require("node:vm"),assert=require("node:assert/strict");
const vue=require("vue");
const clone=x=>JSON.parse(JSON.stringify(x));
const delay=()=>new Promise(r=>setImmediate(r));
async function wait(predicate){for(let i=0;i<1200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,1))}throw Error("fixture condition timed out")}
module.exports=async function run(root,model,call,seed,control) {
 for(let i=0;i<100;i++)seed("2026-12-27 12:00:00",i<3);
 const mounts=[],ends=[];let refresh,block,holdClear,posted=0,fault,onlyRequests=0;
 const events={...vue,onBeforeUnmount:fn=>ends.push(fn),onUnmounted:fn=>ends.push(fn),onMounted:fn=>mounts.push(fn),inject:()=>((_p,fn)=>{refresh=fn;return ()=>refresh=null})};
 const ipc={rePrintAble:true,query:async p=>{onlyRequests++;const stop=block;block=null;const result=await call("query",clone(p));if(stop){stop.started=true;await stop.release}return result},count:()=>call("count"),clear:async p=>{posted++;if(fault)return {ok:false,error:"模拟读取删除回执失败"};if(holdClear)await holdClear;return call("clear",clone(p))},reprint:id=>call("reprint",id)};
 const compile=(source,imports)=>{const m={exports:{}};const t=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,esModuleInterop:true,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(t,{module:m,exports:m.exports,window:{hiprintPrintLog:ipc},require:k=>{if(k in imports)return imports[k];throw Error(k)},console});return m.exports};
 const croot=path.join(root,"src/renderer/app/windows/console"),hook=compile(fs.readFileSync(path.join(croot,"useConsoleLogLifecycle.ts"),"utf8"),{vue:events,"vue-router":{useRoute:()=>({path:"/print-log"})}});
 const source=fs.readFileSync(path.join(croot,"views/PrintLogView.vue"),"utf8").match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
 const a=compile(source+"\nexport {fetchLogs,applySearch,goPage,handleSizeChange,clearLogs,confirmClear,cancelClear,searchData,currentPage,pageSize,logs,total,readError,actionError,notice,clearMessage,clearConfirmVisible,loading,clearing};",{vue:events,"@/shared/bridge":{requireBridge:x=>x},"@/shared/ConfirmDialog.vue":{},"./print-log-table-model":model,"../useConsoleLogLifecycle":hook});
 const held=()=>{let release;const gate={release:new Promise(r=>release=r),unblock:()=>release()};block=gate;return gate};
 for(const cb of mounts)cb();await wait(()=>!a.loading.value);assert.equal(a.total.value,100);
 a.goPage(5);await wait(()=>!a.loading.value);a.searchData.status="failed";a.goPage(4);await wait(()=>!a.loading.value);assert.equal(a.total.value,100);assert.equal(a.currentPage.value,4); // draft isn't silently applied.
 a.applySearch();await wait(()=>!a.loading.value);assert.equal(a.total.value,3);assert.equal(a.currentPage.value,1);
 a.searchData.status="success";await refresh();await wait(()=>!a.loading.value);assert.equal(a.total.value,3);assert.equal(a.searchData.status,"success");
 let g=held();a.searchData.status="";a.applySearch();await wait(()=>g.started);a.searchData.status="failed";a.applySearch();await wait(()=>!a.loading.value);g.unblock();await delay();assert.equal(a.total.value,3);
 await a.clearLogs();assert(a.clearMessage.value.includes("100"));a.cancelClear();assert.equal(posted,0);assert.equal(a.total.value,3);
 fault=true;await a.clearLogs();await a.confirmClear();assert(a.actionError.value.includes("失败"));assert.equal(a.total.value,3);assert.equal(control.prepare("SELECT count(*) n FROM print_logs").get().n,100);fault=false;
 g=held();const oldRead=a.fetchLogs();await wait(()=>g.started);await a.clearLogs();let releaseClear;holdClear=new Promise(r=>releaseClear=r);
 const one=a.confirmClear();const repeated=a.confirmClear();assert.equal(posted,2);releaseClear();await Promise.all([one,repeated]);await wait(()=>!a.loading.value);
 g.unblock();await oldRead;assert.equal(a.total.value,0);assert.equal(a.logs.value.length,0);assert.equal(control.prepare("SELECT count(*) n FROM print_logs").get().n,0);
 seed("2026-12-28 12:00:00",true);g=held();const finalRead=a.fetchLogs();await wait(()=>g.started);for(const f of ends)f();g.unblock();await finalRead;assert.equal(a.logs.value.length,0);assert.equal(refresh,null);
 control.prepare("DELETE FROM print_logs WHERE timestamp=?").run("2026-12-28 12:00:00");
 return {mountedQueryInvocations:onlyRequests,draftSeparated:true,searchResetTo1:true,noStaleOverwrites:true,trayKeepsSubmittedFilterAndDraft:true,cancelWrites:0,failureKeptRows:3,successfulClearInvocations:1,lateReadAfterClearWasIgnored:true,unmountIgnoresLateResponse:true};
};
