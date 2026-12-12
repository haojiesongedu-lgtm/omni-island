export interface CalendarRange {
  startMs: number
  endMs: number
}

export interface CalendarGridCell {
  date: Date
  key: string
  inMonth: boolean
}

export interface CalendarReminderInput {
  id: string
  title: string
  startMs: number
  endMs: number
  allDay: boolean
  reminderMinutes?: number | null
}

export interface CalendarReminderItem {
  id: string
  title: string
  startMs: number
  endMs: number
  status: 'in_progress' | 'upcoming'
  diffMs: number
}

export function pad(n: number) {
  return String(n).padStart(2, '0')
}

export function dateKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function parseDateKey(key: string): Date {
  const parts = key.split('-').map(Number)
  const y = parts[0]
  const m = parts[1]
  const d = parts[2]
  if (y === undefined || m === undefined || d === undefined || !Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  }
  return new Date(y, m - 1, d)
}

export function localDayRange(date: Date): CalendarRange {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()]
  return {
    startMs: new Date(year, month, day).getTime(),
    endMs: new Date(year, month, day + 1).getTime(),
  }
}

export function buildMonthGrid(year: number, month: number) {
  const first = new Date(year, month, 1)
  const offset = (first.getDay() + 6) % 7
  const cells: CalendarGridCell[] = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(year, month, 1 - offset + index)
    return { date, key: dateKey(date), inMonth: date.getMonth() === month }
  })
  // Query the visible month and its leading and trailing days in local time.
  const range: CalendarRange = {
    startMs: new Date(year, month, 1 - offset).getTime(),
    endMs: new Date(year, month, 43 - offset).getTime(),
  }
  return { cells, range }
}

export function buildWeekGrid(anchorKey: string) {
  const anchor = parseDateKey(anchorKey)
  const [year, month, day] = [anchor.getFullYear(), anchor.getMonth(), anchor.getDate()]
  const offset = (anchor.getDay() + 6) % 7
  const mondayDay = day - offset
  const cells: CalendarGridCell[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(year, month, mondayDay + index)
    return { date, key: dateKey(date), inMonth: date.getMonth() === month }
  })
  const range: CalendarRange = {
    startMs: new Date(year, month, mondayDay).getTime(),
    endMs: new Date(year, month, mondayDay + 7).getTime(),
  }
  return {
    cells,
    range,
    startDate: new Date(year, month, mondayDay),
    endDate: new Date(year, month, mondayDay + 6),
  }
}

export function stepWeek(anchorKey: string, deltaWeeks: number): string {
  const anchor = parseDateKey(anchorKey)
  const next = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + deltaWeeks * 7)
  return dateKey(next)
}

export function eventOnDay(event: CalendarRange, key: string) {
  const startKey = dateKey(new Date(event.startMs))
  const endKey = dateKey(new Date(Math.max(event.startMs, event.endMs - 1)))
  return key >= startKey && key <= endKey
}

export function computeUpcomingReminders(
  events: readonly CalendarReminderInput[],
  nowMs: number,
  defaultLeadMinutes = 15,
): CalendarReminderItem[] {
  const out: CalendarReminderItem[] = []
  for (const ev of events) {
    if (ev.allDay) continue
    const leadMin = ev.reminderMinutes === null
      ? 0
      : typeof ev.reminderMinutes === 'number' && Number.isFinite(ev.reminderMinutes)
        ? Math.max(0, ev.reminderMinutes)
        : defaultLeadMinutes
    if (leadMin === 0 && !(ev.startMs <= nowMs && ev.endMs > nowMs)) continue

    if (ev.startMs <= nowMs && ev.endMs > nowMs) {
      out.push({
        id: ev.id,
        title: ev.title,
        startMs: ev.startMs,
        endMs: ev.endMs,
        status: 'in_progress',
        diffMs: 0,
      })
    } else if (ev.startMs > nowMs && ev.startMs - nowMs <= leadMin * 60_000) {
      out.push({
        id: ev.id,
        title: ev.title,
        startMs: ev.startMs,
        endMs: ev.endMs,
        status: 'upcoming',
        diffMs: ev.startMs - nowMs,
      })
    }
  }
  out.sort((a, b) => a.diffMs - b.diffMs || a.startMs - b.startMs)
  return out
}

export function formatReminderCountdown(
  diffMs: number,
  status: 'in_progress' | 'upcoming',
  locale: 'zh-CN' | 'en-US',
): string {
  if (status === 'in_progress') return locale === 'zh-CN' ? '进行中' : 'Now'
  const mins = Math.ceil(diffMs / 60_000)
  if (mins <= 1) return locale === 'zh-CN' ? '即将开始' : '< 1m'
  return locale === 'zh-CN' ? `${mins} 分钟后` : `in ${mins}m`
}
