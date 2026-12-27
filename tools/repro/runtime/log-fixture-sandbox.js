"use strict";
// No caller-selected DB paths. Consumers may open ONLY our newly-created fixture.
// This helper has no production imports and never inspects installed/user/developer DBs.
const fs=require("node:fs"), path=require("node:path"), os=require("node:os"), crypto=require("node:crypto"), assert=require("node:assert/strict");
const MARK=".hiprint-synthetic-fixture-v1";
function create(){
 const temp=fs.realpathSync(os.tmpdir()), dir=fs.mkdtempSync(path.join(temp,"hiprint-log-fixture-"));
 const nonce=crypto.randomUUID();fs.writeFileSync(path.join(dir,MARK),nonce,{flag:"wx"});
 return verify(dir,nonce);
}
function verify(dir,nonce){
 assert.equal(typeof dir,"string");assert.match(nonce||"",/^[a-f\d-]{36}$/i);
 const temp=fs.realpathSync(os.tmpdir()),root=path.resolve(dir);
 assert.equal(path.dirname(root).toLowerCase(),temp.toLowerCase());
 assert.match(path.basename(root),/^hiprint-log-fixture-[a-z\d]+$/i);
 assert.equal(fs.realpathSync(root).toLowerCase(),root.toLowerCase());const marker=path.join(root,MARK);assert.equal(fs.lstatSync(marker).isFile(),true);
 assert.equal(fs.readFileSync(marker,"utf8"),nonce);
 const dbPath=path.join(root,"database.sqlite");
 function ensure(expected){
  assert.equal(path.resolve(expected),dbPath);
  for(const name of [dbPath,dbPath+"-journal",dbPath+"-shm",dbPath+"-wal"]){
   if(fs.existsSync(name)){assert.equal(fs.lstatSync(name).isFile(),true);assert.equal(fs.realpathSync(name).toLowerCase(),name.toLowerCase());}
  }
  return dbPath;
 }
 ensure(dbPath);
 return {root,nonce,dbPath,ensure,clean(){verify(root,nonce);fs.rmSync(root,{recursive:true,force:false});}};
}
function installSqliteGuard(sqlite,s){
 const original=sqlite.Database,opened=[];sqlite.Database=new Proxy(original,{construct(target,args){
  s.ensure(args[0]);opened.push(path.resolve(args[0]));return Reflect.construct(target,args);
 }});return opened;
}
function loadIsolatedDb(file,electron,s){
 const {app}=electron, prop=Object.getOwnPropertyDescriptor(app,"isPackaged"), orig=app.getAppPath;
 const fake=path.join(s.root,"isolated-app","bundle");fs.mkdirSync(fake,{recursive:true});
 // Put migration source in a new directory. Intercept migration stat without performing it.
 app.setPath("userData",s.root);Object.defineProperty(app,"isPackaged",{value:true,configurable:true});
 app.getAppPath=()=>fake;
 const legacy=path.resolve(fake,"..","database.sqlite"), stat=fs.existsSync, copy=fs.copyFileSync;
 fs.existsSync=function(p,...rest){if(typeof p==="string" && path.resolve(p)===legacy)return false;return stat.call(fs,p,...rest);};
 fs.copyFileSync=function(){throw Error("fixture forbids database migration");};
 try{const db=require(file);s.ensure(db.getDatabasePath());return db;}
 finally{fs.existsSync=stat;fs.copyFileSync=copy;app.getAppPath=orig;if(prop)Object.defineProperty(app,"isPackaged",prop);else delete app.isPackaged;}
}
module.exports={create,verify,installSqliteGuard,loadIsolatedDb};
