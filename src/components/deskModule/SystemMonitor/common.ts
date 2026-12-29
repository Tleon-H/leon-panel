import { type MonitorData, MonitorType } from './typings'
import { getHomeSession } from '@/utils/auth/homeSession'
import { useModuleConfig } from '@/store/modules'

const modelName = 'systemMonitor'
const moduleConfig = useModuleConfig()

export async function saveAll(value: MonitorData[]) {
  return await moduleConfig.saveToCloud(modelName, { list: value })
}

export async function getAll(): Promise<MonitorData[]> {
  const res = await moduleConfig.getValueByNameFromCloud<{ list: MonitorData[] }>(modelName)
  if (res.code !== 0 || (res.data !== null && !Array.isArray(res.data?.list)))
    throw new Error('Monitor configuration unavailable')
  // Rendering the default CPU card must not cause a write, even during preview.
  if (res.data?.list.length)
    return res.data.list
  return [{
    monitorType: MonitorType.cpu,
    extendParam: { backgroundColor: '#2a2a2a6b', color: '#fff', progressColor: '#fff', progressRailColor: '#CFCFCFA8' },
  }]
}

async function update(change: (list: MonitorData[]) => boolean): Promise<boolean> {
  const session = getHomeSession()
  try {
    const data = await getAll()
    if (!session?.current() || !change(data))
      return false
    return (await saveAll(data)).code === 0 && session.current()
  }
  catch {
    return false
  }
}

export function add(value: MonitorData) {
  return update((list) => {
    list.push(value)
    return true
  })
}

export function saveByIndex(index: number, value: MonitorData) {
  return update((list) => {
    if (!list[index])
      return false
    list[index] = value
    return true
  })
}

export async function getByIndex(index: number): Promise<MonitorData | null> {
  try {
    const data = await getAll()
    if (data[index])
      return data[index]
  }
  catch (error) {

  }

  return null
}

export function deleteByIndex(index: number) {
  return update(list => !!list[index] && list.splice(index, 1).length === 1)
}
