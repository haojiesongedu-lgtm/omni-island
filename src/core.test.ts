import { describe, expect, it, vi } from 'vitest'
import { artworkAccent, DEFAULT_ACCENT } from './artwork'
import { buildMonthGrid, eventOnDay, localDayRange } from './calendarDates'
import { changeWeatherCity, latestRequest } from './weatherCities'
import { defineCards } from './cards/types'
import {
  createDwell,
  createWheelPager,
  hasPendingUpdateBadge,
  HOVER_CLOSE_MS,
  HOVER_OPEN_MS,
  hoverDelay,
  initialPreferences,
  moveCardOrder,
  parsePreferences,
  resolveTheme,
  visibleCardIds,
  WHEEL_GAP_MS,
  WHEEL_THRESHOLD,
} from './interaction'
import { addPaths, fileName, SHELF_CAPACITY } from './shelf'

describe('file shelf', () => {
  it('stages unique paths and caps history', () => {
    const initial = addPaths([], ['/tmp/a.txt', '/tmp/b.txt'])
    expect(addPaths(initial, ['/tmp/b.txt', '/tmp/c.txt'])).toEqual(['/tmp/b.txt', '/tmp/c.txt', '/tmp/a.txt'])
    expect(addPaths([], Array.from({ length: SHELF_CAPACITY + 6 }, (_, index) => `/tmp/${index}`))).toHaveLength(SHELF_CAPACITY)
  })

  it('retains basename semantics on Windows and POSIX', () => {
    expect(fileName('C:\\Users\\demo\\report.pdf')).toBe('report.pdf')
    expect(fileName('/Users/demo/notes/')).toBe('notes')
  })
})

it('rejects duplicate card IDs', () => {
  expect(() => defineCards(
    { id: 'media', title: 'A', icon: 'home', render: () => null },
    { id: 'media', title: 'B', icon: 'home', render: () => null },
  )).toThrow()
})

describe('hover, preferences, theme, and update badge policy', () => {
  it('cancels on an early leave and keeps the full entrance and exit grace periods', () => {
    vi.useFakeTimers()
    const seen: string[] = []
    const dwell = createDwell(phase => seen.push(phase))
    dwell.schedule('enter', hoverDelay('enter', { expanded: false, enabled: true, locked: false, cancelled: false }))
    vi.advanceTimersByTime(HOVER_OPEN_MS - 1)
    expect(seen).toEqual([])
    dwell.cancel()
    vi.advanceTimersByTime(100)
    expect(seen).toEqual([])
    dwell.schedule('leave', hoverDelay('leave', { expanded: true, enabled: true, locked: false, cancelled: false }))
    vi.advanceTimersByTime(HOVER_CLOSE_MS - 1)
    expect(seen).toEqual([])
    vi.advanceTimersByTime(1)
    expect(seen).toEqual(['leave'])
    vi.useRealTimers()
  })

  it('suppresses dwell during dragging, explicit collapse, or click and passthrough modes', () => {
    expect(hoverDelay('enter', { expanded: false, enabled: false, locked: false, cancelled: false })).toBeNull()
    expect(hoverDelay('enter', { expanded: false, enabled: true, locked: true, cancelled: false })).toBeNull()
    expect(hoverDelay('enter', { expanded: false, enabled: true, locked: false, cancelled: true })).toBeNull()
  })

  it('keeps calendar across all platforms and preserves user card ordering & city list', () => {
    const custom = parsePreferences(JSON.stringify({
      ...initialPreferences,
      theme: 'light',
      weatherCity: '北京',
      weatherCities: ['', '上海'],
      cardOrder: ['weather', 'media', 'calendar', 'agents'],
      enabledCards: { ...initialPreferences.enabledCards, clipboard: false },
    }))
    expect(visibleCardIds(custom)).toEqual(['weather', 'media', 'calendar', 'agents', 'shelf', 'notifications', 'monitor'])
    expect(custom.weatherCities).toEqual(['', '上海', '北京'])
    expect(resolveTheme(custom.theme, true)).toBe('light')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(moveCardOrder(['media', 'weather', 'agents'], 'agents', -1)).toEqual(['media', 'agents', 'weather'])
  })

  it('never allows all cards to be disabled simultaneously', () => {
    const parsed = parsePreferences(JSON.stringify({
      enabledCards: { media: false, shelf: false, weather: false, calendar: false, clipboard: false, agents: false, notifications: false, monitor: false },
    }))
    expect(parsed.enabledCards.media).toBe(true)
    expect(visibleCardIds(parsed)).toEqual(['media'])
  })

  it('defaults the collapsed clock to on and keeps an explicit off', () => {
    expect(initialPreferences.compactClock).toBe(true)
    expect(parsePreferences('{}').dualActivity).toBe(true)
    expect(parsePreferences(JSON.stringify({ dualActivity: false })).dualActivity).toBe(false)
    expect(parsePreferences(JSON.stringify({ ...initialPreferences, compactClock: false })).compactClock).toBe(false)
    expect(parsePreferences('{"theme":"light"}').compactClock).toBe(true)
    expect(parsePreferences('{"compactClock":"no"}').compactClock).toBe(true)
  })

  it('clears blue update badge and compact gear when auto-check is off or update is declined', () => {
    expect(hasPendingUpdateBadge(true, '0.4.0', null)).toBe(true)
    expect(hasPendingUpdateBadge(true, '0.4.0', '0.4.0')).toBe(false)
    expect(hasPendingUpdateBadge(false, '0.4.0', null)).toBe(false)
    expect(hasPendingUpdateBadge(true, null, null)).toBe(false)
  })

  it('latches a swipe through a long inertia tail and direction jitter', () => {
    let now = 1000
    const steps: Array<-1 | 1> = []
    const pager = createWheelPager(dir => steps.push(dir), () => now)

    expect(pager(0, 18)).toBe(0)
    now += 20
    expect(pager(0, 26)).toBe(1)
    for (let elapsed = 40; elapsed <= 1200; elapsed += 40) {
      now += 40
      expect(pager(0, Math.max(0.25, 72 - elapsed / 15))).toBe(0)
      expect(pager(0, -8)).toBe(0)
      expect(pager(-80, -8)).toBe(0)
    }
    expect(steps).toEqual([1])

    now += WHEEL_GAP_MS
    expect(pager(0, WHEEL_THRESHOLD)).toBe(1)
    now += 20
    expect(pager(0, -32)).toBe(0)
    now += 20
    expect(pager(0, -32)).toBe(0)
    expect(pager(-140, 0)).toBe(0)
    now += WHEEL_GAP_MS
    expect(pager(0, -64)).toBe(-1)
    expect(steps).toEqual([1, 1, -1])
  })

  it('turns discrete mouse wheel ticks into separate page steps', () => {
    const steps: Array<-1 | 1> = []
    const pager = createWheelPager(dir => steps.push(dir), () => 1000)
    expect(pager(0, 3, 1)).toBe(1)
    expect(pager(0, 3, 1)).toBe(1)
    expect(pager(-1, 0, 2)).toBe(-1)
    expect(steps).toEqual([1, 1, -1])
  })
})

it('uses clean cover colors and falls back on missing artwork', () => {
  expect(artworkAccent(new Uint8ClampedArray([25, 25, 25, 255]))).toBe(DEFAULT_ACCENT)
  expect(artworkAccent(new Uint8ClampedArray([220, 80, 60, 255]))).not.toBe(DEFAULT_ACCENT)
})

describe('calendar month queries', () => {
  it('uses local grid bounds for a year boundary even with legacy calendarDays=3', () => {
    expect(parsePreferences('{"calendarDays":3}')).not.toHaveProperty('calendarDays')
    const { cells, range } = buildMonthGrid(2026, 0)
    expect(cells[0]?.key).toBe('2025-12-29')
    expect(cells.at(-1)?.key).toBe('2026-02-08')
    expect(range).toEqual({
      startMs: new Date(2025, 11, 29).getTime(),
      endMs: new Date(2026, 1, 9).getTime(),
    })
  })

  it('includes the local day through a DST transition and excludes its next midnight', () => {
    const date = new Date(2026, 2, 8)
    const range = localDayRange(date)
    expect(range.endMs).toBe(new Date(2026, 2, 9).getTime())
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/New_York') {
      expect(range.endMs - range.startMs).toBe(23 * 60 * 60 * 1000)
    }
    expect(eventOnDay(range, '2026-03-08')).toBe(true)
    expect(eventOnDay(range, '2026-03-09')).toBe(false)
    expect(eventOnDay({ startMs: range.startMs - 2, endMs: range.startMs + 1 }, '2026-03-08')).toBe(true)
  })
})

describe('shared weather cities', () => {
  const tokyo = { id: 1850147, name: '东京', region: '日本', latitude: 35.68, longitude: 139.69 }
  const beijing = { id: 1816670, name: '北京', region: '中国', latitude: 39.91, longitude: 116.39 }

  it('persists the exact selected candidate and deduplicates it across languages', () => {
    const added = changeWeatherCity(initialPreferences, { type: 'pick', location: tokyo })
    const selected = changeWeatherCity(added, { type: 'pick', location: { ...tokyo, name: 'Tokyo' } })
    const reloaded = parsePreferences(JSON.stringify(selected))
    expect(reloaded.weatherCities).toEqual(['', 'open-meteo:1850147'])
    expect(reloaded.weatherCity).toBe(reloaded.weatherCities[1])
    expect(reloaded.weatherLocations[reloaded.weatherCity]).toMatchObject({ name: 'Tokyo', latitude: 35.68 })
  })

  it('falls back to the first saved city and then to auto when deleting the active city', () => {
    const first = changeWeatherCity(initialPreferences, { type: 'pick', location: beijing })
    const second = changeWeatherCity(first, { type: 'pick', location: tokyo })
    const next = changeWeatherCity(second, { type: 'remove', city: second.weatherCity })
    expect(next.weatherCity).toBe(first.weatherCity)
    expect(next.weatherLocations[second.weatherCity]).toBeUndefined()
    const empty = changeWeatherCity(next, { type: 'remove', city: next.weatherCity })
    expect(parsePreferences(JSON.stringify(empty)).weatherCities).toEqual([''])
    expect(empty.weatherCity).toBe('')
  })

  it('invalidates responses on typing and after a retry', () => {
    const requests = latestRequest()
    const oldQuery = requests.begin()
    requests.invalidate()
    expect(oldQuery()).toBe(false)
    const failed = requests.begin()
    const retry = requests.begin()
    expect(failed()).toBe(false)
    expect(retry()).toBe(true)
  })
})
