"use strict";

// 软件日志的 sqlite 存储层：被 main.js（electron-log transport 写入）与
// src/console-ipc.js（console SPA 读取/打开数据库目录）共用，使软件日志与打印日志统一落到 sqlite。
//
// 关键约束：写入路径运行在「console 已被 electron-log 接管」的环境下
//（main.js: Object.assign(console, electronLog.functions)），因此写入侧的
// 任何错误处理都 **禁止调用 console**，否则会触发 transport 递归。读取侧
// 不在该热路径上，可正常容错。

const db = require("../tools/database");
const dayjs = require("dayjs");
const { boundedText, POLICY } = require("../tools/log-retention");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const KNOWN_LEVELS = new Set([
  "error",
  "warn",
  "info",
  "verbose",
  "debug",
  "silly",
]);

const schemaReady = () => db.whenSoftwareReady();
let reportedWriteError = false;

function reportWriteError(error) {
  if (!error) {
    reportedWriteError = false;
    return;
  }
  if (reportedWriteError) return;
  reportedWriteError = true;
  try {
    process.stderr.write(
      `software-log sqlite write failed: ${error.message || error}\n`,
    );
  } catch {
    // stderr 失败时不能再走 console，否则会递归进入 electron-log transport。
  }
}

/**
 * 将单个日志参数格式化为可读字符串（对齐 console.log(a, b, c) 的多参数语义）。
 * @param {unknown} part
 * @return {string}
 */
function formatPart(part) {
  if (typeof part === "string") return part;
  if (part instanceof Error) return part.stack || part.message || String(part);
  if (part === undefined) return "undefined";
  if (part === null) return "null";
  try {
    return JSON.stringify(part);
  } catch {
    return String(part);
  }
}

/**
 * electron-log v5 自定义 transport：把一条日志写入 software_logs 表。
 * 容错且静默，绝不抛出、绝不调用 console（防止与被接管的 console 递归）。
 * @param {{data?: unknown[], level?: string, date?: Date}} message
 * @return {void}
 */
function appendFromTransport(message) {
  try {
    const parts = Array.isArray(message && message.data)
      ? message.data
      : [message && message.data];
    const text = boundedText(
      parts.map(formatPart).join(" "),
      POLICY.software.single - 512,
    );
    const rawLevel = String((message && message.level) || "info").toLowerCase();
    const level = KNOWN_LEVELS.has(rawLevel) ? rawLevel : "info";
    const supplied =
      message?.date instanceof Date ? message.date.getTime() : Date.now();
    const epoch = Number.isFinite(supplied)
      ? Math.min(supplied, Date.now())
      : Date.now();
    const when = new Date(epoch);
    const day = dayjs(when).format("YYYY-MM-DD");
    const ts = dayjs(when).format("YYYY-MM-DD HH:mm:ss.SSS");

    schemaReady()
      .then(() => {
        db.serialize(() =>
          db.run(
            "INSERT INTO software_logs (day, ts, level, msg, retention_ms) VALUES (?, ?, ?, ?, ?)",
            [day, ts, level, text, epoch],
            reportWriteError,
          ),
        );
      })
      .catch(reportWriteError);
  } catch (error) {
    reportWriteError(error);
  }
}

/**
 * @return {string} 当前 sqlite 数据库路径
 */
function getDatabasePath() {
  return db.getDatabasePath();
}

function query(sql, parameters) {
  return new Promise((resolve, reject) => {
    db.all(sql, parameters, (err, rows) => {
      if (err) return reject(err);
      if (!Array.isArray(rows))
        return reject(new Error("Invalid SQLite result"));
      resolve(rows);
    });
  });
}
async function listDates() {
  await schemaReady();
  const rows = await query(
    "SELECT DISTINCT day FROM software_logs WHERE day IS NOT NULL ORDER BY day DESC",
    [],
  );
  return rows.map((r) => r.day);
}
const MAX_PAGE_SIZE = 500;
function optionsFor(date, options) {
  if (
    typeof date !== "string" ||
    !DATE_RE.test(date) ||
    !dayjs(date).isValid() ||
    dayjs(date).format("YYYY-MM-DD") !== date
  ) {
    throw new TypeError("无效的日志日期");
  }
  if (options === undefined) options = {};
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw new TypeError("无效查询");
  const {
    page = 1,
    pageSize = 100,
    snapshotId,
    level = "",
    keyword = "",
  } = options;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 0x7fffffff ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE ||
    (snapshotId !== undefined &&
      (!Number.isSafeInteger(snapshotId) || snapshotId < 0)) ||
    typeof keyword !== "string" ||
    keyword.length > 1024 ||
    !["", "error", "warn", "info", "debug", "silly", "verbose"].includes(level)
  ) {
    throw new TypeError("无效的软件日志查询条件");
  }
  return { page, pageSize, snapshotId, level, keyword };
}
// A single read statement supplies one SQLite snapshot for counts, page and rows.
// New messages may arrive while paging: the client retains the day's high-water id.
// Page 1 is the newest batch; each individual batch remains chronological for reading.
async function readLog(date, options) {
  const { page, pageSize, snapshotId, level, keyword } = optionsFor(
    date,
    options,
  );
  await schemaReady();
  const bind = { $day: date, $requestedPage: page, $take: pageSize };
  const where = ["day=$day", "id<=(SELECT high FROM anchor)"];
  if (level) {
    bind.$level = level;
    if (level === "info" || level === "debug") {
      bind.$alias = level === "info" ? "verbose" : "silly";
      where.push("level IN ($level,$alias)");
    } else where.push("level=$level");
  }
  // SQLite lower() folds ASCII only. instr treats %, _, backslash and all regex tokens literally.
  if (keyword) {
    bind.$keyword = keyword;
    where.push("instr(lower(msg),lower($keyword))>0");
  }
  const condition = where.join(" AND ");
  const anchor =
    snapshotId === undefined
      ? "SELECT coalesce(max(id),0) AS high FROM software_logs WHERE day=$day"
      : "SELECT $anchor AS high";
  if (snapshotId !== undefined) bind.$anchor = snapshotId;
  const matched =
    keyword || level
      ? "(SELECT count(*) FROM software_logs WHERE " + condition + ")"
      : "total";
  const sql =
    "WITH anchor AS (" +
    anchor +
    ")," +
    "daily AS MATERIALIZED (SELECT count(*) AS total FROM software_logs WHERE day=$day AND id<=(SELECT high FROM anchor))," +
    "counts AS MATERIALIZED (SELECT total," +
    matched +
    " AS matched FROM daily)," +
    "meta AS MATERIALIZED (SELECT total,matched,min($requestedPage,max(1,(matched+$take-1)/$take)) AS page,(SELECT high FROM anchor) AS high FROM counts)," +
    "batch AS MATERIALIZED (SELECT id,ts,level,msg FROM software_logs WHERE " +
    condition +
    " ORDER BY id DESC LIMIT $take OFFSET (SELECT (page-1)*$take FROM meta)) " +
    "SELECT meta.*,batch.id,batch.ts,batch.level,batch.msg FROM meta LEFT JOIN batch ON 1 ORDER BY batch.id ASC";
  const rows = await query(sql, bind);
  const meta = rows[0];
  if (
    !meta ||
    !Number.isSafeInteger(meta.total) ||
    !Number.isSafeInteger(meta.matched)
  )
    throw new Error("日志计数返回异常");
  const lines = rows
    .filter((r) => r.id !== null)
    .map((r) => ({
      id: r.id,
      ts: r.ts ?? "",
      level: r.level ?? "",
      msg: r.msg ?? "",
    }));
  return {
    lines,
    file: date,
    total: meta.total,
    matched: meta.matched,
    page: meta.page,
    pageSize,
    snapshotId: meta.high,
    truncated: meta.matched > lines.length,
  };
}
async function clearAll() {
  await schemaReady();
  return new Promise((resolve, reject) => {
    // Use sqlite3's Statement receiver; only this callback certifies the committed delete.
    db.run("DELETE FROM software_logs", [], function(err) {
      if (err) return reject(err);
      if (!Number.isSafeInteger(this.changes) || this.changes < 0)
        return reject(new Error("日志删除回执异常"));
      resolve({ success: true, deleted: this.changes });
    });
  });
}
module.exports = {
  appendFromTransport,
  listDates,
  readLog,
  getDatabasePath,
  clearAll,
};
