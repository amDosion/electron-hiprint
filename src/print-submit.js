"use strict";
// Keep the public Electron option names/units intact; capture the originating WebContents, never a global next window.
function printOptions(d, deviceName, pageSize) {
  return {
    silent: d.silent ?? true,
    printBackground: d.printBackground ?? true,
    deviceName,
    color: d.color ?? true,
    margins: d.margins ?? { marginType: "none" },
    landscape: d.landscape ?? false,
    scaleFactor: d.scaleFactor ?? 100,
    pagesPerSheet: d.pagesPerSheet ?? 1,
    collate: d.collate ?? true,
    copies: d.copies ?? 1,
    pageRanges: d.pageRanges ?? {},
    duplexMode: d.duplexMode,
    dpi: d.dpi ?? 300,
    header: d.header,
    footer: d.footer,
    pageSize,
  };
}
function pdfOptions(d, pageSize) {
  return {
    landscape: d.landscape ?? false,
    displayHeaderFooter: d.displayHeaderFooter ?? false,
    printBackground: d.printBackground ?? true,
    scale: d.scale ?? 1,
    pageSize,
    margins: d.margins ?? { marginType: "none" },
    pageRanges: d.pageRanges,
    headerTemplate: d.headerTemplate,
    footerTemplate: d.footerTemplate,
    preferCSSPageSize: d.preferCSSPageSize ?? false,
  };
}
function submitNative(lease, opts) {
  return new Promise((resolve, reject) => {
    if (!lease.markSubmitted()) {
      reject(Error("打印任务已过期"));
      return;
    }
    lease.webContents.print(opts, (ok, msg) =>
      ok ? resolve() : reject(Error(msg || "打印失败")),
    );
  });
}
module.exports = { printOptions, pdfOptions, submitNative };
