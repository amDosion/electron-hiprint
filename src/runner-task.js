"use strict";

function completeRunnerTask(doneMap, taskId) {
  if (!taskId || !doneMap) return false;
  const done = doneMap[taskId];
  delete doneMap[taskId];
  if (typeof done !== "function") return false;
  done();
  return true;
}

function completePrintTask(data, { doneMap, runner, getAppWindow }) {
  completeRunnerTask(doneMap, data && data.taskId);
  const win = getAppWindow && getAppWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send(
      "printTask",
      !!(runner && typeof runner.isBusy === "function" && runner.isBusy()),
    );
  }
}

function completeRenderTask(data, { doneMap }) {
  completeRunnerTask(doneMap, data && data.taskId);
}

const RENDER_FAILURE_EVENTS = new Map([
  ["png", "render-jpeg-error"],
  ["pdf", "render-pdf-error"],
  ["print", "render-print-error"],
]);

function failRenderTask(data, { doneMap, socket }) {
  const eventName = RENDER_FAILURE_EVENTS.get(data && data.renderType);
  try {
    if (socket && eventName) {
      socket.emit(eventName, {
        msg: "打印模板渲染失败",
        templateId: data.templateId,
        replyId: data.replyId,
      });
    }
  } finally {
    completeRunnerTask(doneMap, data && data.taskId);
  }
}

module.exports = {
  completeRunnerTask,
  completePrintTask,
  completeRenderTask,
  failRenderTask,
};
