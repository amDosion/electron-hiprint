export type SoftwareLogSegment = { text: string; match: boolean }

// SQLite lower() in the literal instr() predicate folds ASCII only. Never lowercase
// the displayed string or change offsets (Unicode case folding may change length).
function foldAscii(s: string): string { return s.replace(/[A-Z]/g, c => c.toLowerCase()) }

export function splitSoftwareLogText(text: string, keyword: string): SoftwareLogSegment[] {
  if (!keyword) return [{ text, match: false }]
  const haystack = foldAscii(text), needle = foldAscii(keyword)
  const result: SoftwareLogSegment[] = []
  let start = 0, i = haystack.indexOf(needle)
  while (i !== -1) {
    if (i > start) result.push({ text: text.slice(start, i), match: false })
    start = i + needle.length
    result.push({ text: text.slice(i, start), match: true })
    i = haystack.indexOf(needle, start)
  }
  if (start < text.length || !result.length) result.push({ text: text.slice(start), match: false })
  return result
}

export function formatSoftwareLogFooterSource(sourceDay: string): string {
  return sourceDay ? 'sqlite/software_logs · ' + sourceDay : 'sqlite/software_logs'
}
export function formatSoftwareLogFooterCount(shown: number, total: number): string {
  return shown === total ? total.toLocaleString() + ' 行' : shown.toLocaleString() + ' / ' + total.toLocaleString() + ' 行'
}

/** Scroll this panel alone; scrollIntoView() could also move the outer console. */
export function positionSoftwareLogViewport(panel: HTMLElement, keyword: string, followTail: boolean): void {
  if (keyword) {
    const hit = panel.querySelector('mark.hl')
    // Leave one line of context; bounding rects handle wrapped/multiline stack traces.
    panel.scrollTop = hit
      ? Math.max(0, panel.scrollTop + hit.getBoundingClientRect().top - panel.getBoundingClientRect().top - panel.clientTop - 20)
      : 0
  } else {
    panel.scrollTop = followTail ? panel.scrollHeight : 0
  }
}
