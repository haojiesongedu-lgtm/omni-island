import { expect, it } from 'vitest'
import { deviceChanges } from './deviceChanges'
import { compactActivities } from './islandState'
import { activities, parsePreferences } from './interaction'

const first = { percent: 0, charging: false, bluetooth: ['a', 'b'] }
it('establishes a silent baseline on startup, resume and unknown samples', () => {
  expect(deviceChanges(null, first)).toEqual([])
  expect(deviceChanges(first, { ...first, bluetooth: ['b', 'a'] })).toEqual([])
  const missing = { percent: null, charging: null, bluetooth: null }
  expect(deviceChanges(first, missing)).toEqual([])
  expect(deviceChanges(missing, first)).toEqual([])
  expect(deviceChanges(first, { ...first, percent: 255 })).toEqual([])
})

it('coalesces simultaneous changes and detects equal-size device swaps', () => {
  const next = { percent: 1, charging: true, bluetooth: ['a', 'c'] }
  expect(deviceChanges(first, next)).toEqual(['charging', 'disconnected', 'connected'])
  expect(deviceChanges(next, next)).toEqual([])
  expect(deviceChanges(next, { ...next, charging: false })).toEqual(['stopped'])
  expect(deviceChanges(first, { ...first, percent: 1 })).toEqual(['battery'])
})

it('keeps legacy layout by default, repairs duplicates and respects DND in both slots', () => {
  const legacy = parsePreferences('{"compactDisplay":"agents","dualActivity":false}')
  expect(legacy).toMatchObject({ compactDisplay: 'agents', dualActivity: false, sidePlayer: 'left',
    compactLyrics: false, deviceHud: false, activityOrder: [] })
  const settings = parsePreferences(JSON.stringify({ ...legacy, sidePlayer: 'right', compactLyrics: true,
    activityOrder: ['alert', 'quota', 'quota', 'missing', 'load'] }))
  expect(settings.activityOrder).toEqual(['alert', 'quota', 'load', 'media', 'agent', 'weather'])
  expect(parsePreferences(JSON.stringify(settings))).toEqual(settings)
  expect(parsePreferences('{"activityOrder":[null]}').activityOrder).toEqual([])
  const input = { dual: true, order: settings.activityOrder, dnd: false, playing: true,
    alert: true, low: true, pin: null, agent: true, load: true }
  expect(compactActivities(input)).toMatchObject({ primary: 'alert', secondary: 'quota', quotaBadge: true })
  expect(compactActivities({ ...input, dnd: true })).toMatchObject({ primary: 'load', secondary: 'media', quotaBadge: false, noticeBadge: false })
  expect(compactActivities({ ...input, dual: false }).secondary).toBeUndefined()
  expect(new Set(settings.activityOrder).size).toBe(activities.length)
})
