"use strict";
const {s,opened,denied}=require("./log-fixture-electron")();
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),crypto=require("node:crypto"),{performance}=require("node:perf_hooks");
const electron=require("electron"),{app,ipcMain,BrowserWindow}=electron,{business,seed,all,run,close,ROOT}=require("./log-fixture-business");
const before=false,stage="current",OUT=path.join(ROOT,"out/repro/log-ui");fs.mkdirSync(OUT,{recursive:true});
const preload=path.join(ROOT,"src/preload/console.js");
const {registerAssetSchemeAsPrivileged,registerAssetProtocol}=require(path.join(ROOT,"src/asset-protocol"));const {attachLoadingView}=require(path.join(ROOT,"src/loading-view"));
app.getAppPath=()=>ROOT;registerAssetSchemeAsPrivileged();app.on("window-all-closed",()=>{});
let w,db;const report={stage,policyActive:false,retentionScope:"historical functional fixture deliberately bypasses timers/quotas only in test helper; use log-fixture-launch.js retention for real policy coverage",environment:{...process.versions},bounds:[],blocked:[],denied,errors:[],screens:[],startup:[],checks:[],startAt:new Date().toISOString()};
function ensure(x,msg){assert.ok(x,msg);report.checks.push(msg);}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function watch(fn,label,ms=6000){const t=performance.now();while(performance.now()-t<ms){if(await js(fn))return;await delay(32);}throw Error(label+" timed out: "+(await js("document.body.innerText")).slice(-650));}
const js=c=>w.webContents.executeJavaScript(c);
const is=q=>"!!document.querySelector("+JSON.stringify(q)+")";
const count=q=>"document.querySelectorAll("+JSON.stringify(q)+").length";
const click=q=>js("document.querySelector("+JSON.stringify(q)+").click()");
const select=(q,v,event="change")=>js("((el)=>{el.value="+JSON.stringify(v)+";el.dispatchEvent(new Event("+JSON.stringify(event)+",{bubbles:true}))})(document.querySelector("+JSON.stringify(q)+"))");
const clickText=t=>js("(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==="+JSON.stringify(t)+");if(!b)throw Error('missing button');b.click()})()");
const bodyIncludes=t=>"document.body.innerText.includes("+JSON.stringify(t)+")";
const nav=async(route,check)=>{await js("location.hash="+JSON.stringify("#/"+route));await watch("location.hash==="+JSON.stringify("#/"+route)+" && "+check,"route "+route);};
async function screenshot(name){
 await js("Promise.allSettled(document.getAnimations().filter(a=>a.effect && Number.isFinite(a.effect.getComputedTiming().endTime)).map(a=>a.finished))");w.webContents.invalidate();await w.capturePage();await delay(155);
 const img=await w.capturePage();ensure(!img.isEmpty(),"nonempty "+name);
 const file=name+".png",buf=img.toPNG();fs.writeFileSync(path.join(OUT,file),buf);
 const probe=await js("(()=>({route:location.hash,title:document.querySelector('.page-title')?.textContent||'',viewport:[innerWidth,innerHeight],doc:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],rowCount:document.querySelectorAll('.table tbody tr:not(.empty-row),.log-row').length,footer:document.querySelector('.footer,.pagination')?.innerText.slice(-220),active:document.activeElement?.textContent?.slice(0,32),overflow:[...document.querySelectorAll('.settings-fields,.search-form,.topbar,.pagination,.shell-main')].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className)}))()");
 report.screens.push({name,file,sha256:crypto.createHash("sha256").update(buf).digest("hex"),size:img.getSize(),...probe});ensure(probe.doc[0]<=probe.viewport[0]+1&&!probe.overflow.length,"no horizontal overflow "+name);
}
async function make(width,height,route){
 const t=performance.now();w=new BrowserWindow({width,height,show:false,webPreferences:{backgroundThrottling:false,sandbox:true,nodeIntegration:false,contextIsolation:true,preload}});
 const win=w;const timeline={};win.webContents.on("did-fail-load",(_e,c,d,u)=>report.errors.push({c,d,u}));win.webContents.on("console-message",(_e,level,msg)=>{if(level>=3)report.errors.push({level,msg});});
 win.webContents.setWindowOpenHandler(()=>({action:"deny"}));Object.defineProperty(win.webContents,"getPrintersAsync",{value:async()=>[{name:"Fixture-01"}]});
 Object.defineProperty(win.webContents,"print",{value:()=>{throw Error("physical printing denied");}});
 Object.defineProperty(win.webContents,"printToPDF",{value:()=>{throw Error("PDF printing denied");}});
 win.webContents.once("dom-ready",()=>timeline.domReady=performance.now()-t);
 const ov=attachLoadingView(w,{width,height},"app://bundle/loading.html");await w.loadURL("app://bundle/console.html#/"+route);
 await watch(route==="print-log"?is(".table tbody .status-pill"):is(".log-row"),"SQLite-backed "+route);ensure(ov.isRemoved(),"overlay removed "+route);
 timeline.displayMs=performance.now()-t;report.startup.push({route,width,height,...timeline});
}
const opts=async()=>{const rows=await all(db,"SELECT count(*) n FROM print_logs");return rows[0].n;};
async function runUi(){
 const realWin=()=>w;const got=business({electron,fixture:s,before,getWin:realWin});db=got.db;report.blocked=got.blocked;await db.whenReady();report.counts=await seed(db);if(!before)await run(db,"UPDATE print_logs SET status='unknown',timestamp='2026-08-01 00:00:00',rePrintAble=0,errorMessage='已提交，无完成回执（合成）' WHERE id=100000");
 // Other channels are inert synthetic boundaries; never let DOM actions open settings/URLs/notifications or print.
 for(const c of ["setConfig","testTransit","showOpenDialog","openDirectory","notification","software-log:open-folder","openSetting","showMessageBox","hiprint:clipboard-write"]){ipcMain.removeAllListeners(c);ipcMain.on(c,()=>report.blocked.push(c));}
 registerAssetProtocol();
 for(const [width,height] of [[1080,640],[1040,560]]){
 const key=width+"x"+height;
 await make(width,height,"print-log");ensure(w.getBounds().width===width&&w.getBounds().height===height,"native window bounds "+key);report.bounds.push(w.getBounds());
 if(!before){const layout=await js("(()=>{const [a,b,c]=['.filter-client','.filter-status','.search-btns'].map(s=>document.querySelector(s).getBoundingClientRect()),mid=[a,b,c].map(x=>x.top+x.height/2);return Math.max(...mid)-Math.min(...mid)<=3&&a.right<=b.left+1&&b.right<=c.left+1&&c.right<=innerWidth+1&&!document.querySelector('.search-form .filter-time,.search-form input[type=datetime-local]')})()");ensure(layout,"connection, status and actions share one row; no time controls "+key);}await screenshot(key+"-print-log");await nav("software-log",is(".log-row"));await screenshot(key+"-software-log");
 if(!before){
 await nav("status",is(".hero-value"));await watch(is("[aria-label='复制设备编号']:not(:disabled)"),"synthetic device loaded (masked)");await screenshot(key+"-status");
 for(const tab of ["basic","transit","advanced"]){await nav("settings/"+tab,is(".el-form"));await delay(120);await screenshot(key+"-"+tab);
 if(tab!=="basic"){
 const lab=tab==="transit"?"连接中转代理服务":"启用共享导出目录";
 await js("(()=>{const item=[...document.querySelectorAll('.el-form-item')].find(el=>el.querySelector('label')?.textContent.includes("+JSON.stringify(lab)+"));const sw=item?.querySelector('.el-switch');if(!sw)throw Error('missing switch');if(!sw.classList.contains('is-checked'))sw.click()})()");
 const expected=tab==="transit"?"input[type=password]":".el-select__wrapper";
 await watch(is(expected),"revealed "+tab);await delay(160);
 const chrome=await js("(()=>[...document.querySelectorAll('.el-form .el-input__wrapper,.el-form .el-select__wrapper')].filter(x=>x.getBoundingClientRect().width>0).map(x=>({shadow:getComputedStyle(x).boxShadow,bg:getComputedStyle(x).backgroundColor})))()");
 ensure(chrome.length>=2&&chrome.every(s=>s.shadow!=='none'&&s.bg!=='rgba(0, 0, 0, 0)'),"expanded controls have visible borders "+key+"-"+tab);
 ensure(await js("!document.querySelector('.el-form-item__error')"),"valid synthetic configuration has no validation errors "+key+"-"+tab);await screenshot(key+"-"+tab+"-expanded");
 if(tab==="advanced"){await js("document.querySelector('.settings-fields').scrollTop=9999");await delay(110);ensure(await js("document.querySelector('.settings-fields').scrollTop>0"),"advanced internal scroll "+key);await screenshot(key+"-advanced-bottom");}
 }
 }
 }w.destroy();
 }

 for(const route of ["print-log","software-log"]){for(let i=0;i<20;i++){await make(1080,640,route);w.destroy();}const xs=report.startup.filter(a=>a.route===route).slice(-20).map(x=>x.displayMs).sort((a,b)=>a-b);(report.openPerf??={})[route]={n:20,medianMs:(xs[9]+xs[10])/2,p95Ms:xs[18],definition:"new hidden BrowserWindow through DOM SQL rows visible, runtime already running and DB seeded; not full cold app launch"};}
 if(!before){await make(1040,560,"print-log");await require("./log-fixture-ui-states")({w,db,js,is,count,click,select,clickText,bodyIncludes,nav,delay,watch,screenshot,ensure,run,all,opts,ipcMain});w.destroy();}
 ensure(!denied.length&&!report.blocked.length,"no external or device invocation");ensure(!report.errors.length,"no console or loading errors");ensure(opened.length===1,"only 1 synthetic database handle");
}
const end=async e=>{if(e)report.failure=String(e.stack||e);report.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(OUT,"evidence.json"),JSON.stringify(report,null,2));if(e)console.error(report.failure);console.log("FIXTURE_ELECTRON "+JSON.stringify({stage,screens:report.screens.length,checks:report.checks.length,failure:report.failure,openPerf:report.openPerf}));if(w&&!w.isDestroyed())w.destroy();if(db)await close(db);app.exit(e?1:0);};
app.whenReady().then(runUi).then(()=>end(),end);
