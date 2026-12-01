import type { ThemeColorMode } from '../panel/appearance'

export interface SyncableMessageApi {
  error: (...args: any[]) => any
  warning: (...args: any[]) => any
  info: (...args: any[]) => any
  success: (...args: any[]) => any
  loading: (...args: any[]) => any
  create: (...args: any[]) => any
  destroyAll: (...args: any[]) => any
}

export interface ApiMessageThemeControllerDeps<TMessage extends SyncableMessageApi, TOverrides = unknown> {
  readMode: () => ThemeColorMode
  applyMode: (mode: ThemeColorMode, overrides?: TOverrides) => void
  getDiscreteMessage: () => TMessage
}

export function createApiMessageThemeController<TMessage extends SyncableMessageApi, TOverrides = unknown>(
  deps: ApiMessageThemeControllerDeps<TMessage, TOverrides>,
) {
  function sync(mode?: ThemeColorMode, overrides?: TOverrides): ThemeColorMode {
    const resolved = mode ?? deps.readMode()
    deps.applyMode(resolved, overrides)
    return resolved
  }

  function getSyncedMessage(): TMessage {
    sync()
    return deps.getDiscreteMessage()
  }

  const message = {
    error(...args: Parameters<TMessage['error']>) {
      return getSyncedMessage().error(...args)
    },
    warning(...args: Parameters<TMessage['warning']>) {
      return getSyncedMessage().warning(...args)
    },
    info(...args: Parameters<TMessage['info']>) {
      return getSyncedMessage().info(...args)
    },
    success(...args: Parameters<TMessage['success']>) {
      return getSyncedMessage().success(...args)
    },
    loading(...args: Parameters<TMessage['loading']>) {
      return getSyncedMessage().loading(...args)
    },
    create(...args: Parameters<TMessage['create']>) {
      return getSyncedMessage().create(...args)
    },
    destroyAll(...args: Parameters<TMessage['destroyAll']>) {
      return deps.getDiscreteMessage().destroyAll(...args)
    },
  } as TMessage

  return {
    sync,
    getSyncedMessage,
    message,
  }
}
