import dayjs from 'dayjs'

export interface PrintLogRow {
  id?: number | string
  timestamp?: string | number
  clientType?: string
  printer?: string
  templateId?: string
  pageNum?: number | string
  status?: string
  errorMessage?: string
  replayCode?: string
  replayReason?: string
  rePrintAble?: number
  [key: string]: unknown
}

export interface PrintLogSearchData {
  // Optional legacy date bounds. The retained-log screen has no date draft.
  startTime?: string
  endTime?: string
  startFold?: 'early' | 'late'
  endFold?: 'early' | 'late'
  clientType: string
  status: string
}

export interface PrintLogSort {
  prop?: string
  order?: 'ascending' | 'descending'
}

export type PrintLogPageItem = number | 'l-dots' | 'r-dots'

export interface PrintLogsPayload {
  rows: PrintLogRow[]
  total: number
}

export function formatPrintLogTime(value: unknown): string {
  let date: Date
  if (typeof value === 'number') date = new Date(value)
  else if (typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) {
    date = new Date(value.replace(' ', 'T') + 'Z') // SQLite CURRENT_TIMESTAMP is UTC.
    if (!Number.isFinite(+date) || date.toISOString().slice(0,19).replace('T',' ') !== value) return '时间格式未知'
  } else if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    date = new Date(value)
  } else return '时间格式未知'
  return Number.isFinite(+date) ? dayjs(date).format('YYYY/MM/DD HH:mm:ss') : '时间格式未知'
}

// datetime-local has no offset. Round-trip all components to reject invalid dates and DST gaps.
// For a repeated wall time, offer both instants, including zones with a 30-minute DST transition.
function instants(value: string): number[] {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?$/.exec(value)
  if (!m) return []
  const [year,month,day,hour,minute,second] = m.slice(1).map(n=>Number(n ?? 0))
  if (year < 1000) return []
  const wall = Date.UTC(year,month-1,day,hour,minute,second)
  const offsets = new Set([-2,-1,0,1,2].map(k=>new Date(wall+k*86400000).getTimezoneOffset()))
  return Array.from(offsets).map(o=>wall+o*60000).filter(t=>{
    const d=new Date(t)
    return d.getFullYear()===year && d.getMonth()===month-1 && d.getDate()===day &&
      d.getHours()===hour && d.getMinutes()===minute && d.getSeconds()===second
  }).sort((a,b)=>a-b)
}

export function isRepeatedPrintTime(value: string): boolean { return instants(value).length > 1 }

function utcBoundary(value: string, end: boolean, fold?: 'early'|'late'): string {
  const choices=instants(value)
  if (!choices.length) throw Error('输入的本地时间不存在或格式无效')
  const instant=choices[fold==='late' ? choices.length-1 : 0] +
    (end && value.length===16 ? 59000 : 0)
  return new Date(instant).toISOString().slice(0,19).replace('T',' ')
}

export function getPrintLogIndex(currentPage: number, pageSize: number, idx: number): number {
  return (currentPage - 1) * pageSize + idx + 1
}

export function buildPrintLogsRequest(
  searchData: PrintLogSearchData,
  currentPage: number,
  pageSize: number,
  sort: PrintLogSort,
): {
  condition: string[]
  params: unknown[]
  page: { currentPage: number; pageSize: number }
  sort: { prop?: string; order?: string }
} {
  const condition: string[] = []
  const params: unknown[] = []
  const start = searchData.startTime ? utcBoundary(searchData.startTime,false,searchData.startFold) : null
  const end = searchData.endTime ? utcBoundary(searchData.endTime,true,searchData.endFold) : null
  if (start && end && end < start) throw Error('结束时间不能早于开始时间')
  if (start && end) { condition.push('timestamp >= ? AND timestamp <= ?'); params.push(start,end) }
  else if (start) { condition.push('timestamp >= ?'); params.push(start) }
  else if (end) { condition.push('timestamp <= ?'); params.push(end) }
  if (searchData.clientType) {
    condition.push('clientType = ?')
    params.push(searchData.clientType)
  }
  if (searchData.status) {
    condition.push('status = ?')
    params.push(searchData.status)
  }
  return {
    condition,
    params,
    page: { currentPage, pageSize },
    sort: { prop: sort.prop, order: sort.order },
  }
}

export function getNextPrintLogSort(current: PrintLogSort, prop: string): PrintLogSort {
  if (current.prop !== prop) {
    return { prop, order: 'ascending' }
  }
  if (current.order === 'ascending') {
    return { prop, order: 'descending' }
  }
  return { prop: undefined, order: undefined }
}

export function getPrintLogSortClass(sort: PrintLogSort, prop: string): string {
  // prop 守卫后，order 只可能是 onSort 设置的 ascending / descending（无第三态）。
  if (sort.prop !== prop) return ''
  return sort.order === 'ascending' ? 'asc' : 'desc'
}

export function getPrintLogPageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

// 分页按钮序列（窗口 5、首尾常驻、远端折叠为可点省略号），复刻 el-pagination pager-count=5 的观感。
export function getPrintLogPageItems(pageCount: number, currentPage: number): PrintLogPageItem[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1)
  if (currentPage <= 4) return [1, 2, 3, 4, 5, 'r-dots', pageCount]
  if (currentPage >= pageCount - 3) {
    return [1, 'l-dots', pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1, pageCount]
  }
  return [1, 'l-dots', currentPage - 1, currentPage, currentPage + 1, 'r-dots', pageCount]
}

export function clampPrintLogPage(page: number, pageCount: number): number {
  return Math.min(Math.max(1, page), pageCount)
}

export function normalizePrintLogsPayload(payload: unknown): PrintLogsPayload {
  const data = (payload ?? {}) as { rows?: unknown; total?: unknown }
  return {
    rows: Array.isArray(data.rows) ? (data.rows as PrintLogRow[]) : [],
    total: Number(data.total) || 0,
  }
}
