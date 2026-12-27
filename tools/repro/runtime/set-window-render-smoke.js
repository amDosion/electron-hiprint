"use strict";
// Use node tools/repro/runtime/log-fixture-launch.js; refuse installed data/profile.
const {s: fixture} = require("./log-fixture-electron")();

// 设置视图 SFC 渲染冒烟（需真实 Electron）。
// 经 app:// 加载已构建的 assets/console.html#/settings/basic，附真实 src/preload/console.js。
// 断言：加载成功、Vue 根挂载、主左侧栏拆成基础/中转/高级配置三个入口、
// 设置页内部不再渲染二级 tab，且配置驱动的 Element Plus 控件必须真实实例化、
// 具有可见尺寸和字段边框；三个设置路由的控件类型、应用/关闭按钮可读、无脚本错误。
// 用固定测试数据验证六个页面，不接入真实打印机或日志数据库。
// 运行：npm run build:renderer && npx electron tools/repro/runtime/set-window-render-smoke.js
// 约定：stdout 打印 SMOKE_RESULT <json>，failed=false 且退出码 0 表示通过。

const path = require("path");
const fs = require("fs");
const REPO_ROOT = path.resolve(__dirname, "../../..");

const electron = require("electron");
const { app, BrowserWindow, ipcMain } = electron;

app.getAppPath = () => REPO_ROOT;

// console.js preload 在加载时 sendSync 同步取主标题、版本和设置快照。
ipcMain.on("hiprint:store-get", (event, key) => {
  if (key === "mainTitle") event.returnValue = "Electron-hiprint";
  else if (key === "rePrint") event.returnValue = 1;
  else event.returnValue = undefined;
});
ipcMain.on("hiprint:app-version", (event) => {
  event.returnValue = "0.0.0-repro";
});
ipcMain.on("hiprint:settings-snapshot", (event) => {
  event.returnValue = {
    port: 17521,
    token: "",
    nickName: "",
    openAtLogin: false,
    openAsHidden: false,
    connectTransit: true,
    transitUrl: "https://transit.example.test",
    transitToken: "transit-token",
    allowNotify: true,
    closeType: "tray",
    pdfPath: "C:/ProgramData/hiprint/pdf",
    defaultPrinter: "ZDesigner ZT211-203dpi",
    exportDirectory: {
      enabled: true,
      path: "C:/ProgramData/hiprint/export",
      displayName: "测试导出目录",
      maxBytes: 52428800,
      allowedExtensions: [".pdf", ".png"],
      conflictPolicy: "rename",
    },
  };
});
ipcMain.on("getPrintersList", ({ sender }) => sender.send("getPrintersList",
  ["ZDesigner ZT211-203dpi", "Microsoft Print to PDF"].map(value => ({ value }))));
ipcMain.on("getAddress", ({ sender }) => sender.send("address", { ip: "192.0.2.10", port: 17521, mac: "02:00:00:00:00:01" }));
ipcMain.on("getMachineId", ({ sender }) => sender.send("machineId", "HP-TEST-12345678"));
ipcMain.on("getConnectionStatus", ({ sender }) => sender.send("connectionStatus", { transitConnected: true }));
ipcMain.handle("print-log:query", () => {
  const rows = ["success", "failed", "success"].map((status, id) => ({
    id, timestamp: Date.parse("2026-07-21T10:25:00") - id * 60000, status,
    clientType: "transit", printer: "ZDesigner ZT211", templateId: "Label-01",
    pageNum: 1, errorMessage: status === "failed" ? "打印机离线" : "",
  }));
  return {ok:true,currentPage:1,rows,total:rows.length};
});
ipcMain.handle("software-log:list-dates", () => ["2026-07-21"]);
ipcMain.handle("software-log:read", () => ({
  file: "2026-07-21", truncated: false, total:4,matched:4,page:1,pageSize:100,snapshotId:4,
  lines: ["服务已启动", "中转服务已连接", "打印机离线", "打印任务已完成"].map((msg, i) => ({
    id:i+1, ts: "2026-07-21 10:2" + (2 + i) + ":00", level: i === 2 ? "warn" : "info", msg,
  })),
}));

const {
  registerAssetSchemeAsPrivileged,
  registerAssetProtocol,
} = require(path.join(REPO_ROOT, "src/asset-protocol"));

registerAssetSchemeAsPrivileged();
app.disableHardwareAcceleration();

function finish(result) {
  result.failed = Boolean(result.failed);
  console.log("SMOKE_RESULT " + JSON.stringify(result));
  app.exit(result.failed ? 1 : 0);
}

const killTimer = setTimeout(() => {
  finish({ failed: true, steps: [{ step: "timeout" }] });
}, 45000);
killTimer.unref && killTimer.unref();

const CONTROL_SUMMARY_SOURCE = `() => {
  const visibleChrome = (selector) => Array.from(document.querySelectorAll(selector)).map((wrapper) => {
    const rect = wrapper.getBoundingClientRect();
    const styles = getComputedStyle(wrapper);
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      backgroundColor: styles.backgroundColor,
      boxShadow: styles.boxShadow,
    };
  });
  const wrapperStyles = visibleChrome('.el-form .el-input__wrapper');
  const selectWrapperStyles = visibleChrome('.el-form .el-select__wrapper');
  const hasVisibleBounds = (styles) =>
    styles.width > 0 &&
    styles.height > 0 &&
    styles.backgroundColor !== 'rgba(0, 0, 0, 0)';
  return {
    inputCount: document.querySelectorAll('.el-form .el-input').length,
    inputNumberCount: document.querySelectorAll('.el-form .el-input-number').length,
    selectCount: document.querySelectorAll('.el-form .el-select').length,
    switchCount: document.querySelectorAll('.el-form .el-switch').length,
    radioGroupCount: document.querySelectorAll('.el-form .el-radio-group').length,
    borderedRadioCount: document.querySelectorAll('.el-form .el-radio.is-bordered').length,
    helpIconCount: document.querySelectorAll('.el-form .el-icon-question svg').length,
    buttonText: Array.from(document.querySelectorAll('.el-form .el-button')).map((button) => button.textContent.trim()),
    rawDynamicTags: Array.from(
      document.querySelectorAll('el-input, el-input-number, el-select, el-option, el-switch, el-radio-group, el-radio, el-button, question-filled'),
    ).map((element) => element.tagName.toLowerCase()),
    wrapperStyles,
    hasVisibleFieldChrome:
      wrapperStyles.length > 0 &&
      wrapperStyles.every((styles) => hasVisibleBounds(styles) && styles.boxShadow.includes('inset')),
    hasVisibleSelectChrome:
      selectWrapperStyles.length > 0 &&
      selectWrapperStyles.every((styles) => hasVisibleBounds(styles) && styles.boxShadow !== 'none'),
  };
}`;

app.whenReady().then(async () => {
  registerAssetProtocol();

  const win = new BrowserWindow({
    show: false,
    width: process.env.HIPRINT_MIN_WINDOW ? 1040 : 1080,
    height: process.env.HIPRINT_MIN_WINDOW ? 560 : 640,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(REPO_ROOT, "src/preload/console.js"),
    },
  });

  const result = { steps: [], consoleErrors: [] };
  const captureSettingsDir = process.env.HIPRINT_CAPTURE_SETTINGS_DIR
    ? path.resolve(REPO_ROOT, process.env.HIPRINT_CAPTURE_SETTINGS_DIR)
    : "";

  async function captureSettingsRoute(name) {
    const required = {
      status: ".hero-value",
      "print-log": ".status-success",
      "software-log": ".log-row",
    }[name];
    if (required) {
      await win.webContents.executeJavaScript(`(async () => {
        for (let i = 0; i < 50; i++) {
          if (document.querySelector('${required}')?.textContent.trim()) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error('Missing data: ${name}');
      })()`);
    }
    const issues = await win.webContents.executeJavaScript(`(() => {
      const errors = [];
      const titleNode = document.querySelector('.page-title');
      const note = titleNode?.querySelector('.retention-note');
      const title = note ? [...titleNode.childNodes].filter(n => n !== note).map(n => n.textContent).join('').trim() : titleNode?.textContent.trim();
      const retentionLabels = { "print-log": "最多保留 24 小时 · 32 MiB", "software-log": "最多保留 24 小时 · 16 MiB" };
      const expectedNote = retentionLabels['${name}'];
      if (expectedNote && note?.textContent.trim() !== expectedNote) errors.push('retention-annotation');
      if (!expectedNote && note) errors.push('unexpected-retention-annotation');
      const route = location.hash.split('/').pop();
      if (route !== '${name.replace("-bottom", "")}' || !title || title !== document.querySelector('.shell-nav.active')?.textContent.trim()) errors.push('title');
      for (const el of document.querySelectorAll('.table tbody td:nth-child(2)')) {
        if (el.scrollWidth > el.clientWidth) errors.push('timestamp');
      }
      for (const el of document.querySelectorAll('.settings-fields, .search-form, .topbar, .pagination, .shell-main')) {
        if (el.scrollWidth > el.clientWidth + 1) errors.push(el.className);
      }
      for (const el of document.querySelectorAll('.settings-actions button')) {
        if (el.getBoundingClientRect().bottom > innerHeight) errors.push('actions');
      }
      if (['基础设置', '中转设置'].includes(title) && !document.querySelector('input[type=password]')) errors.push('token');
      return errors;
    })()`);
    if (issues.length) throw new Error(name + ": " + issues.join(", "));
    if (!captureSettingsDir) return;
    // Hidden windows can retain the previous navigation frame until the first capture.
    await win.webContents.executeJavaScript("document.getAnimations().filter(a => a instanceof CSSTransition).forEach(a => a.finish())");
    win.webContents.invalidate();
    await win.capturePage();
    await new Promise(resolve => setTimeout(resolve, 180));
    fs.mkdirSync(captureSettingsDir, { recursive: true });
    const capturePath = path.join(captureSettingsDir, `${name}.png`);
    const image = await win.capturePage();
    fs.writeFileSync(capturePath, image.toPNG());
    result.capturePaths = { ...(result.capturePaths || {}), [name]: capturePath };
  }

  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    result.failed = true;
    result.steps.push({ step: "did-fail-load", code, desc, url });
  });
  win.webContents.on("console-message", (event) => {
    if (event.level >= 3) result.consoleErrors.push(event.message);
  });

  try {
    await win.loadURL("app://bundle/console.html#/settings/basic");
    result.steps.push({ step: "loaded-settings-route", ok: true });
    await new Promise((r) => setTimeout(r, 600));

    const probe = await win.webContents.executeJavaScript(`(async () => {
      const summarizeControls = ${CONTROL_SUMMARY_SOURCE};
      const out = {};
      out.origin = location.origin;
      out.hash = location.hash;
      out.hasBridge = typeof window.hiprintSet === 'object' && window.hiprintSet !== null;
      const appEl = document.querySelector('#app');
      out.appChildCount = appEl ? appEl.children.length : -1;
      out.shellNavLabels = Array.from(document.querySelectorAll('.shell-nav span')).map((el) => el.textContent.trim());
      out.activeShellNav = (document.querySelector('.shell-nav.active span') || {}).textContent || '';
      out.internalSettingsTabCount =
        document.querySelectorAll('.settings-tab').length +
        document.querySelectorAll('.cv-settings .el-tabs').length;
      out.settingsHeading = (document.querySelector('.settings-header h1') || {}).textContent || '';
      out.hasForm = !!document.querySelector('.el-form');
      out.hasPortInput = !!document.querySelector('.el-input-number');
      out.controls = summarizeControls();
      out.inputCount = out.controls.inputCount;
      out.buttonText = out.controls.buttonText;
      const buttons = Array.from(document.querySelectorAll('.el-form .el-button'));
      out.buttonStyles = buttons.map((button) => {
        const styles = getComputedStyle(button);
        return {
          text: button.textContent.trim(),
          color: styles.color,
          backgroundColor: styles.backgroundColor,
          borderColor: styles.borderColor,
        };
      });
      return out;
    })()`);
    result.probe = probe;
    await captureSettingsRoute("basic");

    if (process.env.HIPRINT_CAPTURE_SETTINGS_OUT) {
      const capturePath = path.resolve(REPO_ROOT, process.env.HIPRINT_CAPTURE_SETTINGS_OUT);
      fs.mkdirSync(path.dirname(capturePath), { recursive: true });
      const image = await win.capturePage();
      fs.writeFileSync(capturePath, image.toPNG());
      result.capturePath = capturePath;
    }

    if (probe.origin !== "app://bundle") {
      result.failed = true;
      result.steps.push({ step: "origin-mismatch", got: probe.origin });
    }
    if (probe.hash !== "#/settings/basic") {
      result.failed = true;
      result.steps.push({ step: "route-mismatch", got: probe.hash });
    }
    if (!probe.hasBridge) {
      result.failed = true;
      result.steps.push({ step: "bridge-missing" });
    }
    if (probe.appChildCount < 1 || !probe.hasForm) {
      result.failed = true;
      result.steps.push({
        step: "vue-not-mounted",
        childCount: probe.appChildCount,
        form: probe.hasForm,
      });
    }
    const navLabels = probe.shellNavLabels || [];
    for (const label of ["基础设置", "中转设置", "高级配置"]) {
      if (!navLabels.includes(label)) {
        result.failed = true;
        result.steps.push({ step: "settings-nav-label-missing", label, got: navLabels });
      }
    }
    if (navLabels.includes("设置")) {
      result.failed = true;
      result.steps.push({ step: "legacy-settings-nav-still-rendered", got: navLabels });
    }
    if (probe.activeShellNav !== "基础设置") {
      result.failed = true;
      result.steps.push({ step: "active-settings-nav-wrong", got: probe.activeShellNav });
    }
    if (probe.internalSettingsTabCount !== 0) {
      result.failed = true;
      result.steps.push({ step: "internal-settings-tabs-still-rendered", got: probe.internalSettingsTabCount });
    }
    if (probe.settingsHeading !== "基础设置") {
      result.failed = true;
      result.steps.push({ step: "settings-heading-wrong", got: probe.settingsHeading });
    }
    if (!probe.hasPortInput) {
      result.failed = true;
      result.steps.push({ step: "port-input-missing" });
    }
    const basicControls = probe.controls || {};
    if (
      basicControls.inputNumberCount < 1 ||
      basicControls.inputCount < 4 ||
      basicControls.helpIconCount < 2 ||
      !basicControls.hasVisibleFieldChrome
    ) {
      result.failed = true;
      result.steps.push({ step: "basic-controls-not-rendered", got: basicControls });
    }
    if ((basicControls.rawDynamicTags || []).length > 0) {
      result.failed = true;
      result.steps.push({ step: "raw-dynamic-tags-rendered", got: basicControls.rawDynamicTags });
    }
    const joinedBtns = (probe.buttonText || []).join("|");
    if (!/应用/.test(joinedBtns) || !/关闭/.test(joinedBtns)) {
      result.failed = true;
      result.steps.push({
        step: "action-buttons-missing",
        got: probe.buttonText,
      });
    }
    const primaryButton = (probe.buttonStyles || []).find((button) => button.text === "应用");
    const closeButton = (probe.buttonStyles || []).find((button) => button.text === "关闭");
    if (!primaryButton || primaryButton.backgroundColor === "rgb(255, 255, 255)") {
      result.failed = true;
      result.steps.push({ step: "primary-button-background-invisible", got: primaryButton });
    }
    if (!closeButton || closeButton.color === closeButton.backgroundColor) {
      result.failed = true;
      result.steps.push({ step: "secondary-button-text-invisible", got: closeButton });
    }
    const routeChecks = [];
    const routeSpecs = [
      { label: "中转设置", route: "transit" },
      { label: "高级配置", route: "advanced" },
    ];
    for (const spec of routeSpecs) {
      const found = await win.webContents.executeJavaScript(`(() => {
        const button = Array.from(document.querySelectorAll('.shell-nav')).find(
          (item) => item.textContent.trim() === ${JSON.stringify(spec.label)},
        );
        if (!button) return false;
        button.click();
        return true;
      })()`);
      if (!found) {
        routeChecks.push({ label: spec.label, found: false });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      const check = await win.webContents.executeJavaScript(`(() => {
        const summarizeControls = ${CONTROL_SUMMARY_SOURCE};
        return {
          label: ${JSON.stringify(spec.label)},
          found: true,
          hash: location.hash,
          activeShellNav: (document.querySelector('.shell-nav.active span') || {}).textContent || '',
          heading: (document.querySelector('.settings-header h1') || {}).textContent || '',
          controls: summarizeControls(),
        };
      })()`);
      routeChecks.push(check);
      await captureSettingsRoute(spec.route);
    }
    result.routeChecks = routeChecks;
    await win.webContents.executeJavaScript("document.querySelector('.settings-fields').scrollTop = 9999");
    await new Promise(resolve => setTimeout(resolve, 250));
    await captureSettingsRoute("advanced-bottom");
    for (const [label, name] of [["连接状态", "status"], ["打印记录", "print-log"], ["软件日志", "software-log"]]) {
      await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.shell-nav'))
        .find(el => el.textContent.trim() === ${JSON.stringify(label)}).click()`);
      await new Promise(resolve => setTimeout(resolve, 500));
      await captureSettingsRoute(name);
    }
    for (const check of routeChecks || []) {
      if (!check.found || check.activeShellNav !== check.label || check.heading !== check.label) {
        result.failed = true;
        result.steps.push({ step: "settings-nav-route-check-failed", check });
      }
      const controls = check.controls || {};
      if ((controls.rawDynamicTags || []).length > 0) {
        result.failed = true;
        result.steps.push({ step: "route-raw-dynamic-tags-rendered", label: check.label, got: controls.rawDynamicTags });
      }
      if (check.label === "中转设置") {
        if (
          controls.switchCount < 1 ||
          controls.inputCount < 2 ||
          controls.helpIconCount < 1 ||
          !controls.hasVisibleFieldChrome ||
          !(controls.buttonText || []).includes("测试连接")
        ) {
          result.failed = true;
          result.steps.push({ step: "transit-controls-not-rendered", got: controls });
        }
      }
      if (check.label === "高级配置") {
        if (
          controls.switchCount < 5 ||
          controls.selectCount < 2 ||
          controls.inputCount < 4 ||
          controls.inputNumberCount < 1 ||
          controls.radioGroupCount < 1 ||
          controls.borderedRadioCount < 2 ||
          controls.helpIconCount < 5 ||
          !controls.hasVisibleFieldChrome ||
          !controls.hasVisibleSelectChrome ||
          !(controls.buttonText || []).includes("选择")
        ) {
          result.failed = true;
          result.steps.push({ step: "advanced-controls-not-rendered", got: controls });
        }
      }
    }
    if (result.consoleErrors.length > 0) {
      result.failed = true;
      result.steps.push({ step: "console-errors", got: result.consoleErrors });
    }
  } catch (err) {
    result.failed = true;
    result.error = String((err && err.stack) || err);
  }

  clearTimeout(killTimer);
  finish(result);
});

app.on("window-all-closed", () => {});
