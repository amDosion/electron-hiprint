"use strict";
const { contextBridge, ipcRenderer } = require("electron");

// Never export an Electron event across the isolated bridge. Legacy status/settings
// callbacks have a placeholder first argument; each unsubscribe owns exactly one wrapper.
function subscribe(allowed, channel, callback, once = false) {
  if (!allowed.has(channel) || typeof callback !== "function") return () => {};
  const listener = (_event, ...args) => callback(null, ...args);
  if (once) ipcRenderer.once(channel, listener);
  else ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

// ---- hiprintIndex（兼容旧状态页桥）----
const indexSend = new Set(["getMachineId","getAddress","getConnectionStatus","openSetting","notification"]);
const indexOn = new Set(["machineId","address","connectionStatus","serverConnection","printTask","clientConnection"]);
contextBridge.exposeInMainWorld("hiprintIndex", {
  title: ipcRenderer.sendSync("hiprint:store-get", "mainTitle") || "Electron-hiprint",
  version: ipcRenderer.sendSync("hiprint:app-version"),
  send(channel, data) { if (indexSend.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, callback) { return subscribe(indexOn, channel, callback); },
  writeText(text) { ipcRenderer.send("hiprint:clipboard-write", String(text || "")); },
});

// ---- hiprintSet（兼容旧设置页桥）----
const setSend = new Set(["setConfig","showOpenDialog","openDirectory","testTransit","closeSetWindow","getPrintersList"]);
const setOn = new Set(["getPrintersList","openDialog","testTransitResult"]);
contextBridge.exposeInMainWorld("hiprintSet", {
  store: ipcRenderer.sendSync("hiprint:settings-snapshot"),
  send(channel, data) { if (setSend.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, callback) { return subscribe(setOn, channel, callback); },
  once(channel, callback) { return subscribe(setOn, channel, callback, true); },
});

// ---- Print-log operations: per-invocation replies, no global broadcast. ----
contextBridge.exposeInMainWorld("hiprintPrintLog", {
  rePrintAble: ipcRenderer.sendSync("hiprint:store-get", "rePrint"),
  query: (request) => ipcRenderer.invoke("print-log:query", request),
  count: () => ipcRenderer.invoke("print-log:count"),
  clear: (scope) => ipcRenderer.invoke("print-log:clear", scope),
  reprint: (id) => ipcRenderer.invoke("print-log:reprint", id),
});

// ---- hiprintSoftwareLog（兼容旧软件日志桥）----
contextBridge.exposeInMainWorld("hiprintSoftwareLog", {
  listDates: () => ipcRenderer.invoke("software-log:list-dates"),
  read: (date, options) => ipcRenderer.invoke("software-log:read", date, options),
  openFolder: () => ipcRenderer.send("software-log:open-folder"),
  clear: () => ipcRenderer.invoke("software-log:clear"),
});

// ---- 控制台路由导航（主进程 → 渲染端 router.push）----
// Installed before Vue mounts. Keep only the last pending destination during startup.
let navigate = null;
let pending = null;
ipcRenderer.on("console:navigate", (_event, value) => {
  const route = typeof value === "string" ? value : value && value.route;
  if (typeof route !== "string" || !route.startsWith("/")) return;
  const next = { route, reopened: !!(value && value.reopened) };
  if (navigate) navigate(next.route, next.reopened);
  else pending = { ...next, reopened: next.reopened || !!(pending && pending.reopened) };
});
contextBridge.exposeInMainWorld("hiprintConsole", {
  onNavigate(callback) {
    if (typeof callback !== "function") return () => {};
    navigate = callback;
    if (pending) {
      const next = pending;
      pending = null;
      callback(next.route, next.reopened);
    }
    return () => { if (navigate === callback) navigate = null; };
  },
});
