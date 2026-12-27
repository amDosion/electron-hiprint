"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),cp=require("node:child_process");
const {verifyElectronArchive,restoreElectronPathFile,getElectronPlatformPath}=require("./run-electron-script");
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"hiprint-electron-restore-test-"));
const checks=[],saved=process.env.ELECTRON_OVERRIDE_DIST_PATH;
async function main(){
 const archive=path.join(root,"synthetic.zip"),data=Buffer.from("checksum gate only; no extractor invocation");fs.writeFileSync(archive,data);
 const hash=crypto.createHash("sha256").update(data).digest("hex");
 assert.equal(await verifyElectronArchive(archive,hash),hash);checks.push("exact official-style digest accepts matching bytes");
 await assert.rejects(verifyElectronArchive(archive,"0".repeat(64)),/checksum mismatch/);
 await assert.rejects(verifyElectronArchive(archive,undefined),/checksum missing/);
 checks.push("wrong or absent digest rejected");
 delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
 const local=path.join(root,"electron"),dist=path.join(local,"dist"),pathFile=path.join(local,"path.txt"),platformPath=getElectronPlatformPath();
 fs.mkdirSync(path.dirname(path.join(dist,platformPath)),{recursive:true});fs.writeFileSync(path.join(dist,platformPath),"synthetic only, never executed");fs.writeFileSync(path.join(dist,"version"),"43.10.1\n");
 assert.ok(restoreElectronPathFile(local,pathFile,"43.10.1",platformPath));assert.equal(fs.readFileSync(pathFile,"utf8"),platformPath);
 assert.equal(restoreElectronPathFile(local,pathFile,"43.10.2",platformPath),false);checks.push("existing matching distribution repairs local path marker; wrong version not accepted");
 const outside=path.join(root,"external");fs.mkdirSync(outside);const sentinel=path.join(outside,"PRESERVE");fs.writeFileSync(sentinel,"untouched");
 const env={...process.env,ELECTRON_OVERRIDE_DIST_PATH:outside};
 const r=cp.spawnSync(process.execPath,[require.resolve("./run-electron-script"),"--ensure-only"],{env,encoding:"utf8",windowsHide:true,timeout:15000});
 assert.equal(r.status,1,r.stdout+r.stderr);assert.match(r.stderr,/External Electron distribution is read-only/);
 assert.deepEqual(fs.readdirSync(outside),["PRESERVE"]);assert.equal(fs.readFileSync(sentinel,"utf8"),"untouched");
 checks.push("invalid external override refused without download, deletion or write");
 console.log(JSON.stringify({checks,passed:true,syntheticOnly:true}));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 if(saved===undefined)delete process.env.ELECTRON_OVERRIDE_DIST_PATH;else process.env.ELECTRON_OVERRIDE_DIST_PATH=saved;
 assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));assert.match(path.basename(root),/^hiprint-electron-restore-test-/);fs.rmSync(root,{recursive:true,force:true});
});
