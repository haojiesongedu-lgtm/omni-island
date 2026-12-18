import { expect, it, vi } from 'vitest'
import { dateKey, buildMonthGrid, buildWeekGrid } from './calendarDates'
import { collect, localDue, schedule, loadPlan, rememberLead, eventLeads } from './planner'

const due = Date.parse('2024-01-01T00:05:00Z')
const task = { id: '1', title: 'Sample', due, done: false, lead: 15 }
const event = { id: '1', startMs: due, endMs: due + 3600000, allDay: false, title: task.title }
const plan = { todos: [task], focus: due }
const before = due - 900000

it('uses local calendar days across leap dates, month and year boundaries', () => {
  for (const day of ['2024-02-29', '2024-03-01', '2024-12-31', '2025-01-01']) {
    const time = localDue(day, '00:05')
    const d = new Date(time)
    expect(dateKey(d)).toBe(day)
    expect(buildWeekGrid(day).cells.some(cell => cell.key === day)).toBe(true)
    expect(buildMonthGrid(d.getFullYear(), d.getMonth()).cells.some(cell => cell.key === day)).toBe(true)
    expect(dateKey(new Date(time - 900000))).not.toBe(day)
  }
  expect(localDue('2023-02-29', '12:00')).toBeNaN()
})

it('groups a fixed instant by current timezone and preserves repeated hours', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const instant = Date.parse('2024-12-31T17:00:00Z')
  const expected = ['Asia/Shanghai', 'Pacific/Kiritimati'].includes(zone)
  if (['Asia/Shanghai','Pacific/Kiritimati','America/New_York','Asia/Calcutta','Asia/Kolkata'].includes(zone)) {
    expect(dateKey(new Date(instant))).toBe(expected ? '2025-01-01' : '2024-12-31')
  }
  if (zone === 'America/New_York') {
    expect(localDue('2024-03-10', '02:30')).toBeNaN()
    const second = Date.parse('2024-11-03T01:30:00-05:00')
    expect(localDue('2024-11-03', '01:30')).toBe(second - 3600000)
    expect(localDue('2024-11-03', '01:30', second)).toBe(second)
  }
})

it('deduplicates by source, id and occurrence across restart and sleep', () => {
  const alarms = schedule(plan, [event, event, { ...event, id: '2' }], true)
  const seen = new Map<string, number>()
  expect(collect(alarms, seen, before - 1, false)).toHaveLength(0)
  const first = collect(alarms, seen, before, true)
  expect(first).toHaveLength(3)
  expect(first.every(n => n.read)).toBe(true)
  const restored = new Map<string, number>(JSON.parse(JSON.stringify([...seen])))
  expect(collect(alarms, restored, before, false)).toHaveLength(0)
  expect(collect(alarms, restored, due, false).map(a => a.source).sort()).toEqual(['focus','todo'])
  expect(collect(alarms, restored, due + 600000, false)).toHaveLength(0)
  expect(collect(alarms, new Map(), due + 600000, false).every(n => n.read)).toBe(true)
})

it('invalidates edited, completed, cancelled and unauthorized occurrences independently', () => {
  const alarms = schedule(plan, [event], true)
  const changed = schedule({ todos: [{ ...task, due: due + 3600000 }], focus: null }, [event], false)
  expect(changed.every(a => a.source === 'todo' && !alarms.some(old => old.id === a.id))).toBe(true)
  expect(schedule({ todos: [{ ...task, done: true }], focus: null }, [event], false)).toEqual([])
  expect(schedule({ todos: [], focus: null }, [], true)).toEqual([])
  expect(schedule(plan, [event], false).map(a => a.source)).toEqual(['todo','todo','focus'])
})

it('requires a fresh authorized snapshot after wake and respects suppressed alerts', () => {
  const seen = new Map<string, number>()
  const empty = { todos: [], focus: null }
  const alarms = schedule(empty, [event], true)
  expect(collect(alarms, seen, before, false, before - 1)).toEqual([])
  expect(collect(schedule(empty, [event], false), seen, before, false)).toEqual([])
  expect(collect(alarms, seen, before, false, before)).toHaveLength(1)
  expect(schedule(empty, [{ ...event, reminderMinutes: null }], true)).toEqual([])
})

it('restores local tasks and focus without modifying calendar data or other occurrences', () => {
  const storage = new Map([['omni.planner.v1', JSON.stringify(plan)]])
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k),
    setItem: (k: string, v: string) => storage.set(k, v),
  })
  try {
    rememberLead('a', due, 5)
    rememberLead('a', due + 1, 15)
    rememberLead('a', due, null)
    expect(eventLeads()).toEqual([['a', due + 1, 15], ['a', due, null]])
    rememberLead('a')
    expect(eventLeads()).toEqual([])
    expect(loadPlan()).toEqual(plan)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps an alarm silent when authorization refresh finishes after quiet mode', () => {
  const alarms = schedule({ todos: [], focus: null }, [event], true)
  const seen = new Map<string, number>()
  expect(collect(alarms, seen, before, true, before - 1)).toEqual([])
  expect(collect(alarms, seen, before + 1, false, before + 1, before)[0]?.read).toBe(true)
  expect(collect(alarms, seen, before + 2, false)).toEqual([])
})
