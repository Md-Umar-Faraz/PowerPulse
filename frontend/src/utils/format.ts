/**
 * Format naive dataset timestamps ("YYYY-MM-DDTHH:MM:SS") without browser timezone conversion.
 */
export function formatNaiveTimestamp(ts: string): string {
  if (!ts) return '—'
  return ts.replace('T', ' ').slice(0, 16)
}

export function formatNaiveShort(ts: string): string {
  if (!ts) return ''
  // "2010-11-26T20:00:00" -> "11-26 20:00"
  const [datePart, timePart = '00:00:00'] = ts.split('T')
  const [, month, day] = datePart.split('-')
  return `${month}-${day} ${timePart.slice(0, 5)}`
}

export function formatNaiveHourOnly(ts: string): string {
  if (!ts) return ''
  const [, timePart = '00:00:00'] = ts.split('T')
  return timePart.slice(0, 5)
}

export function formatUtcTimestamp(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function addHoursNaive(ts: string, deltaHours: number): string {
  const [datePart, timePart = '00:00:00'] = ts.split('T')
  const [y, m, d] = datePart.split('-').map(Number)
  const [hh, mm, ss] = timePart.split(':').map(Number)
  const utcMs = Date.UTC(y, m - 1, d, hh, mm, ss || 0) + deltaHours * 3600 * 1000
  const shifted = new Date(utcMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`
}

export function formatKwh(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—'
  return `${val.toFixed(digits)} kWh`
}

export function isValidNaiveDateTimeInput(value: string): boolean {
  const trimmed = value.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (!match) return false
  const [, yStr, mStr, dStr, hhStr, mmStr, ssStr] = match
  const y = Number(yStr)
  const m = Number(mStr)
  const d = Number(dStr)
  const hh = Number(hhStr)
  const mm = Number(mmStr)
  const ss = ssStr ? Number(ssStr) : 0
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
    return false
  }
  const dt = new Date(Date.UTC(y, m - 1, d, hh, mm, ss))
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d &&
    dt.getUTCHours() === hh &&
    dt.getUTCMinutes() === mm &&
    dt.getUTCSeconds() === ss
  )
}
