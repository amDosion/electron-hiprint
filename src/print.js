"use strict";

const { BrowserWindow, ipcMain } = require("electron");
const path = require("path"),
  os = require("os"),
  fs = require("fs");
const { printPdf, printPdfBlob } = require("./pdf-print");
const { getFileAssetUrl } = require("./asset-url");
const { store, getCurrentPrintStatusByName } = require("../tools/utils");
const { writePrintLog } = require("./print-log-writer");
const { emitTaskResult } = require("./relay-session");
const { claimTask, socketFor } = require("./print-task-lease");
const { printOptions, pdfOptions, submitNative } = require("./print-submit");
const { resolvePrinterReadiness } = require("./printer-readiness-resolver");
const {
  resolvePrintPageSize,
  withResolvedPageSize,
} = require("./print-page-size");
const { formatPrinterStatus } = require("./printer-status");
const { v7: uuidv7 } = require("uuid");

function openWindow() {
  if (
    global.PRINT_WINDOW &&
    !global.PRINT_WINDOW.hiprintRetired &&
    !global.PRINT_WINDOW.isDestroyed()
  )
    return global.PRINT_WINDOW;
  const win = (global.PRINT_WINDOW = new BrowserWindow({
    width: 100,
    height: 100,
    show: false,
    backgroundColor: "#fff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload/print.js"),
    },
  }));
  const handler = (event, data) => {
    if (!win.isDestroyed() && event.sender === win.webContents)
      return doPrint(event, data);
  };
  ipcMain.on("do", handler);
  win.once("closed", () => {
    ipcMain.removeListener("do", handler);
    if (global.PRINT_WINDOW === win) global.PRINT_WINDOW = null;
  });
  win.hiprintReady = win.webContents.loadURL(getFileAssetUrl("print.html"));
  return win;
}

async function awaitReadyAfterFile(lease, deviceName) {
  // Existing PDF socket success means the printer is ready again. Bound the poll, no free-running interval.
  for (let i = 0; i < 60 && lease.isAlive(); i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!lease.isAlive()) return;
    const { readiness } = await resolvePrinterReadiness({
      webContents: lease.webContents,
      data: { printer: deviceName },
      store,
      getStatusByName: getCurrentPrintStatusByName,
    });
    if (readiness.ready) return;
  }
  if (lease.isAlive()) throw Error("文件已提交，打印机状态未确认");
}

async function doPrint(event, reply) {
  const lease = claimTask(global.PRINT_RUNNER_DONE, reply, event, "print-new");
  if (!lease) return;
  // Trusted host options/content come from the queue; the renderer only reports actual measured pages.
  lease.setMeasuredPages(reply.pageNum);
  const data = { ...lease.payload };
  const socket = socketFor(lease.payload);
  const type = String(data.type || "html").toLowerCase();
  let deviceName = data.printer,
    status = "success",
    message = "",
    temp;
  try {
    if (reply.renderError) throw Error("没有可打印的页面内容");
    const result = await resolvePrinterReadiness({
      webContents: lease.webContents,
      data,
      store,
      getStatusByName: getCurrentPrintStatusByName,
    });
    if (!lease.isAlive()) return;
    deviceName = result.deviceName;
    if (!result.readiness.ready)
      throw Error("打印机异常：" + formatPrinterStatus(result.readiness));
    const size = await resolvePrintPageSize(lease.webContents, data);
    if (!lease.isAlive()) return;
    const options = withResolvedPageSize(data, size);
    if (type === "pdf") {
      const pdf = await lease.webContents.printToPDF(pdfOptions(data, size));
      if (!lease.isAlive()) return;
      const target = path.join(
        store.get("pdfPath") || os.tmpdir(),
        "hiprint",
        uuidv7() + ".pdf",
      );
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, pdf, { flag: "wx" });
      temp = target;
      await printPdf(temp, deviceName, options, lease.markSubmitted);
    } else if (type === "url_pdf") {
      await printPdf(data.pdf_path, deviceName, options, lease.markSubmitted);
      if (socket && lease.isAlive())
        await awaitReadyAfterFile(lease, deviceName).catch(() => {
          throw Object.assign(
            Error("文件已提交，打印机状态未确认，请人工核对，勿自动重试"),
            { unknown: true },
          );
        });
    } else if (type === "blob_pdf") {
      if (!data.pdf_blob) throw Error("blob_pdf 类型打印缺少原件");
      const { pdf_blob: blob, ...safeOptions } = options;
      await printPdfBlob(blob, deviceName, safeOptions, lease.markSubmitted);
      if (socket && lease.isAlive())
        await awaitReadyAfterFile(lease, deviceName).catch(() => {
          throw Object.assign(
            Error("文件已提交，打印机状态未确认，请人工核对，勿自动重试"),
            { unknown: true },
          );
        });
    } else if (type === "html" || type === "print") {
      await submitNative(lease, printOptions(data, deviceName, size));
    } else throw Error("不支持的打印类型");
  } catch (e) {
    status = e?.unknown ? "unknown" : "failed";
    message = String(e?.message || e?.msg || e || "打印失败");
  } finally {
    if (temp) {
      try {
        fs.unlinkSync(temp);
      } catch {}
    }
    if (lease.isAlive()) {
      try {
        writePrintLog({
          socketId: data.socketId,
          clientType: data.clientType,
          printer: deviceName,
          templateId: data.templateId,
          data,
          pageNum: data.pageNum,
          status,
          rePrintAble: data.rePrintAble,
          errorMessage: message,
          omitPdfBlob: true,
        });
        emitTaskResult(socket, status === "success" ? "success" : "error", {
          msg: message || "打印成功",
          templateId: data.templateId,
          replyId: data.replyId,
        }, status);
        console.log(status === "success" ? "打印任务完成" : "打印任务失败");
      } finally {
        lease.complete();
      }
    }
  }
}
module.exports = async () => {
  await openWindow().hiprintReady;
};
module.exports.openWindow = openWindow;
