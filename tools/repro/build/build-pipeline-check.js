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
  const autoTagWorkflow = read(".github/workflows/plugin-bump.yml");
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

  record(
    risks,
    "TAR-OVERRIDE-MISSING",
    packageJson.overrides &&
      packageJson.overrides.tar === "7.5.20" &&
      packageLock.packages &&
      packageLock.packages["node_modules/tar"] &&
      packageLock.packages["node_modules/tar"].version === "7.5.20",
    "tar must be pinned to 7.5.20 at the root override and in package-lock.json so electron-builder, sqlite3, and node-gyp cannot resolve a vulnerable tar 7.5.16 transitive copy.",
  );

  record(
    risks,
    "WS-UNDICI-OVERRIDE-MISSING",
    packageJson.overrides &&
      packageJson.overrides.ws === "8.21.1" &&
      packageJson.overrides["node-gyp"] &&
      packageJson.overrides["node-gyp"].undici === "6.27.0" &&
      packageLock.packages &&
      packageLock.packages["node_modules/ws"] &&
      packageLock.packages["node_modules/ws"].version === "8.21.1" &&
      packageLock.packages["node_modules/node-gyp/node_modules/undici"] &&
      packageLock.packages["node_modules/node-gyp/node_modules/undici"].version ===
        "6.27.0" &&
      electronGetUndiciVersion?.startsWith("7."),
    "ws must be pinned to 8.21.1 so engine.io and socket.io-adapter cannot resolve the vulnerable 8.20.1 line; only node-gyp's 6.x undici branch should be pinned to 6.27.0, while @electron/get keeps its compatible 7.x line.",
  );

  const buildDependencyOverrides = {
    "brace-expansion@1.1.15": "1.1.16",
    "brace-expansion@2.1.1": "2.1.2",
    "brace-expansion@5.0.6": "5.0.7",
    "form-data@4.0.5": "4.0.6",
    "js-yaml@4.2.0": "4.3.0",
  };
  record(
    risks,
    "BUILD-DEPENDENCY-OVERRIDES-MISSING",
    Object.entries(buildDependencyOverrides).every(
      ([dependency, version]) => packageJson.overrides?.[dependency] === version,
    ) &&
      packageLock.packages?.["node_modules/brace-expansion"]?.version ===
        "1.1.16" &&
      packageLock.packages?.[
        "node_modules/@electron/universal/node_modules/brace-expansion"
      ]?.version === "2.1.2" &&
      packageLock.packages?.[
        "node_modules/filelist/node_modules/brace-expansion"
      ]?.version === "2.1.2" &&
      packageLock.packages?.[
        "node_modules/app-builder-lib/node_modules/brace-expansion"
      ]?.version === "5.0.7" &&
      packageLock.packages?.["node_modules/form-data"]?.version === "4.0.6" &&
      packageLock.packages?.["node_modules/js-yaml"]?.version === "4.3.0",
    "Build-only transitive dependencies must stay on the patched brace-expansion, form-data, and js-yaml releases so the complete audit remains clean.",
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
      electronScriptRunner.includes('require("@electron/get")') &&
      electronScriptRunner.includes('require("extract-zip")') &&
      electronScriptRunner.includes("downloadArtifact") &&
      electronScriptRunner.includes("install.js") &&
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
    "AUTO-TAG-WORKFLOW-MISSING",
    exists(".github/workflows/plugin-bump.yml") &&
      autoTagWorkflow.includes("push:") &&
      autoTagWorkflow.includes("branches: [master, main]") &&
      autoTagWorkflow.includes("repository_dispatch") &&
      autoTagWorkflow.includes("secrets.RELEASE_PAT") &&
      autoTagWorkflow.includes(
        "startsWith(github.event.head_commit.message, 'chore(release): client ')",
      ) &&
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
