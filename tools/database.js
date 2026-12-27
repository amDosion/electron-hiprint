const { app } = require("electron");
const sqlite3 = require("sqlite3").verbose();
const path = require("path");
const fs = require("fs");

// 创建或打开数据库
let dbPath = path.join(__dirname, "database.sqlite");
if (app.isPackaged) {
  // 打包态：DB 存用户数据目录（可写、不随安装/升级被清除），
  // 而非安装目录 resources/（只读、卸载即丢、升级被覆盖）
  const userDbPath = path.join(app.getPath("userData"), "database.sqlite");
  const legacyDbPath = path.join(app.getAppPath(), "../", "database.sqlite");
  // 一次性迁移：旧安装目录已有数据且新位置尚无时复制过去（保留旧文件作备份，迁移失败不阻断启动）
  if (fs.existsSync(legacyDbPath) && !fs.existsSync(userDbPath)) {
    try {
      fs.copyFileSync(legacyDbPath, userDbPath);
      // Migration succeeded. Avoid logging user directories.
    } catch (err) {
      process.stderr.write(
        "SQLite legacy migration failed: " + (err.code || "ERROR") + "\n",
      );
    }
  }
  dbPath = userDbPath;
}
const { startDomain, monitorPhysicalSize } = require("./log-retention");
let opened, rejectOpen;
const connected = new Promise((resolve, reject) => {
  opened = resolve;
  rejectOpen = reject;
});
connected.catch((e) => {
  try {
    process.stderr.write(
      "sqlite connection unavailable: " + (e.code || "ERROR") + "\n",
    );
  } catch {}
});
const db = new sqlite3.Database(dbPath, (err) =>
  err ? rejectOpen(err) : opened(),
);

function initialize(statements) {
  return connected.then(
    () =>
      new Promise((resolve, reject) => {
        db.serialize(() => {
          let firstError;
          statements.forEach(([sql, allowDuplicate], index) => {
            db.run(sql, (err) => {
              if (
                err &&
                !(allowDuplicate && /duplicate column/i.test(err.message)) &&
                !firstError
              )
                firstError = err;
              if (index === statements.length - 1)
                firstError ? reject(firstError) : resolve();
            });
          });
        });
      }),
  );
}
const printing = startDomain(db, "print", () =>
  initialize([
    [
      `CREATE TABLE IF NOT EXISTS print_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      socketId TEXT, clientType TEXT, printer TEXT, templateId TEXT, data TEXT,
      pageNum INTEGER, status TEXT, errorMessage TEXT
    )`,
    ],
    ["ALTER TABLE print_logs ADD COLUMN rePrintAble INTEGER DEFAULT 1", true],
    ["ALTER TABLE print_logs ADD COLUMN retention_ms INTEGER", true],
    [
      "CREATE INDEX IF NOT EXISTS idx_print_logs_timestamp_id ON print_logs(timestamp DESC, id DESC)",
    ],
    [
      "CREATE INDEX IF NOT EXISTS idx_print_logs_template_timestamp_id ON print_logs(templateId, timestamp DESC, id DESC)",
    ],
  ]),
);
const software = startDomain(db, "software", () =>
  initialize([
    [
      `CREATE TABLE IF NOT EXISTS software_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT, ts TEXT, level TEXT, msg TEXT
    )`,
    ],
    ["ALTER TABLE software_logs ADD COLUMN retention_ms INTEGER", true],
    ["CREATE INDEX IF NOT EXISTS idx_software_logs_day ON software_logs(day)"],
    [
      "CREATE INDEX IF NOT EXISTS idx_software_logs_day_id ON software_logs(day, id DESC)",
    ],
    ["SELECT id, day, ts, level, msg FROM software_logs LIMIT 0"],
  ]),
);
monitorPhysicalSize(db);
db.getDatabasePath = () => dbPath;
db.whenConnected = () => connected;
db.whenPrintReady = printing.whenReady;
db.whenSoftwareReady = software.whenReady;
db.whenReady = db.whenPrintReady; // compatibility for print consumers
module.exports = db;
