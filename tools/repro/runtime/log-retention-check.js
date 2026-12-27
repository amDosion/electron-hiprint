"use strict";
// Real native SQLite + current database schema, controller, writers and triggers.
// No runtime DB path override, no production migration source or customer configuration.
const fs = require("fs"),
  os = require("os"),
  path = require("path"),
  Module = require("module");
const assert = require("assert/strict"),
  native = require("sqlite3").verbose();
const root = path.resolve(__dirname, "../../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "hiprint-retention-"));
const dbPath = path.join(temp, "database.sqlite");
const {
  DAY_MS,
  POLICY,
  ROW_LIMIT,
  ROW_CHARGE,
  sweepDomain,
} = require("../../../tools/log-retention");
const q = (db, s, p = []) =>
  new Promise((ok, err) => db.all(s, p, (e, r) => (e ? err(e) : ok(r))));
const x = (db, s) =>
  new Promise((ok, err) => db.exec(s, (e) => (e ? err(e) : ok())));
const run = (db, s, p = []) =>
  new Promise((ok, err) =>
    db.run(s, p, function(e) {
      e ? err(e) : ok(this.changes);
    }),
  );
const close = (db) =>
  new Promise((ok, err) => db.close((e) => (e ? err(e) : ok())));
const poll = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error("timed out");
};
const real = (file, inject) => {
  const target = path.join(root, file);
  const m = new Module(target, module);
  m.filename = target;
  m.paths = Module._nodeModulePaths(path.dirname(target));
  const req = m.require.bind(m);
  m.require = (id) => (Object.hasOwn(inject, id) ? inject[id] : req(id));
  m._compile(fs.readFileSync(target, "utf8"), target);
  return m.exports;
};
const fakeApp = {
  isPackaged: true,
  getPath: () => temp,
  getAppPath: () => path.join(temp, "unreal", "package"),
};
const guardFs = {
  existsSync(p) {
    assert.ok(path.resolve(p).startsWith(temp + path.sep));
    return fs.existsSync(p);
  },
  copyFileSync() {
    throw Error("migration forbidden");
  },
};
const guardSql = {
  verbose: () => ({
    Database: function(p, cb) {
      assert.equal(path.resolve(p), dbPath);
      return new native.Database(dbPath, cb);
    },
  }),
};
let timers = [];
function appDb() {
  timers = [];
  const interval = global.setInterval;
  global.setInterval = (fn, ms, ...args) => {
    timers.push({ fn, ms });
    return interval(fn, ms, ...args);
  };
  try {
    return real("tools/database.js", {
      electron: { app: fakeApp },
      fs: guardFs,
      sqlite3: guardSql,
    });
  } finally {
    global.setInterval = interval;
  }
}
const ts = (t) =>
  new Date(t)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
const stamp = Date.now(),
  day = "2026-11-01",
  repeatTime = day + " 01:30:00";
// The repeated 01:30 clock labels are exactly one UTC hour apart at US DST end.
process.env.TZ = "America/New_York";
const first = new Date("2026-11-01T05:30:00Z"),
  second = new Date("2026-11-01T06:30:00Z");
assert.equal(first.toLocaleString("en-US"), second.toLocaleString("en-US"));
assert.equal(second.getTime() - first.getTime(), 3600000);
const result = {
  versions: { node: process.version, sqlite: native.VERSION },
  checks: [],
};
async function ledger(db, name) {
  const p = POLICY[name],
    cost = [
      ROW_CHARGE,
      ...p.columns.map((c) => "length(CAST(coalesce(" + c + ",'') AS BLOB))"),
    ].join("+");
  const actual = (
    await q(
      db,
      "SELECT count(*) AS rows,coalesce(sum(" +
        cost +
        "),0) AS bytes FROM " +
        p.table,
    )
  )[0];
  const persisted = (
    await q(db, "SELECT rows,bytes FROM hiprint_log_usage_v1 WHERE domain=?", [
      name,
    ])
  )[0];
  assert.deepEqual(persisted, actual);
  assert.ok(actual.rows <= ROW_LIMIT);
  assert.ok(actual.bytes <= p.bytes);
  return actual;
}
(async () => {
  const seed = new native.Database(dbPath);
  await x(
    seed,
    "CREATE TABLE business_orders(id INTEGER PRIMARY KEY, marker TEXT); INSERT INTO business_orders VALUES(1,'untouched'); CREATE TABLE print_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,socketId TEXT,clientType TEXT,printer TEXT,templateId TEXT,data TEXT,pageNum INTEGER,status TEXT,errorMessage TEXT,rePrintAble INTEGER DEFAULT 1); CREATE TABLE software_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT,ts TEXT,level TEXT,msg TEXT);",
  );
  for (const [time, marker] of [
    [stamp - 60000, "history-in"],
    [stamp - 2 * DAY_MS, "history-out"],
  ])
    await run(seed, "INSERT INTO print_logs(timestamp,data) VALUES(?,?)", [
      ts(time),
      marker,
    ]);
  await run(
    seed,
    "INSERT INTO software_logs(day,ts,level,msg) VALUES(?,?,?,?)",
    [day, repeatTime, "info", "old-offset-unknown"],
  );
  await close(seed);
  let db = appDb();
  await Promise.all([db.whenPrintReady(), db.whenSoftwareReady()]);
  assert.equal(db.getDatabasePath(), dbPath);
  assert.deepEqual(
    (await q(db, "SELECT data FROM print_logs")).map((r) => r.data),
    ["history-in"],
  );
  assert.equal(
    (await q(db, "SELECT count(*) AS n FROM software_logs"))[0].n,
    0,
  );
  await ledger(db, "print");
  await ledger(db, "software");
  result.checks.push(
    "legacy UTC keep/delete; software without zone purged; both readiness gates",
  );
  const store = real("src/software-log-store.js", { "../tools/database": db });
  const writer = real("src/print-log-writer.js", { "../tools/database": db });
  const eventNow = Date.now() - 5000;
  store.appendFromTransport({
    date: new Date(eventNow),
    level: "info",
    data: ["actual UTC stamp"],
  });
  writer.writePrintLog({
    printer: "Fixture",
    data: { html: "<p>small</p>" },
    status: "success",
    pageNum: 1,
  });
  writer.writePrintLog({
    printer: "Fixture",
    data: { html: "X".repeat(600000) },
    status: "success",
    pageNum: 1,
  });
  store.appendFromTransport({
    date: new Date(eventNow),
    level: "warn",
    data: ["😀".repeat(50000)],
  });
  await poll(
    async () =>
      (await q(db, "SELECT count(*) AS n FROM print_logs"))[0].n === 3 &&
      (await q(db, "SELECT count(*) AS n FROM software_logs"))[0].n === 2,
  );
  const soft = await q(
    db,
    "SELECT msg,retention_ms FROM software_logs ORDER BY id",
  );
  assert.equal(soft[0].retention_ms, eventNow);
  assert.equal(soft[1].retention_ms, eventNow);
  assert.ok(Buffer.byteLength(soft[1].msg) < POLICY.software.single);
  assert.ok(soft[1].msg.endsWith(" [truncated]"));
  assert.ok(!soft[1].msg.includes("�"));
  const prints = await q(
    db,
    "SELECT data,rePrintAble,errorMessage,retention_ms FROM print_logs ORDER BY id",
  );
  assert.equal(prints[1].rePrintAble, 1);
  assert.equal(prints[2].rePrintAble, 0);
  assert.equal(
    JSON.parse(prints[2].data).logPayloadOmitted,
    "size_or_serialization_limit",
  );
  assert.ok(prints[2].errorMessage.includes("不可重打"));
  assert.ok(prints[1].retention_ms >= stamp);
  assert.ok(
    !require("../../../src/reprint-capability").inspectReplayRow({
      ...prints[2],
      status: "success",
    }).available,
  );
  await ledger(db, "print");
  await ledger(db, "software");
  result.checks.push(
    "actual writer UTC millis; UTF8 codepoint truncation; oversized print payload explicitly cannot replay",
  );
  // Exact 24h inclusive cutoff. Two equal repeated local wall-clock strings are
  // decoupled from their UTC identity (as in a DST repeated hour).
  const futureCut = Date.now() + 2000 - DAY_MS;
  for (const [offset, marker] of [
    [-1, "older"],
    [0, "boundary"],
    [1, "newer"],
  ]) {
    await run(
      db,
      "INSERT INTO software_logs(day,ts,level,msg,retention_ms) VALUES(?,?,?,?,?)",
      [day, repeatTime, "info", marker, Math.max(0, futureCut + offset)],
    );
    await run(
      db,
      "INSERT INTO print_logs(timestamp,data,retention_ms) VALUES(?,?,?)",
      [ts(futureCut + offset), marker, futureCut + offset],
    );
  }
  // Use an explicit maintenance instant so no sleep or wall-clock precision races.
  await sweepDomain(db, "software", futureCut + DAY_MS);
  await sweepDomain(db, "print", futureCut + DAY_MS);
  for (const [table, field] of [
    ["print_logs", "data"],
    ["software_logs", "msg"],
  ]) {
    assert.deepEqual(
      (
        await q(
          db,
          "SELECT " +
            field +
            " AS v FROM " +
            table +
            " WHERE " +
            field +
            " IN('older','boundary','newer') ORDER BY retention_ms",
        )
      ).map((r) => r.v),
      ["boundary", "newer"],
    );
  }
  result.checks.push(
    "idle sweep exact millisecond cutoff, UTC even when local display time coincides",
  );
  // Force real SQLITE_BUSY (second handle) and confirm no mutation; then retry.
  const second = new native.Database(dbPath);
  await x(second, "BEGIN IMMEDIATE");
  db.configure("busyTimeout", 70);
  const previous = await ledger(db, "software");
  await assert.rejects(
    sweepDomain(db, "software", Date.now() + 2 * DAY_MS),
    (e) => e.code === "SQLITE_BUSY",
  );
  await x(second, "ROLLBACK");
  await close(second);
  assert.deepEqual(await ledger(db, "software"), previous);
  await sweepDomain(db, "software", Date.now() + 2 * DAY_MS);
  assert.equal((await ledger(db, "software")).rows, 0);
  await sweepDomain(db, "print", Date.now() + 2 * DAY_MS);
  result.checks.push(
    "locked sweep rejects with no delete; later retry succeeds",
  );
  // Capacity cap under a real burst; bounded SQL never retains any original attachment.
  const now = Date.now() - 100;
  for (const [name, p] of Object.entries(POLICY)) {
    const start = Date.now();
    const SQL =
      name === "print"
        ? "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<420) INSERT INTO print_logs(timestamp,data,retention_ms) SELECT datetime(" +
          Math.floor(now / 1000) +
          ",'unixepoch'), printf('%06d',i)||hex(zeroblob(60000))," +
          now +
          " FROM seq"
        : "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<720) INSERT INTO software_logs(day,ts,level,msg,retention_ms) SELECT '2026-11-01','2026-11-01 01:30:00','info',printf('%06d',i)||hex(zeroblob(16000))," +
          now +
          " FROM seq";
    await x(db, SQL);
    const cap = await ledger(db, name);
    assert.ok(cap.rows > 0 && cap.rows < (name === "print" ? 420 : 720));
    assert.ok(cap.bytes > p.bytes * 0.85);
    const col = name === "print" ? "data" : "msg";
    const rows = await q(
      db,
      "SELECT CAST(substr(" +
        col +
        ",1,6) AS INTEGER) AS n FROM " +
        p.table +
        " ORDER BY id",
    );
    assert.ok(rows[0].n > 1);
    assert.equal(rows.at(-1).n, name === "print" ? 420 : 720);
    result[name + "Capacity"] = {
      ...cap,
      oldest: rows[0].n,
      newest: rows.at(-1).n,
      elapsedMs: Date.now() - start,
    };
  }
  // Minimal row shape to exercise independent row quota before the byte quota.
  await x(db, "DELETE FROM software_logs");
  let time = Date.now();
  await x(
    db,
    "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100010) INSERT INTO software_logs(retention_ms) SELECT " +
      (Date.now() - 50) +
      " FROM seq",
  );
  result.rowFlood = {
    ...(await ledger(db, "software")),
    elapsedMs: Date.now() - time,
  };
  assert.ok(result.rowFlood.rows >= 95000 && result.rowFlood.rows <= 100000);
  // The print domain has the same independent hard row cap.
  await x(db, "DELETE FROM print_logs");
  const printFloodStart = Date.now();
  await x(
    db,
    "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100010) INSERT INTO print_logs(retention_ms) SELECT " +
      (Date.now() - 50) +
      " FROM seq",
  );
  result.printRowFlood = {
    ...(await ledger(db, "print")),
    elapsedMs: Date.now() - printFloodStart,
  };
  assert.ok(
    result.printRowFlood.rows >= 95000 && result.printRowFlood.rows <= 100000,
  );
  const before = {
    print: await ledger(db, "print"),
    software: await ledger(db, "software"),
  };
  await close(db);
  db = appDb();
  await Promise.all([db.whenPrintReady(), db.whenSoftwareReady()]);
  assert.deepEqual(
    {
      print: await ledger(db, "print"),
      software: await ledger(db, "software"),
    },
    before,
  );
  assert.deepEqual(await q(db, "SELECT * FROM business_orders"), [
    { id: 1, marker: "untouched" },
  ]);
  const plan = await q(
    db,
    "EXPLAIN QUERY PLAN DELETE FROM software_logs WHERE retention_ms<?",
    [Date.now() - DAY_MS],
  );
  result.expiryPlan = plan.map((p) => p.detail);
  assert.ok(
    plan.some((p) => p.detail.includes("idx_software_logs_retention_ms")),
  );
  result.checks.push(
    "print/software independent byte caps; 100,010-entry flood row cap; persisted accounting and restart; non-log table untouched",
  );
  // Fresh row near its cutoff; no writes follow it, just the ACTUAL registered timer callback.
  await x(db, "DELETE FROM software_logs");
  const aging = Date.now() - DAY_MS + 700;
  await run(
    db,
    "INSERT INTO software_logs(day,ts,level,msg,retention_ms) VALUES(?,?,?,?,?)",
    [day, repeatTime, "info", "idle aging", aging],
  );
  assert.equal((await ledger(db, "software")).rows, 1);
  const jobs = timers.filter((t) => t.ms === 60000);
  assert.equal(jobs.length, 2);
  assert.equal(timers.filter((t) => t.ms === 900000).length, 1);
  await new Promise((r) =>
    setTimeout(r, Math.max(0, aging + DAY_MS - Date.now() + 20)),
  );
  await Promise.all(jobs.map((t) => t.fn()));
  assert.equal((await ledger(db, "software")).rows, 0);
  result.checks.push(
    "actual configured 60s scheduler callback expires idle row without new writes",
  );
  await close(db);
  // Lock at startup. Advance only the test process JS clock to run the actual
  // scheduled retry; SQL and every persisted date remain runtime-derived.
  const lockedStartup = new native.Database(dbPath);
  await x(lockedStartup, "BEGIN IMMEDIATE");
  db = appDb();
  db.configure("busyTimeout", 30);
  await Promise.all([
    assert.rejects(db.whenPrintReady(), (e) => e.code === "SQLITE_BUSY"),
    assert.rejects(db.whenSoftwareReady(), (e) => e.code === "SQLITE_BUSY"),
  ]);
  await x(lockedStartup, "ROLLBACK");
  await close(lockedStartup);
  const clock = Date.now;
  try {
    Date.now = () => clock() + 61000;
    await Promise.all(timers.filter((t) => t.ms === 60000).map((t) => t.fn()));
  } finally {
    Date.now = clock;
  }
  await Promise.all([db.whenPrintReady(), db.whenSoftwareReady()]);
  await ledger(db, "print");
  await ledger(db, "software");
  const fileGauge = (
    await q(
      db,
      "SELECT (SELECT page_count FROM pragma_page_count) AS pages,(SELECT page_size FROM pragma_page_size) AS size,(SELECT freelist_count FROM pragma_freelist_count) AS free",
    )
  )[0];
  assert.ok(fileGauge.pages >= fileGauge.free);
  result.physicalGauge = fileGauge;
  result.checks.push(
    "startup lock gates reject; actual scheduled retry recovers after release; physical freelist gauge",
  );
  await close(db);
})()
  .then(
    () => console.log(JSON.stringify(result, null, 2)),
    (e) => {
      console.error(e);
      process.exitCode = 1;
    },
  )
  .finally(() => {
    if (
      path.dirname(temp) === os.tmpdir() &&
      path.basename(temp).startsWith("hiprint-retention-")
    ) {
      try {
        fs.rmSync(temp, { recursive: true, force: true });
      } catch {}
    }
  });
