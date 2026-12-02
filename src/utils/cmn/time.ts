function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDate(date: Date, format = 'YYYY-MM-DD HH:mm:ss'): string {
  if (Number.isNaN(date.getTime()))
    return ''

  const pattern = format || 'YYYY-MM-DD HH:mm:ss'
  const tokens: Record<string, string> = {
    YYYY: String(date.getFullYear()).padStart(4, '0'),
    MM: pad2(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    HH: pad2(date.getHours()),
    mm: pad2(date.getMinutes()),
    ss: pad2(date.getSeconds()),
  }

  return pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, match => tokens[match])
}

/**
 * 生成指定时间格式
 * @param format 时间格式 默认：'YYYY-MM-DD HH:mm:ss'
 */
export function buildTimeString(format = 'YYYY-MM-DD HH:mm:ss'): string {
  return formatDate(new Date(), format)
}

const ISO_OR_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i

function isValidCalendarDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31)
    return false
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59)
    return false

  const check = new Date(0)
  check.setUTCFullYear(year, month - 1, day)
  check.setUTCHours(hour, minute, second, 0)
  return (
    !Number.isNaN(check.getTime())
    && check.getUTCFullYear() === year
    && check.getUTCMonth() === month - 1
    && check.getUTCDate() === day
    && check.getUTCHours() === hour
    && check.getUTCMinutes() === minute
    && check.getUTCSeconds() === second
  )
}

function parseDateInput(trimmed: string): Date | null {
  const match = ISO_OR_LOCAL_DATETIME_RE.exec(trimmed)
  if (!match) {
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hasTime = match[4] !== undefined
  const hour = hasTime ? Number(match[4]) : 0
  const minute = hasTime ? Number(match[5]) : 0
  const second = match[6] !== undefined ? Number(match[6]) : 0
  const frac = match[7] ?? ''
  const tz = match[8]

  if (!isValidCalendarDateTime(year, month, day, hour, minute, second))
    return null

  if (!tz) {
    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0
    const localDate = new Date(0)
    localDate.setFullYear(year, month - 1, day)
    localDate.setHours(hour, minute, second, ms)
    if (
      Number.isNaN(localDate.getTime())
      || localDate.getFullYear() !== year
      || localDate.getMonth() !== month - 1
      || localDate.getDate() !== day
      || localDate.getHours() !== hour
      || localDate.getMinutes() !== minute
      || localDate.getSeconds() !== second
    )
      return null

    return localDate
  }

  const normalizedFrac = frac ? `.${frac.slice(0, 3).padEnd(3, '0')}` : ''
  const normalizedTz = tz.toUpperCase() === 'Z'
    ? 'Z'
    : tz.includes(':')
      ? tz
      : `${tz.slice(0, 3)}:${tz.slice(3)}`
  const isoString = `${match[1]}-${match[2]}-${match[3]}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${normalizedFrac}${normalizedTz}`
  const parsed = new Date(isoString)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function timeFormat(timeString?: string | number | Date | null): string {
  if (timeString == null)
    return ''

  let date: Date | null
  if (typeof timeString === 'string') {
    const trimmed = timeString.trim()
    if (!trimmed)
      return ''
    date = parseDateInput(trimmed)
  }
  else if (timeString instanceof Date) {
    date = Number.isNaN(timeString.getTime()) ? null : new Date(timeString.getTime())
  }
  else {
    date = Number.isFinite(timeString) ? new Date(timeString) : null
    if (date && Number.isNaN(date.getTime()))
      date = null
  }

  if (!date)
    return ''

  return formatDate(date, 'YYYY-MM-DD HH:mm:ss')
}
