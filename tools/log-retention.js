"use strict";

// Only these two fixed log tables are managed. All capacity accounting is in
// UTF-8 stored-field bytes plus a conservative per-row charge, not file bytes.
const MiB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const TICK_MS = 60000;
const ROW_LIMIT = 100000;
const ROW_CHARGE = 96;
const POLICY = Object.freeze({
  print: Object.freeze({
    table: "print_logs",
    bytes: 32 * MiB,
    single: 256 * 1024,
    columns: [
      "timestamp",
      "socketId",
      "clientType",
      "printer",
      "templateId",
      "data",
      "pageNum",
      "status",
      "rePrintAble",
      "errorMessage",
      "retention_ms",
    ],
  }),
  software: Object.freeze({
    table: "software_logs",
    bytes: 16 * MiB,
    single: 64 * 1024,
    columns: ["day", "ts", "level", "msg", "retention_ms"],
  }),
});
const usage = "hiprint_log_usage_v1";
const nowSQL = "CAST(round(unixepoch('now','subsec')*1000) AS INTEGER)";
function cost(p, alias = "") {
  const prefix = alias ? alias + "." : "";
  return [
    ROW_CHARGE,
    ...p.columns.map(
      (c) => "length(CAST(coalesce(" + prefix + c + ",'') AS BLOB))",
    ),
  ].join("+");
}
function domain(name) {
  if (!Object.hasOwn(POLICY, name)) throw new TypeError("unknown log domain");
  return POLICY[name];
}
function expiry(p, now) {
  return (
    "DELETE FROM " +
    p.table +
    " WHERE retention_ms<(" +
    now +
    "-" +
    DAY_MS +
    ");DELETE FROM " +
    p.table +
    " WHERE retention_ms>" +
    now +
    ";"
  );
}
function cap(p, name) {
  const tally = (col) =>
    "(SELECT " + col + " FROM " + usage + " WHERE domain='" + name + "')";
  // Hysteresis: trim oldest ~5% when quota crossed, so each append to a full
  // log does not scan the entire history. A separate SQLite WHEN trigger does
  // not even enter this window scan unless above quota. The trim is atomic.
  const excessBytes =
    "max(0," + tally("bytes") + "-" + Math.floor(p.bytes * 0.95) + ")";
  const excessRows =
    "max(0," + tally("rows") + "-" + Math.floor(ROW_LIMIT * 0.95) + ")";
  const bytes = cost(p),
    order = "ORDER BY retention_ms,id ROWS UNBOUNDED PRECEDING";
  return (
    "DELETE FROM " +
    p.table +
    " WHERE id IN (SELECT id FROM (SELECT id," +
    bytes +
    " AS charge," +
    "sum(" +
    bytes +
    ") OVER (" +
    order +
    ") AS cumulative,row_number() OVER (ORDER BY retention_ms,id) AS rn FROM " +
    p.table +
    ") WHERE cumulative-charge<" +
    excessBytes +
    " OR rn<=" +
    excessRows +
    ");"
  );
}
function trim(p, name, now) {
  return (
    expiry(p, now) +
    "UPDATE " +
    usage +
    " SET bytes=bytes,rows=rows WHERE domain='" +
    name +
    "';"
  );
}
function installSQL(name) {
  const p = domain(name),
    t = p.table,
    key = "'" + name + "'",
    update = (delta) =>
      "UPDATE " + usage + " SET " + delta + " WHERE domain=" + key + ";";
  const prefix = "hiprint_retention_" + name + "_v1_";
  const own = cost(p, "NEW"),
    old = cost(p, "OLD");
  // Old print timestamps were written in UTC (SQLite CURRENT_TIMESTAMP). Old
  // software wall-clock timestamps have no UTC offset; don't invent a zone/DST.
  const legacy =
    name === "print"
      ? "UPDATE " +
        t +
        " SET retention_ms=CAST(round(unixepoch(timestamp,'subsec')*1000) AS INTEGER) WHERE retention_ms IS NULL;"
      : "";
  return [
    "CREATE TABLE IF NOT EXISTS " +
      usage +
      "(domain TEXT PRIMARY KEY, bytes INTEGER NOT NULL, rows INTEGER NOT NULL, pruning INTEGER NOT NULL DEFAULT 0);",
    "CREATE INDEX IF NOT EXISTS idx_" +
      t +
      "_retention_ms ON " +
      t +
      "(retention_ms,id);",
    // First migrate old rows before creating mutation triggers. Unknown or oversized
    // legacy rows are removed, never assigned invented event times.
    legacy,
    "DELETE FROM " +
      t +
      " WHERE retention_ms IS NULL OR typeof(retention_ms)<>'integer' OR (" +
      cost(p) +
      ")>" +
      p.single +
      ";",
    expiry(p, nowSQL),
    // Reconcile once on each startup (including recovery from interrupted DDL).
    // The serialized sqlite3 exec completes all statements before app writers run.
    "INSERT INTO " +
      usage +
      "(domain,bytes,rows) SELECT " +
      key +
      ",coalesce(sum(" +
      cost(p) +
      "),0),count(*) FROM " +
      t +
      " WHERE 1 ON CONFLICT(domain) DO UPDATE SET bytes=excluded.bytes, rows=excluded.rows, pruning=0;",
    "CREATE TRIGGER IF NOT EXISTS " +
      prefix +
      "cap AFTER UPDATE OF bytes,rows ON " +
      usage +
      " WHEN NEW.domain=" +
      key +
      " AND NEW.pruning=0 AND (NEW.bytes>" +
      p.bytes +
      " OR NEW.rows>" +
      ROW_LIMIT +
      ") BEGIN " +
      update("pruning=1") +
      cap(p, name) +
      update("pruning=0") +
      " END;",
    "CREATE TRIGGER IF NOT EXISTS " +
      prefix +
      "del AFTER DELETE ON " +
      t +
      " BEGIN " +
      update("bytes=bytes-(" + old + "),rows=rows-1") +
      " END;",
    "CREATE TRIGGER IF NOT EXISTS " +
      prefix +
      "ins AFTER INSERT ON " +
      t +
      " BEGIN " +
      update("bytes=bytes+(" + own + "),rows=rows+1,pruning=1") +
      "DELETE FROM " +
      t +
      " WHERE id=NEW.id AND (NEW.retention_ms IS NULL OR typeof(NEW.retention_ms)<>'integer' OR (" +
      own +
      ")>" +
      p.single +
      ");" +
      expiry(p, nowSQL) +
      update("pruning=0,bytes=bytes,rows=rows") +
      " END;",
    "CREATE TRIGGER IF NOT EXISTS " +
      prefix +
      "upd AFTER UPDATE ON " +
      t +
      " BEGIN " +
      update("bytes=bytes+(" + own + ")-(" + old + "),pruning=1") +
      "DELETE FROM " +
      t +
      " WHERE id=NEW.id AND (NEW.retention_ms IS NULL OR typeof(NEW.retention_ms)<>'integer' OR (" +
      own +
      ")>" +
      p.single +
      ");" +
      expiry(p, nowSQL) +
      update("pruning=0,bytes=bytes,rows=rows") +
      " END;",
    trim(p, name, nowSQL),
  ]
    .filter(Boolean)
    .join("\n");
}
function exec(db, sql) {
  return new Promise((resolve, reject) =>
    db.exec(sql, (err) => (err ? reject(err) : resolve())),
  );
}
function sweepDomain(db, name, now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0)
    return Promise.reject(new TypeError("invalid UTC epoch"));
  return exec(db, trim(domain(name), name, String(now)));
}
function warn(label, e) {
  try {
    process.stderr.write(
      "hiprint log retention " + label + ": " + (e?.code || "ERROR") + "\n",
    );
  } catch {}
}
function retryable(err) {
  return /^SQLITE_(BUSY|LOCKED)/.test(err?.code || "");
}

// Independent ready state and one bounded retry/sweep per domain. Unref'd timer
// does not keep process alive; close stops it. Never overlap multiple sweeps.
function startDomain(db, name, initialize) {
  let ready,
    initialized = false,
    retryAt = 0,
    retry = true,
    sweeping = false,
    paused = false;
  let retryWarned = false,
    sweepWarned = false;
  function whenReady() {
    if (initialized || (ready && (!retry || Date.now() < retryAt)))
      return ready;
    if (ready && retryAt === Infinity) return ready;
    retryAt = Infinity;
    ready = Promise.resolve()
      .then(initialize)
      .then(() => exec(db, installSQL(name)))
      .then(
        () => {
          initialized = true;
          retryWarned = false;
        },
        (e) => {
          retry = retryable(e);
          retryAt = Date.now() + TICK_MS;
          if (!retryWarned) {
            warn(name + " initialization failed", e);
            retryWarned = true;
          }
          throw e;
        },
      );
    ready.catch(() => {});
    return ready;
  }
  async function tick() {
    if (paused || sweeping) return;
    sweeping = true;
    try {
      await whenReady();
      if (!paused) await sweepDomain(db, name);
      sweepWarned = false;
    } catch (e) {
      if (!sweepWarned && initialized) {
        warn(name + " pruning failed", e);
        sweepWarned = true;
      }
    } finally {
      sweeping = false;
    }
  }
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  db.once("close", () => {
    paused = true;
    clearInterval(timer);
  });
  whenReady();
  return { whenReady };
}
function monitorPhysicalSize(db) {
  let lastHigh = false,
    running = false,
    closed = false;
  const timer = setInterval(async () => {
    if (running || closed) return;
    running = true;
    try {
      const row = await new Promise((resolve, reject) =>
        db.get(
          "SELECT (SELECT page_count FROM pragma_page_count) AS pages, (SELECT page_size FROM pragma_page_size) AS size, (SELECT freelist_count FROM pragma_freelist_count) AS free",
          [],
          (e, r) => (e ? reject(e) : resolve(r)),
        ),
      );
      const high = row.pages * row.size > 128 * MiB;
      if (high && !lastHigh) {
        process.stderr.write(
          "hiprint SQLite high-water: " +
            Math.ceil((row.pages * row.size) / MiB) +
            " MiB total; " +
            Math.floor((row.free * row.size) / MiB) +
            " MiB reusable free pages. Manual offline compaction may reclaim space.\n",
        );
      }
      lastHigh = high;
    } catch {
    } finally {
      running = false;
    }
  }, 15 * TICK_MS);
  timer.unref();
  db.once("close", () => {
    closed = true;
    clearInterval(timer);
  });
}
// UTF-8-safe bounded strings: don't leave a half codepoint at the trim boundary.
function boundedText(value, max) {
  const s = String(value ?? "");
  if (Buffer.byteLength(s) <= max) return s;
  const suffix = " [truncated]",
    end = max - Buffer.byteLength(suffix);
  let lo = 0,
    hi = Math.min(s.length, end);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(s.slice(0, mid)) <= end) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0 && /[\uD800-\uDBFF]/.test(s[lo - 1])) lo--;
  return s.slice(0, lo) + suffix;
}
module.exports = {
  POLICY,
  DAY_MS,
  ROW_LIMIT,
  ROW_CHARGE,
  boundedText,
  startDomain,
  sweepDomain,
  monitorPhysicalSize,
};
