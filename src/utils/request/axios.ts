import axios, { type AxiosResponse, CanceledError } from 'axios'
import { useAuthStore } from '@/store'
import { getHomeSession, homeSessionCurrent } from '@/utils/auth/homeSession'

const service = axios.create({
  baseURL: import.meta.env.VITE_GLOB_API_URL,
})

service.interceptors.request.use(
  (config) => {
    const session = getHomeSession()
    if (session && !session.current())
      throw new CanceledError('Home session changed')
    config.signal ??= session?.signal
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
