export const LIGHT_START_HOUR = 6
export const DARK_START_HOUR = 18

export function isScheduledDark(hour = new Date().getHours()) {
  return hour < LIGHT_START_HOUR || hour >= DARK_START_HOUR
}
