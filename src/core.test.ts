import { describe, expect, it, vi } from 'vitest'
import { clock, FOCUS_MS, initialTimer, remaining, toggle } from './timer'
import { addPaths, fileName, SHELF_CAPACITY } from './shelf'
import { defineCards } from './cards/types'
import { artworkAccent, DEFAULT_ACCENT } from './artwork'
import { createDwell, hoverDelay, initialPreferences, parsePreferences } from './interaction'

describe('focus timer', () => {
  it('recomputes from the deadline even when no frames were rendered', () => {
    const start = 50_000
    const running = toggle(initialTimer, start)
    expect(remaining(running, start + 60_190)).toBe(FOCUS_MS - 60_190)
    expect(remaining(running, start + FOCUS_MS + 1)).toBe(0)
    expect(clock(remaining(running, start + 60_190))).toBe('24:00')
  })

  it('retains the exact paused duration across a long gap', () => {
    const paused = toggle(toggle(initialTimer, 0), 1_333)
    expect(remaining(paused, 100_000)).toBe(FOCUS_MS - 1333)
    const resumed = toggle(paused, 100_000)
    expect(remaining(resumed, 101_250)).toBe(FOCUS_MS - 2583)
  })
})

describe('file shelf', () => {
  it('stages unique paths and caps history', () => {
    const paths = Array.from({ length: 40 }, (_, i) => `/tmp/path-${i}`)
    expect(addPaths(paths, ['/tmp/path-1', '', '/tmp/path-1']).slice(0, 2)).toEqual(['/tmp/path-1', '/tmp/path-0'])
    expect(addPaths([], paths)).toHaveLength(SHELF_CAPACITY)
  })

  it('retains basename semantics on Windows and POSIX', () => {
    expect(fileName(String.raw`C:\Users\test.txt`)).toBe('test.txt')
    expect(fileName(String.raw`\\server\share\test.txt`)).toBe('test.txt')
    expect(fileName(String.raw`/tmp/a\b.txt`)).toBe(String.raw`a\b.txt`)
  })
})

it('rejects duplicate card IDs', () => {
  const card = { id: 'example', title: 'Test', icon: 'home' as const, render: () => null }
  expect(() => defineCards(card, card)).toThrow('Duplicate card ID')
})

describe('hover and preference policy', () => {
  it('cancels on an early leave and keeps the full entrance and exit grace periods', () => {
    vi.useFakeTimers()
    try {
      const callback = vi.fn()
      const dwell = createDwell(callback)
      const compact = { expanded: false, enabled: true, locked: false, cancelled: false }
      const expanded = { ...compact, expanded: true }
      dwell.schedule('enter', hoverDelay('enter', compact))
      vi.advanceTimersByTime(149)
      dwell.schedule('leave', hoverDelay('leave', compact))
      vi.advanceTimersByTime(200)
      expect(callback).not.toHaveBeenCalled()
      dwell.schedule('enter', hoverDelay('enter', compact))
      vi.advanceTimersByTime(150)
      expect(callback).toHaveBeenLastCalledWith('enter')
      dwell.schedule('leave', hoverDelay('leave', expanded))
      vi.advanceTimersByTime(259)
      expect(callback).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(callback).toHaveBeenLastCalledWith('leave')
      dwell.cancel()
    } finally {
      vi.useRealTimers()
    }
  })

  it('suppresses dwell during dragging, explicit collapse, or click and passthrough modes', () => {
    const base = { expanded: false, enabled: true, locked: false, cancelled: false }
    expect(hoverDelay('enter', { ...base, locked: true })).toBeNull()
    expect(hoverDelay('enter', { ...base, cancelled: true })).toBeNull()
    expect(hoverDelay('enter', { ...base, enabled: false })).toBeNull()
    expect(parsePreferences('{"trigger":"click","passthrough":true,"shortcut":"off"}')).toMatchObject({
      trigger: 'click', passthrough: false, avoidFullscreen: true,
    })
    expect(parsePreferences('invalid')).toEqual(initialPreferences)
  })
})

it('uses clean cover colors and falls back on missing artwork', () => {
  expect(artworkAccent([120, 120, 120, 255])).toBe(DEFAULT_ACCENT)
  expect(artworkAccent([255, 0, 0, 0])).toBe(DEFAULT_ACCENT)
  expect(artworkAccent([255, 16, 24, 255])).toMatch(/^rgb\(255 /)
})
