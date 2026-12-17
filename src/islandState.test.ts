import { describe, expect, it } from 'vitest'
import { activityFor, hudDuration, islandState, lowQuota, screenFor, tabTarget } from './islandState'
import type { AgentUsage } from './native'

describe('desktop presentation', () => {
  it('preserves the highest priority state in every combination', () => {
    for (let mask = 0; mask < 16; mask++) {
      const state = islandState({ detail: !!(mask & 8), expanded: !!(mask & 4), hud: !!(mask & 2), activity: !!(mask & 1) })
      expect(state).toBe(mask >= 8 ? 'detail' : mask >= 4 ? 'expanded' : mask >= 2 ? 'hud' : mask ? 'activity' : 'silent')
    }
    expect(hudDuration(false, false)).toBe(1600)
    expect(hudDuration(false, true)).toBe(2800)
    expect(hudDuration(true, true)).toBe(2200)
  })

  it('orders concurrent activities and treats unknown quotas as absent', () => {
    expect(activityFor(true, true, true, true, 'weather', true, true)).toBe('weather')
    expect(activityFor(true, true, true, true, null, true, true)).toBe('media')
    expect(activityFor(true, true, true, true, 'agent', true)).toBe('quota')
    expect(activityFor(false, true, true, true, 'agent')).toBe('agent')
    expect(activityFor(true, true, true, true)).toBe('alert')
    expect(activityFor(false, true, true, true)).toBe('media')
    expect(activityFor(false, false, true, true)).toBe('agent')
    expect(activityFor(false, false, false, true)).toBe('load')
    expect(activityFor(false, false, false, false)).toBeNull()
    const agent = { primaryQuota: null, secondaryQuota: null } as AgentUsage
    expect(lowQuota([agent])).toBeUndefined()
    const quota = { expiresAtMs: 100, remainingPercent: 25, label: '', usedPercent: 75, resetAtMs: null, resetLabel: null }
    expect(lowQuota([{ ...agent, secondaryQuota: quota }])?.quota).toEqual(quota)
    expect(lowQuota([{ ...agent, primaryQuota: { ...quota, remainingPercent: 0 }, secondaryQuota: quota }])?.quota.remainingPercent).toBe(0)
  })

  it('maps screens and wraps keyboard tab targets', () => {
    expect(screenFor('mac_top', 178)).toBe('mac_notch')
    expect(screenFor('mac_top', 0)).toBe('mac_external')
    for (const mode of ['x11', 'layer_shell', 'win32', 'floating_window'] as const) {
      expect(screenFor(mode, 0)).toBe('float_pill')
    }
    expect(tabTarget('Home', 2, 4)).toBe(0)
    expect(tabTarget('End', 2, 4)).toBe(3)
    expect(tabTarget('ArrowLeft', 0, 4)).toBe(3)
    expect(tabTarget('ArrowRight', 3, 4)).toBe(0)
    expect(tabTarget('Enter', 0, 4)).toBeNull()
  })
})
