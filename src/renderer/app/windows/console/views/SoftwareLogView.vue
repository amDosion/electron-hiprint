<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { requireBridge } from '@/shared/bridge'
import ConfirmDialog from '@/shared/ConfirmDialog.vue'
import { useConsoleLogLifecycle } from '../useConsoleLogLifecycle'
import { formatSoftwareLogFooterSource, positionSoftwareLogViewport, splitSoftwareLogText } from './software-log-view-model'

const ipc = requireBridge(window.hiprintSoftwareLog, 'hiprintSoftwareLog', 'preload/console.js')
const dates = ref<string[]>([]), currentDate = ref(''), levelFilter = ref(''), keyword = ref('')
const lines = ref<HiprintSoftwareLogLine[]>([]), sourceDay = ref(''), appliedKeyword = ref(''), appliedLevel = ref('')
const loading = ref(true), clearing = ref(false), readError = ref(''), actionError = ref(''), receipt = ref('')
const page = ref(1), pageSize = 100, total = ref(0), matched = ref(0)
let snapshotId: number | undefined, manualDate = false, debounce: ReturnType<typeof setTimeout> | undefined
const pageCount = computed(() => Math.max(1, Math.ceil(matched.value / pageSize)))
const consoleEl = ref<HTMLElement | null>(null), clearConfirmVisible = ref(false)
const display = computed(() => lines.value.map(row => ({ ...row, parts: splitSoftwareLogText(row.msg, appliedKeyword.value) })))
const footerSource = computed(() => formatSoftwareLogFooterSource(sourceDay.value))
const lifecycle = useConsoleLogLifecycle(refresh)

function resetData() {
  lines.value = []; sourceDay.value = ''; appliedKeyword.value = ''; appliedLevel.value = ''
  total.value = 0; matched.value = 0; page.value = 1; snapshotId = undefined
}
function failureReason(e: unknown): string {
  const msg = String(e instanceof Error ? e.message : e)
  if (/SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg)) return '数据库正忙，请重试。'
  if (/SQLITE_READONLY|readonly/i.test(msg)) return '数据库为只读，请检查写入权限。'
  if (/no such table|no such column|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg)) return '数据库结构异常，请检查数据库。'
  return '请检查数据库后重试。'
}
function stopDelay() { if (debounce !== undefined) { clearTimeout(debounce); debounce = undefined } }
async function read(date: string, wanted: number, anchor: number | undefined, current: () => boolean) {
  if (!current()) return
  if (!date) { resetData(); loading.value = false; return }
  const k = keyword.value, level = levelFilter.value
  const result = await ipc.read(date, { page: wanted, pageSize, keyword: k, level, snapshotId: anchor })
  if (!current()) return
  if (result?.file !== date || !Array.isArray(result.lines) ||
      !Number.isSafeInteger(result.total) || !Number.isSafeInteger(result.matched) ||
      !Number.isSafeInteger(result.snapshotId) || result.snapshotId < 0 ||
      result.pageSize !== pageSize || !Number.isSafeInteger(result.page) || result.page < 1 ||
      result.matched < 0 || result.total < result.matched ||
      result.page > Math.max(1,Math.ceil(result.matched/pageSize)) ||
      result.lines.length !== Math.min(pageSize,Math.max(0,result.matched-(result.page-1)*pageSize)) ||
      result.lines.some(r => !r || !Number.isSafeInteger(r.id) || typeof r.ts !== 'string' ||
        typeof r.level !== 'string' || typeof r.msg !== 'string')) throw new Error('软件日志回执无效')
  lines.value = result.lines; sourceDay.value = date; appliedKeyword.value = k; appliedLevel.value = level
  page.value = result.page; matched.value = result.matched; total.value = result.total; snapshotId = result.snapshotId
  loading.value = false
  await nextTick()
  if (current() && consoleEl.value) {
    positionSoftwareLogViewport(consoleEl.value, k, !level && date === dates.value[0] && result.page === 1)
  }
}
function failRead(current: () => boolean, e: unknown) {
  if (!current()) return
  resetData(); loading.value = false; readError.value = '读取软件日志失败：' + failureReason(e)
}
async function loadDate(date: string, wanted = 1, anchor?: number) {
  if (clearing.value) return
  stopDelay(); const current = lifecycle.begin(); loading.value = true; readError.value = ''
  try { await read(date, wanted, anchor, current) } catch (e) { failRead(current, e) }
}
function chooseDate() { manualDate = true; void loadDate(currentDate.value) }
function searchSoon() {
  if (clearing.value) return
  stopDelay(); lifecycle.invalidate(); readError.value = ''; loading.value = true
  debounce = setTimeout(() => { debounce = undefined; void loadDate(currentDate.value) }, 180)
}
async function refresh() {
  if (clearing.value) return
  stopDelay(); const current = lifecycle.begin(); loading.value = true; readError.value = ''
  try {
    const list = await ipc.listDates()
    if (!current()) return
    if (!Array.isArray(list) || list.some(x => typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x))) throw new Error('日期列表回执无效')
    dates.value = list
    const previous = currentDate.value
    if (!manualDate || !list.includes(previous)) currentDate.value = list[0] || ''
    if (!list.includes(previous)) manualDate = false
    const samePage = previous === currentDate.value && appliedKeyword.value === keyword.value && appliedLevel.value === levelFilter.value
    await read(currentDate.value, samePage ? page.value : 1, undefined, current)
  } catch (e) { failRead(current, e) }
}
function openFolder() { ipc.openFolder() }
function clearLogs() {
  if (clearing.value) return
  actionError.value = ''; receipt.value = ''; clearConfirmVisible.value = true
}
async function confirmClear() {
  if (clearing.value || !clearConfirmVisible.value) return
  stopDelay(); const current = lifecycle.begin()
  const interruptedRead = loading.value
  clearing.value = true; actionError.value = ''
  try {
    const res = await ipc.clear()
    if (!current()) return
    if (res?.success !== true || !Number.isSafeInteger(res.deleted) || res.deleted < 0) throw new Error('删除回执无效')
    receipt.value = '已清空 ' + res.deleted.toLocaleString() + ' 行软件日志。'
    clearing.value = false; clearConfirmVisible.value = false
    resetData(); currentDate.value = ''; manualDate = false; await refresh()
  } catch (e) {
    if (!current()) return
    clearing.value = false; clearConfirmVisible.value = false
    actionError.value = '清空软件日志失败：' + failureReason(e)
    // Re-read an interrupted filter/date rather than show a previous day under new controls.
    if (interruptedRead) await refresh()
  }
}
onMounted(refresh)
onBeforeUnmount(stopDelay)
</script>

<template>
  <div class="cv-software-log">
    <h1 class="brand page-title">软件日志 <small class="retention-note" title="滚动保留最近24小时；单条最多64 KiB、最多100,000行，达到容量时先清理最早记录">最多保留 24 小时 · 16 MiB</small></h1>
    <div class="topbar panel">

      <select aria-label="日志日期" class="sl-ctrl sl-date" v-model="currentDate" :disabled="clearing" @change="chooseDate">
        <option v-if="!dates.length" value="" disabled>暂无日志</option>
        <option v-for="d in dates" :key="d" :value="d">{{ d }}</option>
      </select>

      <select aria-label="日志级别" class="sl-ctrl sl-level" v-model="levelFilter" :disabled="clearing" @change="loadDate(currentDate)">
        <option value="">全部级别</option>
        <option value="info">INFO</option>
        <option value="warn">WARN</option>
        <option value="error">ERROR</option>
        <option value="debug">DEBUG</option>
      </select>

      <div class="sl-search">
        <svg class="sl-ic sl-search-ic" viewBox="0 0 1024 1024" aria-hidden="true">
          <path
            fill="currentColor"
            d="m795.904 750.72 124.992 124.928a32 32 0 0 1-45.248 45.248L750.656 795.904a416 416 0 1 1 45.248-45.248zM480 832a352 352 0 1 0 0-704 352 352 0 0 0 0 704"
          />
        </svg>
        <input v-model="keyword" type="text" maxlength="1024" aria-label="搜索整日软件日志" placeholder="搜索整日关键字" :disabled="clearing" @input="searchSoon" @keydown.enter="loadDate(currentDate)" />
        <button v-if="keyword" class="sl-search-clear" type="button" title="清除" :disabled="clearing" @click="keyword = ''; loadDate(currentDate)">
          &times;
        </button>
      </div>

      <span class="spacer"></span>

      <button class="sl-icon-btn" type="button" title="刷新" :disabled="clearing" @click="refresh">
        <svg class="sl-ic" viewBox="0 0 1024 1024" aria-hidden="true">
          <path
            fill="currentColor"
            d="M771.776 794.88A384 384 0 0 1 128 512h64a320 320 0 0 0 555.712 216.448H654.72a32 32 0 1 1 0-64h149.056a32 32 0 0 1 32 32v148.928a32 32 0 1 1-64 0v-50.56zM276.288 295.616h92.992a32 32 0 0 1 0 64H220.16a32 32 0 0 1-32-32V178.56a32 32 0 0 1 64 0v50.56A384 384 0 0 1 896.128 512h-64a320 320 0 0 0-555.776-216.384z"
          />
        </svg>
      </button>
      <button class="sl-icon-btn" type="button" title="打开数据库目录" @click="openFolder">
        <svg class="sl-ic" viewBox="0 0 1024 1024" aria-hidden="true">
          <path
            fill="currentColor"
            d="M878.08 448H241.92l-96 384h636.16zM832 384v-64H485.76L357.504 192H128v448l57.92-231.744A32 32 0 0 1 216.96 384zm-24.96 512H96a32 32 0 0 1-32-32V160a32 32 0 0 1 32-32h287.872l128.384 128H864a32 32 0 0 1 32 32v96h23.04a32 32 0 0 1 31.04 39.744l-112 448A32 32 0 0 1 807.04 896"
          />
        </svg>
      </button>
      <button class="sl-icon-btn sl-danger" type="button" title="清空软件日志" :disabled="clearing" @click="clearLogs">
        <svg class="sl-ic" viewBox="0 0 1024 1024" aria-hidden="true">
          <path
            fill="currentColor"
            d="M160 256H96a32 32 0 0 1 0-64h256V95.936a32 32 0 0 1 32-32h256a32 32 0 0 1 32 32V192h256a32 32 0 1 1 0 64h-64v608a32 32 0 0 1-32 32H224a32 32 0 0 1-32-32V256zm448-64v-64H416v64h192zM224 896h576V256H224v640zm192-128a32 32 0 0 1-32-32V416a32 32 0 0 1 64 0v320a32 32 0 0 1-32 32zm192 0a32 32 0 0 1-32-32V416a32 32 0 0 1 64 0v320a32 32 0 0 1-32 32z"
          />
        </svg>
      </button>
    </div>

    <ConfirmDialog
      :visible="clearConfirmVisible"
      title="清空全部软件日志" confirm-text="删除全部" destructive
      message="确定清空全部日期、全部级别的软件日志吗？当前筛选不限制删除范围，此操作不可恢复。" :busy="clearing"
      @confirm="confirmClear"
      @cancel="clearConfirmVisible = false"
    />

    <div v-if="actionError" class="sl-notice sl-failure" role="alert">
      {{ actionError }} <button type="button" @click="clearLogs">重试清空</button>
    </div>
    <div v-else-if="receipt" class="sl-notice" role="status">{{ receipt }}</div>
    <div class="console-wrap">
      <div ref="consoleEl" class="console" :aria-busy="loading">
        <div v-if="loading" class="empty" role="status">正在读取软件日志…</div>
        <div v-else-if="readError" class="empty sl-failure" role="alert">
          {{ readError }} <button type="button" @click="refresh">重试读取</button>
        </div>
        <template v-else-if="display.length">
          <div v-for="line in display" :key="line.id" class="log-row" :class="'row-' + line.level">
            <span v-if="line.ts" class="log-ts">{{ line.ts }}</span>
            <span class="log-level" :class="'level-' + line.level">{{ line.level }}</span>
            <span class="log-msg"><template v-for="(part, i) in line.parts" :key="i"><mark v-if="part.match" class="hl">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
          </div>
        </template>
        <div v-else class="empty">{{ total ? '没有匹配的日志记录' : '暂无日志记录' }}</div>
      </div>
    </div>
    <div class="footer">
      <span>{{ footerSource }}</span>
      <div v-if="!loading && !readError && sourceDay" class="sl-pages">
        <span>本页 {{ lines.length.toLocaleString() }} · 命中 {{ matched.toLocaleString() }} · 当日 {{ total.toLocaleString() }} 行</span>
        <button type="button" :disabled="clearing || page === 1" @click="loadDate(currentDate, page - 1, snapshotId)">较新</button>
        <span>{{ page }} / {{ pageCount }}</span>
        <button type="button" :disabled="clearing || page >= pageCount" @click="loadDate(currentDate, page + 1, snapshotId)">较早</button>
      </div>
    </div>
  </div>
</template>

<style>
/* ============================================================
   软件日志视图 · 命名空间 .cv-software-log（SPA 路由视图，无全局规则）
   ============================================================ */
.cv-software-log {
  display: flex;
  flex-direction: column;
  height: 100%;
}

/* ---------------- 顶栏 ---------------- */
.cv-software-log .topbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  flex-wrap: wrap;
}
.cv-software-log .topbar .spacer {
  flex: 1 1 auto;
}

/* ---- 原生控件统一外观（替代 element-plus el-select / el-input / el-button） ---- */
.cv-software-log .sl-ctrl {
  height: var(--control-height);
  box-sizing: border-box;
  padding: 0 28px 0 10px;
  border: none;
  border-radius: var(--sl-radius-ctrl);
  background-color: var(--c-card);
  box-shadow: var(--control-ring);
  color: var(--sl-text);
  font-family: var(--sl-font);
  font-size: 13px;
  line-height: var(--control-height);
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1024 1024'%3E%3Cpath fill='%239aa3b2' d='M831.872 340.864 512 652.672 192.128 340.864a30.592 30.592 0 0 0-42.752 0 29.12 29.12 0 0 0 0 41.6L489.664 714.24a32 32 0 0 0 44.672 0l340.288-331.776a29.12 29.12 0 0 0 0-41.6 30.592 30.592 0 0 0-42.752 0z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 9px center;
  background-size: 12px 12px;
  transition: box-shadow 0.15s ease;
}

.cv-software-log .sl-ctrl:hover {
  box-shadow: 0 0 0 1px #c5cbd8 inset;
}

.cv-software-log .sl-ctrl:focus {
  outline: none;
  box-shadow: 0 0 0 1px var(--sl-brand) inset, 0 0 0 3px rgba(51, 88, 224, 0.12);
}

.cv-software-log .sl-date {
  width: 150px;
}
.cv-software-log .sl-level {
  width: 120px;
}

.cv-software-log .sl-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 200px;
  height: var(--control-height);
  box-sizing: border-box;
  padding: 0 8px 0 10px;
  border-radius: var(--sl-radius-ctrl);
  background-color: var(--c-card);
  box-shadow: var(--control-ring);
  transition: box-shadow 0.15s ease;
}

.cv-software-log .sl-search:hover {
  box-shadow: 0 0 0 1px #c5cbd8 inset;
}

.cv-software-log .sl-search:focus-within {
  box-shadow: 0 0 0 1px var(--sl-brand) inset, 0 0 0 3px rgba(51, 88, 224, 0.12);
}

.cv-software-log .sl-search-ic {
  flex: 0 0 auto;
  color: var(--sl-text-3);
}

.cv-software-log .sl-search input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--sl-text);
  font-family: var(--sl-font);
  font-size: 13px;
}

.cv-software-log .sl-search input::placeholder {
  color: var(--sl-text-3);
}

.cv-software-log .sl-search-clear {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--sl-border);
  color: var(--sl-card);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.cv-software-log .sl-search-clear:hover {
  background: var(--sl-text-3);
}

.cv-software-log .sl-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--control-height);
  height: var(--control-height);
  padding: 0;
  border-radius: var(--sl-radius-ctrl);
  border: 1px solid var(--sl-border);
  background: var(--sl-card);
  color: var(--sl-text-2);
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.cv-software-log .sl-icon-btn:hover,
.cv-software-log .sl-icon-btn:focus {
  outline: none;
  border-color: var(--sl-brand);
  color: var(--sl-brand);
  background: var(--sl-brand-soft);
}

.cv-software-log .sl-icon-btn.sl-danger:hover,
.cv-software-log .sl-icon-btn.sl-danger:focus {
  border-color: var(--sl-error);
  color: var(--sl-error);
  background: var(--sl-error-soft);
}

.cv-software-log .sl-ic {
  width: 15px;
  height: 15px;
}

/* ---------------- console 区 ---------------- */
.cv-software-log .console-wrap {
  flex: 1 1 auto;
  min-height: 0;
  padding: 14px 0 0;
  box-sizing: border-box;
}

.cv-software-log .console {
  height: 100%;
  box-sizing: border-box;
  overflow: auto;
  background: var(--c-card);
  border: 1px solid #ebeef5;
  border-radius: var(--sl-radius-card);
  box-shadow: var(--sl-shadow);
  padding: 8px 0;
  font-family: var(--sl-mono);
  font-size: 12.5px;
  line-height: 1.5;
}

.cv-software-log .log-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 3px 16px;
  white-space: pre-wrap;
  word-break: break-word;
}

.cv-software-log .log-row:hover {
  background: var(--sl-brand-soft);
}

.cv-software-log .log-ts {
  flex: 0 0 auto;
  color: var(--sl-text-3);
  min-width: 158px;
}

.cv-software-log .log-level {
  flex: 0 0 auto;
  display: inline-block;
  min-width: 48px;
  text-align: center;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.4px;
  padding: 1px 8px;
  border-radius: 7px;
  text-transform: uppercase;
}

.cv-software-log .log-level.level-info {
  background: var(--sl-info-soft);
  color: var(--sl-info);
}
.cv-software-log .log-level.level-warn {
  background: var(--sl-warn-soft);
  color: var(--sl-warn);
}
.cv-software-log .log-level.level-verbose {
  background: var(--sl-info-soft);
  color: var(--sl-info);
}
.cv-software-log .log-level.level-error {
  background: var(--sl-error-soft);
  color: var(--sl-error);
}
.cv-software-log .log-level.level-debug,
.cv-software-log .log-level.level-silly {
  background: var(--sl-debug-soft);
  color: var(--sl-debug);
}

.cv-software-log .log-msg {
  flex: 1 1 auto;
  color: var(--sl-text);
}

.cv-software-log .row-warn .log-msg {
  color: var(--sl-warn-text);
}
.cv-software-log .row-error .log-msg {
  color: var(--sl-error);
}
.cv-software-log .row-debug .log-msg,
.cv-software-log .row-silly .log-msg {
  color: var(--sl-debug-text);
}

.cv-software-log .log-msg .hl {
  background: var(--sl-highlight);
  border-radius: 2px;
  padding: 0 1px;
}

.cv-software-log .empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--sl-text-3);
  font-family: var(--sl-font);
  font-size: 13px;
}

/* ---------------- 底栏 ---------------- */
.cv-software-log .footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 18px 12px;
  font-family: var(--sl-mono);
  font-size: 11px;
  color: var(--sl-text-3);
}

.cv-software-log .footer .truncated {
  color: var(--sl-warn);
}
.cv-software-log .sl-pages, .cv-software-log .sl-notice, .cv-software-log .empty { gap: 8px; }
.cv-software-log .sl-pages { display: flex; align-items: center; flex-wrap: wrap; }
.cv-software-log .sl-notice { display: flex; align-items: center; padding: 5px 12px; }
.cv-software-log .sl-failure { color: var(--sl-error); }
.cv-software-log .sl-pages button, .cv-software-log .sl-failure button {
  background: var(--c-card); border: 1px solid var(--sl-border); border-radius: var(--sl-radius-ctrl);
  padding: 2px 8px; min-height: 24px; color: var(--sl-text); cursor: pointer;
}
.cv-software-log button:disabled { opacity: .55; cursor: default; }
.cv-software-log .sl-pages button:focus-visible, .cv-software-log .sl-failure button:focus-visible {
  outline: 2px solid var(--sl-brand); outline-offset: 1px;
}
.cv-software-log .log-msg { min-width: 0; overflow-wrap: anywhere; user-select: text; }
.retention-note { margin-left: 8px; color: var(--c-text-3); font-size: 11px; font-weight: 400; }
</style>
