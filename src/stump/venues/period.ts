import type { Period } from './model.ts'

const DAY = 86_400_000

/** The calendar period holding `at`, in UTC. Weeks start on Monday. */
export function periodOf(at: number, per: Period): { start: number; end: number } {
  const date = new Date(at), y = date.getUTCFullYear(), m = date.getUTCMonth()
  date.setUTCHours(0, 0, 0, 0)
  const day = date.getTime()
  const monthStart = (month: number) => {
    const first = new Date(day)
    first.setUTCFullYear(y, month, 1)
    return first.getTime()
  }
  switch (per) {
    case 'day': return { start: day, end: day + DAY }
    case 'week': { const start = day - ((date.getUTCDay() + 6) % 7) * DAY; return { start, end: start + 7 * DAY } }
    case 'month': return { start: monthStart(m), end: monthStart(m + 1) }
    case 'quarter': { const q = m - (m % 3); return { start: monthStart(q), end: monthStart(q + 3) } }
    case 'year': return { start: monthStart(0), end: monthStart(12) }
  }
}
