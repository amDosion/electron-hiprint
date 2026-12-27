"use strict";
/**
 * NO Electron launch, user configuration, database, network, or printer.
 * Mount the actual console SFC setup functions with Vue + memory router, an
 * in-memory host (no DOM/layout), actual preload, and controlled IPC Promises.
 */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { EventEmitter } = require("node:events");
const ts = require("typescript"), vue = require("vue"), routerLib = require("vue-router");
const { parse, compileScript } = require("@vue/compiler-sfc");
const root = path.resolve(__dirname, "../../.."), consoleDir = path.join(root, "src/renderer/app/windows/console");
const renderer = new EventEmitter(), sent = [], calls = [], window = {}, document = { title: "" };
const waits = new Map();
const defer = () => { let resolve, reject; const promise = new Promise((r,j)=>{resolve=r;reject=j});return {resolve,reject,promise} };
const holdNext = channel => {const x=defer();assert.ok(!waits.has(channel)); waits.set(channel,x);return x};
const dayA = '2026-07-21', dayB = '2026-07-22', rows = [{id:1,status:'success'}];
let days = [dayB, dayA], seq = 3;
const replySoftware = (day,label=day) => ({file:day, lines:[{id:1,ts:day+' 10:00:00',level:'info',msg:label}],truncated:false,total:1,matched:1,page:1,pageSize:100,snapshotId:1});
renderer.send = (c,...args) => sent.push([c,...args]);
renderer.sendSync = c => c==='hiprint:settings-snapshot' ? {} : c==='hiprint:app-version' ? 'test' : true;
renderer.invoke = async(c,...args) => {
  calls.push([c,...args]); if(waits.has(c)){const x=waits.get(c);waits.delete(c);return await x.promise}
  if(c==='software-log:list-dates')return [...days];
  if(c==='software-log:read')return replySoftware(args[0]);
  if(c==='print-log:query'){
    const {currentPage,pageSize}=args[0].page;
    const p=Math.min(currentPage,Math.max(1,Math.ceil(rows.length/pageSize)));
    return {ok:true,rows:rows.slice((p-1)*pageSize,p*pageSize),total:rows.length,currentPage:p}
  }
  if(c==='print-log:count')return {ok:true,total:rows.length,maxId:seq};
  throw Error('Unexpected/unmocked invoke '+c);
};
const electronPreload={ipcRenderer:renderer,contextBridge:{exposeInMainWorld:(k,v)=>window[k]=v}};
const contents = new EventEmitter();let loading=true, visible=false, focusCount=0;
const navigation = [];
contents.isLoading=()=>loading;
contents.send=(c,p)=>{navigation.push(p); renderer.emit(c,{sender:'must-not-cross'},p)};
const win = Object.assign(new EventEmitter(),{webContents:contents,isVisible:()=>visible,show:()=>{visible=true},hide:()=>{visible=false},focus:()=>{focusCount++},isDestroyed:()=>false,loadURL:async()=>{}});
function FakeWindow(){return win}
const loadSource = rel => fs.readFileSync(path.join(root,rel),'utf8');
const whitelistedMain = {'electron':{app:{isPackaged:true},BrowserWindow:FakeWindow},path,'./asset-url':{getAssetUrl:x=>'app://assets/'+x},'./loading-view':{attachLoadingView:()=>{}}};
const appWindow = {exports:{}};
new Function('module','require','__dirname','console',loadSource('src/app-window.js'))(appWindow,n=>{assert.ok(n in whitelistedMain,n);return whitelistedMain[n]},path.join(root,'src'),{log(){},error:console.error});
new Function('require',loadSource('src/preload/console.js'))(n=>{assert.equal(n,'electron');return electronPreload});
const modules = new Map();
const fixtureGlobals={vue,'vue-router':routerLib,'@element-plus/icons-vue':{},'element-plus':{ElMessage:()=>{}},'element-plus/es/locale/lang/zh-cn':{},dayjs:require('dayjs')};
const imports=(name,from)=>{
  if(Object.hasOwn(fixtureGlobals,name))return fixtureGlobals[name];
  if(name.endsWith('ConfirmDialog.vue'))return {};
  if(name.startsWith('dayjs/plugin/'))return require(name);
  if(name==='/@vite/client')return {};
  const file=name.startsWith('@/')?path.join(root,'src/renderer/app',name.slice(2)):path.join(path.dirname(from),name);
  if(!name.startsWith('.')&&!name.startsWith('@/')) throw Error('Unmapped fixture dependency: '+name);
  return moduleFrom(path.extname(file)?file:file+'.ts');
};
function moduleFrom(file) {
  if(modules.has(file))return modules.get(file);
  let source=fs.readFileSync(file,'utf8');
  if(file.endsWith('.vue')) {
    const {descriptor,errors}=parse(source,{filename:file});assert.deepEqual(errors,[]);
    source=compileScript(descriptor,{id:file}).content;
  }
  const text=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const m={exports:{}};new Function('require','module','exports','window','document',text)(name=>imports(name,file),m,m.exports,window,document);
  modules.set(file,m.exports);return m.exports;
}
const host = vue.createRenderer({
  createElement:type=>({type,children:[]}),createText:text=>({text}),createComment:text=>({text}),setText(){},setElementText(){},patchProp(){},
  insert(n,p,anchor){if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1)}n.parent=p;const j=p.children.indexOf(anchor);p.children.splice(j<0?p.children.length:j,0,n)},
  remove(n){if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1);n.parent=null}},
  parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]||null
});
const views={ '/status':'StatusView', '/settings/basic':'SettingsView', '/print-log':'PrintLogView', '/software-log':'SoftwareLogView' };
const mounted={};
function component(file,view){
  const def = moduleFrom(path.join(consoleDir,file)).default;
  return {...def,render(){if(view){mounted[view]=vue.getCurrentInstance().setupState;return null}return vue.h(routerLib.RouterView)}};
}
const router=routerLib.createRouter({history:routerLib.createMemoryHistory(),routes:Object.entries(views).map(([route,name])=>({path:route,component:component('views/'+name+'.vue',name)}))});
const shell=component('AppShell.vue');
const flush=async()=>{await new Promise(r=>setImmediate(r));await vue.nextTick();await new Promise(r=>setImmediate(r))};
const go=async p=>{await router.push(p);await flush()};
const n=c=>calls.filter(x=>x[0]===c).length;
const listeners=()=>Object.fromEntries(renderer.eventNames().map(x=>[x,renderer.listenerCount(x)]));
const close=()=>{let cancelled=0;win.emit('close',{preventDefault(){cancelled++}});assert.equal(cancelled,1);assert.equal(visible,false)};
(async()=>{
  const {showConsole}=appWindow.exports;
  await showConsole('/software-log');await showConsole('/print-log');
  assert.equal(contents.listenerCount('did-finish-load'),2); // one diagnostics + one delivery
  loading=false;contents.emit('did-finish-load');
  assert.equal(navigation.length,1);assert.deepEqual(navigation[0],{route:'/print-log',reopened:true});
  await router.push('/status');await router.isReady();
  const app=host.createApp(shell);app.use(router);app.mount({children:[]});await flush();
  assert.equal(router.currentRoute.value.path,'/print-log','buffered cold start destination');
  assert.equal(n('print-log:query'),1,'one mount request');
  const initial=mounted.PrintLogView;
  close();rows.push({id:++seq,status:'success'});const a=n('print-log:query');
  await showConsole('/print-log');await flush();assert.equal(n('print-log:query')-a,1);
  assert.equal(mounted.PrintLogView,initial);assert.equal(initial.logs.length,2);
  await showConsole('/print-log');await flush();assert.equal(n('print-log:query')-a,1,'focusing visible same page is not a refresh');
  while(rows.length<55)rows.push({id:++seq,status:'success'});
  initial.searchData.clientType='local'; initial.applySearch();await flush();
  initial.goPage(2);await flush();assert.equal(initial.currentPage,2);
  const appliedRequest=calls.findLast(x=>x[0]==='print-log:query')[1];
  assert.ok(appliedRequest.params.includes('local'));initial.searchData.clientType='transit'; // unsaved draft
  close();await showConsole('/print-log');await flush();
  assert.deepEqual(calls.findLast(x=>x[0]==='print-log:query')[1],appliedRequest);
  assert.equal(initial.currentPage,2);assert.equal(initial.searchData.clientType,'transit');
  const b=n('software-log:read');await showConsole('/software-log');await flush();assert.equal(n('software-log:read')-b,1);
  const sw=mounted.SoftwareLogView;
  // Follow the control's actual @change handler (which records manual history selection).
  const dateSelect=async date=>{sw.currentDate=date;sw.chooseDate();await flush()};
  await dateSelect(dayA);const prevRead=n('software-log:read'),prevDates=n('software-log:list-dates');
  close();days=['2026-07-23',...days];await showConsole('/software-log');await flush();
  assert.equal(n('software-log:read')-prevRead,1);assert.equal(n('software-log:list-dates')-prevDates,1);assert.equal(sw.currentDate,dayA);
  // Out-of-order read, rejection of an obsolete request, unmount mid-read and simultaneous routes.
  const old=holdNext('software-log:read'),oldOp=dateSelect(dayB);await flush();await dateSelect(dayA);
  old.resolve(replySoftware(dayB,'stale B'));await oldOp;await flush();assert.equal(sw.lines[0].msg,dayA);
  const oldError=holdNext('software-log:read'),oldErrorOp=dateSelect(dayB);await flush();await dateSelect(dayA);
  oldError.reject(Error('stale read (fixture)'));await oldErrorOp;await flush();assert.equal(sw.lines[0].msg,dayA);
  assert.equal(sw.readError,'');
  const preClear=holdNext('software-log:read');await dateSelect(dayB);
  const clearSW=holdNext('software-log:clear');sw.clearLogs();const clearSWOp=sw.confirmClear();
  await flush();assert.equal(sw.clearing,true);
  preClear.resolve(replySoftware(dayB,'stale clear'));await flush();assert.equal(sw.lines[0].msg,dayA);
  days=[];clearSW.resolve({success:true,deleted:2});await clearSWOp;await flush();assert.equal(sw.lines.length,0);
  days=[dayB,dayA];await sw.refresh();assert.equal(sw.lines[0].msg,dayB);
  const dead=holdNext('software-log:read'),deadOp=dateSelect(dayB);await flush();await go('/print-log');
  const oldLines=JSON.stringify(sw.lines);dead.resolve(replySoftware(dayB,'stale unmount'));await deadOp;await flush();assert.equal(JSON.stringify(sw.lines),oldLines);
  const p=mounted.PrintLogView;
  const pr=holdNext('print-log:query');close();await showConsole('/print-log');await flush();
  close();await showConsole('/print-log');await flush();const currentRows=JSON.stringify(p.logs);
  pr.resolve({ok:true,rows:[{id:999999}],total:1,currentPage:1});await flush();
  assert.equal(JSON.stringify(p.logs),currentRows,'stale print query must not mutate current page');
  const prePrintClear=holdNext('print-log:query');const staleLoad=p.fetchLogs(1);await flush();
  await p.clearLogs();const clearPrint=holdNext('print-log:clear');const clearOp=p.confirmClear();
  await flush();assert.equal(p.clearing,true);
  const oldCount=rows.length;rows.length=0;
  clearPrint.resolve({ok:true,affected:oldCount});await clearOp;await flush();assert.equal(p.logs.length,0);
  prePrintClear.resolve({ok:true,rows:[{id:999998}],total:1,currentPage:1});await staleLoad;await flush();
  assert.equal(p.logs.length,0,'earlier query must not repopulate cleared print records');
  const foreign=()=>{};renderer.on('getPrintersList',foreign);
  const base=listeners();let printMounts=0,softwareMounts=0;
  for(let i=0;i<100;i++){
    await go('/status');assert.equal(renderer.listenerCount('connectionStatus'),1);
    await go('/settings/basic');assert.equal(renderer.listenerCount('connectionStatus'),0);assert.equal(renderer.listenerCount('getPrintersList'),2);
    await go('/software-log');softwareMounts++;assert.equal(renderer.listenerCount('getPrintersList'),1);
    await go('/print-log');printMounts++;
    assert.deepEqual(listeners(),base,'leaked/cross-removed handler after route switch #'+i);
  }
  const testOn=(api,ch)=>{
    const f=[], g=[];const off1=api.on(ch,(event,p)=>{assert.equal(event,null);f.push(p)}),off2=api.on(ch,(event,p)=>g.push(p));
    renderer.emit(ch,{sender:'privileged'},1);off1();off1();renderer.emit(ch,{},2);off2();assert.deepEqual(f,[1]);assert.deepEqual(g,[1,2]);
  };
  testOn(window.hiprintIndex,'address');testOn(window.hiprintSet,'openDialog');
  let once=0;const cancel=window.hiprintSet.once('openDialog',()=>once++);cancel();renderer.emit('openDialog',{});assert.equal(once,0);
  app.unmount();renderer.off('getPrintersList',foreign);assert.deepEqual(listeners(),{'console:navigate':1});
  console.log(JSON.stringify({fixture:'real Vue setup + memory router + actual preload + fake Electron window/IPC, synthetic data only',P10:{coldLaunchCoalesced:1,crossRouteReads:1,sameRouteHiddenRefreshes:1,visibleSameRouteRefreshes:0,historicalDatePreserved:dayA,preservedPrintPage:2,preservedAppliedFilterAndUnsavedDraft:true},P11:{mountedPrintView:printMounts,mountedSoftwareView:softwareMounts,additionalStatusAndSettingsMounts:200,logBroadcastListeners:renderer.listenerCount('print-logs'),listenersAfterUnmount:listeners(),affectedOtherOwner:false},P12:{staleSoftwareReplyIgnored:true,staleSoftwareFailureIgnored:true,unmountedReplyIgnored:true,stalePrintReplyIgnored:true,printAndSoftwareClearWinsOverStaleRead:true},observedWindowFocusCalls:focusCount},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
