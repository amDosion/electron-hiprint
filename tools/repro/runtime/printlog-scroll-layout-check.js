"use strict";
// Use node tools/repro/runtime/log-fixture-launch.js; refuse installed data/profile.
const {s: fixture} = require("./log-fixture-electron")();

// 打印记录窗口布局回归（需真实 Electron）。
// 守护用户报告的缺陷：旧版用脆弱的 calc(100vh - …) 固定表高，搜索卡换行/尺寸变化时
// 整窗滚动、分页被顶出视口。修复为 flex 纵向布局：搜索卡与分页 flex:0 0 auto 固定，
// 表格区 .table-wrap flex:1 + min-height:0，由原生表格容器内部滚动。
//
// 经 app:// 加载已构建的 assets/console.html#/print-log，附真实 preload，注入 50 行后断言四不变式：
//   1) 整窗不滚动（documentElement 不溢出视口）
//   2) 表体可内部滚动（el-scrollbar__wrap scrollHeight > clientHeight）
//   3) 分页固定且完整可见（getBoundingClientRect().bottom <= innerHeight）
//   4) 不出现横向滚动条（筛选区/表格区均不得撑宽窗口）
//   5) 筛选按钮不被挤到第二行
//   6) 状态徽章不被状态列裁剪成省略号
//   7) 表格区有确定高度（flex 解析出像素高，>0）
// 运行：npx electron tools/repro/runtime/printlog-scroll-layout-check.js
// 约定：stdout 打印 LAYOUT_RESULT <json>，failed=false 且退出码 0 表示通过。

const path = require("path");
const fs = require("fs");
const os = require("os");
const REPO_ROOT = path.resolve(__dirname, "../../..");

const electron = require("electron");
const { app, BrowserWindow, ipcMain } = electron;

app.getAppPath = () => REPO_ROOT;
// The launcher owns temporary profile and cleanup.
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
    connectTransit: false,
    transitUrl: "",
    transitToken: "",
    allowNotify: false,
    closeType: "tray",
    pdfPath: "C:/ProgramData/hiprint/pdf",
    defaultPrinter: "",
    exportDirectory: { enabled: false },
  };
});
ipcMain.handle("print-log:query", () => ({ok:true,currentPage:1,rows:mockRows(50),total:200}));

const {
  registerAssetSchemeAsPrivileged,
  registerAssetProtocol,
} = require(path.join(REPO_ROOT, "src/asset-protocol"));

registerAssetSchemeAsPrivileged();
app.disableHardwareAcceleration();

function mockRows(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      id: i + 1,
      timestamp: Date.now() - i * 1000,
      clientType: i % 2 ? "transit" : "local",
      printer: "Printer-" + (i % 3),
      templateId: "tpl-" + i,
      pageNum: (i % 4) + 1,
      status: i % 5 ? "success" : "failed",
      errorMessage:
        i % 5
          ? ""
          : "示例错误信息：Printer ZDesigner ZT211-203dpi ZPL returned a long status message",
      rePrintAble: 1,
    });
  }
  return rows;
}

function fail(message) {
  console.log("LAYOUT_RESULT " + JSON.stringify({ failed: true, message }));
  app.exit(1);
}

app.whenReady().then(async () => {
  registerAssetProtocol();
  const win = new BrowserWindow({
    width: 1040,
    height: 600,
    show: false,
    webPreferences: {
      preload: path.join(REPO_ROOT, "src/preload/console.js"),
      sandbox: true,
      contextIsolation: true,
    },
  });

  const consoleErrors = [];
  win.webContents.on("console-message", (event) => {
    const details = event && typeof event === "object" ? event : {};
    const level = details.level || 0;
    const message = details.message || "";
    // type.text 弃用提示是 element-plus 既有噪声，非本窗口缺陷，过滤掉
    if (level >= 2 && !/type\.text is about to be deprecated/.test(message)) {
      consoleErrors.push(message);
    }
  });

  try {
    await win.loadURL("app://bundle/console.html#/print-log");
  } catch (err) {
    fail("loadURL failed: " + (err && err.message));
    return;
  }

  await new Promise((r) => setTimeout(r, 600));

  const geom = await win.webContents.executeJavaScript(`(() => {
    // 原生表格：.table-wrap 既是高度容器又是纵向滚动容器（无 el-table 内部 scrollbar wrapper）。
    const tableWrap = document.querySelector('.table-wrap');
    const bodyWrap = tableWrap;
    const pager = document.querySelector('.pagination');
    const pr = pager ? pager.getBoundingClientRect() : null;
    return {
      winH: window.innerHeight,
      winW: window.innerWidth,
      docScrollable: document.documentElement.scrollHeight > window.innerHeight + 1,
      docHorizontalScrollable: document.documentElement.scrollWidth > window.innerWidth + 1,
      tableWrapH: tableWrap ? tableWrap.clientHeight : -1,
      tableWrapHorizontalScrollable: tableWrap ? tableWrap.scrollWidth > tableWrap.clientWidth + 1 : false,
      bodyScrollH: bodyWrap ? bodyWrap.scrollHeight : -1,
      bodyClientH: bodyWrap ? bodyWrap.clientHeight : -1,
      bodyScrollW: bodyWrap ? bodyWrap.scrollWidth : -1,
      bodyClientW: bodyWrap ? bodyWrap.clientWidth : -1,
      bodyScrollable: bodyWrap ? bodyWrap.scrollHeight > bodyWrap.clientHeight + 1 : false,
      bodyHorizontalScrollable: bodyWrap ? bodyWrap.scrollWidth > bodyWrap.clientWidth + 1 : false,
      rowCount: document.querySelectorAll('.table tbody tr').length,
      paginationBottom: pr ? Math.round(pr.bottom) : -1,
      paginationVisible: pr ? (pr.bottom <= window.innerHeight + 1 && pr.top >= 0) : false,
      searchFormHeight: Math.round(document.querySelector('.search-form')?.getBoundingClientRect().height || -1),
      filterFirstTop: Math.round(document.querySelector('.filter-client')?.getBoundingClientRect().top || -1),
      filterStatusTop: Math.round(document.querySelector('.filter-status')?.getBoundingClientRect().top || -1),
      buttonTop: Math.round(document.querySelector('.search-btns')?.getBoundingClientRect().top || -1),
      filterButtonsSameRow: (() => {
        const blocks = ['.filter-client','.filter-status','.search-btns'].map(sel => document.querySelector(sel)?.getBoundingClientRect());
        if (blocks.some(r => !r)) return false;
        const mid=blocks.map(x => x.top+x.height/2);
        return Math.max(...mid)-Math.min(...mid)<=3;
      })(),
      filterGeometryFits: (() => {
        const container = document.querySelector('.search-container')?.getBoundingClientRect();
        const blocks = ['.filter-client','.filter-status','.search-btns'].map(sel => document.querySelector(sel)?.getBoundingClientRect());
        if (!container || blocks.some(r => !r)) return false;
        const [client,status,actions]=blocks;
        return blocks.every(r=>r.width>0&&r.height>0&&r.left>=container.left-1&&r.right<=container.right+1)
          && client.right<=status.left+1 && status.right<=actions.left+1
          && document.querySelector('.search-container').scrollHeight<=document.querySelector('.search-container').clientHeight+1
          && document.querySelector('.search-btns').scrollWidth<=document.querySelector('.search-btns').clientWidth+1;
      })(),
      noDateFilter: document.querySelectorAll('.search-form input[type="datetime-local"],.search-form .time-range,.search-form .filter-time').length===0,
      statusCellsFit: Array.from(document.querySelectorAll('.status-pill')).every((pill) => {
        const cell = pill.closest('td');
        return cell && pill.scrollWidth <= cell.clientWidth + 1 && cell.scrollWidth <= cell.clientWidth + 1;
      }),
    };
  })()`);

  // geom 已在上方 executeJavaScript 取毕，窗口数据不再需要。
  // 不显式 win.destroy()：它会触发渲染/子进程异步拆卸，与紧随的 app.exit() 竞争，
  // 在 Windows 上导致进程挂起（退出码 124）。app.exit() 自身会立即关闭所有窗口，
  // 与其余 8 个 render-smoke 的退出写法一致。
  const checks = {
    "window-not-scrollable": geom.docScrollable === false,
    "window-not-horizontally-scrollable":
      geom.docHorizontalScrollable === false,
    "table-not-horizontally-scrollable":
      geom.tableWrapHorizontalScrollable === false &&
      geom.bodyHorizontalScrollable === false,
    "table-body-scrolls": geom.bodyScrollable === true,
    "pagination-fixed-visible": geom.paginationVisible === true,
    "connection-status-actions-share-single-row": geom.filterButtonsSameRow === true,
    "retention-makes-date-range-unnecessary": geom.noDateFilter === true,
    "filter-controls-within-card-and-non-overlapping": geom.filterGeometryFits === true,
    "status-cells-not-clipped": geom.statusCellsFit === true,
    "table-region-has-height": geom.tableWrapH > 0,
    "rows-rendered": geom.rowCount === 50,
    "no-console-errors": consoleErrors.length === 0,
  };
  const failedChecks = Object.keys(checks).filter((k) => !checks[k]);

  console.log(
    "LAYOUT_RESULT " +
      JSON.stringify({
        failed: failedChecks.length > 0,
        failedChecks,
        geom,
        consoleErrors,
      }),
  );
  app.exit(failedChecks.length > 0 ? 1 : 0);
});
