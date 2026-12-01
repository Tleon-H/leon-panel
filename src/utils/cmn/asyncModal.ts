import { type AsyncComponentLoader, type Component, defineAsyncComponent, defineComponent } from 'vue'

export interface RecoverableAsyncModalOptions {
  loader: AsyncComponentLoader<Component>
  onLoadError: (error: Error) => void
}

const EmptyErrorFallback = defineComponent({
  name: 'AsyncModalErrorFallback',
  render: () => null,
})

/**
 * Wraps defineAsyncComponent so chunk load failures surface an error,
 * do not emit unhandled async component errors, and allow subsequent opens to retry.
 */
export function defineRecoverableAsyncModal({ loader, onLoadError }: RecoverableAsyncModalOptions) {
  return defineAsyncComponent({
    loader,
    errorComponent: EmptyErrorFallback,
    delay: 0,
    onError(error, _retry, fail) {
      fail()
      queueMicrotask(() => {
        onLoadError(error instanceof Error ? error : new Error(String(error)))
      })
    },
  })
}
