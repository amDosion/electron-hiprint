"use strict";
// Real Electron route + real preload + real console IPC + real active rolling retention in a unique temporary DB.
const {s,opened,denied}=require("./log-fixture-electron")();
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const electron=require("electron"),{app,BrowserWindow,ipcMain}=electron;
const {business,all,run,close,ROOT}=require("./log-fixture-business");
const phase="after";
const dir=path.join(ROOT,"out/repro/retained-print-layout");fs.mkdirSync(dir,{recursive:true});
const result={phase,policyActive:true,checks:[],screens:[],windows:[],consoleErrors:[]};
let win,db;
const check=(v,n)=>{assert.ok(v,n);result.checks.push(n)};
const js=c=>win.webContents.executeJavaScript(c),delay=t=>new Promise(r=>setTimeout(r,t));
async function wait(cond,n){for(let i=0;i<100;i++){if(await js(cond))return;await delay(45)}throw Error("condition not met: "+n)}
const rowCount="document.querySelectorAll('.table tbody tr:not(.empty-row)').length";
const total="document.querySelector('.pager-total')?.textContent";
const contains=t=>"document.body.innerText.includes("+JSON.stringify(t)+")";
const select=(label,value)=>js("(()=>{const s=document.querySelector("+JSON.stringify(label)+");if(!s)throw Error('missing select');s.value="+JSON.stringify(value)+";s.dispatchEvent(new Event('change',{bubbles:true}))})()");
const click=selector=>js("document.querySelector("+JSON.stringify(selector)+").click()");
async function screenshot(name){await delay(120);win.webContents.invalidate();await win.capturePage();await delay(70);const image=await win.capturePage();check(!image.isEmpty(),name+" screenshot");const b=image.toPNG(),file=name+".png";fs.writeFileSync(path.join(dir,file),b);result.screens.push({file,size:image.getSize(),sha256:crypto.createHash("sha256").update(b).digest("hex")})}
const probe=()=>js("(" + function(){
 const rect=el=>{if(!el)return null;const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
 const q=sel=>document.querySelector(sel), all=sel=>Array.from(document.querySelectorAll(sel)), B=rect(q('.search-container')),wrap=q('.table-wrap');
 const nodes=['.filter-time','.filter-client','.filter-status','.search-btns','.pl-btn-primary','.pl-btn-danger'].map(selector=>({selector,rect:rect(q(selector))}));
 const inside=(r,b)=>r&&b&&r.left>=b.left-1&&r.right<=b.right+1&&r.top>=b.top-1&&r.bottom<=b.bottom+1;
 function allTextFits(el,container){
   const range=document.createRange();range.selectNodeContents(el);for(const rr of range.getClientRects())if(!inside(rr,container))return false;
   return true;
 }
 const labels=all('.search-container .filter-label,.search-btns button').map(el=>({text:el.textContent.trim(),intact:el.scrollWidth<=el.clientWidth+1&&allTextFits(el,rect(el))}));
 const ths=all('.table thead th').map(el=>({text:el.textContent.trim(),intact:allTextFits(el,rect(el))&&el.scrollWidth<=el.clientWidth+1&&Array.from(el.querySelectorAll('.sort-btn')).every(b=>inside(rect(b),rect(el)))}));
 // Dates, status/type badges, sequence, page count and operation fit. Long user-defined text is intentionally ellipsized with title.
 const rows=all('.table tbody tr:not(.empty-row)');
 const dataFits=rows.every(r=>{
  const c=Array.from(r.cells);
  if(c.length!==9)return false;
  const simple=[0,1,2,5,6,8].every(i=>c[i].scrollWidth<=c[i].clientWidth+1&&allTextFits(c[i],rect(c[i])));
  const boxes=Array.from(r.querySelectorAll('.type-pill,.status-pill,.reprint-btn,.replay-help')).every(x=>inside(rect(x),rect(x.closest('td'))));
  return simple&&boxes;
 });
 const overflowCells=rows.flatMap(r=>Array.from(r.cells).map((c,i)=>({i,value:c.textContent.trim(),width:c.clientWidth,scroll:c.scrollWidth,fit:allTextFits(c,rect(c))})).filter(x=>[0,1,2,5,6,8].includes(x.i)&&(!x.fit||x.scroll>x.width+1))).slice(0,6);
 const active=nodes.filter(n=>n.rect&&n.selector!=='.filter-time'&&n.selector!=='.search-btns');
 const controls=active.map(x=>x.rect);const sorted=[...controls].sort((a,b)=>a.left-b.left);
 const oneLine=controls.length===4&&Math.max(...controls.map(x=>x.top))-Math.min(...controls.map(x=>x.top))<=3;
 return {
  viewport:[innerWidth,innerHeight],dateControls:all('.search-form input[type="datetime-local"],.search-form input[type="date"]').length,
  nodes,labels,header:ths,dataFits,overflowCells,
  noOverlap:controls.every(r=>inside(r,B))&&sorted.every((r,i)=>i===0||sorted[i-1].right<=r.left+1),
  oneLine,cardHeight:rect(q('.search-form')).height,htmlScroll:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],tableRegion:{height:wrap.clientHeight,scrollHeight:wrap.scrollHeight,width:wrap.clientWidth,scrollWidth:wrap.scrollWidth},pagerBottom:rect(q('.pagination')).bottom,rows:rows.length,
 };
}.toString()+")()");
const utc=n=>new Date(n).toISOString().slice(0,19).replace("T"," ");
app.getAppPath=()=>ROOT;
const {registerAssetSchemeAsPrivileged,registerAssetProtocol}=require(path.join(ROOT,"src/asset-protocol"));registerAssetSchemeAsPrivileged();
app.on("window-all-closed",()=>{});
async function main(){
 const got=business({electron,fixture:s,before:false,policyActive:true,getWin:()=>win});db=got.db;
 await Promise.all([db.whenPrintReady(),db.whenSoftwareReady()]);
 const now=Date.now(),add=(t,m,client,status,ready)=>run(db,"INSERT INTO print_logs(timestamp,retention_ms,templateId,clientType,printer,data,status,pageNum,rePrintAble,errorMessage) VALUES(?,?,?,?,?,?,?,?,?,?)",[utc(t),t,m,client,"Fixture-01",ready?'{"html":"<p>synthetic</p>"}':'{}',status,2,ready?1:0,status==="failed"?"合成失败信息":""]);
 await add(now-25*3600000,"EXPIRED", "local","success",true);
 const recent=[];
 for(let i=0;i<60;i++){
  // 10-minute offsets plus three near-window edge cases, all in the genuine live retention window.
  const t=i>=57?now-23*3600000-(i-57)*60000:now-60000*(10*i+1);
  const client=i%2?"transit":"local",status=i%10===0?"unknown":i%3===0?"failed":"success",id="P"+String(i).padStart(2,"0");
  recent.push({id,status,client,t});await add(t,id,client,status,i%5!==0);
 }
 const stored=await all(db,"SELECT templateId,retention_ms,status,clientType FROM print_logs ORDER BY retention_ms DESC,id DESC");
 check(stored.length===60&&!stored.some(r=>r.templateId==="EXPIRED"),"live policy dropped >24h, retained all 60 in-window rows (including near 23h)");
 check(stored.every(r=>Number.isSafeInteger(r.retention_ms)&&r.retention_ms>=now-86400000),"no stale/future fixture rows");
 const subset=recent.filter(r=>r.client==="transit"&&r.status==="failed"),totalText=n=>total+"?.trim()==="+JSON.stringify("共 "+n+" 条");
 check(subset.length>0&&subset.length<20,"fixture has both filter dimensions");
 registerAssetProtocol();
 for(const c of ["setConfig","testTransit","showOpenDialog","openDirectory","notification","software-log:open-folder","openSetting","showMessageBox","hiprint:clipboard-write"]){ipcMain.removeAllListeners(c);ipcMain.on(c,()=>got.blocked.push(c));}
 for(const [width,height] of [[1040,560],[1080,640]]){
   const tag=width+"x"+height;
   win=new BrowserWindow({show:false,width,height,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,preload:path.join(ROOT,"src/preload/console.js")}});
   win.webContents.setWindowOpenHandler(()=>({action:"deny"}));win.webContents.on("console-message",(_e,l,m)=>{if(l>=3)result.consoleErrors.push(m)});
   Object.defineProperty(win.webContents,"print",{value:()=>{throw Error("physical printing denied")}});
   await win.loadURL("app://bundle/console.html#/print-log");
   await wait(totalText(60)+" && "+rowCount+"===20",tag+" default real SQL retained total and first page");
   check(win.getBounds().width===width&&win.getBounds().height===height,tag+" actual native bounds");
   const g=await probe();result.windows.push({tag,default:g});
   await screenshot(tag+"-default");
   if(phase==="before"){
     check(g.dateControls===2&&!g.oneLine,tag+" reproduces two date fields and connection/status below actions");
     win.destroy();win=null;continue;
   }
   check(!g.dateControls&&g.oneLine&&g.noOverlap&&g.labels.every(x=>x.intact),tag+" date controls absent; two labeled filters and both actions align in one row");
   check(await js("document.querySelectorAll('.search-form select').length===2&&Array.from(document.querySelectorAll('.status-pill.status-unknown')).length>0&&Array.from(document.querySelectorAll('.status-pill.status-unknown')).every(el=>el.closest('tr').querySelector('.reprint-btn').disabled)"),tag+" exactly two filters, unconfirmed outcome not replayable");
   check(g.header.length===9&&g.header.every(x=>x.intact),tag+" all 9 table headers fit");
   check(g.dataFits,tag+" dates, statuses, operation and other fixed cells intact "+JSON.stringify(g.overflowCells));
   check(g.tableRegion.scrollHeight>g.tableRegion.height&&g.tableRegion.scrollWidth<=g.tableRegion.width+1&&g.pagerBottom<=g.viewport[1]+1&&g.htmlScroll[0]<=g.viewport[0]+1&&g.htmlScroll[1]<=g.viewport[1]+1,tag+" scroll confined to table; pagination visible");
   await select(".pl-page-size","100");await wait(rowCount+"===60",tag+" full retained history accessible");
   const actualIds=await js("Array.from(document.querySelectorAll('.table tbody tr:not(.empty-row)'),r=>r.cells[4].textContent.trim())");
   assert.deepEqual(actualIds,stored.map(r=>r.templateId));result.checks.push(tag+" all rows including near-24h entries match exact SQLite order");
   await select(".pl-page-size","20");await wait(rowCount+"===20",tag+" page size reset");
   await select('[aria-label="连接类型"]',"transit");await select('[aria-label="状态"]',"failed");
   check(await js(totalText(60)),tag+" draft filters do not silently alter table");await click(".pl-btn-primary");
   await wait(totalText(subset.length)+" && "+rowCount+"==="+subset.length,tag+" combined filters");
   const f=await probe();result.windows.at(-1).filtered=f;
   check(f.oneLine&&f.noOverlap&&f.labels.every(x=>x.intact)&&f.dataFits,tag+" selected filters and actual matching rows fit");
   check(await js("Array.from(document.querySelectorAll('.table tbody tr:not(.empty-row)')).every(r=>r.cells[2].textContent.trim()==='中转'&&r.cells[6].textContent.trim()==='失败')"),tag+" all matches use BOTH requested dimensions");
   const expected=subset.sort((a,b)=>b.t-a.t).map(r=>r.id);
   assert.deepEqual(await js("Array.from(document.querySelectorAll('.table tbody tr:not(.empty-row)'),r=>r.cells[4].textContent.trim())"),expected);
   await click(".table thead th:nth-child(2) button");await wait("document.querySelector('.table tbody tr:not(.empty-row) td:nth-child(5)').textContent.trim()==="+JSON.stringify(expected.at(-1)),tag+" ascending date sort");
   result.checks.push(tag+" sort preserves both applied filters");await screenshot(tag+"-filtered");
   await click(".pl-btn-danger");await wait(contains("全部 60 条"),tag+" clear uses complete retained scope, not filtered total");
   check(await js("document.activeElement.textContent.trim()==='取消'"),tag+" dangerous clear defaults to cancel");
   await click(".cd-btn:not(.cd-btn-primary)");check((await all(db,"SELECT count(*) n FROM print_logs"))[0].n===60,tag+" clear cancel writes nothing");
   win.destroy();win=null;
 }
 check(opened.length===1&&denied.length===0&&got.blocked.length===0,"only synthetic DB, no forbidden real device/network actions");
 check(result.consoleErrors.length===0,"no renderer console errors");
}
async function finish(e){if(e){result.error=String(e.stack||e);console.error(result.error)}fs.writeFileSync(path.join(dir,"evidence.json"),JSON.stringify(result,null,2));if(win&&!win.isDestroyed())win.destroy();if(db)await close(db);console.log("RETAINED_PRINT_LAYOUT "+JSON.stringify({phase,passed:!e,checks:result.checks,windows:result.windows.map(w=>({tag:w.tag,default:w.default.oneLine,filtered:w.filtered?.oneLine,cardHeight:w.default.cardHeight,dataFits:w.default.dataFits})),screens:result.screens,error:result.error}));app.exit(e?1:0)}
app.whenReady().then(main).then(()=>finish(),finish);
