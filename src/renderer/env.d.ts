/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}

// jQuery 自身不带类型（未安装 @types/jquery）。render 垫片仅用 $(node).find()/.length，
// 作为厂商胶水按 any 暴露，限定在 render 垫片范围。nzh/bwip-js/jsbarcode 自带类型，无需声明。
declare module 'jquery' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jquery: any
  export default jquery
}

// ---- Electron preload 桥接契约（与 src/preload/*.js 一一对应）----
// 渲染端只能看到 contextBridge 暴露的最小面，这里据此声明类型。

type IpcListener = (event: unknown, ...args: unknown[]) => void

interface HiprintIndexBridge {
  readonly title: string
  readonly version: string
  send(
    channel:
      | 'getMachineId'
      | 'getAddress'
      | 'getConnectionStatus'
      | 'openSetting'
      | 'notification',
    data?: unknown
  ): void
  on(
    channel:
      | 'machineId'
      | 'address'
      | 'connectionStatus'
      | 'serverConnection'
      | 'printTask'
      | 'clientConnection',
    callback: IpcListener
  ): () => void
  writeText(text: string): void
}

interface HiprintSetBridge {
  readonly store: Record<string, unknown>
  send(channel: string, data?: unknown): void
  on(
    channel: 'getPrintersList' | 'openDialog' | 'testTransitResult',
    callback: IpcListener,
  ): () => void
  once(
    channel: 'getPrintersList' | 'openDialog' | 'testTransitResult',
    callback: IpcListener,
  ): () => void
}

type HiprintPrintLogOutcome<T> = ({ ok: true } & T) | { ok: false; error: string }
type HiprintPrintQuery = ReturnType<typeof import('./app/windows/console/views/print-log-table-model').buildPrintLogsRequest>
type HiprintPrintRow = import('./app/windows/console/views/print-log-table-model').PrintLogRow
interface HiprintPrintClearScope { total: number; maxId: number }

interface HiprintPrintLogBridge {
  readonly rePrintAble: unknown
  query(request: HiprintPrintQuery): Promise<HiprintPrintLogOutcome<{ rows: HiprintPrintRow[]; total: number; currentPage: number }>>
  count(): Promise<HiprintPrintLogOutcome<HiprintPrintClearScope>>
  clear(scope: HiprintPrintClearScope): Promise<HiprintPrintLogOutcome<{ affected: number }>>
  reprint(id: number): Promise<HiprintPrintLogOutcome<{ taskId?: string }>>
}

interface HiprintSoftwareLogLine {
  id: number
  ts: string
  level: string
  msg: string
}

interface HiprintSoftwareLogOptions {
  page?: number
  pageSize?: number
  level?: string
  keyword?: string
  snapshotId?: number
}

interface HiprintSoftwareLogPayload {
  lines: HiprintSoftwareLogLine[]
  file: string
  truncated: boolean
  total: number
  matched: number
  page: number
  pageSize: number
  snapshotId: number
}

interface HiprintSoftwareLogBridge {
  listDates(): Promise<string[]>
  read(date: string, options?: HiprintSoftwareLogOptions): Promise<HiprintSoftwareLogPayload>
  openFolder(): void
  clear(): Promise<{ success: true; deleted: number }>
}

// render 窗口主进程任务数据（png/pdf/print）。字段动态，保留索引签名以支持 {...data} 透传。
interface RenderTaskData {
  html?: unknown
  template?: unknown
  data?: unknown
  templateId?: string
  [key: string]: unknown
}

interface HiprintRenderBridge {
  on(channel: 'png' | 'pdf' | 'print', callback: (data: RenderTaskData) => void): void
  send(
    channel: 'capturePage' | 'printToPDF' | 'print' | 'showMessageBox' | 'renderError',
    data?: unknown,
  ): void
}

interface HiprintPrintSanitizer {
  BLOCKED_ELEMENTS: readonly string[]
  sanitizePrintFragment(root: DocumentFragment): void
}

interface HiprintConsoleBridge {
  onNavigate(callback: (route: string, reopened: boolean) => void): () => void
}

interface Window {
  hiprintIndex?: HiprintIndexBridge
  hiprintSet?: HiprintSetBridge
  hiprintPrintLog?: HiprintPrintLogBridge
  hiprintSoftwareLog?: HiprintSoftwareLogBridge
  hiprintRender?: HiprintRenderBridge
  hiprintPrintSanitizer?: HiprintPrintSanitizer
  hiprintConsole?: HiprintConsoleBridge
}

interface GlobalThis {
  hiprintPrintSanitizer?: HiprintPrintSanitizer
}
