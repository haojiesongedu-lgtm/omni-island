import { useMemo, useState } from 'react'
import { dateKey, pad } from './calendarDates'
import type { CalendarReminderInput } from './calendarDates'

export type Todo = { id: string; title: string; due: number; lead: number; done: boolean }
type Plan = { todos: Todo[]; focus: number | null }
export type Target = { source: 'todo' | 'event' | 'focus'; key: string; time: number; title: string }
export type Alarm = Target & { id: string; at: number }
const key = 'omni.planner.v1'
const minute = 60000

export function localDue(day: string, time: string, original?: number) {
  const matches = (d: Date) => dateKey(d) === day && pad(d.getHours()) + ':' + pad(d.getMinutes()) === time
  // Preserve the second occurrence of an ambiguous wall time when editing its title.
  if (original != null && matches(new Date(original))) return original
  const d = new Date(day + 'T' + time)
  return matches(d) ? d.getTime() : NaN
}

export function schedule(plan: Plan, events: CalendarReminderInput[], authorized: boolean) {
  const alarms: Alarm[] = []
  function add(item: Target, lead: number, due: boolean) {
    const push = (at: number) => alarms.push({ ...item, at, id: JSON.stringify([item.source, item.key, item.time, at]) })
    if (lead > 0) push(item.time - lead * minute)
    if (due) push(item.time)
  }
  for (const task of plan.todos) {
    if (!task.done) add({ source: 'todo', key: task.id, time: task.due, title: task.title }, task.lead, true)
  }
  if (authorized) for (const ev of events) {
    if (!ev.id || ev.allDay || ev.reminderMinutes === null) continue
    const lead = ev.reminderMinutes === undefined ? 15 : ev.reminderMinutes ?? 0
    add({ source: 'event', key: ev.id, time: ev.startMs, title: ev.title }, lead, !lead)
  }
  if (plan.focus) add({ source: 'focus', key: 'focus', time: plan.focus, title: '' }, 0, true)
  return alarms.sort((a, b) => a.at - b.at)
}

export function collect(alarms: Alarm[], seen: Map<string, number>, now: number, muted: boolean, verifiedAt = now, silentThrough = 0) {
  const batch = []
  for (const alarm of alarms) {
    // After sleep, wait for a post-deadline calendar read before surfacing
    // an event that might have been cancelled or lost authorization.
    if (alarm.source === 'event' && verifiedAt < alarm.at) continue
    const age = now - alarm.at
    if (age < 0 || age >= 86400000 || seen.has(alarm.id)) continue
    seen.set(alarm.id, alarm.at)
    if (alarm.at < alarm.time && now >= alarm.time && alarm.source === 'todo') continue
    batch.unshift({ ...alarm, value: alarm.title, read: muted || alarm.at <= silentThrough || age > 2 * minute })
  }
  return batch
}

export function loadPlan(): Plan {
  try {
    const data = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(data?.todos) && data.todos.every((x: Todo) => typeof x?.id === 'string'
      && typeof x.title === 'string' && Number.isFinite(x.due) && Number.isFinite(x.lead)
      && typeof x.done === 'boolean')) return { todos: data.todos, focus: Number.isFinite(data.focus) ? data.focus : null }
  } catch { /* unavailable storage */ }
  return { todos: [], focus: null }
}

export function usePlanner(events: CalendarReminderInput[] | undefined, authorized: boolean, now: number) {
  const [plan, set] = useState(loadPlan)
  const [target, locate] = useState<Target>()
  const [failed, fail] = useState(false)
  function save(next: Plan) {
    try { localStorage.setItem(key, JSON.stringify(next)) }
    catch { fail(true); return false }
    fail(false)
    set(next)
    return true
  }
  const alarms = useMemo(() => schedule(plan, events ?? [], authorized), [plan, events, authorized])
  const next = useMemo(() => {
    const items: Target[] = [...alarms]
    if (authorized) for (const ev of events ?? []) {
      if (!ev.allDay && ev.reminderMinutes === null) {
        items.push({ source: 'event', key: ev.id, time: ev.startMs, title: ev.title })
      }
    }
    return items.filter(a => a.time > now).sort((a,b) => a.time - b.time)[0]
  }, [alarms, now, authorized, events])
  return { ...plan, now, failed, alarms, next, target, locate,
    update: (id: string, task?: Todo) => save({ ...plan, todos: [
      ...plan.todos.filter(t => t.id !== id), ...(task ? [task] : []),
    ].sort((a,b) => a.due - b.due) }),
    toggleFocus: () => save({ ...plan, focus: plan.focus && plan.focus > Date.now() ? null : Date.now() + 25 * minute }),
  }
}
export type Planner = ReturnType<typeof usePlanner>

// EventKit does not round-trip the app's reminder preference. Keep only the
// occurrence key and minutes locally, without writing system alarms or titles.
const leadKey = 'omni.event-leads.v1'
type Lead = [string, number, number | null]
export function eventLeads(): Lead[] {
  try {
    const data = JSON.parse(localStorage.getItem(leadKey) || '[]')
    return data.filter(([id, time, lead]: Lead) => typeof id === 'string' && Number.isFinite(time)
      && (lead === null || Number.isFinite(lead)))
  } catch { return [] }
}

export function rememberLead(id: string, time?: number, lead?: number | null) {
  const rows = eventLeads().filter(row => row[0] !== id || (time != null && row[1] !== time))
  if (time != null && lead !== undefined) rows.push([id, time, lead])
  try { localStorage.setItem(leadKey, JSON.stringify(rows.slice(-512))) }
  catch { /* System event is already saved. */ }
}
