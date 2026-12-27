"use strict";
// Match raw text, render only text nodes and controlled marks, preserve the original text.
// No dynamic HTML sink. The per-day filter/level contracts are tested in SQLite.
const fs = require("fs"),
  path = require("path"),
  ts = require("typescript"),
  vm = require("vm");
const assert = require("node:assert/strict");
const { createSSRApp, h } = require("vue");
const { renderToString } = require("@vue/server-renderer");
const root = path.resolve(__dirname, "../../.."),
  dir = path.join(root, "src/renderer/app/windows/console/views");
const code = ts.transpileModule(
  fs.readFileSync(path.join(dir, "software-log-view-model.ts"), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  },
).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(code, sandbox);
const model = sandbox.exports;
async function test() {
  const source = fs.readFileSync(path.join(dir, "SoftwareLogView.vue"), "utf8");
  assert.ok(!/v-html\s*=|\.innerHTML\s*=/.test(source));
  assert.ok(
    /<mark v-if="part\.match" class="hl">{{ part\.text }}<\/mark>/.test(source),
  );
  assert.ok(/<template v-else>{{ part\.text }}<\/template>/.test(source));
  for (const [s, kw, n] of [
    ["<info>& \" '", "<INFO>", 1],
    ["<img src=x onerror=alert(1)>", "img", 1],
    ["a < b lt", "lt", 1],
    ['中文 ＡBC " %_\\&', "%_\\&", 1],
    ["a [.*] \\", "[.*]", 1],
    ["éÉ Άά İı", "é", 1],
    ["x\n<& ".repeat(3000), "&", 3000],
    ["", "x", 0],
  ]) {
    const parts = model.splitSoftwareLogText(s, kw);
    assert.equal(parts.map((p) => p.text).join(""), s);
    assert.equal(parts.filter((p) => p.match).length, n);
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(
            "span",
            parts.map((p) =>
              p.match ? h("mark", { class: "hl" }, p.text) : p.text,
            ),
          ),
      }),
    );
    assert.ok(!html.includes("<img") && !html.includes("<info>"));
    if (kw === "img")
      assert.ok(html.includes('&lt;<mark class="hl">img</mark>'));
    if (kw === "lt")
      assert.ok(html.includes('a &lt; b <mark class="hl">lt</mark>'));
    if (kw === "<INFO>")
      assert.ok(
        html.includes('<mark class="hl">&lt;info&gt;</mark>') &&
          html.includes("&amp;") &&
          html.includes("&quot;"),
      );
  }
  assert.equal(
    model.formatSoftwareLogFooterSource("2026-06-25"),
    "sqlite/software_logs · 2026-06-25",
  );
  assert.equal(model.formatSoftwareLogFooterCount(1, 4), "1 / 4 行");
}
test()
  .then(() =>
    console.log(
      "SOFTWARE_LOG_VIEW_MODEL_RESULT " +
        JSON.stringify({ failed: false, checks: 8 }),
    ),
  )
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
