"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const repoRoot = path.resolve(__dirname, "../../..");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function getElectronPlatform() {
  return process.env.ELECTRON_INSTALL_PLATFORM || process.env.npm_config_platform || process.platform;
}

function getElectronArch(platform = getElectronPlatform()) {
  const explicit = process.env.ELECTRON_INSTALL_ARCH || process.env.npm_config_arch;
  if (explicit) return explicit;
  if (platform === "darwin" && process.platform === "darwin" && process.arch === "x64") {
    // Match the official Electron installer under Rosetta when no arch was requested.
    const r = spawnSync("sysctl", ["-in", "sysctl.proc_translated"], { encoding: "utf8", shell: false });
    if (r.status === 0 && r.stdout.trim() === "1") return "arm64";
  }
  return process.arch;
}

function getElectronPlatformPath(platform = getElectronPlatform()) {
  switch (platform) {
    case "mas":
    case "darwin": return "Electron.app/Contents/MacOS/Electron";
    case "win32": return "electron.exe";
    case "freebsd":
    case "openbsd":
    case "linux": return "electron";
    default: throw Error("Electron builds are not available on platform: " + platform);
  }
}

function getElectronDistRoot(electronDir) {
  return process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(electronDir, "dist");
}

function matchesDistribution(distRoot, version, platformPath) {
  try {
    const binary = path.join(distRoot, platformPath);
    return fs.statSync(binary).isFile() &&
      fs.readFileSync(path.join(distRoot, "version"), "utf8").trim().replace(/^v/, "") === version;
  } catch { return false; }
}

function restoreElectronPathFile(electronDir, pathFile, version, platformPath = getElectronPlatformPath()) {
  const distRoot = getElectronDistRoot(electronDir);
  if (!matchesDistribution(distRoot, version, platformPath)) return false;
  fs.writeFileSync(pathFile, platformPath);
  return true;
}

function assertOwnedTarget(electronDir, distRoot) {
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    throw Error("External Electron distribution is read-only; restore the matching runtime there yourself");
  }
  const realDir=fs.realpathSync(electronDir);
  if (path.resolve(distRoot) !== path.join(realDir,"dist") || path.resolve(electronDir) !== realDir) {
    throw Error("Electron restore target must be the local package dist");
  }
  if (fs.existsSync(distRoot) && !fs.lstatSync(distRoot).isDirectory()) {
    throw Error("Electron local dist is not an owned directory");
  }
  if (fs.existsSync(distRoot) && fs.realpathSync(distRoot)!==distRoot) {
    throw Error("Refusing to restore into an indirect Electron distribution");
  }
}

async function verifyElectronArchive(zipPath, expectedSha256) {
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256 || "")) throw Error("Official package checksum missing or invalid");
  const hash=createHash("sha256");
  for await (const chunk of fs.createReadStream(zipPath)) hash.update(chunk);
  const observed=hash.digest("hex");
  if (observed!==expectedSha256.toLowerCase()) throw Error("Electron archive checksum mismatch");
  return observed;
}

async function restoreElectronFromArtifact(electronDir, pathFile, version, platform, arch, platformPath) {
  const distRoot=getElectronDistRoot(electronDir);
  assertOwnedTarget(electronDir,distRoot);
  const {downloadArtifact}=await import("@electron/get");
  const {extract}=await import("@electron-internal/extract-zip");
  // Always use the checksums supplied by the exact installed official npm package.
  // Remote checksum/env switches must not weaken the trust anchor.
  const checksums=JSON.parse(fs.readFileSync(path.join(electronDir,"checksums.json"),"utf8"));
  const archiveName="electron-v"+version+"-"+platform+"-"+arch+".zip";
  const expected=checksums[archiveName];
  if (!/^[a-f0-9]{64}$/i.test(expected || "")) throw Error("No official checksum for "+archiveName);
  const zipPath=await downloadArtifact({
    version,artifactName:"electron",cacheRoot:process.env.electron_config_cache,checksums,platform,arch,
  });
  const digest=await verifyElectronArchive(zipPath,expected);
  const staging=fs.mkdtempSync(path.join(electronDir,".hiprint-verified-stage-"));
  let backup;
  try {
    // This native extractor is for official, hash-verified Electron artifact only.
    await extract(zipPath,{dir:staging});
    if (!matchesDistribution(staging,version,platformPath)) throw Error("Verified distribution does not contain matching executable and version");
    assertOwnedTarget(electronDir,distRoot);
    if (fs.existsSync(distRoot)) {
      backup=path.join(electronDir,"dist-incomplete-"+randomUUID());
      fs.renameSync(distRoot,backup);
    }
    try { fs.renameSync(staging,distRoot); }
    catch(e){ if(backup&&!fs.existsSync(distRoot))fs.renameSync(backup,distRoot);throw e; }
    fs.writeFileSync(pathFile,platformPath);
    console.log("[electron-restore] verified",archiveName,digest);
  } finally {
    // Only remove the newly generated local staging directory. Preserve any
    // previous partial distribution separately for recovery/diagnosis.
    if (fs.existsSync(staging)) {
      if(path.dirname(staging)!==electronDir || !path.basename(staging).startsWith(".hiprint-verified-stage-") ||
         fs.realpathSync(staging)!==staging) throw Error("Invalid restore staging directory");
      fs.rmSync(staging,{recursive:true,force:true});
    }
  }
}

async function ensureElectronInstall() {
  const electronDir=path.join(repoRoot,"node_modules","electron");
  const pathFile=path.join(electronDir,"path.txt");
  const {version}=JSON.parse(fs.readFileSync(path.join(electronDir,"package.json"),"utf8"));
  const platform=getElectronPlatform(),arch=getElectronArch(platform),platformPath=getElectronPlatformPath(platform);
  if (restoreElectronPathFile(electronDir,pathFile,version,platformPath)) return;
  // In particular, never recursively remove or write an invalid external override.
  assertOwnedTarget(electronDir,getElectronDistRoot(electronDir));
  await restoreElectronFromArtifact(electronDir,pathFile,version,platform,arch,platformPath);
}

async function main() {
  const [script,...scriptArgs]=process.argv.slice(2);
  if (!script) fail("Usage: node tools/repro/runtime/run-electron-script.js <script> [...args] or --ensure-only");
  if (script === "--ensure-only") { await ensureElectronInstall(); return; }
  const scriptPath=path.resolve(repoRoot,script);
  if (!fs.existsSync(scriptPath)) fail("Electron script does not exist: "+scriptPath);
  await ensureElectronInstall();
  const electronBin=require(path.join(repoRoot,"node_modules","electron"));
  const result=spawnSync(electronBin,[scriptPath,...scriptArgs],{
    cwd:repoRoot,env:process.env,stdio:"inherit",shell:false,
  });
  if (result.error) fail("Failed to run Electron script: "+result.error.message);
  if (result.signal) fail("Electron script terminated by signal "+result.signal);
  process.exit(result.status===null?1:result.status);
}

module.exports={getElectronPlatform,getElectronArch,getElectronPlatformPath,restoreElectronPathFile,verifyElectronArchive,ensureElectronInstall};
if(require.main===module)main().catch(error=>fail(error&&error.stack?error.stack:String(error)));
