"use strict";
const {
  inspectReplayRow,
  reasonForReplayCode,
  bytesForReplay,
} = require("./reprint-capability");
function queueReplayRow(row, services) {
  const { available, code, reason, route } = inspectReplayRow(row);
  if (!available) return { ok: false, code, message: reason };
  const host = services || require("../tools/utils"); // lazy: capability checks are pure, even in tests.
  if (host.store.get("rePrint") !== true)
    return { ok: false, code: "OFF", message: reasonForReplayCode("OFF") };
  const p = {
    ...(typeof row.data === "string" ? JSON.parse(row.data) : row.data),
  };
  for (const k of [
    "taskId",
    "socketId",
    "replyId",
    "clientType",
    "pageNum",
    "renderType",
    "replayOf",
    "replayRoute",
  ])
    delete p[k];
  p.replayOf = row.id;
  if (row.printer) p.printer = row.printer; // actual device recorded by host, not today's changed default.
  // Use the validated route; historical type aliases may include whitespace.
  if (route !== "template") p.type = route;
  if (route === "blob_pdf") p.pdf_blob = bytesForReplay(p.pdf_blob);
  try {
    const taskId =
      route === "template"
        ? host.enqueueRenderTask(p, undefined, "local", "print")
        : host.enqueuePrintTask(p, undefined, "local");
    return {
      ok: true,
      code: "QUEUED",
      message: "已加入队列，尚未确认打印完成",
      taskId,
    };
  } catch {
    return {
      ok: false,
      code: "QUEUE_ERROR",
      message: reasonForReplayCode("QUEUE_ERROR"),
    };
  }
}
module.exports = { queueReplayRow, inspectReplayRow };
