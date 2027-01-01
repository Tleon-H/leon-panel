import type { AxiosProgressEvent, AxiosResponse, GenericAbortSignal } from 'axios'
import { CanceledError } from 'axios'
import request from './axios'
import { apiRespErrMsg, message } from './apiMessage'
import { asRequestFailure, isBackupVerificationRefusal } from './failure'
import { staleSessionResponse } from './sessionExpiry'
import { prepareHttpRequest } from './payload'
import { t } from '@/locales'
import { useAppStore, useAuthStore } from '@/store'
import { router } from '@/router'
import { forgetStoredAccountToken } from '@/utils/account/storage'
import { getHomeSession } from '@/utils/auth/homeSession'
import { loginRetrySeconds } from '@/utils/auth/password'

let loginMessageShow = false
export interface HttpOption {
  url: string
  data?: any
  method?: string
  headers?: any
  onDownloadProgress?: (progressEvent: AxiosProgressEvent) => void
  signal?: GenericAbortSignal
  beforeRequest?: () => void
  afterRequest?: () => void
  sessionCurrent?: () => boolean
}

export interface Response<T = any> {
  data: T
  // message: string | null
  // status: string
  msg: string
  code: number
}

function http<T = any>(
  { url, data, method, headers, onDownloadProgress, signal, beforeRequest, afterRequest, sessionCurrent }: HttpOption,
) {
  const authStore = useAuthStore()
  const appStore = useAppStore()
  const session = getHomeSession()
  signal ??= session?.signal
  const successHandler = (res: AxiosResponse<Response<T>>) => {
    if (session && !session.current())
      throw new CanceledError('Home session changed')
    if (res.data.code === 0 || (url === '/panel/userConfig/get' && res.data.code === 1202))
      return res.data

    // 先于清会话判断。被取代的首页请求迟到返回 1000/1001 时，不能登出当前有效会话。
    if ((res.data.code === 1000 || res.data.code === 1001) && staleSessionResponse(res.data.code, sessionCurrent))
      return res.data

    if (res.data.code === 1001) {
      // 避免重复弹窗
      if (loginMessageShow === false) {
        loginMessageShow = true
        message.warning(t('api.loginExpires'), {
        // message.warning('登录过期', {
          onLeave() {
            loginMessageShow = false
          },
        })
      }

      router.push({ path: '/login' })
      forgetStoredAccountToken(authStore.token)
      authStore.removeToken()
      return res.data
    }

    if (res.data.code === 1000) {
      router.push({ path: '/login' })
      forgetStoredAccountToken(authStore.token)
      authStore.removeToken()
      return res.data
    }

    if (res.data.code === 1005) {
      message.warning(res.data.msg)
      return res.data
    }

    if (url === '/login' && res.data.code === 1008)
      return res.data

    if (url === '/login' && res.data.code === -1) {
      const seconds = loginRetrySeconds(res.headers['retry-after'])
      message.warning(seconds ? t('login.retryAfter', { seconds }) : t('login.retry'))
      return res.data
    }

    if (res.data.code === -1) {
      // message.warning(res.data.msg)
      // router.push({ path: '/login' })
      // authStore.removeToken()
      return res.data
    }

    if (!apiRespErrMsg(res.data))
      return Promise.reject(res.data)
    else
      return res.data
  }

  const failHandler = (error: unknown) => {
    if (session && !session.current())
      throw new CanceledError('Home session changed')
    afterRequest?.()
    if (!isBackupVerificationRefusal(url, error)) {
      message.error(t('common.networkError'), {
        duration: 50000,
        closable: true,
      })
    }
    throw asRequestFailure(error)
  }

  beforeRequest?.()

  method = method || 'GET'

  const prepared = prepareHttpRequest({
    data,
    headers,
    token: authStore.token,
    lang: appStore.language,
  })
  return method === 'GET'
    ? request.get(url, { params: prepared.data, signal, onDownloadProgress }).then(successHandler, failHandler)
    : request.post(url, prepared.data, { headers: prepared.headers, signal, onDownloadProgress }).then(successHandler, failHandler)
}

export function get<T = any>(
  { url, data, method = 'GET', onDownloadProgress, signal, beforeRequest, afterRequest, sessionCurrent }: HttpOption,
): Promise<Response<T>> {
  return http<T>({
    url,
    method,
    data,
    onDownloadProgress,
    signal,
    beforeRequest,
    afterRequest,
    sessionCurrent,
  })
}

export function post<T = any>(
  { url, data, method = 'POST', headers, onDownloadProgress, signal, beforeRequest, afterRequest, sessionCurrent }: HttpOption,
): Promise<Response<T>> {
  return http<T>({
    url,
    method,
    data,
    headers,
    onDownloadProgress,
    signal,
    beforeRequest,
    afterRequest,
    sessionCurrent,
  })
}

export default post
