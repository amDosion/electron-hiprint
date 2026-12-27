"use strict";

(function (global) {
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

  const URL_ATTRIBUTES = new Set([
    "href",
    "xlink:href",
    "src",
    "action",
    "formaction",
    "data",
    "background",
  ]);
  const DANGEROUS_URL_PREFIXES = [
    "javascript:",
    "vbscript:",
    "data:text/html",
  ];

  function normalizeAttributeValue(value) {
    return String(value || "")
      .replace(/[\u0000-\u0020\u007f-\u009f]+/g, "")
      .toLowerCase();
  }

  function sanitizePrintFragment(root) {
    for (const tagName of BLOCKED_ELEMENTS) {
      root.querySelectorAll(tagName).forEach((node) => node.remove());
    }

    root.querySelectorAll("*").forEach((node) => {
      Array.from(node.attributes).forEach((attribute) => {
        const name = attribute.name.toLowerCase();
        const value = normalizeAttributeValue(attribute.value);
        if (/^on/.test(name) || name === "srcdoc") {
          node.removeAttribute(attribute.name);
          return;
        }
        if (
          URL_ATTRIBUTES.has(name) &&
          DANGEROUS_URL_PREFIXES.some((prefix) => value.startsWith(prefix))
        ) {
          node.removeAttribute(attribute.name);
        }
      });
    });
  }

  global.hiprintPrintSanitizer = Object.freeze({
    BLOCKED_ELEMENTS: Object.freeze(BLOCKED_ELEMENTS),
    sanitizePrintFragment,
  });
})(typeof window !== "undefined" ? window : globalThis);
