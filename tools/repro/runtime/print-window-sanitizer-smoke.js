"use strict";
require("./log-fixture-electron")(); // Isolated Electron test profile only.

const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, ipcMain } = require("electron");
const {
  DOM_PROBE_SCRIPT,
  MALICIOUS_PRINT_HTML,
  findSanitizerFailures,
} = require("./print-html-security-fixture");

const repoRoot = path.resolve(__dirname, "../../..");
app.getAppPath = () => repoRoot;
app.disableHardwareAcceleration();

function waitForDone(timeoutMs = 5000) {
  return Promise.race([
    new Promise((resolve) => ipcMain.once("do", (_event, data) => resolve(data))),
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error("print window done timed out")), timeoutMs),
    ),
  ]);
}

function finish(result) {
  result.failed = Boolean(result.failed);
  console.log("SMOKE_RESULT " + JSON.stringify(result));
  app.exit(result.failed ? 1 : 0);
}

const killTimer = setTimeout(() => {
  finish({ failed: true, error: "print sanitizer smoke timed out" });
}, 20000);
killTimer.unref?.();

app.whenReady().then(async () => {
  const result = { consoleErrors: [], passes: [] };
  const win = new BrowserWindow({
    show: false,
    width: 240,
    height: 160,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(repoRoot, "src/preload/print.js"),
    },
  });

  win.webContents.on("console-message", (event) => {
    if (event.level >= 3) result.consoleErrors.push(event.message);
  });

  try {
    await win.loadURL(
      pathToFileURL(path.join(repoRoot, "assets/print.html")).href,
    );
    // A historical direct renderer reprint event is intentionally no longer a print producer.
    // The main queue owns replay; both first print and validated replay render through print-new.
    // print-task-ownership-check separately exercises the actual replay queue and lease.
    let directCompletions = 0;
    const unexpectedDirect = () => { directCompletions++; };
    ipcMain.on("do", unexpectedDirect);
    win.webContents.send("reprint", { taskId: "old-direct-channel-must-not-print", title: "blocked", html: MALICIOUS_PRINT_HTML });
    await new Promise(resolve => setTimeout(resolve, 240));
    ipcMain.removeListener("do", unexpectedDirect);
    assert.equal(directCompletions, 0, "legacy direct reprint invocation must not be accepted");
    result.directReprintRefused = true;

    for (const label of ["print-new", "queued-reprint"]) {
      const donePromise = waitForDone();
      const taskId = "print-sanitizer-" + label;
      win.webContents.send("print-new", { taskId, title: "sanitizer smoke", html: MALICIOUS_PRINT_HTML });
      const done = await donePromise;
      assert.equal(done.taskId, taskId, "sanitized print must retain queue-owned task identity");
      await new Promise((resolve) => setTimeout(resolve, 100));
      const probe = await win.webContents.executeJavaScript(DOM_PROBE_SCRIPT);
      result.passes.push({ channel: label, doneTaskId: done.taskId, probe });
    }
    result.failures = result.passes.flatMap(({ channel, probe }) =>
      findSanitizerFailures(probe).map((failure) => `${channel}: ${failure}`),
    );
    result.failed = result.failures.length > 0 || result.consoleErrors.length > 0;
  } catch (error) {
    result.failed = true;
    result.error = String(error?.stack || error);
  }

  clearTimeout(killTimer);
  finish(result);
});

app.on("window-all-closed", () => {});
