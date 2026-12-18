import { describe, expect, it } from 'vitest'
import { compactActivities, islandShortcut, activityFor, hudDuration, islandState, lowQuota, screenFor, tabTarget } from './islandState'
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

  it('excludes only the visible agent, account and window before ranking badges', () => {
    const primaryQuota = { label: '5h', remainingPercent: 10, resetAtMs: 200 }
    const pinned = { id: 'a', quotaScope: 'one', primaryQuota } as AgentUsage
    expect(lowQuota([pinned], pinned)).toBeUndefined()
    const secondaryQuota = { ...pinned.primaryQuota!, label: 'week', remainingPercent: 25 }
    expect(lowQuota([{ ...pinned, secondaryQuota }], pinned)?.quota).toBe(secondaryQuota)
    for (const other of [{ ...pinned, id: 'b' }, { ...pinned, quotaScope: 'two' }]) {
      expect(lowQuota([pinned, other], pinned)?.agent).toBe(other)
    }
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

describe('desktop activity controls', () => {
  const input = { dual: true, dnd: false, playing: true, low: true, alert: true, agent: true, load: true, pin: null }
  it('keeps playback and pins stable while collecting independent alerts', () => {
    expect(compactActivities(input)).toEqual({ primary: 'media', quotaBadge: true, noticeBadge: true })
    expect(compactActivities({ ...input, pin: 'weather' }).primary).toBe('weather')
    expect(compactActivities({ ...input, pin: 'agent' }).quotaBadge).toBe(true)
    expect(compactActivities({ ...input, dnd: true })).toEqual({ primary: 'media', quotaBadge: false, noticeBadge: false })
    expect(compactActivities({ ...input, dual: false })).toEqual({ primary: 'quota', quotaBadge: false, noticeBadge: false })
    expect(compactActivities({ ...input, playing: false, agent: false, load: false, dnd: true }).primary).toBeNull()
  })
  it('leaves shortcuts to editors, composing text and operating system commands', () => {
    for (const key of ['S', 'd', 'ArrowLeft', 'ArrowRight', ' ']) {
      const event = { key, keyCode: 0, altKey: false, ctrlKey: false, metaKey: false, isComposing: false }
      expect(islandShortcut(event, false)).toBeTruthy()
      expect(islandShortcut(event, true)).toBeNull()
      expect(islandShortcut({ ...event, keyCode: 229 }, false)).toBeNull()
      for (const modifier of ['altKey', 'metaKey', 'ctrlKey', 'isComposing']) {
        expect(islandShortcut({ ...event, [modifier]: true }, false)).toBeNull()
      }
    }
  })
})
