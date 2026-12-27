"use strict";
// Real native sqlite3, no DB path env or production migration access. Both the DB constructor
// and all filesystem probes from database.js refuse anything outside a fresh private temp root.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const assert = require("node:assert/strict"),
  ts = require("typescript");
const Module = require("node:module"),
  native = require("sqlite3").verbose();
const root = path.resolve(__dirname, "../../..");
const baseline = false;
const base = root;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hiprint-soft-reg-"));
const facts = {},
  when = new Date(),
  today = require("dayjs")(when).format("YYYY-MM-DD");
const epoch = when.getTime() - 50;
const q = (db, s, p = []) =>
  new Promise((res, rej) => db.all(s, p, (e, r) => (e ? rej(e) : res(r))));
const exec = (db, s) =>
  new Promise((res, rej) => db.exec(s, (e) => (e ? rej(e) : res())));
const close = (db) =>
  new Promise((res, rej) => db.close((e) => (e ? rej(e) : res())));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isInside = (p) => path.resolve(p).startsWith(dir + path.sep);
function load(file, inject, typescript = false) {
  let code = fs.readFileSync(path.join(base, file), "utf8");
  if (typescript)
    code = ts.transpileModule(code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
      },
    }).outputText;
  const m = new Module(path.join(root, file), module);
  m.filename = path.join(root, file);
  m.paths = Module._nodeModulePaths(path.dirname(m.filename));
  const req = m.require.bind(m);
  m.require = (id) => (Object.hasOwn(inject, id) ? inject[id] : req(id));
  m._compile(code, m.filename);
  return m.exports;
}
async function open(seed = "", reuse) {
  const fold = reuse || fs.mkdtempSync(path.join(dir, "case-"));
  const target = path.join(fold, "database.sqlite");
  assert.ok(isInside(target));
  if (seed) {
    assert.ok(!fs.existsSync(target));
    const s = new native.Database(target);
    await exec(s, seed);
    await close(s);
  }
  const isolatedFS = {
    existsSync(p) {
      assert.ok(isInside(p));
      return fs.existsSync(p);
    },
    copyFileSync() {
      throw Error("Migration forbidden in isolated test");
    },
  };
  const guarded = {
    verbose: () => ({
      Database: function(p, cb) {
        assert.equal(path.resolve(p), target);
        return new native.Database(p, cb);
      },
    }),
  };
  const db = load("tools/database.js", {
    fs: isolatedFS,
    electron: {
      app: {
        isPackaged: true,
        getPath: () => fold,
        getAppPath: () => path.join(fold, "unused", "app"),
      },
    },
    sqlite3: guarded,
  });
  const ready = db.whenReady().then(
    () => true,
    () => false,
  );
  const store = load("src/software-log-store.js", { "../tools/database": db });
  assert.equal(store.getDatabasePath(), target);
  return { store, db, ready, fold, target };
}
async function run() {
  const brokenPrint = await open(
    "CREATE TABLE print_logs(id INTEGER PRIMARY KEY,timestamp TEXT);",
  );
  for (let i = 0; i < 3; i++)
    brokenPrint.store.appendFromTransport({
      date: when,
      level: "info",
      data: ["fixture-" + i],
    });
  assert.equal(await brokenPrint.ready, false);
  if (!baseline) await brokenPrint.db.whenSoftwareReady();
  function count(x) {
    return q(x.db, "SELECT count(*) AS n FROM software_logs").then(
      (r) => r[0].n,
    );
  }
  for (let i = 0; i < 35 && (await count(brokenPrint)) !== 3; i++)
    await sleep(10);
  facts.P07_earlyInserts = await count(brokenPrint);
  assert.equal(facts.P07_earlyInserts, baseline ? 0 : 3);
  await close(brokenPrint.db);
  const retry = await open("", brokenPrint.fold);
  await retry.ready;
  if (!baseline) await retry.db.whenSoftwareReady();
  facts.P07_restart = await count(retry);
  assert.equal(facts.P07_restart, baseline ? 0 : 3);
  await close(retry.db);
  const n = await open();
  assert.equal(await n.ready, true);
  if (!baseline) await n.db.whenSoftwareReady();
  await exec(
    n.db,
    "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000) INSERT INTO software_logs(day,ts,level,msg" +
      (baseline ? "" : ",retention_ms") +
      ") SELECT '" +
      today +
      "','same',CASE WHEN n=1 THEN 'verbose' WHEN n=2 THEN 'silly' ELSE 'info' END,CASE WHEN n=1 THEN '古早 Unique %_\\ [x] a < b lt' ELSE 'record-'||n END" +
      (baseline ? "" : ", " + epoch) +
      " FROM seq",
  );
  const early = await n.store.readLog(today, {
    level: "info",
    keyword: "古早 uNiQue",
    pageSize: 100,
  });
  facts.P14_oldestReturned = early.lines.some((x) => x.msg.startsWith("古早"));
  assert.equal(facts.P14_oldestReturned, !baseline);
  if (!baseline) {
    for (const kw of ["%", "_", "\\", "[x]", "古早", "uNiQuE"]) {
      const f = await n.store.readLog(today, { level: "info", keyword: kw });
      assert.deepEqual(
        [f.total, f.matched, f.lines.length, f.lines[0].id],
        [10000, 1, 1, 1],
      );
    }
    assert.equal(
      (await n.store.readLog(today, { level: "debug" })).lines[0].level,
      "silly",
    );
    assert.equal((await n.store.readLog(today, { level: "warn" })).matched, 0);
    assert.equal((await n.store.readLog("2026-01-06")).total, 0);
    for (const bad of [
      { level: "query" },
      { page: -1 },
      { pageSize: 501 },
      { snapshotId: -1 },
    ])
      await assert.rejects(n.store.readLog(today, bad));
    const ids = [],
      snap = (await n.store.readLog(today)).snapshotId;
    await exec(
      n.db,
      "INSERT INTO software_logs(day,ts,level,msg,retention_ms) VALUES ('" +
        today +
        "','same','info','new'," +
        epoch +
        ")",
    );
    for (let p = 1; p <= 20; p++) {
      const d = await n.store.readLog(today, {
        page: p,
        pageSize: 500,
        snapshotId: snap,
      });
      assert.equal(d.total, 10000);
      assert.equal(d.lines.length, 500);
      ids.push(...d.lines.map((x) => x.id));
    }
    assert.equal(new Set(ids).size, 10000);
    assert.equal(Math.min(...ids), 1);
    assert.equal(Math.max(...ids), 10000);
    for (const cap of [2000, 2001]) {
      const d = await n.store.readLog(today, {
        snapshotId: cap,
        pageSize: 500,
        page: Math.ceil(cap / 500),
      });
      assert.equal(d.total, cap);
      assert.equal(d.lines[0].id, 1);
    }
    facts.P14_countsSnapshotsAndBoundaries = true;
  }
  const locked = new native.Database(n.target);
  await exec(locked, "BEGIN IMMEDIATE");
  n.db.configure("busyTimeout", 60);
  facts.P09_locked = await n.store.clearAll().then(
    (x) => x,
    (e) => e.code || "rejected",
  );
  assert.equal(facts.P09_locked, baseline ? false : "SQLITE_BUSY");
  assert.equal(await count(n), baseline ? 10000 : 10001);
  await exec(locked, "ROLLBACK");
  await close(locked);
  await exec(n.db, "PRAGMA query_only=ON");
  const ro = await n.store.clearAll().then(
    (x) => x,
    (e) => e.code || "rejected",
  );
  assert.equal(ro, baseline ? false : "SQLITE_READONLY");
  await exec(n.db, "PRAGMA query_only=OFF");
  facts.P09_cleared = await n.store.clearAll();
  assert.deepEqual(
    facts.P09_cleared,
    baseline ? true : { success: true, deleted: 10001 },
  );
  assert.equal(await count(n), 0);
  n.store.appendFromTransport({
    date: when,
    level: "info",
    data: ["arrived-after-clear"],
  });
  for (let i = 0; i < 30 && !(await count(n)); i++) await sleep(5);
  assert.equal(await count(n), 1);
  await exec(n.db, "ALTER TABLE software_logs RENAME TO bad_fixture");
  facts.P08_dates = await n.store.listDates().then(
    (a) => a.length,
    (e) => e.code || "rejected",
  );
  facts.P08_read = await n.store.readLog(today).then(
    (a) => a.lines.length,
    (e) => e.code || "rejected",
  );
  assert.equal(facts.P08_dates, baseline ? 0 : "SQLITE_ERROR");
  assert.equal(facts.P08_read, baseline ? 0 : "SQLITE_ERROR");
  await close(n.db);
  const b = await open(
    "CREATE TABLE software_logs(id INTEGER PRIMARY KEY,msg TEXT)",
  );
  await b.ready;
  const messages = [];
  const rawWrite = process.stderr.write;
  process.stderr.write = function(m, ...args) {
    messages.push(String(m));
    return rawWrite.call(this, m, ...args);
  };
  try {
    for (let i = 0; i < 3; i++)
      b.store.appendFromTransport({
        date: when,
        level: "info",
        data: ["bad-layout"],
      });
    await sleep(50);
  } finally {
    process.stderr.write = rawWrite;
  }
  assert.equal(
    messages.filter((m) => m.includes("software-log sqlite write failed"))
      .length,
    1,
  );
  assert.equal(await count(b), 0);
  if (!baseline) {
    await assert.rejects(b.db.whenSoftwareReady());
    await b.db.whenPrintReady();
    await assert.rejects(b.store.listDates());
  }
  await close(b.db);
  if (!baseline) {
    const cannotOpen = await open("", path.join(dir, "missing-parent"));
    assert.equal(await cannotOpen.ready, false);
    await Promise.all([
      assert.rejects(cannotOpen.db.whenConnected()),
      assert.rejects(cannotOpen.db.whenSoftwareReady()),
      assert.rejects(cannotOpen.store.readLog(today)),
    ]);
    facts.P07_connectionFailureObserved = true;
    facts.P07_softwareFailureWarnedOnce = true;
  }
  const model = load(
    "src/renderer/app/windows/console/views/software-log-view-model.ts",
    {},
    true,
  );
  const line = { id: 1, ts: "", level: "info", msg: "a < b lt" };
  const display = baseline
    ? model.buildSoftwareLogDisplayLines([line], "", "lt")[0]
    : { parts: model.splitSoftwareLogText(line.msg, "lt") };
  facts.P15_beforeEntityCorruption = !!display.html?.includes("&<span");
  assert.equal(facts.P15_beforeEntityCorruption, baseline);
  if (!baseline) {
    const samples = [
      ["a < b lt", "lt"],
      ["<&'\" A & b", "&"],
      ["prefix [a-z].* \\ tail", "[a-z].*"],
      ["注中文文字\nlong\n".repeat(1000), "中文"],
      ["A%_\\B", "%_\\"],
    ];
    for (const [s, kw] of samples) {
      const out = model.splitSoftwareLogText(s, kw);
      assert.equal(out.map((p) => p.text).join(""), s);
      assert.ok(out.some((p) => p.match));
    }
    assert.equal(
      model.splitSoftwareLogText("a < b lt", "lt").filter((s) => s.match)
        .length,
      1,
    );
  }
}
run()
  .then(
    () => {
      console.log(
        JSON.stringify(
          {
            mode: baseline ? "before" : "after",
            engine: "sqlite3/" + native.VERSION,
            facts,
          },
          null,
          2,
        ),
      );
    },
    (e) => {
      console.error(e);
      process.exitCode = 1;
    },
  )
  .finally(() => {
    if (
      dir &&
      path.dirname(dir) === os.tmpdir() &&
      path.basename(dir).startsWith("hiprint-soft-reg-")
    )
      fs.rmSync(dir, { recursive: true, force: true });
  });
