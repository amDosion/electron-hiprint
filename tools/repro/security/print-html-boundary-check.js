"use strict";

const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relativePath) =>
  fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

const files = {
  sanitizer: "assets/print-html-sanitizer.js",
  printWindow: "assets/print-window.js",
  printHtml: "assets/print.html",
  renderHtml: "src/renderer/render.html",
  renderMain: "src/renderer/app/windows/render/main.ts",
};

const checks = [];
function expect(name, condition, evidence) {
  checks.push({ name, passed: Boolean(condition), evidence });
}

expect(
  "shared-sanitizer-exists",
  fs.existsSync(path.join(repoRoot, files.sanitizer)),
  files.sanitizer,
);
expect(
  "external-print-window-script-exists",
  fs.existsSync(path.join(repoRoot, files.printWindow)),
  files.printWindow,
);

const sanitizer = fs.existsSync(path.join(repoRoot, files.sanitizer))
  ? read(files.sanitizer)
  : "";
const printHtml = read(files.printHtml);
const renderHtml = read(files.renderHtml);
const renderMain = read(files.renderMain);

for (const token of [
  "iframe",
  "object",
  "embed",
  "foreignObject",
  "meta",
  "base",
  "srcdoc",
  "javascript",
  "vbscript",
  "data:text/html",
]) {
  expect(
    `sanitizer-policy-${token}`,
    sanitizer.toLowerCase().includes(token.toLowerCase()),
    token,
  );
}

expect(
  "print-html-loads-shared-sanitizer",
  /<script\s+src=["']\.\/print-html-sanitizer\.js["']><\/script>/.test(
    printHtml,
  ),
  files.printHtml,
);
expect(
  "print-html-loads-external-window-script",
  /<script\s+src=["']\.\/print-window\.js["']><\/script>/.test(printHtml),
  files.printHtml,
);
expect(
  "print-html-has-no-inline-script",
  !/<script(?![^>]*\bsrc=)[^>]*>/i.test(printHtml),
  files.printHtml,
);
expect(
  "print-csp-does-not-allow-eval",
  !/script-src[^;]*'unsafe-eval'/.test(printHtml),
  "print CSP",
);
expect(
  "render-main-loads-shared-sanitizer",
  /print-html-sanitizer\.js/.test(renderMain) &&
    /sanitizePrintFragment/.test(renderMain),
  files.renderMain,
);

for (const [name, html] of [
  ["print", printHtml],
  ["render", renderHtml],
]) {
  expect(
    `${name}-csp-blocks-active-containers`,
    /object-src 'none'/.test(html) && /frame-src 'none'/.test(html),
    `${name} CSP`,
  );
  expect(
    `${name}-csp-blocks-base-and-forms`,
    /base-uri 'none'/.test(html) && /form-action 'none'/.test(html),
    `${name} CSP`,
  );
  expect(
    `${name}-csp-does-not-allow-inline-script`,
    !/script-src[^;]*'unsafe-inline'/.test(html),
    `${name} CSP`,
  );
}

const failures = checks.filter((check) => !check.passed);
console.log(JSON.stringify({ observed: failures.length, failures }, null, 2));
if (failures.length > 0) process.exitCode = 1;
