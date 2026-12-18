import { createSharedComposable } from '@vueuse/core'
import { ref, watch } from 'vue'
import type { AppState } from '../store/modules/app/helper'

// 首页、图标和预览都会调用 useThemeMode，同一页面只需要一个时钟。
export const useThemeClock = createSharedComposable((settings: Pick<AppState, 'theme'>) => {
  const hour = ref<number>()
  watch(() => settings.theme === 'schedule', (enabled, _, onCleanup) => {
    if (!enabled)
      return

    let timer: ReturnType<typeof setTimeout>
    function refresh() {
      clearTimeout(timer)
      const now = new Date()
      hour.value = now.getHours()
      // 对齐下一个整分钟，系统校时或时区变化后也能按本地时间重新判断。
      timer = setTimeout(refresh, 60_000 - now.getSeconds() * 1000 - now.getMilliseconds())
    }

    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    document.addEventListener('resume', refresh)
    onCleanup(() => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
      document.removeEventListener('resume', refresh)
    })
  }, { immediate: true, flush: 'sync' })
  return hour
})
