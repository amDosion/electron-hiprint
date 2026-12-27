"use strict";
require("./log-fixture-electron")(); // Isolated Electron test profile only.

const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const {
  DOM_PROBE_SCRIPT,
  MALICIOUS_PRINT_HTML,
  findSanitizerFailures,
} = require("./print-html-security-fixture");

const repoRoot = path.resolve(__dirname, "../../..");
app.getAppPath = () => repoRoot;

const {
  registerAssetSchemeAsPrivileged,
  registerAssetProtocol,
} = require(path.join(repoRoot, "src/asset-protocol"));

registerAssetSchemeAsPrivileged();
app.disableHardwareAcceleration();

function waitForIpc(channel, timeoutMs = 5000) {
  return Promise.race([
    new Promise((resolve) => ipcMain.once(channel, (_event, data) => resolve(data))),
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error(`${channel} timed out`)), timeoutMs),
    ),
  ]);
}

function finish(result) {
  result.failed = Boolean(result.failed);
  console.log("SMOKE_RESULT " + JSON.stringify(result));
  app.exit(result.failed ? 1 : 0);
}

const killTimer = setTimeout(() => {
  finish({ failed: true, error: "render sanitizer smoke timed out" });
}, 20000);
killTimer.unref?.();

app.whenReady().then(async () => {
  registerAssetProtocol();
  const result = { consoleErrors: [] };
  const win = new BrowserWindow({
    show: false,
    width: 240,
    height: 160,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(repoRoot, "src/preload/render.js"),
    },
  });

  win.webContents.on("console-message", (event) => {
    if (event.level >= 3) result.consoleErrors.push(event.message);
  });
  ipcMain.on("showMessageBox", (_event, data) => {
    result.unexpectedDialog = data;
  });

  try {
    await win.loadURL("app://bundle/render.html");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const capturePromise = waitForIpc("capturePage");
    win.webContents.send("png", {
      clientType: "local",
      socketId: "sanitizer-smoke",
      taskId: "render-sanitizer-smoke",
      html: MALICIOUS_PRINT_HTML,
    });
    const capture = await capturePromise;
    await new Promise((resolve) => setTimeout(resolve, 100));
    result.probe = await win.webContents.executeJavaScript(DOM_PROBE_SCRIPT);
    result.failures = findSanitizerFailures(result.probe);
    if (!(capture.width > 0) || !(capture.height > 0)) {
      result.failures.push("capture rect is empty");
    }
    if (result.unexpectedDialog) {
      result.failures.push("renderer showed an unexpected dialog");
    }
    result.failed = result.failures.length > 0 || result.consoleErrors.length > 0;
  } catch (error) {
    result.failed = true;
    result.error = String(error?.stack || error);
  }

  clearTimeout(killTimer);
  finish(result);
});

app.on("window-all-closed", () => {});
