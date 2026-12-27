"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const onChannels = new Set(["png", "pdf", "print"]);
const sendChannels = new Set([
  "capturePage",
  "printToPDF",
  "print",
  "showMessageBox",
  "renderError",
]);

contextBridge.exposeInMainWorld("hiprintRender", {
  on(channel, callback) {
    if (onChannels.has(channel) && typeof callback === "function") {
      ipcRenderer.on(channel, (event, data) => callback(data));
    }
  },
  send(channel, data) {
    if (sendChannels.has(channel)) {
      ipcRenderer.send(channel, data);
    }
  },
});
