type BwipOptions = Record<string, unknown>;

interface BwipBrowserRuntime {
  toSVG(options: BwipOptions): string;
}

declare global {
  var bwipjs: BwipBrowserRuntime | undefined;
}

function getRuntime(): BwipBrowserRuntime {
  if (!globalThis.bwipjs || typeof globalThis.bwipjs.toSVG !== "function") {
    throw new Error("bwip-js 浏览器运行时尚未加载");
  }
  return globalThis.bwipjs;
}

// @amdosion/vue3-print 的函数式打印入口仅调用 toSVG。完整 bwip-js 编码器集合
// 以本地同源 vendor 脚本加载，避免其不可树摇的全量 toSVG 分发表被并入 Vite 主块。
export default {
  toSVG(options: BwipOptions): string {
    return getRuntime().toSVG(options);
  },
};
