export interface CalendarRange {
  startMs: number
  endMs: number
}

export function pad(n: number) {
  return String(n).padStart(2, '0')
}

export function dateKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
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
  const cells = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(year, month, 1 - offset + index)
    return { date, key: dateKey(date), inMonth: date.getMonth() === month }
  })
  // Query the visible month and its leading and trailing days in local time.
  const range = {
    startMs: new Date(year, month, 1 - offset).getTime(),
    endMs: new Date(year, month, 43 - offset).getTime(),
  }
  return { cells, range }
}

export function eventOnDay(event: CalendarRange, key: string) {
  const startKey = dateKey(new Date(event.startMs))
  const endKey = dateKey(new Date(Math.max(event.startMs, event.endMs - 1)))
  return key >= startKey && key <= endKey
}
