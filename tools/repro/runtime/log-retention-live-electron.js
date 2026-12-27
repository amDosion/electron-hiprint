"use strict";
// Current production retention implementation: no mock of retention/sqlite/IPC/preload/renderer.
// External configuration, device identifiers, printing and network boundaries stay synthetic.
const {s,opened,denied}=require("./log-fixture-electron")(),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),electron=require("electron"),{app,BrowserWindow,ipcMain}=electron,{business,all,run,close,ROOT}=require("./log-fixture-business");
const evidence=path.join(ROOT,"out/repro/live-retention"),out={policyActive:true,checks:[],screens:[],consoleErrors:[]};fs.mkdirSync(evidence,{recursive:true});let w,db;
const dayjs=require("dayjs"),OLD=Date.now()-25*3600000,NOW=Date.now(),utc=x=>new Date(x).toISOString().slice(0,19).replace("T"," ");
function check(x,n){assert.ok(x,n);out.checks.push(n);}
const js=c=>w.webContents.executeJavaScript(c),delay=t=>new Promise(r=>setTimeout(r,t)),wait=async(f,n)=>{for(let i=0;i<80;i++){if(await f())return;await delay(60);}throw Error(n+" timeout");};
const capture=async n=>{await delay(150);w.webContents.invalidate();await w.capturePage();await delay(100);const img=await w.capturePage();check(!img.isEmpty(),n+" screenshot not empty");const p=n+".png";fs.writeFileSync(path.join(evidence,p),img.toPNG());out.screens.push(p);};
app.getAppPath=()=>ROOT;
const {registerAssetProtocol,registerAssetSchemeAsPrivileged}=require(path.join(ROOT,"src/asset-protocol"));registerAssetSchemeAsPrivileged();app.on("window-all-closed",()=>{});
async function main(){
 const got=business({electron,fixture:s,before:false,policyActive:true,getWin:()=>w});db=got.db;
 await Promise.all([db.whenPrintReady(),db.whenSoftwareReady()]);
 await run(db,"INSERT INTO print_logs(timestamp,retention_ms,templateId,clientType,printer,data,status,pageNum,rePrintAble) VALUES(?,?,?,?,?,'{}','success',1,0)",[utc(OLD),OLD,"EXPIRED-PRINT-FIXTURE","local","Fixture"]);
 await run(db,"INSERT INTO software_logs(day,ts,level,msg,retention_ms) VALUES(?,?,'info',?,?)",[dayjs(OLD).format("YYYY-MM-DD"),dayjs(OLD).format("YYYY-MM-DD HH:mm:ss"),"EXPIRED-SOFTWARE-FIXTURE",OLD]);
 check((await all(db,"SELECT count(*) n FROM print_logs"))[0].n===0,"expired print record immediately pruned");check((await all(db,"SELECT count(*) n FROM software_logs"))[0].n===0,"expired software record immediately pruned");
 const {writePrintLog}=require(path.join(ROOT,"src/print-log-writer"));writePrintLog({clientType:"local",printer:"Fixture",templateId:"FRESH-PRINT-FIXTURE",data:{},pageNum:1,status:"success",rePrintAble:0});got.store.appendFromTransport({date:new Date(NOW),level:"info",data:["FRESH-SOFTWARE-FIXTURE"]});
 await wait(async()=>{const c=await all(db,"SELECT (SELECT count(*) FROM print_logs) p,(SELECT count(*) FROM software_logs) s");return c[0].p===1&&c[0].s===1;},"writers persisted");
 const actual=await all(db,"SELECT retention_ms FROM print_logs UNION ALL SELECT retention_ms FROM software_logs");check(actual.every(r=>Number.isSafeInteger(r.retention_ms)&&Math.abs(r.retention_ms-Date.now())<10000),"writers persist real current UTC epoch");
 registerAssetProtocol();
 for(const c of ["setConfig","testTransit","showOpenDialog","openDirectory","notification","software-log:open-folder","openSetting","showMessageBox","hiprint:clipboard-write"]){ipcMain.removeAllListeners(c);ipcMain.on(c,()=>got.blocked.push(c));}
 w=new BrowserWindow({show:false,width:1040,height:560,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,preload:path.join(ROOT,"src/preload/console.js")}});
 w.webContents.setWindowOpenHandler(()=>({action:"deny"}));w.webContents.on("console-message",(_e,l,m)=>{if(l>=3)out.consoleErrors.push(m);});
 await w.loadURL("app://bundle/console.html#/print-log");await wait(()=>js("document.body.innerText.includes('FRESH-PRINT-FIXTURE')"),"fresh print via IPC and Vue");
 check(await js("!document.body.innerText.includes('EXPIRED-PRINT-FIXTURE')"),"expired print invisible in view");await capture("retention-print-live");
 await js("location.hash='#/software-log'");await wait(()=>js("document.body.innerText.includes('FRESH-SOFTWARE-FIXTURE')"),"fresh software via IPC and Vue");
 check(await js("!document.body.innerText.includes('EXPIRED-SOFTWARE-FIXTURE')"),"expired software invisible in view");await capture("retention-software-live");
 const policy=require(path.join(ROOT,"tools/log-retention"));out.limits={print:policy.POLICY.print.bytes,software:policy.POLICY.software.bytes,day:policy.DAY_MS};check(policy.DAY_MS===86400000,"24h active runtime duration");
 check(opened.length===1&&denied.length===0&&got.blocked.length===0,"one synthetic DB only; no forbidden network/device access");check(!out.consoleErrors.length,"no renderer console errors");
}
async function finish(e){if(e){out.error=String(e.stack||e);console.error(out.error);}fs.writeFileSync(path.join(evidence,"live-policy-electron.json"),JSON.stringify(out,null,2));if(w&&!w.isDestroyed())w.destroy();if(db)await close(db);console.log("RETENTION_LIVE "+JSON.stringify(out));app.exit(e?1:0);}
app.whenReady().then(main).then(()=>finish(),finish);
