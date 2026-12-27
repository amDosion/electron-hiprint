"use strict";
// Pure projection. No Electron, store, filesystem, network or database imports.
const labels = Object.freeze({
  READY: "可重打",
  NOT_FOUND: "打印记录不存在",
  INVALID_DATA: "记录正文缺失或不是有效 JSON",
  DISABLED: "该记录已禁止重打",
  NO_HTML: "没有可恢复的打印内容",
  BAD_TEMPLATE: "模板缺少有效的 panels",
  NO_PDF: "未保留可验证的 PDF 原件",
  PDF_REFERENCE: "仅有外部 PDF 引用，无法确认是当时的原件",
  UNSUPPORTED: "该打印类型不支持重打",
  OUTCOME_UNKNOWN: "任务已提交但未确认出纸，请先人工核对，不能直接重打",
  OFF: "重打功能已关闭",
  QUEUE_ERROR: "打印队列不可用",
});
const reasonForReplayCode = (code) => labels[code] || "无法确认记录可重打";
const clean = (s) =>
  typeof s === "string" ? s.replace(/^[\t-\r ]+|[\t-\r ]+$/g, "") : "";
const asciiType = (s) => clean(s).replace(/[A-Z]/g, (c) => c.toLowerCase());
const denied = (x) => [0, false, "0"].includes(x);
const plain = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const placeholder = (s) =>
  !clean(s) || ["[omitted]", "[redacted]"].includes(asciiType(s));
function parse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
function bytesForReplay(x) {
  // Legacy Node Buffer.toJSON representation only. Never trust links, arbitrary JSON or opaque Blob placeholders.
  if (
    !plain(x) ||
    x.type !== "Buffer" ||
    !Array.isArray(x.data) ||
    x.data.length < 11
  )
    return null;
  const a = x.data;
  if (
    ![37, 80, 68, 70, 45].every((b, i) => b === a[i]) ||
    a.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
  )
    return null;
  const buf = Buffer.from(a);
  if (!/%%EOF[\t\n\f\r ]*$/.test(buf.subarray(-1024).toString("latin1")))
    return null;
  return buf;
}
function inspectReplayRow(row) {
  const result = (code, route = null) => ({
    available: code === "READY",
    code,
    reason: reasonForReplayCode(code),
    route,
  });
  if (!row) return result("NOT_FOUND");
  if (row.status === "unknown") return result("OUTCOME_UNKNOWN");
  const obj = typeof row.data === "string" ? parse(row.data) : row.data;
  if (!plain(obj)) return result("INVALID_DATA");
  if (denied(obj.rePrintAble)) return result("DISABLED");
  const type = asciiType(obj.type);
  let route;
  if (obj.type != null && typeof obj.type !== "string")
    return result("UNSUPPORTED");
  if (type === "url_pdf") return result("PDF_REFERENCE");
  if (type === "blob_pdf") {
    if (!bytesForReplay(obj.pdf_blob)) return result("NO_PDF");
    route = "blob_pdf";
  } else if (["", "html", "print", "pdf"].includes(type)) {
    if (obj.template != null) {
      const t =
        typeof obj.template === "string" ? parse(obj.template) : obj.template;
      if (
        !plain(t) ||
        !Array.isArray(t.panels) ||
        t.panels.length === 0 ||
        t.panels.some((p) => !plain(p))
      )
        return result("BAD_TEMPLATE");
      // A template-print record carries a real template and often a partial rendered HTML echo.
      // Printing a PDF from HTML is a separate protocol, not render-pdf (which only exports bytes).
      if (type === "pdf") return result("UNSUPPORTED");
      route = "template";
    } else {
      if (placeholder(obj.html)) return result("NO_HTML");
      route = type === "pdf" ? "pdf" : "html";
    }
  } else return result("UNSUPPORTED");
  if (denied(row.rePrintAble)) return result("DISABLED");
  return result("READY", route);
}
// SQL is constant, deliberately evaluated only on current-page keys by the caller.
// Does not return JSON or PDF bytes to the renderer. CASE guards every potentially malformed JSON call.
const j = (k) => "json_extract(data,'$." + k + "')",
  jt = (k) => "json_type(data,'$." + k + "')";
const space = "char(9,10,11,12,13,32)",
  norm = (s) => "lower(trim(" + s + "," + space + "))";
const type = norm("coalesce(" + j("type") + ",'')");
const template = j("template"),
  b = j("pdf_blob.data");
const bPath = (i) => "json_extract(data,'$.pdf_blob.data[" + i + "]')";
const pdfCode = `CASE WHEN coalesce(${j(
  "pdf_blob.type",
)},'') != 'Buffer' OR coalesce(${jt(
  "pdf_blob.data",
)},'') != 'array' THEN 'NO_PDF'
 WHEN json_array_length(${b}) < 11 OR NOT (${[37, 80, 68, 70, 45]
  .map((n, i) => bPath(i) + " IS " + n)
  .join(" AND ")}) THEN 'NO_PDF'
 WHEN EXISTS(SELECT 1 FROM json_each(${b}) e WHERE e.type NOT IN('integer','real') OR e.value != CAST(e.value AS INTEGER) OR e.value NOT BETWEEN 0 AND 255) THEN 'NO_PDF'
 WHEN coalesce((SELECT (SELECT group_concat(printf('%02X',v),'') FROM
      (SELECT e.value AS v FROM json_each(${b}) e WHERE e.key BETWEEN lastByte-4 AND lastByte ORDER BY e.key)
    ) FROM (SELECT max(e.key) AS lastByte FROM json_each(${b}) e WHERE e.value NOT IN(9,10,12,13,32))
    WHERE lastByte >= json_array_length(${b})-1020),'') != '2525454F46' THEN 'NO_PDF'
 ELSE 'READY' END`;
const tCode = `CASE WHEN ${jt(
  "template",
)} NOT IN('text','object') OR NOT json_valid(${template}) THEN 'BAD_TEMPLATE'
 WHEN coalesce(json_type(${template},'$.panels'),'') != 'array' OR json_array_length(${template},'$.panels')=0 THEN 'BAD_TEMPLATE'
 WHEN EXISTS(SELECT 1 FROM json_each(${template},'$.panels') p WHERE p.type!='object') THEN 'BAD_TEMPLATE'
 WHEN ${type}='pdf' THEN 'UNSUPPORTED' ELSE 'READY' END`;
const core = `CASE WHEN status='unknown' THEN 'OUTCOME_UNKNOWN' WHEN data IS NULL OR NOT json_valid(data) THEN 'INVALID_DATA'
 WHEN json_type(data)!='object' THEN 'INVALID_DATA'
 WHEN ${j("rePrintAble")} IN(0,'0') THEN 'DISABLED'
 WHEN coalesce(${jt("type")},'null') NOT IN('text','null') THEN 'UNSUPPORTED'
 WHEN ${type}='url_pdf' THEN 'PDF_REFERENCE' WHEN ${type}='blob_pdf' THEN ${pdfCode}
 WHEN ${type} NOT IN('','html','print','pdf') THEN 'UNSUPPORTED'
 WHEN coalesce(${jt("template")},'null')!='null' THEN ${tCode}
 WHEN coalesce(${jt("html")},'')!='text' OR ${norm(
  j("html"),
)} IN('','[omitted]','[redacted]') THEN 'NO_HTML' ELSE 'READY' END`;
const replayCodeSql = `(SELECT CASE WHEN code='READY' AND rePrintAble IN(0,'0') THEN 'DISABLED' ELSE code END FROM (SELECT ${core} AS code))`;
module.exports = {
  reasonForReplayCode,
  inspectReplayRow,
  replayCodeSql,
  bytesForReplay,
};
