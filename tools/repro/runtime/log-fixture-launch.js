"use strict";
// Launch only an allow-listed isolated Electron test. Profile is configured BEFORE Electron starts.
const fs=require("node:fs"),path=require("node:path"),child=require("node:child_process"),assert=require("node:assert/strict");
const {create}=require("./log-fixture-sandbox");
const mode=process.argv[2],names={"ui":"log-fixture-ui","smoke-print":"printlog-window-render-smoke","smoke-software":"softwarelog-window-render-smoke","layout":"printlog-scroll-layout-check","six":"set-window-render-smoke","store":"software-log-store-check","legacy-perf":"log-window-performance-check","retention":"log-retention-live-electron","retained-print-layout":"print-log-retained-layout-check","packaged-log-policy":"packaged-log-policy-check","status":"index-window-render-smoke","render":"render-window-esm-smoke","print-sanitize":"print-window-sanitizer-smoke","render-sanitize":"render-window-sanitizer-smoke"};
assert.ok(Object.hasOwn(names,mode),"unknown fixture");
const s=create(),paths={};for(const x of ["roaming","local","profile","cache","crash","home","temp"]) {paths[x]=path.join(s.root,x);fs.mkdirSync(paths[x]);}
const env={...process.env,APPDATA:paths.roaming,LOCALAPPDATA:paths.local,USERPROFILE:paths.home,HOME:paths.home,HIPRINT_FIXTURE_ROOT:s.root,HIPRINT_FIXTURE_NONCE:s.nonce,HIPRINT_PERF_DB:s.dbPath};
for(const k of ["ELECTRON_RUN_AS_NODE","NODE_OPTIONS","ELECTRON_ENABLE_LOGGING","ELECTRON_ENABLE_STACK_DUMPING","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","HIPRINT_CAPTURE_SETTINGS_DIR","HIPRINT_CAPTURE_SETTINGS_OUT","HIPRINT_MIN_WINDOW"])delete env[k];
if(mode==="packaged-log-policy"){const root=path.resolve(__dirname,"../../.."),requested=path.resolve(process.argv[3]||"");assert.ok(requested.toLowerCase().startsWith(path.join(root,"out").toLowerCase()+path.sep)&&path.basename(requested)==="app.asar");env.HIPRINT_FIXTURE_ASAR=requested;} else {delete env.HIPRINT_FIXTURE_ASAR;}
const r=child.spawnSync(require("electron"),["--user-data-dir="+paths.profile,"--disk-cache-dir="+paths.cache,"--crash-dumps-dir="+paths.crash,"--disable-background-networking","--disable-component-update","--disable-sync","--no-proxy-server","--no-first-run",path.join(__dirname,names[mode]+".js"),...(mode==="packaged-log-policy"?process.argv.slice(3,4):[])],{env,windowsHide:true,stdio:"inherit",timeout:180000});
try{s.clean();}catch(e){console.warn("isolated profile cleanup pending: "+e.code);}
if(r.error)throw r.error;process.exitCode=typeof r.status==="number"?r.status:1;
