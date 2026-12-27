"use strict";
// A lease is local to one offscreen window, not a historical Socket task ID. Nothing here spools output.
const TIMEOUT_MS = 120000;
function dispatchQueued({
  runner,
  doneMap,
  payload,
  channel,
  open,
  timeout = TIMEOUT_MS,
  onFailure = () => {},
  onBusy = () => {},
  timers = globalThis,
}) {
  const id = payload.taskId;
  if (!id || !runner || !doneMap) throw Error("打印队列不可用");
  runner.add((done) => {
    let live = true,
      claimed = false,
      submitted = false,
      win,
      wc,
      timer,
      closed,
      retired = false;
    const isAlive = () => live && doneMap[id] === finish;
    const finish = () => {
      if (!live) return false;
      live = false;
      delete doneMap[id];
      if (timer != null) timers.clearTimeout(timer);
      if (wc && closed) {
        wc.removeListener("destroyed", closed);
        wc.removeListener("render-process-gone", closed);
      }
      if (win && closed) win.removeListener("closed", closed);
      // concurrent-tasks increments its running counter after entering our task. Never release synchronously.
      queueMicrotask(() => {
        try {
          done();
        } finally {
          try {
            onBusy(!!runner.isBusy());
          } catch {}
        }
      });
      return true;
    };
    const abort = (message, retire = false) => {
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
    timer = timers.setTimeout(() => abort("打印任务超时", true), timeout);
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
  return id;
}
function claimTask(map, data, event, channel) {
  return map?.[data?.taskId]?.claim?.(event.sender, channel) || null;
}
function socketFor(data) {
  if (!data || !data.socketId) return null;
  if (data.clientType === "local")
    return global.SOCKET_SERVER?.sockets?.sockets?.get(data.socketId) || null;
  if (data.clientType === "transit" || data.clientType === "client") {
    const s = global.SOCKET_CLIENT;
    return s?.id === data.socketId ? s : null;
  }
  return null;
}
module.exports = { dispatchQueued, claimTask, socketFor };
