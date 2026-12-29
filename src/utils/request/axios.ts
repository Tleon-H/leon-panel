import axios, { type AxiosResponse, CanceledError } from 'axios'
import { useAuthStore } from '@/store'
import { getHomeSession, homeSessionCurrent } from '@/utils/auth/homeSession'

// Bound settings and import requests without imposing a deadline on uploads or backups.
const settingsRequests = new Set([
  '/panel/userConfig/get', '/panel/userConfig/set',
  '/system/moduleConfig/getByName', '/system/moduleConfig/save',
  '/panel/itemIconGroup/saveDesktopLayout', '/panel/itemIconGroup/edit', '/panel/itemIconGroup/saveSort',
  '/panel/itemIcon/addMultiple', '/panel/itemIcon/getListByGroupId', '/panel/itemIcon/saveSort', '/panel/itemIcon/edit',
])

const service = axios.create({
  baseURL: import.meta.env.VITE_GLOB_API_URL,
})

service.interceptors.request.use(
  (config) => {
    const session = getHomeSession()
    if (session && !session.current())
      throw new CanceledError('Home session changed')
    config.signal ??= session?.signal
    if (config.url && settingsRequests.has(config.url) && !config.timeout)
      config.timeout = 15000
    const token = useAuthStore().token
    if (token)
      config.headers.Authorization = `Bearer ${token}`
    return config
  },
  (error) => {
    return Promise.reject(error.response)
  },
)

service.interceptors.response.use(
  (response: AxiosResponse): AxiosResponse => {
    if (!homeSessionCurrent())
      throw new CanceledError('Home session changed')
    if (response.status === 200)
      return response

    throw new Error(response.status.toString())
  },
  (error) => {
    return Promise.reject(error)
  },
)

export default service
