"use strict";
// A lease is local to one offscreen window, not a historical Socket task ID. Nothing here spools output.
const { performance } = require("node:perf_hooks");
const TIMEOUT_MS = 120000;
const QUEUE_TIMEOUT_MS = 45000;
const MAX_QUEUED = 128;
const waiting = new WeakMap();
function dispatchQueued({
  runner,
  doneMap,
  payload,
  channel,
  open,
  timeout = TIMEOUT_MS,
  queueTimeout = QUEUE_TIMEOUT_MS,
  now = () => performance.now(),
  maxQueued = MAX_QUEUED,
  onState = () => {},
  onFailure = () => {},
  onBusy = () => {},
  timers = globalThis,
}) {
  const id = payload.taskId;
  if (!id || !runner || !doneMap) throw Error("打印队列不可用");
  const notifyState = (state) => { try { onState(state); } catch {} };
  const reportQueuedFailure = (message, code) => {
    try { onFailure(payload, message, "failed", code); } catch {}
  };
  if ((waiting.get(runner) || 0) >= maxQueued) {
    reportQueuedFailure("打印等待队列已满，任务未交付打印", "BUSY");
    return id;
  }
  const deadline = now() + queueTimeout;
  let phase = "queued", queueTimer;
  waiting.set(runner, (waiting.get(runner) || 0) + 1);
  const leaveWaitingList = () => {
    const n = (waiting.get(runner) || 1) - 1;
    if (n) waiting.set(runner, n);
    else waiting.delete(runner);
  };
  const releaseRunner = done => queueMicrotask(() => {
    try { done(); } finally { try { onBusy(!!runner.isBusy()); } catch {} }
  });
  const expireQueued = () => {
    if (phase !== "queued") return;
    phase = "expired";
    if (queueTimer != null) timers.clearTimeout(queueTimer);
    reportQueuedFailure("打印任务排队超时，未交付打印", "QUEUE_EXPIRED");
    payload = null; // The FIFO placeholder may still wait; release document bytes now.
  };
  notifyState("QUEUED");
  queueTimer = timers.setTimeout(expireQueued, queueTimeout);
  queueTimer?.unref?.();
  try { runner.add((done) => {
    leaveWaitingList();
    if (phase !== "queued") { releaseRunner(done); return; }
    if (now() >= deadline) { expireQueued(); releaseRunner(done); return; }
    phase = "running";
    if (queueTimer != null) timers.clearTimeout(queueTimer);
    notifyState("RUNNING");
    let live = true,
      claimed = false,
      submitted = false,
      win,
      wc,
      timer,
      closed,
      retired = false;
    const closeHandlers = new Set();
    const isAlive = () => live && doneMap[id] === finish;
    const finish = () => {
      if (!live) return false;
      live = false;
      for (const fn of closeHandlers) { try { fn(); } catch {} }
      closeHandlers.clear();
      delete doneMap[id];
      if (timer != null) timers.clearTimeout(timer);
      if (wc && closed) {
        wc.removeListener("destroyed", closed);
        wc.removeListener("render-process-gone", closed);
      }
      if (win && closed) win.removeListener("closed", closed);
      // concurrent-tasks increments its running counter after entering our task. Never release synchronously.
      releaseRunner(done);
      return true;
    };
    const abort = (message, retire = false, code = "EXECUTION_FAILED") => {
      if (!isAlive() || retired) return;
      retired = true; // before window destruction: closed events can run synchronously.
      try {
        if (retire && win) {
          win.hiprintRetired = true; // Never reuse this DOM, even if native disposal itself throws.
          try {
            if (!win.isDestroyed()) win.destroy();
          } catch {}
        }
        try {
          onFailure(
            payload,
            submitted
              ? message + "；任务已提交，输出结果未知，请人工核对，勿自动重试"
              : message,
            submitted ? "unknown" : "failed",
            submitted ? "RESULT_UNKNOWN" : code,
          );
        } catch {
          // Notification/log persistence can itself fail synchronously. Never rethrow from an IPC/timer handler.
          try {
            console.error(
              "Print task failure notification could not be delivered",
            );
          } catch {}
        }
      } finally {
        finish();
      }
    };
    finish.claim = (sender, c) => {
      if (
        !isAlive() ||
        retired ||
        claimed ||
        !wc ||
        sender !== wc ||
        c !== channel
      )
        return null;
      claimed = true;
      return {
        payload,
        webContents: wc,
        window: win,
        isAlive: () => isAlive() && !retired,
        onClose(fn) { if (isAlive() && !retired) closeHandlers.add(fn); else fn(); },
        setMeasuredPages(n) {
          if (isAlive() && !retired)
            payload.pageNum = Number.isSafeInteger(n) && n > 0 ? n : null;
        },
        markSubmitted() {
          if (!isAlive() || retired || submitted) return false;
          submitted = true;
          return true;
        },
        complete: finish,
        fail: abort,
      };
    };
    doneMap[id] = finish;
    closed = () => abort("打印窗口已关闭", true);
    timer = timers.setTimeout(() => abort("打印任务超时", true, "TIMEOUT"), timeout);
    timer?.unref?.();
    try {
      onBusy(true);
      win = open();
      if (!win || win.isDestroyed()) throw Error("打印窗口不可用");
      wc = win.webContents;
      wc.once("destroyed", closed);
      wc.once("render-process-gone", closed);
      win.once("closed", closed);
      const send = () => {
        if (!isAlive() || retired) return;
        try {
          wc.send(channel, payload);
        } catch (e) {
          abort(e?.message || "无法发送打印任务", true);
        }
      };
      if (win.hiprintReady)
        Promise.resolve(win.hiprintReady).then(send, () =>
          abort("打印窗口未就绪", true),
        );
      else send();
    } catch (e) {
      abort(e?.message || "无法启动打印任务", true);
    }
  }, true); // concurrent-tasks uses push+shift for FIFO when this flag is true.
  } catch (error) {
    if (phase === "queued") {
      phase = "expired";
      leaveWaitingList();
      if (queueTimer != null) timers.clearTimeout(queueTimer);
      reportQueuedFailure("打印任务未能进入队列", "EXECUTION_FAILED");
      payload = null;
    } else if (phase === "running") {
      // The runner must not falsely mark an already-dispatched task unexecuted.
      // The existing execution lease owns its outcome and timeout.
    }
  }
  return id;
}
function claimTask(map, data, event, channel) {
  return map?.[data?.taskId]?.claim?.(event.sender, channel) || null;
}
const { queuedEndpoint, hasQueuedEndpoint } = require("./relay-session");
function socketFor(data) {
  if (!data || !data.socketId) return null;
  if (hasQueuedEndpoint(data)) return queuedEndpoint(data);
  if (data.clientType === "local")
    return global.SOCKET_SERVER?.sockets?.sockets?.get(data.socketId) || null;
  if (data.clientType === "transit" || data.clientType === "client")
    return queuedEndpoint(data);
  return null;
}
module.exports = { dispatchQueued, claimTask, socketFor, QUEUE_TIMEOUT_MS, TIMEOUT_MS };
