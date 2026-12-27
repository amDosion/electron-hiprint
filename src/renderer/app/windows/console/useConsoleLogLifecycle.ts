import { inject, onBeforeUnmount, onMounted, provide, type InjectionKey } from 'vue'
import { useRoute } from 'vue-router'

type Refresh = () => void | Promise<void>
type Register = (path: string, refresh: Refresh) => () => void
const refreshKey: InjectionKey<Register> = Symbol('console:mounted-log-refresh')

/** Register the mounted log view only; never remount it just to fetch fresh data. */
export function provideConsoleLogRefresh(): (target: string) => void {
  let current: { path: string; refresh: Refresh } | undefined
  provide(refreshKey, (path, refresh) => {
    const entry = { path, refresh }
    current = entry
    return () => { if (current === entry) current = undefined }
  })
  return target => { if (current?.path === target) void current.refresh() }
}

/**
 * begin() is a monotonic read generation. Check it before every async state
 * change (including error/finally) and pass it across the stages of the same
 * request. invalidate() is a logical cancellation, not a rollback of a write.
 */
export function useConsoleLogLifecycle(refresh: Refresh) {
  const route = useRoute()
  const register = inject(refreshKey)
  let unsubscribe: (() => void) | undefined
  let generation = 0
  let active = true
  onMounted(() => { unsubscribe = register?.(route.path, refresh) })
  onBeforeUnmount(() => {
    active = false
    generation++
    unsubscribe?.()
  })
  return {
    begin() {
      const expected = ++generation
      return () => active && generation === expected
    },
    invalidate() { generation++ },
  }
}
