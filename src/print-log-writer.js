"use strict";

const { inspectReplayRow } = require("./reprint-capability");
const db = require("../tools/database");
const { boundedText } = require("../tools/log-retention");

const INSERT_PRINT_LOG_SQL =
  "INSERT INTO print_logs (socketId, clientType, printer, templateId, data, pageNum, status, rePrintAble, errorMessage, timestamp, retention_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

function serializePrintData(data, options = {}) {
  const logData = options.omitPdfBlob ? { ...data } : data;
  if (
    options.omitPdfBlob &&
    Object.prototype.hasOwnProperty.call(logData, "pdf_blob")
  ) {
    logData.pdf_blob = "[omitted]";
  }
  return JSON.stringify(logData);
}

function writePrintLog({
  socketId,
  clientType,
  printer,
  templateId,
  data,
  pageNum,
  status,
  rePrintAble,
  errorMessage = "",
  omitPdfBlob = false,
}) {
  // Store the most useful lightweight flag, computed from exactly what can be recovered.
  // Blob bytes are never retained by the log. Product/document bytes remain outside sqlite.
  let storedData;
  let omitted = false;
  try {
    storedData = serializePrintData(data, {
      omitPdfBlob: omitPdfBlob || data?.type?.toLowerCase?.() === "blob_pdf",
    });
    omitted =
      typeof storedData !== "string" ||
      Buffer.byteLength(storedData) > 224 * 1024;
  } catch {
    omitted = true;
  }
  if (omitted) {
    storedData = JSON.stringify({
      rePrintAble: 0,
      logPayloadOmitted: "size_or_serialization_limit",
    });
    errorMessage = "[正文已省略，不可重打] " + errorMessage;
  }
  const recoverable = inspectReplayRow({
    data: storedData,
    status,
    rePrintAble: rePrintAble ?? 1,
  }).available;
  const epoch = Date.now();
  const timestamp = new Date(epoch)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const field = (value, limit) =>
    value == null ? null : boundedText(value, limit);
  const pages = pageNum == null ? null : Number(pageNum);
  db.whenPrintReady()
    .then(() =>
      db.run(
        INSERT_PRINT_LOG_SQL,
        [
          field(socketId, 4096),
          field(clientType, 128),
          field(printer, 4096),
          field(templateId, 4096),
          storedData,
          Number.isSafeInteger(pages) ? pages : null,
          field(status, 128),
          recoverable ? 1 : 0,
          boundedText(errorMessage, 8192),
          timestamp,
          epoch,
        ],
        (err) => {
          if (err) {
            console.error("Failed to log print result", err);
          }
        },
      ),
    )
    .catch((err) => console.error("Failed to log print result", err));
}

module.exports = { writePrintLog };
