import type { UploadProps } from 'naive-ui'
import { useMessage } from 'naive-ui'
import { onBeforeUnmount, watch } from 'vue'
import { VisitMode } from '@/enums/auth'
import { t } from '@/locales'
import { useAuthStore } from '@/store'
import { getHomeSession } from '@/utils/auth/homeSession'
import { apiRespErrMsg } from '@/utils/request/apiMessage'
import request from '@/utils/request/axios'
import type { Response } from '@/utils/request'

interface ImageUpload {
  category: 'wallpaper' | 'icon'
  enabled: () => boolean
  apply: (src: string) => void
}

export function useSessionImageUpload({ category, enabled, apply }: ImageUpload): UploadProps {
  const auth = useAuthStore()
  const message = useMessage()
  // The editor owns one login, including while the native file picker is open.
  const session = getHomeSession()
  const token = auth.token
  const owner = auth.userInfo?.id
  let disposed = false
  let pending: AbortController | undefined

  function current() {
    return !disposed && !!session && session === getHomeSession() && session.current()
      && !!token && auth.token === token && !!owner && auth.userInfo?.id === owner
      && auth.visitMode === VisitMode.VISIT_MODE_LOGIN && enabled()
  }

  function cancel() {
    pending?.abort()
    pending = undefined
  }

  session?.signal.addEventListener('abort', cancel)
  watch([enabled, () => auth.token, () => auth.userInfo?.id], cancel, { flush: 'sync' })
  onBeforeUnmount(() => {
    disposed = true
    session?.signal.removeEventListener('abort', cancel)
    cancel()
  })

  return {
    // Use the guarded client instead of NUpload's independent XHR and retry queue.
    defaultUpload: false,
    showFileList: false,
    fileList: [],
    onBeforeUpload: current,
    async onChange({ file }) {
      // NUpload schedules this separately from onBeforeUpload.
      if (!file.file || !current())
        return
      cancel()
      const controller = new AbortController()
      pending = controller
      const data = new FormData()
      data.append('category', category)
      data.append('imgfile', file.file)
      let result: Response<{ imageUrl: string }>
      try {
        const response = await request.post('/file/uploadImg', data, {
          headers: { token },
          signal: controller.signal,
        })
        result = response.data
      }
      catch {
        if (!controller.signal.aborted && current())
          message.error(t('common.uploadFail'))
        return
      }
      finally {
        if (pending === controller)
          pending = undefined
      }

      if (controller.signal.aborted || !current())
        return
      if (result?.code === 0 && typeof result.data?.imageUrl === 'string' && result.data.imageUrl)
        apply(result.data.imageUrl)
      else if (!result || result.code === 0 || !apiRespErrMsg(result))
        message.error(t('common.uploadFail'))
    },
  }
}
