"use strict";
// Execute the actual SFC setup (Vue refs and callbacks) with deterministic deferred IPC.
// DOM/real bridge are covered separately by the Electron integrated checks.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript");
const root = path.resolve(__dirname, "../../.."),
  before = false;
const src = path.join(
  root,
  "src/renderer/app/windows/console/views/SoftwareLogView.vue",
);
const vue = require("vue"),
  mounted = [],
  unmount = [],
  waits = [];
const A = "2026-01-05",
  B = "2026-01-06";
let clearMode = "success",
  clearCalls = 0;
const response = (d) => ({
  file: d,
  lines: [{ id: 1, level: "info", ts: d, msg: d }],
  page: 1,
  pageSize: 100,
  total: 1,
  matched: 1,
  snapshotId: 1,
  truncated: false,
});
let dates = [B, A],
  holdRead = true;
const checks = [];
const ipc = {
  listDates: async () => dates,
  read: async (d) =>
    holdRead
      ? new Promise((resolve, reject) => waits.push({ d, resolve, reject }))
      : response(d),
  clear: async () => {
    clearCalls++;
    if (clearMode === "failure") return false;
    if (clearMode === "throw") throw Error("busy");
    return { success: true, deleted: 1 };
  },
};
const effect = {
  ...vue,
  onMounted: (f) => mounted.push(f),
  onBeforeUnmount: (f) => unmount.push(f),
  onUnmounted: (f) => unmount.push(f),
};
const viewModel = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(
      path.join(path.dirname(src), "software-log-view-model.ts"),
      "utf8",
    ),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText,
  viewModel,
);
const sandbox = {
  window: { hiprintSoftwareLog: ipc },
  require(id) {
    if (id === "vue") return effect;
    if (id.includes("software-log-view-model")) return viewModel.exports;
    if (id.includes("shared/bridge")) return { requireBridge: (x) => x };
    if (id.includes("useConsoleLogLifecycle"))
      return {
        useConsoleLogLifecycle: () => {
          let epoch = 0;
          unmount.push(() => epoch++);
          return {
            begin: () => {
              const i = ++epoch;
              return () => i === epoch;
            },
            invalidate: () => epoch++,
          };
        },
      };
    return {};
  },
  exports: {},
  setTimeout,
  clearTimeout,
};
let code = fs
  .readFileSync(src, "utf8")
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
code +=
  "\nexports.api={currentDate,lines,sourceDay,loadDate,refresh,confirmClear,clearLogs,clearConfirmVisible,attachViewport:x=>{consoleEl.value=x},setKeyword:x=>keyword.value=x,setLevel:x=>levelFilter.value=x,readError:()=>typeof readError==='undefined'?'':readError.value,choose:()=>chooseDate(),loading:()=>loading.value,counts:()=>[total.value,matched.value],actionError:()=>typeof actionError==='undefined'?'':actionError.value};";
vm.runInNewContext(
  ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText,
  sandbox,
);
const s = sandbox.exports.api,
  soon = () => new Promise((r) => setImmediate(r));
async function go(d) {
  s.currentDate.value = d;
  return s.loadDate(d);
}
(async () => {
  const r1 = go(A);
  await soon();
  const r2 = go(B);
  await soon();
  waits.find((x) => x.d === B).resolve(response(B));
  await r2;
  waits.find((x) => x.d === A).resolve(response(A));
  await r1;
  const oldest = s.sourceDay.value;
  assert.equal(oldest, before ? A : B);
  waits.length = 0;
  const r3 = go(A);
  await soon();
  const r4 = go(B);
  await soon();
  waits[1].resolve(response(B));
  await r4;
  waits[0].reject(Error("synthetic stale A"));
  await r3;
  const afterLateFailure = s.sourceDay.value;
  assert.equal(afterLateFailure, before ? "" : B);
  holdRead = false;
  await go(A);
  clearMode = "failure";
  s.clearLogs();
  await s.confirmClear();
  const falseReceipt = {
    selected: s.currentDate.value,
    source: s.sourceDay.value,
    feedback: !!s.actionError(),
  };
  assert.equal(falseReceipt.source, before ? B : A);
  assert.equal(falseReceipt.feedback, !before);
  // Source-level check for the long-stack screenshot finding. Geometry is simulated;
  // real Chromium scroll evidence is captured by the integrated screenshot harness.
  const panel = {
    scrollTop: 9950,
    scrollHeight: 20000,
    clientTop: 1,
    getBoundingClientRect: () => ({ top: 110 }),
    querySelector(sel) {
      assert.equal(sel, "mark.hl");
      return {
        getBoundingClientRect: () => ({ top: 110 + 6000 - this.scrollTop }),
      };
    },
  };
  s.attachViewport(panel);
  await s.refresh();
  s.setKeyword("needle");
  await go(B);
  await soon();
  const keywordScroll = panel.scrollTop;
  assert.equal(keywordScroll, before ? 20000 : 5979);
  s.setKeyword("");
  await go(A);
  await soon();
  assert.equal(panel.scrollTop, before ? 20000 : 0);
  await go(B);
  await soon();
  assert.equal(panel.scrollTop, 20000);
  s.setLevel("info");
  await go(B);
  await soon();
  assert.equal(panel.scrollTop, before ? 20000 : 0);
  s.setLevel("");
  s.attachViewport(null);
  await go(A);
  if (!before) {
    clearMode = "throw";
    s.clearLogs();
    await s.confirmClear();
    assert.equal(s.sourceDay.value, A);
    assert.ok(s.actionError());
    const oldCount = clearCalls;
    s.clearLogs();
    s.clearConfirmVisible.value = false;
    assert.equal(clearCalls, oldCount);
    clearMode = "success";
    s.clearLogs();
    const c1 = s.confirmClear(),
      c2 = s.confirmClear();
    await Promise.all([c1, c2]);
    assert.equal(clearCalls, oldCount + 1);
    checks.push("cancel, duplicate, failure receipt, thrown failure");
    const origList = ipc.listDates,
      origRead = ipc.read;
    ipc.listDates = async () => {
      throw Error("synthetic dates failure");
    };
    await s.refresh();
    assert.ok(s.readError());
    assert.equal(s.sourceDay.value, "");
    ipc.listDates = async () => [];
    await s.refresh();
    assert.equal(s.readError(), "");
    assert.equal(s.sourceDay.value, "");
    ipc.listDates = origList;
    ipc.read = async () => {
      throw Error("synthetic day failure");
    };
    await s.refresh();
    assert.ok(s.readError());
    ipc.read = async (d) => ({
      ...response(d),
      matched: 0,
      total: 6,
      lines: [],
    });
    await s.refresh();
    assert.equal(s.readError(), "");
    assert.equal(s.counts().join(","), "6,0");
    ipc.read = async (d) => ({
      ...response(d),
      matched: 0,
      total: 0,
      lines: [],
    });
    await s.refresh();
    assert.equal(s.counts().join(","), "0,0");
    ipc.read = async (d) => ({
      ...response(d),
      lines: [],
      matched: 5,
      total: 6,
    });
    await s.refresh();
    assert.ok(s.readError());
    ipc.read = origRead;
    await s.refresh();
    assert.equal(s.readError(), "");
    assert.equal(s.sourceDay.value, B);
    checks.push(
      "loading/date-list failure/day failure/retry/zero versus no matches/malformed receipt",
    );
    s.currentDate.value = A;
    s.choose();
    await soon();
    await s.refresh();
    assert.equal(s.sourceDay.value, A);
    const oldListPromise = {};
    ipc.listDates = () =>
      new Promise((resolve, reject) =>
        Object.assign(oldListPromise, { resolve, reject }),
      );
    const cancelList = s.refresh();
    await soon();
    s.currentDate.value = B;
    s.choose();
    await soon();
    oldListPromise.reject(Error("stale date list"));
    await cancelList;
    assert.equal(s.sourceDay.value, B);
    assert.equal(s.readError(), "");
    ipc.listDates = origList;
    checks.push(
      "keep historical day across refresh and ignore delayed dates failure",
    );
    holdRead = true;
    waits.length = 0;
    s.currentDate.value = A;
    s.choose();
    await soon();
    assert.equal(s.loading(), true);
    clearMode = "throw";
    s.clearLogs();
    const rejectedClear = s.confirmClear();
    await soon();
    assert.equal(waits.length, 2);
    waits[0].resolve(response(B));
    await soon();
    assert.equal(s.loading(), true);
    waits[1].resolve(response(A));
    await rejectedClear;
    assert.equal(s.sourceDay.value, A);
    assert.ok(s.actionError());
    checks.push("clear failure overlapping a day change rereads correct day");
    holdRead = true;
    waits.length = 0;
    const late = go(A);
    await soon();
    unmount.forEach((f) => f());
    const old = s.sourceDay.value;
    waits[0].resolve(response(A));
    await late;
    assert.equal(s.sourceDay.value, old);
  }
  console.log(
    JSON.stringify(
      {
        mode: before ? "before" : "after",
        afterStaleSuccess: oldest,
        afterStaleFailure: afterLateFailure,
        falseReceipt,
        keywordScroll,
        checks,
      },
      null,
      2,
    ),
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
