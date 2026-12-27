"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),sb=require("./log-fixture-sandbox");
module.exports=function guard(){
 const s=sb.verify(process.env.HIPRINT_FIXTURE_ROOT,process.env.HIPRINT_FIXTURE_NONCE);
 const {app,session}=require("electron");process.on("uncaughtException",err=>{process.stderr.write("isolated fixture uncaught error: "+String(err.stack||err)+"\n");app.exit(1);});const profile=path.join(s.root,"profile");
 assert.equal(path.resolve(app.commandLine.getSwitchValue("user-data-dir")),profile);
 for(const [k,name] of Object.entries({APPDATA:"roaming",LOCALAPPDATA:"local",HOME:"home"}))assert.equal(path.resolve(process.env[k]),path.join(s.root,name));
 app.setPath("userData",s.root);app.setPath("sessionData",profile);
 app.setPath("crashDumps",path.join(s.root,"crash"));app.disableHardwareAcceleration();
 const opened=sb.installSqliteGuard(require("sqlite3").verbose(),s);const denied=[];
 app.whenReady().then(()=>{
 const ses=session.defaultSession;ses.setPermissionRequestHandler((_wc,_perm,cb)=>cb(false));ses.setPermissionCheckHandler(()=>false);
 ses.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*","ws://*/*","wss://*/*","ftp://*/*"]},(d,cb)=>{denied.push(d.url);cb({cancel:true});});
 });
 return {s,opened,denied};
};
