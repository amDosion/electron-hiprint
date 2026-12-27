// render 窗口入口（移植自旧 assets/render.html 内联脚本）。
//
// 插件加载：经 Vite 内联消费 @amdosion/vue3-print 的**函数式 ./print 子入口**
// （getPrintHtml，jQuery-free 渲染路径）。取代两段历史：①旧页面注入外部
// {version}_vue3-print.runtime.js + 读 window.Vue3Print 全局；②早前临时走的 `.` 全量
// 门面（只用一个 getHtml 却拖入 designer/socket/pinia/vue/i18n 等死重，render.html 3.65MB）。
// bwip-js 的 toSVG 分发表天生包含全部编码器、不能树摇，因此单独作为本地同源 vendor
// 脚本加载；Vite 内的轻量适配器仍让打印包保持原有同步 toSVG 契约。
// 渲染逻辑、与主进程的 IPC 契约（监听 png/pdf/print，回送 capturePage/printToPDF/print
// 及其数据形态）保持不变。
import "./globals-setup";
import { getPrintHtml } from "@amdosion/vue3-print/print";
import { requireBridge } from "@/shared/bridge";

type PrintTemplateArg = Parameters<typeof getPrintHtml>[0];
type PrintHtmlOptions = NonNullable<Parameters<typeof getPrintHtml>[1]>;

const ipc = requireBridge(
  window.hiprintRender,
  "hiprintRender",
  "preload/render.js",
);

// 引擎缺失即明确报错（取代旧页面"全局未暴露 hiprint"分支）。
if (typeof getPrintHtml !== "function") {
  ipc.send("showMessageBox", {
    title: "插件加载错误",
    message:
      "@amdosion/vue3-print/print 未暴露 getPrintHtml 渲染函数，请升级客户端或重新启动后重试！",
    type: "error",
    buttons: ["我知道了"],
  });
}

const bwipVendorPath = ["vendor", "bwip-js-min.js"].join("/");
const printSanitizerPath = "print-html-sanitizer.js";

function loadRuntimeScript(
  source: string,
  marker: string,
  isReady: () => boolean,
  missingExportMessage: string,
): Promise<void> {
  if (isReady()) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL(source, document.baseURI).href;
    script.async = true;
    script.dataset.hiprintVendor = marker;
    script.onload = () => {
      if (isReady()) {
        resolve();
        return;
      }
      reject(new Error(missingExportMessage));
    };
    script.onerror = () => reject(new Error(`无法加载 ${script.src}`));
    document.head.appendChild(script);
  });
}

// 与窗口模块并行预取；实际模板渲染前仍显式 await，避免首个 IPC 请求竞态。
const bwipRuntimeReady = loadRuntimeScript(
  bwipVendorPath,
  "bwip-js",
  () => typeof globalThis.bwipjs?.toSVG === "function",
  "bwip-js vendor 脚本已加载，但未暴露 toSVG",
);
void bwipRuntimeReady.catch((error) => {
  console.error("[render] bwip-js vendor 加载失败", error);
});

const printSanitizerReady = loadRuntimeScript(
  printSanitizerPath,
  "print-html-sanitizer",
  () =>
    typeof window.hiprintPrintSanitizer?.sanitizePrintFragment === "function",
  "print-html-sanitizer.js 已加载，但未暴露净化器",
);
void printSanitizerReady.catch((error) => {
  console.error("[render] print-html-sanitizer 加载失败", error);
});

// 模板 json：string 或 object 统一处理（移植自旧 render.html getTemplateJson）。
// 校验失败直接抛出，由统一任务边界负责回传错误并释放主进程 runner。
function getTemplateJson(val: unknown): Record<string, unknown> {
  let template: unknown = val;
  if ("string" === typeof template) {
    template = JSON.parse(template);
  }
  if ("object" !== typeof template || template === null) {
    throw new Error("模板格式错误");
  }
  const panels = (template as { panels?: unknown[] }).panels;
  if (panels && panels.length === 0) {
    throw new Error("模板格式错误");
  }
  return template as Record<string, unknown>;
}

function sanitizePrintFragment(root: DocumentFragment): void {
  const sanitizer = window.hiprintPrintSanitizer;
  if (!sanitizer || typeof sanitizer.sanitizePrintFragment !== "function") {
    throw new Error("print-html-sanitizer.js 未加载");
  }
  sanitizer.sanitizePrintFragment(root);
}

function normalizeHtmlContent(html: unknown): string {
  if (html && (html as { jquery?: unknown }).jquery) {
    return Array.from(html as ArrayLike<Element>)
      .map((node) => node.outerHTML || "")
      .join("");
  }
  if (Array.isArray(html)) {
    return html.map((item) => normalizeHtmlContent(item)).join("");
  }
  if (html && (html as { outerHTML?: string }).outerHTML) {
    return (html as { outerHTML: string }).outerHTML;
  }
  return String(html || "");
}

function setPrintElementContent(html: unknown): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = normalizeHtmlContent(html);
  sanitizePrintFragment(template.content);
  const printElement = document.getElementById("printElement") as HTMLElement;
  printElement.replaceChildren(...Array.from(template.content.childNodes));
  return printElement;
}

// 模板 json → 打印 HTML。函数式 ./print 的 getPrintHtml 与旧 PrintTemplate.getHtml
// 共用同一字符串渲染器（见包内 print-template.d.ts:255-259 注释），输出等价、行为不变。
// png 链路历史上传入裸 data.template（可能是字符串），此处统一兼容字符串/对象。
async function renderTemplateHtml(
  template: unknown,
  data: unknown,
): Promise<string> {
  await bwipRuntimeReady;
  const json = typeof template === "string" ? JSON.parse(template) : template;
  return getPrintHtml(json as PrintTemplateArg, {
    data: data as PrintHtmlOptions["data"],
  });
}

type RenderType = "png" | "pdf" | "print";

function reportRenderTaskFailure(
  task: RenderTaskData,
  renderType: RenderType,
  error: unknown,
): void {
  const errorMessage = error instanceof Error ? error.message : String(error);
  try {
    // 先释放主进程任务，再显示本地提示；即使窗口正在销毁导致后续提示发送失败，
    // 单并发渲染队列也不会被永久占用。
    ipc.send("renderError", { ...task, renderType, errorMessage });
  } catch (reportError) {
    console.error("[render] 无法回传渲染失败", reportError);
  }
  try {
    ipc.send("showMessageBox", {
      title: "打印模板渲染错误",
      message: errorMessage,
      type: "error",
      buttons: ["我知道了"],
    });
  } catch (dialogError) {
    console.error("[render] 无法显示渲染失败提示", dialogError);
  }
}

function runRenderTask(
  task: RenderTaskData,
  renderType: RenderType,
  handler: () => Promise<void>,
): void {
  void handler().catch((error) => {
    reportRenderTaskFailure(task, renderType, error);
  });
}

function scheduleRenderResponse(
  task: RenderTaskData,
  renderType: RenderType,
  send: () => void,
): void {
  setTimeout(() => {
    try {
      send();
    } catch (error) {
      reportRenderTaskFailure(task, renderType, error);
    }
  });
}

// 旧页面 `templateId: data.templateId || template.id` 的兜底 id 来自 PrintTemplate 实例的
// 自生成 uuid（仅作回送相关 id，主进程不依赖其语义）。函数式渲染无实例，调用方未带
// templateId 时用 crypto.randomUUID() 生成同等的一次性兜底 id。
function currentTemplateId(data: RenderTaskData): string | undefined {
  return data.templateId || crypto.randomUUID();
}

ipc.on("png", (data) => {
  runRenderTask(data, "png", async () => {
    // 滚动窗口滚动条到左上角
    window.scrollTo(0, 0);
    await printSanitizerReady;
    let html = data.html;
    if (data.template) {
      html = await renderTemplateHtml(data.template, data.data);
    }
    const printElement = setPrintElementContent(html);
    const rects = Array.from(
      printElement.querySelectorAll(".hiprint-printPaper"),
    ).map((element) => element.getBoundingClientRect());
    if (rects.length === 0) {
      throw new Error("模板未生成可打印纸张");
    }
    const capturePageData = {
      ...data,
      templateId: currentTemplateId(data),
      x: rects[0].x,
      y: rects[0].y,
      width: rects[0].width,
      height: rects[rects.length - 1].bottom,
    };
    scheduleRenderResponse(data, "png", () => {
      ipc.send("capturePage", capturePageData);
    });
  });
});

ipc.on("pdf", (data) => {
  runRenderTask(data, "pdf", async () => {
    await printSanitizerReady;
    let html = data.html;
    if (data.template) {
      const template = getTemplateJson(data.template);
      html = await renderTemplateHtml(template, data.data);
    }
    setPrintElementContent(html);
    scheduleRenderResponse(data, "pdf", () => {
      ipc.send("printToPDF", {
        ...data,
        templateId: currentTemplateId(data),
      });
    });
  });
});

ipc.on("print", (data) => {
  runRenderTask(data, "print", async () => {
    await printSanitizerReady;
    let html = data.html;
    if (data.template) {
      const template = getTemplateJson(data.template);
      html = await renderTemplateHtml(template, data.data);
    }
    const printElement = setPrintElementContent(html);
    scheduleRenderResponse(data, "print", () => {
      ipc.send("print", {
        ...data,
        html: printElement.firstElementChild
          ? printElement.firstElementChild.innerHTML
          : printElement.innerHTML,
        templateId: currentTemplateId(data),
        pageNum: printElement.querySelectorAll(".hiprint-printPaper").length,
      });
    });
  });
});
