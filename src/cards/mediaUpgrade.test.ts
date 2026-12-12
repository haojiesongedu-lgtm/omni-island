import { describe, expect, it } from 'vitest'
import {
  canCommitScrub,
  clampSeekSeconds,
  findActiveLyricIndex,
  sessionTrackKey,
} from '../mediaHelpers'

describe('media seek guard, preview clamping, and synced lyrics', () => {
  it('prevents cross-track seek writes when song changes mid-drag or scrub is cancelled', () => {
    const trackA = sessionTrackKey({ id: 'music', title: 'Song A', artist: 'Artist 1' })
    const trackB = sessionTrackKey({ id: 'music', title: 'Song B', artist: 'Artist 1' })
    expect(trackA).not.toBe(trackB)

    // Same track, not cancelled -> allowed
    expect(canCommitScrub(trackA, trackA, false, 42)).toBe(true)
    // Track changed mid-drag (even with identical player id!) -> blocked
    expect(canCommitScrub(trackA, trackB, false, 42)).toBe(false)
    // Esc cancelled -> blocked
    expect(canCommitScrub(trackA, trackA, true, 42)).toBe(false)
    // No preview -> blocked
    expect(canCommitScrub(trackA, trackA, false, null)).toBe(false)
  })

  it('clamps seek position to valid duration and rejects unavailable durations', () => {
    expect(clampSeekSeconds(-5, 180)).toBe(0)
    expect(clampSeekSeconds(95, 180)).toBe(95)
    expect(clampSeekSeconds(999, 180)).toBe(180)
    expect(clampSeekSeconds(10, null)).toBeNull()
    expect(clampSeekSeconds(10, 0)).toBeNull()
  })

  it('resolves the active synced lyric line for the current playback position', () => {
    const lines = [
      { timeMs: 5_000, text: 'First' },
      { timeMs: 12_500, text: 'Second' },
      { timeMs: 25_000, text: 'Third' },
    ]
    expect(findActiveLyricIndex(lines, 2)).toBe(-1)
    expect(findActiveLyricIndex(lines, 5)).toBe(0)
    expect(findActiveLyricIndex(lines, 14.2)).toBe(1)
    expect(findActiveLyricIndex(lines, 40)).toBe(2)
    expect(findActiveLyricIndex([{ timeMs: null, text: 'Unsynced' }], 10)).toBe(-1)
  })
})
