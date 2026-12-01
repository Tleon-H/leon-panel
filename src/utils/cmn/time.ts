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

const SPACE_SEPARATED_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)$/i

export function timeFormat(timeString?: string | number | Date | null): string {
  if (timeString == null)
    return ''

  let date: Date
  if (typeof timeString === 'string') {
    const trimmed = timeString.trim()
    if (!trimmed)
      return ''
    const normalized = trimmed.replace(SPACE_SEPARATED_DATETIME_RE, '$1T$2')
    date = new Date(normalized)
  }
  else if (timeString instanceof Date) {
    date = new Date(timeString.getTime())
  }
  else {
    if (!Number.isFinite(timeString))
      return ''
    date = new Date(timeString)
  }

  if (Number.isNaN(date.getTime()))
    return ''

  return formatDate(date, 'YYYY-MM-DD HH:mm:ss')
}
