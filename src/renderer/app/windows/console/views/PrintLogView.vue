<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { requireBridge } from '@/shared/bridge'
import { useConsoleLogLifecycle } from '../useConsoleLogLifecycle'
import ConfirmDialog from '@/shared/ConfirmDialog.vue'
import {
  buildPrintLogsRequest,
  clampPrintLogPage,
  formatPrintLogTime,
  getNextPrintLogSort,
  getPrintLogIndex,
  getPrintLogPageCount,
  getPrintLogPageItems,
  getPrintLogSortClass,
  type PrintLogRow,
  type PrintLogSearchData,
  type PrintLogSort,
} from './print-log-table-model'

const ipc = requireBridge(window.hiprintPrintLog, 'hiprintPrintLog', 'preload/console.js')
const rePrintAble = ipc.rePrintAble
const logs = ref<PrintLogRow[]>([])
const currentPage = ref(1)
const pageSize = ref(20)
const renderedSize = ref(20)
const total = ref(0)
const sort = ref<PrintLogSort>({})
// The database retention policy owns the rolling 24h window, not a UI date draft.
type RetainedPrintFilters = Pick<PrintLogSearchData, 'clientType' | 'status'>
const empty: RetainedPrintFilters = {clientType:'',status:''}
const searchData = reactive<RetainedPrintFilters>({...empty})
const applied = ref<RetainedPrintFilters>({...empty})
const jumpValue = ref('')
const clearConfirmVisible = ref(false)
const snapshot = ref<{total:number;maxId:number}|null>(null)
const clearing=ref(false), counting=ref(false), loading=ref(false)
const reprinting=ref<number|null>(null)
const readError=ref(''), actionError=ref(''), notice=ref('')
let mounted=true
const lifecycle=useConsoleLogLifecycle(()=>{ if(!clearing.value) void fetchLogs(currentPage.value) })
onUnmounted(()=>{mounted=false})
const fmtTime=formatPrintLogTime
const hasFilter=computed(()=>Boolean(applied.value.clientType || applied.value.status))
const clearMessage=computed(()=>snapshot.value ? `将永久删除全部 ${snapshot.value.total} 条打印记录。当前筛选不限制删除范围，此操作不可恢复。` : '')
function indexNo(idx:number):number {return getPrintLogIndex(currentPage.value,renderedSize.value,idx)}
const why=(err:unknown)=>err instanceof Error ? err.message : String(err || '操作失败')

async function fetchLogs(page=currentPage.value):Promise<void> {
  if (clearing.value) return
  const current=lifecycle.begin()
  loading.value=true
  readError.value=''
  try {
    const size=pageSize.value
    const result=await ipc.query(buildPrintLogsRequest(applied.value,page,size,sort.value))
    if(!current())return
    if(!result.ok)throw Error(result.error)
    if(!Array.isArray(result.rows) || !Number.isSafeInteger(result.total) || result.total<0 ||
       !Number.isSafeInteger(result.currentPage) || result.currentPage<1) throw Error('查询结果格式异常')
    logs.value=result.rows
    total.value=result.total
    currentPage.value=result.currentPage
    renderedSize.value=size
  } catch(e) {
    if(current()){readError.value=why(e);pageSize.value=renderedSize.value}
  } finally {if(current())loading.value=false}
}

function applySearch():void {
  if(clearing.value)return
  actionError.value='';notice.value=''
  applied.value={...searchData}
  void fetchLogs(1)
}
function onSort(prop:string):void {
  sort.value=getNextPrintLogSort(sort.value,prop)
  void fetchLogs(1)
}

function sortClass(prop: string): string {
  return getPrintLogSortClass(sort.value, prop)
}

const pageCount = computed(() => getPrintLogPageCount(total.value, pageSize.value))

const pageItems = computed(() => getPrintLogPageItems(pageCount.value, currentPage.value))

function goPage(p: number): void {
  const clamped = clampPrintLogPage(p, pageCount.value)
  if (clamped === currentPage.value) return
  void fetchLogs(clamped)
}

function handleSizeChange(): void { void fetchLogs(1) }

function handleJump(): void {
  const n = Number(jumpValue.value)
  if (Number.isFinite(n) && n >= 1) goPage(Math.floor(n))
  jumpValue.value = ''
}

async function clearLogs():Promise<void> {
  if(counting.value || clearing.value || clearConfirmVisible.value)return
  actionError.value='';notice.value='';counting.value=true
  try {
    const result=await ipc.count()
    if(!mounted)return
    if(!result.ok)throw Error(result.error)
    if(!Number.isSafeInteger(result.total)||result.total<0||!Number.isSafeInteger(result.maxId)||
        (result.total>0 && result.maxId<1))throw Error('无法核实全部记录数量')
    if(!result.total){notice.value='当前没有打印记录可清空';void fetchLogs(1);return}
    snapshot.value={total:result.total,maxId:result.maxId};clearConfirmVisible.value=true
  } catch(e){if(mounted)actionError.value=why(e)}
  finally{if(mounted)counting.value=false}
}
function cancelClear():void { if(!clearing.value){clearConfirmVisible.value=false;snapshot.value=null} }
async function confirmClear():Promise<void> {
  if(clearing.value || !clearConfirmVisible.value || !snapshot.value)return
  const expected={...snapshot.value}
  clearing.value=true;actionError.value='';notice.value='';lifecycle.invalidate();loading.value=false
  let reload=false
  try {
    const result=await ipc.clear(expected)
    if(!mounted)return
    if(!result.ok)throw Error(result.error)
    if(result.affected!==expected.total)throw Error('删除回执数量异常，请刷新核对')
    logs.value=[];total.value=0;currentPage.value=1;notice.value=`已清空 ${result.affected} 条打印记录`;reload=true
  } catch(e){if(mounted)actionError.value=why(e)}
  finally{if(mounted){clearing.value=false;cancelClear();if(reload)void fetchLogs(1)}}
}
function reprintReason(row:PrintLogRow):string {
  if(!rePrintAble)return '设置中已关闭重打功能'
  return row.rePrintAble!==1 ? row.replayReason || '这条记录没有可恢复的打印内容' : ''
}
async function handleRePrint(row:PrintLogRow):Promise<void> {
  const id=row.id
  if(typeof id!=='number' || !Number.isSafeInteger(id) || reprinting.value!==null || reprintReason(row))return
  reprinting.value=id;actionError.value='';notice.value=''
  try{
    const result=await ipc.reprint(id)
    if(!mounted)return
    if(!result.ok)throw Error(result.error)
    notice.value='重打任务已提交'
  }catch(e){if(mounted)actionError.value=why(e)}
  finally{if(mounted)reprinting.value=null}
}
onMounted(()=>void fetchLogs(1))
</script>

<template>
  <div class="cv-print-log">
    <h1 class="page-title">打印记录 <small class="retention-note" title="滚动保留最近24小时；单条最多256 KiB、最多100,000行，达到容量时先清理最早记录">最多保留 24 小时 · 32 MiB</small></h1>
    <!-- 筛选卡片 -->
    <form class="search-form" @submit.prevent="applySearch">
      <div class="search-container">
        <div class="filter-item filter-select filter-client">
          <span class="filter-label">连接类型：</span>
          <select aria-label="连接类型" class="pl-ctrl pl-select" v-model="searchData.clientType">
            <option value="">请选择</option>
            <option value="local">本地</option>
            <option value="transit">中转</option>
          </select>
        </div>

        <div class="filter-item filter-select filter-status">
          <span class="filter-label">状态：</span>
          <select aria-label="状态" class="pl-ctrl pl-select" v-model="searchData.status">
            <option value="">请选择</option>
            <option value="success">成功</option>
            <option value="failed">失败</option>
            <option value="unknown">未确认</option>
          </select>
        </div>

        <div class="search-btns">
          <button class="pl-btn pl-btn-primary" type="submit" :disabled="clearing">搜索</button>
          <button class="pl-btn pl-btn-danger" type="button" :aria-disabled="counting || clearing" @click="clearLogs">清空全部记录</button>
        </div>
      </div>
    </form>

    <div v-if="readError || actionError || notice" class="log-message" :role="readError || actionError ? 'alert' : 'status'">
      <span v-if="readError">读取失败：{{ readError }}。{{ logs.length ? '下表保留上次成功读取的数据。' : '' }}
        <button type="button" @click="fetchLogs(currentPage)">重新读取</button></span>
      <span v-if="actionError">{{ actionError }}</span>
      <span v-if="notice">{{ notice }}</span>
    </div>
    <!-- 表格 -->
    <div class="table-wrap">
      <table class="table">
        <colgroup>
          <col style="width: 6%" />
          <col style="width: 152px" />
          <col style="width: 88px" />
          <col style="width: 15%" />
          <col style="width: 11%" />
          <col style="width: 7%" />
          <col style="width: 78px" />
          <col />
          <col style="width: 88px" />
        </colgroup>
        <thead>
          <tr>
            <th>序号</th>
            <th class="sortable" :class="sortClass('timestamp')" :aria-sort="sort.prop==='timestamp' ? sort.order : 'none'">
              <button class="sort-btn th-inner" type="button" @click="onSort('timestamp')">时间<i class="caret" aria-hidden="true"></i></button>
            </th>
            <th class="sortable" :class="sortClass('clientType')" :aria-sort="sort.prop==='clientType' ? sort.order : 'none'">
              <button class="sort-btn th-inner" type="button" @click="onSort('clientType')">连接类型<i class="caret" aria-hidden="true"></i></button>
            </th>
            <th>打印机</th>
            <th>模板 ID</th>
            <th>页数</th>
            <th class="sortable" :class="sortClass('status')" :aria-sort="sort.prop==='status' ? sort.order : 'none'">
              <button class="sort-btn th-inner" type="button" @click="onSort('status')">状态<i class="caret" aria-hidden="true"></i></button>
            </th>
            <th>错误信息</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, idx) in logs" :key="row.id ?? idx">
            <td class="td-center">{{ indexNo(idx) }}</td>
            <td class="td-center">{{ fmtTime(row.timestamp) }}</td>
            <td class="td-center">
              <span class="type-pill" :class="'type-' + row.clientType">
                {{ row.clientType === 'local' ? '本地' : '中转' }}
              </span>
            </td>
            <td class="cell td-ellipsis" :title="String(row.printer ?? '')">{{ row.printer }}</td>
            <td class="cell td-ellipsis" :title="String(row.templateId ?? '')">{{ row.templateId }}</td>
            <td class="td-center">{{ row.pageNum }}页</td>
            <td class="cell td-center">
              <span class="status-pill" :class="'status-' + row.status">
                <span class="pill-dot"></span>{{ row.status === 'success' ? '成功' : row.status === 'failed' ? '失败' : '未确认' }}
              </span>
            </td>
            <td class="cell td-ellipsis" :title="String(row.errorMessage ?? '')">{{ row.errorMessage }}</td>
            <td class="td-center">
              <button
                class="reprint-btn"
                type="button"
                :disabled="!!reprintReason(row) || reprinting!==null || clearing"
                :title="reprintReason(row) || '重打这条记录'"
                @click="handleRePrint(row)"
              >
                重打
              </button>
              <button v-if="reprintReason(row)" type="button" class="replay-help"
                :title="reprintReason(row)" :aria-label="'不可重打：'+reprintReason(row)"
                @click="actionError='';notice='不可重打：'+reprintReason(row)">?</button>
            </td>
          </tr>
          <tr v-if="!logs.length" class="empty-row">
            <td colspan="9">{{ loading ? '读取中…' : readError ? '无法显示打印记录' : hasFilter ? '当前筛选无记录' : '暂无打印记录' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 分页 -->
    <div class="pagination">
      <select class="pl-ctrl pl-page-size" v-model.number="pageSize" @change="handleSizeChange">
        <option :value="20">20 条/页</option>
        <option :value="50">50 条/页</option>
        <option :value="100">100 条/页</option>
        <option :value="200">200 条/页</option>
      </select>
      <button class="pager-btn" type="button" :disabled="currentPage <= 1" @click="goPage(currentPage - 1)">
        ‹
      </button>
      <template v-for="(item, i) in pageItems" :key="i">
        <button
          v-if="typeof item === 'number'"
          class="pager-btn"
          :class="{ active: item === currentPage }"
          type="button"
          @click="goPage(item)"
        >
          {{ item }}
        </button>
        <button
          v-else
          class="pager-btn pager-dots"
          type="button"
          title="快速翻页"
          @click="goPage(currentPage + (item === 'l-dots' ? -5 : 5))"
        >
          …
        </button>
      </template>
      <button
        class="pager-btn"
        type="button"
        :disabled="currentPage >= pageCount"
        @click="goPage(currentPage + 1)"
      >
        ›
      </button>
      <span class="pager-jump">
        跳至
        <input type="number" min="1" v-model="jumpValue" @keyup.enter="handleJump" />
        页
      </span>
      <span class="pager-total">共 {{ total }} 条</span>
    </div>

    <!-- 清空确认（共享浮层，替代 ElMessageBox，不触发阻塞式系统弹窗） -->
    <ConfirmDialog
      destructive
      :visible="clearConfirmVisible"
      :message="clearMessage"
      title="清空全部打印记录"
      confirm-text="删除全部"
      :busy="clearing"
      @confirm="confirmClear"
      @cancel="cancelClear"
    />
  </div>
</template>

<style>
/* ============================================================
   打印记录视图 · 命名空间 .cv-print-log（SPA 路由视图，无全局规则）
   ============================================================ */
.cv-print-log {
  --pl-brand: var(--c-brand);
  --pl-brand-soft: var(--c-brand-soft);
  --pl-brand-grad: linear-gradient(135deg, #4f7bff 0%, #3358e0 100%);
  --pl-success: var(--c-success);
  --pl-success-soft: var(--c-success-soft);
  --pl-success-text: var(--c-success-text);
  --pl-warning: var(--c-warning);
  --pl-warning-soft: #fef3e2;
  --pl-danger: var(--c-danger);
  --pl-danger-soft: #fdecec;
  --pl-text: var(--c-text);
  --pl-text-2: var(--c-text-2);
  --pl-text-3: var(--c-text-3);
  --pl-border: var(--c-border);
  --pl-page: var(--c-page);
  --pl-card: var(--c-card);
  --pl-header: #f8fafc;
  --pl-radius-card: var(--r-card);
  --pl-radius-ctrl: var(--r-ctrl);
  --pl-font: var(--font-base);
  --pl-shadow: var(--card-shadow);
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 16px;
  box-sizing: border-box;
  overflow: hidden;
}

/* ---------------- 原生表单控件统一外观 ---------------- */
.cv-print-log .pl-ctrl {
  height: var(--control-height);
  box-sizing: border-box;
  padding: 0 10px;
  border: none;
  border-radius: var(--pl-radius-ctrl);
  background-color: var(--c-card);
  box-shadow: var(--control-ring);
  color: var(--pl-text);
  font-family: var(--pl-font);
  font-size: 13px;
  transition: box-shadow 0.15s ease;
}

.cv-print-log .pl-ctrl:hover {
  box-shadow: 0 0 0 1px #c5cbd8 inset;
}

.cv-print-log .pl-ctrl:focus {
  outline: none;
  box-shadow: 0 0 0 1px var(--pl-brand) inset, 0 0 0 3px rgba(51, 88, 224, 0.12);
}

.cv-print-log .pl-select {
  padding-right: 28px;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1024 1024'%3E%3Cpath fill='%239aa3b2' d='M831.872 340.864 512 652.672 192.128 340.864a30.592 30.592 0 0 0-42.752 0 29.12 29.12 0 0 0 0 41.6L489.664 714.24a32 32 0 0 0 44.672 0l340.288-331.776a29.12 29.12 0 0 0 0-41.6 30.592 30.592 0 0 0-42.752 0z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 9px center;
  background-size: 12px 12px;
}

.cv-print-log .pl-select {
  width: 108px;
}

/* ---------------- 筛选卡片 ---------------- */
.cv-print-log .search-form {
  flex: 0 0 auto;
  background: var(--pl-card);
  border: 1px solid var(--pl-border);
  border-radius: var(--pl-radius-card);
  box-shadow: var(--pl-shadow);
  padding: 12px 16px;
  margin-bottom: 14px;
}

.cv-print-log .search-container {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 20px;
}

.cv-print-log .filter-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.cv-print-log .filter-label {
  color: var(--pl-text-2);
  font-weight: 500;
  font-size: 13px;
  white-space: nowrap;
}

.cv-print-log .search-btns {
  margin-left: auto;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.cv-print-log .pl-btn {
  height: var(--control-height);
  padding: 0 13px;
  white-space: nowrap;
  border-radius: var(--pl-radius-ctrl);
  border: 1px solid var(--pl-border);
  background: var(--pl-card);
  color: var(--pl-text-2);
  font-family: var(--pl-font);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: filter 0.15s ease, box-shadow 0.15s ease, background 0.15s ease,
    border-color 0.15s ease, color 0.15s ease;
}

.cv-print-log .pl-btn:hover {
  border-color: #c5cbd8;
}

.cv-print-log .pl-btn-primary {
  background: var(--pl-brand-grad);
  border: none;
  color: #fff;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(51, 88, 224, 0.25);
}

.cv-print-log .pl-btn-primary:hover {
  filter: brightness(1.06);
  box-shadow: 0 3px 10px rgba(51, 88, 224, 0.32);
}

.cv-print-log .pl-btn-primary:active {
  filter: brightness(0.96);
}

.cv-print-log .pl-btn-danger {
  background: var(--pl-card);
  border: 1px solid #f2c2c2;
  color: var(--pl-danger);
}

.cv-print-log .pl-btn-danger:hover {
  background: var(--pl-danger-soft);
  border-color: var(--pl-danger);
}

.cv-print-log .pl-btn-danger:active {
  background: #fbdada;
}

.cv-print-log .log-message { display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:2px 0 8px;font-size:13px;color:var(--pl-text-2) }
.cv-print-log .log-message[role=alert] { color:var(--pl-danger) }
.cv-print-log .log-message button { font:inherit;cursor:pointer }
.cv-print-log .pl-btn:disabled { opacity:.5;cursor:not-allowed }

/* ---------------- 表格 ---------------- */
.cv-print-log .table-wrap {
  flex: 1 1 auto;
  min-height: 0;
  margin-bottom: 12px;
  overflow-y: auto;
  overflow-x: hidden;
  border-radius: var(--pl-radius-card);
  border: 1px solid var(--pl-border);
  box-shadow: var(--pl-shadow);
  background: var(--pl-card);
}

.cv-print-log .table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  color: var(--pl-text);
}

.cv-print-log .table th,
.cv-print-log .table td {
  padding: 6px 8px;
  text-align: left;
  font-size: 13px;
  border-bottom: 1px solid #f2f4f8;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.cv-print-log .table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background-color: var(--pl-header);
  color: var(--pl-text-3);
  font-weight: 600;
  font-size: 12px;
  letter-spacing: 0.3px;
  border-bottom: 1px solid var(--pl-border);
}

.cv-print-log .table .td-center {
  text-align: center;
}

.cv-print-log .td-ellipsis {
  word-break: break-all;
}

.cv-print-log .table th.sortable {
  cursor: pointer;
  user-select: none;
  text-align: center;
}

.cv-print-log .sort-btn { border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:3px 0 }
.cv-print-log .sort-btn:focus-visible,.cv-print-log .replay-help:focus-visible { outline:2px solid var(--pl-brand);outline-offset:-1px }
.cv-print-log .replay-help {border:1px solid var(--pl-border);border-radius:50%;width:18px;height:18px;padding:0;color:var(--pl-text-2);background:var(--pl-card);cursor:pointer}
.cv-print-log .th-inner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.cv-print-log .caret {
  position: relative;
  display: inline-block;
  width: 0;
  height: 14px;
  margin-left: 6px;
  vertical-align: middle;
}

.cv-print-log .caret::before,
.cv-print-log .caret::after {
  content: "";
  position: absolute;
  left: -4px;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
}

.cv-print-log .caret::before {
  top: 1px;
  border-bottom: 5px solid #c0c4cc;
}

.cv-print-log .caret::after {
  bottom: 1px;
  border-top: 5px solid #c0c4cc;
}

.cv-print-log .table th.sortable.asc .caret::before {
  border-bottom-color: var(--pl-brand);
}

.cv-print-log .table th.sortable.desc .caret::after {
  border-top-color: var(--pl-brand);
}

.cv-print-log .table tbody tr:nth-child(even) td {
  background: #fbfcfe;
}

.cv-print-log .table tbody tr:hover td {
  background-color: var(--pl-brand-soft);
}

.cv-print-log .empty-row td {
  text-align: center;
  color: var(--pl-text-3);
  padding: 28px 0;
  font-size: 13px;
}

.cv-print-log .empty-row:hover td {
  background: transparent;
}

/* ---------------- 重打按钮（操作列） ---------------- */
.cv-print-log .reprint-btn {
  padding: 4px 9px;
  border: none;
  border-radius: 7px;
  background: var(--pl-brand-soft);
  color: var(--pl-brand);
  font-family: var(--pl-font);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.cv-print-log .reprint-btn:hover:not(:disabled) {
  background: #dbe5fd;
}

.cv-print-log .reprint-btn:disabled {
  background: transparent;
  color: #c0c4cc;
  cursor: not-allowed;
}

/* ---------------- 状态 / 类型 语义徽章 ---------------- */
.cv-print-log .status-pill,
.cv-print-log .type-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  height: 20px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  font-family: var(--pl-font);
}

.cv-print-log .pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.cv-print-log .status-pill.status-unknown {background:var(--pl-warning-soft);color:var(--pl-warning)}
.cv-print-log .status-pill.status-unknown .pill-dot {background:var(--pl-warning)}
.cv-print-log .status-pill.status-success {
  background: var(--pl-success-soft);
  color: var(--pl-success-text);
}
.cv-print-log .status-pill.status-success .pill-dot {
  background: var(--pl-success);
}
.cv-print-log .status-pill.status-failed {
  background: var(--pl-danger-soft);
  color: #c0392b;
}
.cv-print-log .status-pill.status-failed .pill-dot {
  background: var(--pl-danger);
}

.cv-print-log .type-pill.type-local {
  background: var(--pl-brand-soft);
  color: var(--pl-brand);
}
.cv-print-log .type-pill.type-transit {
  background: var(--pl-warning-soft);
  color: var(--pl-warning);
}

/* ---------------- 分页 ---------------- */
.cv-print-log .pagination {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--pl-text-2);
}

.cv-print-log .pl-page-size {
  height: var(--control-height);
  width: 100px;
}

.cv-print-log .pager-btn {
  min-width: 30px;
  height: var(--control-height);
  padding: 0 6px;
  border: 1px solid var(--pl-border);
  border-radius: 6px;
  background: var(--pl-card);
  color: var(--pl-text-2);
  font-family: var(--pl-font);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.cv-print-log .pager-btn:hover:not(:disabled) {
  border-color: var(--pl-brand);
  color: var(--pl-brand);
}

.cv-print-log .pager-btn:disabled {
  color: #c0c4cc;
  cursor: not-allowed;
}

.cv-print-log .pager-btn.active {
  background: var(--pl-brand-grad);
  border-color: transparent;
  color: #fff;
}

.cv-print-log .pager-dots {
  border-color: transparent;
  background: transparent;
}

.cv-print-log .pager-jump {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  color: var(--pl-text-3);
}

.cv-print-log .pager-jump input {
  width: 44px;
  height: var(--control-height);
  box-sizing: border-box;
  padding: 0 4px;
  text-align: center;
  border: none;
  border-radius: 6px;
  background-color: var(--pl-page);
  box-shadow: var(--control-ring);
  color: var(--pl-text);
  font-family: var(--pl-font);
  font-size: 13px;
}

.cv-print-log .pager-jump input:focus {
  outline: none;
  box-shadow: 0 0 0 1px var(--pl-brand) inset, 0 0 0 3px rgba(51, 88, 224, 0.12);
}

.cv-print-log .pager-total {
  margin-left: auto;
  font-size: 13px;
  color: var(--pl-text-3);
}
.retention-note { margin-left: 8px; color: var(--c-text-3); font-size: 11px; font-weight: 400; }
</style>
