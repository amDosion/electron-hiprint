"use strict";
// Verify the *actual packaged* log DB/SQLite wrapper on a synthetic old user DB.
// Uses the development Electron test host and never launches the packaged application.
const {s,opened,denied}=require("./log-fixture-electron")();
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),electron=require("electron"),{app}=electron;
const {loadIsolatedDb,installSqliteGuard}=require("./log-fixture-sandbox");
const {all,run,close,ROOT}=require("./log-fixture-business");
const requested=process.env.HIPRINT_FIXTURE_ASAR;
assert.ok(requested,"explicit candidate app.asar required");
const out=fs.realpathSync(path.join(ROOT,"out"));assert.ok(path.resolve(requested).toLowerCase().startsWith(out.toLowerCase()+path.sep)&&path.basename(requested)==="app.asar");const asar=fs.realpathSync(requested);
assert.ok(asar.toLowerCase().startsWith(out.toLowerCase()+path.sep)&&path.basename(asar)==="app.asar");
const req=require("node:module").createRequire(path.join(asar,"package.json"));
const sqlite=req("sqlite3").verbose(),handles=installSqliteGuard(sqlite,s);
const appRoot=path.dirname(asar),config=path.join(s.root,"config.json"),original=Buffer.from('{"mainTitle":"fixture","port":17521,"transitToken":"SYNTHETIC_ONLY"}');
fs.writeFileSync(config,original);
const now=Date.now(),old=now-25*3600000,fresh=now-60000,stamp=ms=>new Date(ms).toISOString().slice(0,19).replace("T"," "),today=stamp(now).slice(0,10);
let db;const checks=[];
async function main(){
 const seed=await new Promise((yes,no)=>{const d=new sqlite.Database(s.ensure(s.dbPath),e=>e?no(e):yes(d));});
 const v=await all(seed,"SELECT sqlite_version() AS version");
 await run(seed,"CREATE TABLE print_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,socketId TEXT,clientType TEXT,printer TEXT,templateId TEXT,data TEXT,pageNum INTEGER,status TEXT,errorMessage TEXT,rePrintAble INTEGER DEFAULT 1)");
 await run(seed,"CREATE TABLE software_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT,ts TEXT,level TEXT,msg TEXT,retention_ms INTEGER)");
 await run(seed,"CREATE TABLE business_orders(id INTEGER PRIMARY KEY,marker TEXT)");
 await run(seed,"INSERT INTO print_logs(timestamp,templateId,status) VALUES(?,?,'success'),(?,?,'success')",[stamp(fresh),"retained-print-fresh",stamp(old),"expired-print"]);
 await run(seed,"INSERT INTO software_logs(day,ts,level,msg,retention_ms) VALUES(?,?,'info','retained-software-fresh',?),(?,?,'info','expired-software',?),(?,?,'info','legacy-unknown',NULL)",[today,stamp(fresh),fresh,today,stamp(old),old,today,stamp(fresh)]);
 await run(seed,"INSERT INTO business_orders VALUES(1,'untouched-business-sentinel')");await close(seed);
 db=loadIsolatedDb(path.join(asar,"tools/database.js"),electron,s);
 await Promise.all([db.whenPrintReady(),db.whenSoftwareReady()]);
 assert.deepEqual(await all(db,"SELECT templateId FROM print_logs"),[{templateId:"retained-print-fresh"}]);checks.push("packed main DB migration keeps valid current legacy UTC print, prunes expired");
 assert.deepEqual(await all(db,"SELECT msg FROM software_logs"),[{msg:"retained-software-fresh"}]);checks.push("packed main DB migration keeps valid current software epoch, prunes expired/unknown");
 assert.deepEqual(await all(db,"SELECT * FROM business_orders"),[{id:1,marker:"untouched-business-sentinel"}]);
 assert.deepEqual(fs.readFileSync(config),original);checks.push("unrelated table and synthetic settings unchanged");
 assert.ok(v[0].version);assert.ok(req.resolve("sqlite3").startsWith(asar+path.sep));
 const cp=require("node:child_process"),orig={};let attempts=0;
 for(const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"]){orig[k]=cp[k];cp[k]=()=>{attempts++;throw Error("test disallows executing any PDF/printing helper");};}
 const pdf=req("pdf-to-printer");assert.equal(typeof pdf.print,"function");
 const winPdf=req("win32-pdf-printer");assert.equal(typeof winPdf.getPaperSizeInfo,"function");
 for(const [k,v]of Object.entries(orig))cp[k]=v;assert.equal(attempts,0);checks.push("packaged PDF helper exports resolvable; process execution guard observed zero calls");
 assert.ok(!denied.length);assert.equal(handles.length,2);
 const receipt={checks,sqlite:v[0].version,electron:process.versions.electron,packagedVersion:JSON.parse(fs.readFileSync(path.join(asar,"package.json"),"utf8")).version,archive:asar,profile:"synthetic fixture",actualPrint:false,actualInstall:false,actualNetwork:false};
 console.log(JSON.stringify(receipt,null,2));
}
app.whenReady().then(main).then(async()=>{if(db)await close(db);app.exit(0);},async e=>{console.error(e.stack||e);if(db)await close(db);app.exit(1);});
