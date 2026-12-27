"use strict";
// No application main/preload, printer, settings, database, network or production profile.
// Runs the actual compiled Vue SFC in a sandboxed Electron DOM. Parent creates a new
// OS-temp Chromium profile before Electron starts. No npm start; no renderer build needed.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "../../..");
if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hiprint-confirm-dom-"));
  const env = { ...process.env, HIPRINT_CONFIRM_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnSync(require("electron"), ["--user-data-dir=" + profile, "--disable-background-networking", "--disable-gpu", __filename, ...process.argv.slice(2)], { env, encoding:"utf8", timeout:30000, windowsHide:true });
  process.stdout.write(child.stdout || "");
  if (child.error) process.stderr.write(String(child.error));
  if (child.status !== 0) process.stderr.write(child.stderr || "");
  process.exit(child.status ?? 1);
}
const { app, BrowserWindow, session } = require("electron");
const profile = process.env.HIPRINT_CONFIRM_PROFILE;
if (!profile || path.dirname(profile) !== os.tmpdir() || !path.basename(profile).startsWith("hiprint-confirm-dom-")) throw Error("fresh temporary profile required");
app.setPath("userData",profile); app.setPath("sessionData",profile);
const baseline = false;
const target = "src/renderer/app/shared/ConfirmDialog.vue";
const filename = path.join(root,target);
const compiler = require("@vue/compiler-sfc");
const ts = require("typescript");
const src = fs.readFileSync(filename,"utf8");
const descriptor = compiler.parse(src).descriptor;
const css = descriptor.styles.map(s=>compiler.compileStyle({source:s.content,filename,id:"data-v-confirm-qa",scoped:!!s.scoped}).code).join("\n");
const script = compiler.compileScript(descriptor,{ id:"confirm-qa", inlineTemplate:true });
const js = ts.transpileModule(script.content,{ compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS } }).outputText;
(async () => {
  await app.whenReady();
  const isolate = session.fromPartition("confirm-isolated");
  isolate.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*","ws://*/*","wss://*/*"]},(_,cb)=>cb({cancel:true}));
  const win = new BrowserWindow({show:false,width:1040,height:560,webPreferences:{session:isolate,backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});
  const wc = win.webContents;
  await wc.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent("<!doctype html><html lang=zh><title>Confirm QA</title><body><div id='app'></div></body></html>"));
  await wc.executeJavaScript(fs.readFileSync(require.resolve("vue/dist/vue.global.prod.js"),"utf8")+"\n;void 0;");
  await wc.executeJavaScript("(function(){const exports={};const require=k=>{if(k==='vue')return Vue;throw Error(k);};"+js+"\nwindow.CD=exports.default;window.CD.__scopeId='data-v-confirm-qa';})();");
  await wc.insertCSS(css);
  await wc.executeJavaScript("window.state={v:Vue.ref(false),b:Vue.ref(false),d:Vue.ref(false),c:0,x:0};window.vm=Vue.createApp({setup(){const s=state;return ()=>Vue.h('div',[Vue.h('button',{id:'open',onClick:()=>s.v.value=true},'open'),Vue.h('button',{id:'outside'},'outside'),Vue.h(CD,{visible:s.v.value,busy:s.b.value,destructive:s.d.value,title:'全部记录',message:'不可恢复',onCancel(){s.x++;s.v.value=false},onConfirm(){s.c++;s.b.value=true}})])}}).mount('#app');void 0;");
  const results = {};
  const run = t=>wc.executeJavaScript(t);
  await run("document.querySelector('#open').focus();document.querySelector('#open').click();");
  await run("Vue.nextTick().then(()=>Vue.nextTick())");
  results.nonDestructiveStyle = await run("!document.querySelector('.cd-btn-primary').classList.contains('cd-btn-danger') && getComputedStyle(document.querySelector('.cd-btn-primary')).backgroundImage.includes('gradient')");
  await run("state.d.value=true");
  results.explicitDangerStyle = await run("Vue.nextTick().then(()=>getComputedStyle(document.querySelector('.cd-btn-primary')).color==='rgb(166, 27, 45)' && getComputedStyle(document.querySelector('.cd-btn-primary')).backgroundColor==='rgb(255, 247, 247)')");
  results.focusCancel = await run("document.activeElement===document.querySelector('.cd-actions button')");
  results.labelAndDescription = await run("(()=>{const d=document.querySelector('[role=dialog]');return document.getElementById(d.getAttribute('aria-labelledby'))?.textContent==='全部记录'&&document.getElementById(d.getAttribute('aria-describedby'))?.textContent==='不可恢复'})()");
  const key = async (type,mod=[])=>{wc.sendInputEvent({type:"keyDown",keyCode:type,modifiers:mod});if(type==="Enter")wc.sendInputEvent({type:"char",keyCode:"\r",modifiers:mod});wc.sendInputEvent({type:"keyUp",keyCode:type,modifiers:mod});await new Promise(resolve=>setTimeout(resolve,35));};
  await run("document.querySelector('.cd-actions button').focus()");
  await key("Tab",["shift"]);results.wrapBack=await run("document.activeElement===document.querySelector('.cd-btn-primary')");
  await key("Tab");results.wrapForward=await run("document.activeElement===document.querySelector('.cd-actions button')");
  await run("document.querySelector('#outside').focus()");
  results.inertBackground=await run("document.activeElement!==document.querySelector('#outside')");
  await key("Escape");
  results.escapeCancel=await run("state.x===1 && state.c===0 && !state.v.value");
  results.restoreFocus=await run("document.activeElement===document.querySelector('#open')");
  await run("state.v.value=false;state.b.value=false;state.x=0;state.c=0");
  await run("document.querySelector('#open').focus();document.querySelector('#open').click()");
  await run("Vue.nextTick().then(()=>Vue.nextTick())");
  await key("Enter"); // browser's default activation, with no explicit confirm focus
  results.defaultKeyboardSafe=await run("state.x===1 && state.c===0 && !state.v.value");
  await run("state.v.value=true;state.b.value=false;state.x=0;state.c=0");
  await run("Vue.nextTick().then(()=>Vue.nextTick())");
  await run("const b=document.querySelector('.cd-btn-primary');b.click();b.click();");
  results.doubleClickOnce=await run("state.c===1");
  results.busyDisables=await run("Array.from(document.querySelectorAll('.cd-actions button')).every(b=>b.disabled)&&document.querySelector('[role=dialog]').getAttribute('aria-busy')==='true'");
  await run("document.querySelector('.cd-mask').click()");
  await key("Escape");
  results.busyDoesNotDismiss=await run("state.v.value===true && state.x===0");
  const ok = Object.values(results).every(Boolean);
  console.log("CONFIRM_DOM_RESULT "+JSON.stringify({baseline,target,sha256:require("node:crypto").createHash("sha256").update(src).digest("hex"),electron:process.versions.electron,isolated:true,results,ok}));
  win.destroy(); app.exit(ok ? 0 : 1);
})().catch(e=>{console.error(e);app.exit(2)});
