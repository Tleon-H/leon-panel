// Count Unicode code points just like Go's utf8.RuneCountInString. Never
// truncate a value or apply enrollment rules to a current or legacy password.
export function validNewPasswordLength(value: unknown): boolean {
  if (typeof value !== 'string')
    return false
  const length = Array.from(value).length
  return length >= 15 && length <= 128
}

export function loginRetrySeconds(value: unknown): number | null {
  const seconds = Number(value)
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 60 ? seconds : null
}
