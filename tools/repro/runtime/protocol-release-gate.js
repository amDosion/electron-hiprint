'use strict';
// Self-contained source-level protocol regression. Never accesses a sibling repository,
// user data, real printers, a relay service or publishing credentials.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'../../..');
const checks=[
  "tools/repro/runtime/binary-transfer-contract-check.js",
  "tools/repro/runtime/fragment-routing-entry-check.js",
  "tools/repro/runtime/print-fragment-hole-check.js",
  "tools/repro/runtime/print-log-query-sqlite-check.js",
  "tools/repro/runtime/queue-deadline-check.js",
  "tools/repro/runtime/refresh-printer-contract-check.js",
  "tools/repro/runtime/relay-routing-contract-check.js",
  "tools/repro/runtime/remote-status-contract-check.js",
  "tools/repro/runtime/socket-handler-contract-check.js",
  "tools/repro/security/file-export-phase08-check.js"
];
const home=fs.mkdtempSync(path.join(os.tmpdir(),'hiprint-release-contract-'));
const env={HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,TMPDIR:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,XDG_STATE_HOME:home,XDG_DATA_HOME:home,CI:'true'};
for(const k of ['PATH','SystemRoot','SYSTEMROOT','WINDIR','ComSpec','PATHEXT','LANG','LC_ALL'])if(process.env[k])env[k]=process.env[k];
const result=[];
try{
  for(const name of checks){
    if(!/^tools\/repro\/(runtime|security)\/[a-z0-9-]+\.js$/.test(name))throw Error('Unsafe contract path');
    const target=path.join(root,name);
    if(!fs.statSync(target).isFile())throw Error('Required contract missing: '+name);
    const r=spawnSync(process.execPath,[target],{cwd:root,env,stdio:'inherit',windowsHide:true,timeout:90000});
    if(r.error||r.status!==0)throw Error(name+' failed: '+(r.error?.message||r.signal||r.status));
    result.push(name);
  }
  console.log(JSON.stringify({phase:'protocol-source-release-gate',checked:result,passed:result.length,physicalHardware:false,siblingCheckoutRequired:false}));
}finally{
  const parent=fs.realpathSync(os.tmpdir()),here=fs.realpathSync(home);
  if(path.basename(here).startsWith('hiprint-release-contract-')&&path.dirname(here)===parent)fs.rmSync(home,{recursive:true,force:true});
}
