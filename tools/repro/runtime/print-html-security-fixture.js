"use strict";

const BLOCKED_ELEMENTS = [
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "foreignObject",
  "meta",
  "base",
];

const MALICIOUS_PRINT_HTML = `
  <div class="hiprint-printPaper" style="width: 120px; height: 80px">
    <span id="safe-text">允许的打印内容</span>
    <img id="safe-image" alt="safe" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" />
    <script>globalThis.__hiprintSanitizerExecuted = true<\/script>
    <iframe srcdoc="<p>blocked child document</p>"></iframe>
    <object></object>
    <embed />
    <applet></applet>
    <portal></portal>
    <meta name="blocked-active-metadata" content="blocked" />
    <base />
    <svg><foreignObject><div>blocked</div></foreignObject></svg>
    <a id="unsafe-url" href=" java&#10;script:void(0)">blocked</a>
    <a id="unsafe-data-url" href="data:text/html,blocked">blocked</a>
    <span id="unsafe-event" onclick="globalThis.__hiprintSanitizerExecuted = true">blocked</span>
  </div>
`;

const DOM_PROBE_SCRIPT = `(() => {
  const root = document.getElementById("printElement");
  const urlAttributes = new Set([
    "href",
    "xlink:href",
    "src",
    "action",
    "formaction",
    "data",
    "background",
  ]);
  const unsafeAttributes = [];
  if (root) {
    root.querySelectorAll("*").forEach((node) => {
      Array.from(node.attributes).forEach((attribute) => {
        const name = attribute.name.toLowerCase();
        const value = String(attribute.value || "")
          .replace(/[\\u0000-\\u0020\\u007f-\\u009f]+/g, "")
          .toLowerCase();
        if (
          /^on/i.test(name) ||
          name === "srcdoc" ||
          (urlAttributes.has(name) && /^(?:javascript|vbscript|data:text\\/html)/.test(value))
        ) {
          unsafeAttributes.push(name + "=" + attribute.value);
        }
      });
    });
  }
  return {
    blockedElementCount: root
      ? root.querySelectorAll(${JSON.stringify(BLOCKED_ELEMENTS.join(","))}).length
      : -1,
    unsafeAttributes,
    safeText: root?.querySelector("#safe-text")?.textContent || "",
    safeImagePreserved: !!root?.querySelector("#safe-image"),
    printPaperCount: root?.querySelectorAll(".hiprint-printPaper").length ?? -1,
    activeContentExecuted: globalThis.__hiprintSanitizerExecuted === true,
  };
})()`;

function findSanitizerFailures(probe) {
  const failures = [];
  if (probe.blockedElementCount !== 0) {
    failures.push(`blocked elements remain: ${probe.blockedElementCount}`);
  }
  if (probe.unsafeAttributes.length !== 0) {
    failures.push(`unsafe attributes remain: ${probe.unsafeAttributes.join(", ")}`);
  }
  if (probe.safeText !== "允许的打印内容") {
    failures.push("safe text was not preserved");
  }
  if (!probe.safeImagePreserved) {
    failures.push("safe data image was not preserved");
  }
  if (probe.printPaperCount !== 1) {
    failures.push(`print paper count changed: ${probe.printPaperCount}`);
  }
  if (probe.activeContentExecuted) {
    failures.push("active content executed");
  }
  return failures;
}

module.exports = {
  BLOCKED_ELEMENTS,
  DOM_PROBE_SCRIPT,
  MALICIOUS_PRINT_HTML,
  findSanitizerFailures,
};
