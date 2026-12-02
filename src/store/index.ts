import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

export const store = createPinia()
setActivePinia(store)

export function setupStore(app: App) {
  app.use(store)
}

export * from './modules'
