"use strict";

const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..", "..", "..");

function read(relativePath) {
  const filePath = path.join(repoRoot, relativePath);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

function exists(relativePath) {
  return fs.existsSync(path.join(repoRoot, relativePath));
}

function record(risks, id, ok, detail) {
  if (!ok) {
    risks.push({ id, detail });
  }
}

function uniqueSorted(values) {
  return Array.from(new Set(values)).sort();
}

function sameSet(actual, expected) {
  const left = uniqueSorted(actual);
  const right = uniqueSorted(expected);
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function formatList(values) {
  return uniqueSorted(values).join(", ");
}

function getPackageBuildTargets(scripts) {
  return Object.keys(scripts).filter(
    (name) => /^build-/.test(name) && name !== "build-all",
  );
}

function getWorkflowMatrixValues(workflowText, fieldName) {
  const pattern = new RegExp(`^\\s*${fieldName}:\\s*([^\\s#]+)`, "gm");
  const values = [];
  let match;
  while ((match = pattern.exec(workflowText))) {
    values.push(match[1].replace(/^["']|["']$/g, ""));
  }
  return values;
}

function main() {
  const risks = [];
  const packageJson = JSON.parse(read("package.json"));
  const packageLock = JSON.parse(read("package-lock.json") || "{}");
  const electronGetUndiciVersion =
    packageLock.packages?.["node_modules/@electron/get/node_modules/undici"]
      ?.version || packageLock.packages?.["node_modules/undici"]?.version;
  const scripts = packageJson.scripts || {};
  const buildWrapper = read("tools/build-package.js");
  const rendererBuild = read("tools/build-renderer.js");
  const builderRunner = read("tools/run-electron-builder.js");
  const renameTool = read("tools/rename.js");
  const runtimeUtils = read("tools/utils.js");
  const printHtml = read("assets/print.html");
  const printSanitizer = read("assets/print-html-sanitizer.js");
  const printWindow = read("assets/print-window.js");
  const installersWorkflow = read(".github/workflows/installers.yml");
  const releaseWorkflow = read(".github/workflows/release.yml");
  const ciWorkflow = read(".github/workflows/ci.yml");
  const viteConfig = read("vite.config.ts");
  const rendererMain = read("src/renderer/app/windows/render/main.ts");
  const renderHtml = read("src/renderer/render.html");
  const rendererMainProcess = read("src/render.js");
  const rendererPreload = read("src/preload/render.js");
  const runnerTask = read("src/runner-task.js");
  const rendererSmoke = read(
    "tools/repro/runtime/render-window-esm-smoke.js",
  );
  const autoTagWorkflow = read(".github/workflows/plugin-bump.yml").replace(/\r\n/g, "\n");
  const electronScriptRunner = read("tools/repro/runtime/run-electron-script.js");
  const packageBuildTargets = getPackageBuildTargets(scripts);
  const installerMatrixScripts = getWorkflowMatrixValues(
    installersWorkflow,
    "script",
  );
  const releaseMatrixScripts = getWorkflowMatrixValues(releaseWorkflow, "script");
  const installerMatrixArtifacts = getWorkflowMatrixValues(
    installersWorkflow,
    "artifact",
  );
  const releaseMatrixArtifacts = getWorkflowMatrixValues(
    releaseWorkflow,
    "artifact",
  );

  const directBuilderScripts = Object.entries(scripts).filter(
    ([name, value]) => {
      return (
        /^build-/.test(name) &&
        typeof value === "string" &&
        (/&&/.test(value) || /electron-builder/.test(value))
      );
    },
  );

  record(
    risks,
    "BUILD-SCRIPTS-STILL-SHELL-CHAIN-ELECTRON-BUILDER",
    directBuilderScripts.length === 0,
    `build scripts should call a Node wrapper instead of shell-chaining electron-builder; offenders: ${directBuilderScripts
      .map(([name]) => name)
      .join(", ")}`,
  );

  record(
    risks,
    "IPP-RUNTIME-DEPENDENCY-MISSING",
    Object.prototype.hasOwnProperty.call(
      packageJson.dependencies || {},
      "ipp",
    ) &&
      packageLock.packages &&
      packageLock.packages["node_modules/ipp"] &&
      runtimeUtils.includes('require("ipp")'),
    "tools/utils.js handles ippPrint/ippRequest at runtime, so ipp must remain a direct packaged dependency and be present in package-lock.json.",
  );

  // Check the real package identity for every physical lock copy, not merely
  // the hoisted path; official tar8 is an npm alias of the actual tar package.
  const locked=packageLock.packages || {};
  const copies=name=>Object.entries(locked).filter(([p,v])=>p && (v.name || p.split("node_modules/").at(-1))===name).map(([,v])=>v);
  const pinned=(name,versions)=>copies(name).length>0&&copies(name).every(v=>versions.includes(v.version));
  record(
    risks,
    "TAR-OVERRIDE-MISSING",
    packageJson.overrides?.tar==="$tar" && packageJson.dependencies?.tar==="file:tools/dependency-compat/tar8" &&
      locked["node_modules/tar"]?.name==="hiprint-tar8-compat" &&
      locked["node_modules/tar"]?.resolved==="file:tools/dependency-compat/tar8" &&
      locked["node_modules/tar8"]?.name==="tar" &&
      pinned("tar",["8.2.2"]) && /^sha512-/.test(locked["node_modules/tar8"]?.integrity||"") &&
      /^https:\/\/registry\.npmjs\.org\/tar\//.test(locked["node_modules/tar8"]?.resolved||"") &&
      read(".npmrc").trim()==="install-links=true",
    "All real archive readers must use official tar 8.2.2; the distinct local adapter only preserves necessary legacy call shapes.",
  );

  record(
    risks,
    "WS-UNDICI-OVERRIDE-MISSING",
    packageJson.overrides?.ws==="8.23.0" && packageJson.overrides?.["node-gyp"]?.undici==="6.29.1" &&
      pinned("ws",["8.23.0"]) && pinned("undici",["6.29.1","7.30.1"]) &&
      pinned("engine.io",["6.6.13"]) && pinned("socket.io-parser",["4.2.7"]),
    "Use the audited WebSocket/HTTP engine versions in every compatible installed copy.",
  );

  record(
    risks,
    "BUILD-DEPENDENCY-OVERRIDES-MISSING",
    pinned("brace-expansion",["1.1.21","2.1.7","5.1.6"]) && pinned("form-data",["4.0.6"]) &&
      pinned("js-yaml",["4.3.3"]) && pinned("cross-spawn",["7.1.2"]) &&
      pinned("minimatch",["3.1.5","5.1.9","11.0.28"]) && pinned("semver",["5.7.3","6.3.2","7.8.6"]) &&
      pinned("zod",["4.6.7"]) && pinned("happy-dom",["21.0.4"]) &&
      pinned("jimp",["1.7.0"]) && pinned("electron-builder",["26.18.1"]) &&
      pinned("app-builder-lib",["26.18.1"]) && pinned("electron",["43.10.1"]) &&
      pinned("vite",["8.1.7"]) && pinned("@electron-internal/extract-zip",["1.0.11"]) &&
      copies("extract-zip").length===0,
    "Every sensitive package copy uses the audited versions; old extract-zip and Zod 3 must not re-enter the tree.",
  );

  record(
    risks,
    "STALE-RENDERER-ON-START",
    scripts.start?.startsWith("npm run build:renderer && ") &&
      scripts["build:renderer"] === "node ./tools/build-renderer.js",
    "npm start must rebuild renderer assets before launching Electron.",
  );

  record(
    risks,
    "BUILD-WRAPPER-MISSING",
    exists("tools/build-package.js") &&
      buildWrapper.includes("spawnSync") &&
      buildWrapper.includes("shell: false") &&
      buildWrapper.includes("run-electron-builder.js") &&
      buildWrapper.includes("build-renderer.js") &&
      buildWrapper.includes('"tools"') &&
      buildWrapper.includes('"rename"'),
    "tools/build-package.js should run build-renderer (bundles the ESM plugin into assets/), electron-builder, and rename through explicit argv arrays with shell disabled.",
  );

  record(
    risks,
    "ELECTRON-BUILDER-RUNNER-MISSING",
    exists("tools/run-electron-builder.js") &&
      builderRunner.includes('require("electron-builder/out/cli/cli")') &&
      builderRunner.includes("COREPACK_ENABLE_STRICT") &&
      builderRunner.includes("npm-cli.js") &&
      builderRunner.includes("shell: false") &&
      !builderRunner.includes("NODE_NO_WARNINGS"),
    "tools/run-electron-builder.js should route app-builder-lib npm collector calls through npm-cli.js without shell:true or warning suppression.",
  );

  record(
    risks,
    "GITHUB-INSTALLER-WORKFLOW-MISSING",
    exists(".github/workflows/installers.yml") &&
      !exists(".github/workflows/windows-installer.yml") &&
      installersWorkflow.includes("workflow_dispatch") &&
      !installersWorkflow.includes("windows-latest") &&
      installersWorkflow.includes("windows-2025-vs2026") &&
      installersWorkflow.includes("macos-15-intel") &&
      installersWorkflow.includes("macos-15") &&
      installersWorkflow.includes("ubuntu-latest") &&
      sameSet(installerMatrixScripts, packageBuildTargets),
    "GitHub Actions should provide a multi-platform installer artifact workflow with an explicit Windows runner label instead of a Windows-only workflow or floating windows-latest label.",
  );

  record(
    risks,
    "RENDERER-BUILD-WARNING-GUARD-MISSING",
    exists("tools/repro/build/renderer-build-warning-check.js") &&
      rendererBuild.includes("process.execPath") &&
      rendererBuild.includes("viteEntry") &&
      rendererBuild.includes("shell: false") &&
      !rendererBuild.includes("shell: isWin") &&
      rendererBuild.includes("bwip-js-min.js") &&
      printHtml.includes("./print-html-sanitizer.js") &&
      printHtml.includes("./print-window.js") &&
      !printHtml.includes("sanitizeNode(") &&
      !printHtml.includes("unsafe-inline' 'unsafe-eval") &&
      printSanitizer.includes("sanitizePrintFragment") &&
      printWindow.includes("hiprintPrintSanitizer") &&
      renderHtml.includes("script-src 'self' 'unsafe-eval'") &&
      viteConfig.includes('"bwip-js/browser"') &&
      viteConfig.includes("codeSplitting") &&
      rendererMain.includes("loadRuntimeScript") &&
      rendererMain.includes("print-html-sanitizer.js") &&
      rendererMain.includes('ipc.send("renderError"') &&
      rendererPreload.includes('"renderError"') &&
      rendererMainProcess.includes(
        "event.sender !== RENDER_WINDOW.webContents",
      ) &&
      runnerTask.includes("failRenderTask") &&
      rendererSmoke.includes("hasBwipRuntime"),
    "Renderer builds should invoke Vite without a shell, keep the complete bwip-js encoder table behind a local vendor boundary, split the print engine, and prove the real barcode runtime path.",
  );

  record(
    risks,
    "INSTALLER-MATRIX-SCRIPTS-DRIFT",
    sameSet(installerMatrixScripts, packageBuildTargets),
    `Installer workflow matrix scripts should exactly match package build targets. package.json=[${formatList(
      packageBuildTargets,
    )}], installers.yml=[${formatList(installerMatrixScripts)}]`,
  );

  record(
    risks,
    "GITHUB-INSTALLER-ARTIFACTS-MISSING",
    installersWorkflow.includes("actions/upload-artifact") &&
      installersWorkflow.includes("Verify installer outputs") &&
      installersWorkflow.includes("out/hiprint_${{ matrix.artifact }}-*.exe") &&
      installersWorkflow.includes(
        "out/hiprint_${{ matrix.artifact }}-*.exe.blockmap",
      ) &&
      installersWorkflow.includes("out/hiprint_${{ matrix.artifact }}-*.dmg") &&
      installersWorkflow.includes(
        "out/hiprint_${{ matrix.artifact }}-*.tar.xz",
      ) &&
      installersWorkflow.includes("out/hiprint_${{ matrix.artifact }}-*.deb") &&
      renameTool.includes(".exe.blockmap"),
    "The installer workflow should verify and upload Windows, macOS, and Linux installer artifacts.",
  );

  record(
    risks,
    "BUILD-WORKFLOWS-UPGRADE-SMOKE-MISSING",
    exists("tools/repro/updater/installed-upgrade-smoke.ps1") &&
      exists("tools/repro/runtime/packaged-main-startup-log-check.js") &&
      exists("tools/repro/runtime/run-electron-script.js") &&
      installersWorkflow.includes("installed-upgrade-smoke.ps1") &&
      installersWorkflow.includes("Smoke online upgrade restart") &&
      installersWorkflow.includes("run-electron-script.js") &&
      installersWorkflow.includes("packaged-main-startup-log-check.js") &&
      installersWorkflow.includes("matrix.artifact == 'win_x64'") &&
      installersWorkflow.includes("GITHUB_TOKEN") &&
      releaseWorkflow.includes("installed-upgrade-smoke.ps1") &&
      releaseWorkflow.includes("验证在线升级安装后可重启") &&
      releaseWorkflow.includes("run-electron-script.js") &&
      releaseWorkflow.includes("packaged-main-startup-log-check.js") &&
      releaseWorkflow.includes("matrix.artifact == 'win_x64'") &&
      releaseWorkflow.includes("GITHUB_TOKEN"),
    "Windows x64 build workflows should verify packaged startup SQLite logging, install a previous release, upgrade with the built installer, and verify restart via the installed-upgrade smoke before publishing artifacts.",
  );

  record(
    risks,
    "ELECTRON-SMOKE-RUNNER-MISSING-RUNTIME-RESTORE",
    electronScriptRunner.includes("restoreElectronPathFile") &&
      electronScriptRunner.includes("restoreElectronFromArtifact") &&
      electronScriptRunner.includes("getElectronPlatformPath") &&
      electronScriptRunner.includes("getElectronArch") &&
      electronScriptRunner.includes('fs.writeFileSync(pathFile, platformPath)') &&
      electronScriptRunner.includes('path.join(electronDir, "dist")') &&
      electronScriptRunner.includes('import("@electron/get")') &&
      electronScriptRunner.includes('import("@electron-internal/extract-zip")') &&
      electronScriptRunner.includes("downloadArtifact") &&
      electronScriptRunner.includes("verifyElectronArchive") && electronScriptRunner.includes("checksums.json") && electronScriptRunner.includes("assertOwnedTarget") &&
      !installersWorkflow.includes("npx electron tools/repro/runtime/packaged-main-startup-log-check.js") &&
      !releaseWorkflow.includes("npx electron tools/repro/runtime/packaged-main-startup-log-check.js"),
    "The packaged startup smoke should not depend on npx electron after electron-builder; its runner must restore Electron path.txt from an existing dist or recreate the Electron runtime directly from the Electron artifact.",
  );

  record(
    risks,
    "TAG-RELEASE-WORKFLOW-NOT-USING-BUILD-SCRIPTS",
    releaseWorkflow.includes("npm run ${{ matrix.script }}") &&
      releaseWorkflow.includes('node-version: "24"') &&
      !releaseWorkflow.includes("windows-latest") &&
      releaseWorkflow.includes("windows-2025-vs2026") &&
      releaseWorkflow.includes("macos-15-intel") &&
      sameSet(releaseMatrixScripts, packageBuildTargets) &&
      sameSet(releaseMatrixScripts, installerMatrixScripts) &&
      sameSet(releaseMatrixArtifacts, installerMatrixArtifacts) &&
      releaseWorkflow.includes("[0-9]*.[0-9]*.[0-9]*") &&
      !releaseWorkflow.includes("actions/download-artifact@v6") &&
      releaseWorkflow.includes("actions/download-artifact@v8") &&
      !releaseWorkflow.includes("softprops/action-gh-release@v2") &&
      releaseWorkflow.includes("softprops/action-gh-release@v3") &&
      releaseWorkflow.includes(
        "out/hiprint_${{ matrix.artifact }}-*.exe.blockmap",
      ),
    "The tag release workflow should use the same multi-platform build scripts, artifact checks, and Node 24-compatible release actions.",
  );

  record(
    risks,
    "RELEASE-MATRIX-SCRIPTS-DRIFT",
    sameSet(releaseMatrixScripts, packageBuildTargets) &&
      sameSet(releaseMatrixScripts, installerMatrixScripts),
    `Release workflow matrix scripts should exactly match package build targets and installer workflow scripts. package.json=[${formatList(
      packageBuildTargets,
    )}], installers.yml=[${formatList(
      installerMatrixScripts,
    )}], release.yml=[${formatList(releaseMatrixScripts)}]`,
  );

  record(
    risks,
    "RELEASE-MATRIX-ARTIFACTS-DRIFT",
    sameSet(releaseMatrixArtifacts, installerMatrixArtifacts),
    `Release workflow artifacts should match installer workflow artifacts. installers.yml=[${formatList(
      installerMatrixArtifacts,
    )}], release.yml=[${formatList(releaseMatrixArtifacts)}]`,
  );

  record(
    risks,
    "RELEASE-BUILD-AUDIT-GATE-MISSING",
    [installersWorkflow, releaseWorkflow].every(workflow=>{
      const audit=workflow.indexOf("run: npm audit --audit-level=high");
      return audit>=0 && audit < workflow.indexOf("npm run ${{ matrix.script }}") &&
        workflow.includes("tar8-compat-security-check.js") && workflow.includes("packaged-log-policy out/win-unpacked/resources/app.asar") && workflow.includes("github-candidate-release-fixture.js");
    }) && ciWorkflow.includes("tar8-compat-security-check.js") &&
    ciWorkflow.includes("electron-restore-security-check.js") && ciWorkflow.includes("jimp-capture-compat-check.js"),
    "Every release/installer matrix must pass the actual dependency/security gate before building; retain auto-tag and upgrade smoke behavior.",
  );
  record(
    risks,
    "AUTO-TAG-WORKFLOW-MISSING",
    exists(".github/workflows/plugin-bump.yml") &&
      autoTagWorkflow.includes("push:") &&
      autoTagWorkflow.includes("branches: [master, main]") &&
      autoTagWorkflow.includes("repository_dispatch") &&
      autoTagWorkflow.includes("secrets.RELEASE_PAT") &&
      autoTagWorkflow.includes(
        "startsWith(github.event.head_commit.message, 'chore(release): client ')",
      ) &&
      autoTagWorkflow.includes("run: npm ci --ignore-scripts --no-audit --no-fund") &&
      autoTagWorkflow.indexOf("run: npm ci --ignore-scripts --no-audit --no-fund") < autoTagWorkflow.indexOf("run: npm audit --package-lock-only --audit-level=high") &&
      autoTagWorkflow.includes("npm audit --package-lock-only --audit-level=high") &&
      autoTagWorkflow.indexOf("npm audit --package-lock-only --audit-level=high") < autoTagWorkflow.indexOf("- name: Prepare client version"+String.fromCharCode(10)) &&
      autoTagWorkflow.includes("npm version patch --no-git-tag-version") &&
      autoTagWorkflow.includes("--allow-same-version") &&
      autoTagWorkflow.includes('git push origin "${CLIENT_VERSION}"'),
    "The auto tag workflow should bump/tag valid branch pushes and plugin releases using RELEASE_PAT so tag pushes can trigger the release workflow.",
  );

  record(
    risks,
    "CI-UPGRADE-SMOKE-SYNTAX-MISSING",
    ciWorkflow.includes("installed-upgrade-smoke.ps1") &&
      ciWorkflow.includes("[scriptblock]::Create"),
    "CI syntax checks should parse the installed upgrade smoke PowerShell script.",
  );

  record(
    risks,
    "CI-RENDERER-WARNING-GATE-MISSING",
    ciWorkflow.includes("npm run typecheck") &&
      ciWorkflow.includes("npm audit --audit-level=high") &&
      ciWorkflow.includes("build-pipeline-check.js") &&
      ciWorkflow.includes("renderer-build-warning-check.js") &&
      ciWorkflow.includes("runner-task-check.js") &&
      ciWorkflow.includes("print-html-boundary-check.js"),
    "CI should audit all dependencies, typecheck the renderer, validate the static security/build contracts, and fail on renderer build warnings.",
  );

  console.log(
    JSON.stringify(
      {
        repoRoot,
        observed: risks.length,
        risks,
      },
      null,
      2,
    ),
  );

  if (risks.length > 0) {
    process.exitCode = 1;
  }
}

main();
