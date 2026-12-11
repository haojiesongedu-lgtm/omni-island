import { describe, expect, it, vi } from 'vitest'
import { artworkAccent, DEFAULT_ACCENT } from './artwork'
import { defineCards } from './cards/types'
import {
  createDwell,
  HOVER_CLOSE_MS,
  HOVER_OPEN_MS,
  hoverDelay,
  initialPreferences,
  moveCardOrder,
  parsePreferences,
  visibleCardIds,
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

describe('hover, preferences, and page editor policy', () => {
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

  it('filters calendar card off on non-macOS and preserves user card ordering', () => {
    const custom = parsePreferences(JSON.stringify({
      ...initialPreferences,
      cardOrder: ['weather', 'media', 'calendar', 'agents'],
      enabledCards: { ...initialPreferences.enabledCards, clipboard: false },
    }))
    expect(visibleCardIds(custom, true)).toEqual(['weather', 'media', 'calendar', 'agents', 'shelf'])
    expect(visibleCardIds(custom, false)).toEqual(['weather', 'media', 'agents', 'shelf'])
    expect(moveCardOrder(['media', 'weather', 'agents'], 'agents', -1)).toEqual(['media', 'agents', 'weather'])
  })

  it('never allows all non-calendar cards to be disabled simultaneously', () => {
    const parsed = parsePreferences(JSON.stringify({
      enabledCards: { media: false, shelf: false, weather: false, calendar: true, clipboard: false, agents: false },
    }))
    expect(parsed.enabledCards.media).toBe(true)
    expect(visibleCardIds(parsed, false)).toEqual(['media'])
  })
})

it('uses clean cover colors and falls back on missing artwork', () => {
  expect(artworkAccent(new Uint8ClampedArray([25, 25, 25, 255]))).toBe(DEFAULT_ACCENT)
  expect(artworkAccent(new Uint8ClampedArray([220, 80, 60, 255]))).not.toBe(DEFAULT_ACCENT)
})
