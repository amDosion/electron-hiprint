"use strict";

(function() {
  const printApi = window.hiprintPrint;
  const sanitizer = window.hiprintPrintSanitizer;

  if (!sanitizer || typeof sanitizer.sanitizePrintFragment !== "function") {
    throw new Error("print-html-sanitizer.js 未加载");
  }

  function setPrintHtml(target, html) {
    const template = document.createElement("template");
    template.innerHTML = String(html || "");
    sanitizer.sanitizePrintFragment(template.content);
    target.replaceChildren(...Array.from(template.content.childNodes));
  }

  function getUrl(str) {
    const reg = /(https?|ftp|file):\/\/[-A-Za-z0-9+&@#/%?=~_|!:,.;]+[-A-Za-z0-9+&@#/%=~_|]/g;
    const value = String(str || "").match(reg);
    return value?.[0] || "";
  }

  function waitForImages(callback) {
    const images = Array.from(document.querySelectorAll("img"));
    let remaining = images.length;
    if (!remaining) {
      callback();
      return;
    }
    images.forEach((element) => {
      const image = new Image();
      let completed = false;
      const done = () => {
        if (completed) return;
        completed = true;
        image.onload = image.onerror = null;
        if (--remaining === 0) callback();
      };
      // Relative URLs and inline data are real sources too; do not replace them with an empty style URL.
      const src =
        element.getAttribute("src") ||
        getUrl(element.getAttribute("style") || "");
      image.onload = image.onerror = done;
      if (!src) return done();
      image.src = src;
      if (image.complete) done();
    });
  }

  printApi.onPrintNew((data) => {
    try {
      document.title = data.title || "hiprint打印";
      const target = document.getElementById("printElement");
      setPrintHtml(target, data.html);
      const type = String(data.type || "html").toLowerCase();
      if (
        !["blob_pdf", "url_pdf"].includes(type) &&
        !target.children.length &&
        !target.textContent.trim()
      ) {
        printApi.done({ taskId: data.taskId, renderError: true });
        return;
      }
      const pageNum = document.querySelectorAll(".hiprint-printPaper").length;
      // Only identity + page measurement traverse the bridge; host already owns sensitive job payload.
      waitForImages(() => printApi.done({ taskId: data.taskId, pageNum }));
    } catch {
      printApi.done({ taskId: data.taskId, renderError: true });
    }
  });
})();
