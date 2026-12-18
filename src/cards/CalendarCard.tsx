import { useEffect, useMemo, useState } from 'react'
import { localDue } from '../planner'
import type { Planner, Todo } from '../planner'
import { CalendarAccess } from '../CalendarAccess'
import { useCalendar } from '../calendar'
import type { CalendarSyncState } from '../calendar'
import {
  buildMonthGrid,
  buildWeekGrid,
  computeUpcomingReminders,
  dateKey,
  eventOnDay,
  formatReminderCountdown,
  localDayRange,
  pad,
  parseDateKey,
  stepWeek,
} from '../calendarDates'
import { Icon } from '../icons'
import type { createTranslator, TranslationKey } from '../i18n'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { CalendarEventItem } from '../native'
import './calendar-weather.css'

export type CalendarViewMode = 'month' | 'week'

type CalendarEventWithReminder = CalendarEventItem & {
  reminderMinutes?: number | null
}

function toLocalTimeStr(ms: number) {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const WEEKDAY_KEYS: TranslationKey[] = [
  'calendar.weekday.mon',
  'calendar.weekday.tue',
  'calendar.weekday.wed',
  'calendar.weekday.thu',
  'calendar.weekday.fri',
  'calendar.weekday.sat',
  'calendar.weekday.sun',
]

interface DraftState {
  task?: Todo | true
  id?: string
  title: string
  date: string
  startTime: string
  endTime: string
  allDay: boolean
  calendarId: string
  location: string
  reminderMinutes: number | null
}

export function formatSyncPill(
  syncState: CalendarSyncState,
  nativeSync: boolean,
  lastSyncedAt: number | null,
  t: ReturnType<typeof createTranslator>,
) {
  if (syncState === 'syncing') return t('calendar.sync.syncing')
  if (syncState === 'permission_required') return t('calendar.sync.permissionRequired')
  if (syncState === 'error') return t('calendar.sync.error')
  const base = nativeSync ? t('calendar.source.mac') : t('calendar.sync.local')
  if (lastSyncedAt) {
    return `${base} · ${toLocalTimeStr(lastSyncedAt)}`
  }
  return base
}

export function CalendarCard({ active, notify, onEditingChange, planner }: {
  planner: Planner
  active: boolean
  notify: (msg: string) => void
  onEditingChange?: (editing: boolean) => void
}) {
  const { locale, t } = useI18n()
  const today = new Date()
  const todayKey = dateKey(today)

  const [viewMode, setViewMode] = useState<CalendarViewMode>('month')
  const [cursorMonth, setCursorMonth] = useState(() => ({ year: today.getFullYear(), month: today.getMonth() }))
  const [selectedDay, setSelectedDay] = useState(todayKey)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const [dismissedReminders, setDismissedReminders] = useState<string[]>([])
  const nowMs = planner.now

  const zoneOffset = today.getTimezoneOffset()
  const monthGrid = useMemo(() => buildMonthGrid(cursorMonth.year, cursorMonth.month), [cursorMonth, zoneOffset])
  const weekGrid = useMemo(() => buildWeekGrid(selectedDay), [selectedDay, zoneOffset])
  const activeRange = viewMode === 'month' ? monthGrid.range : weekGrid.range

  const calendar = useCalendar(activeRange, active)
  const { status, loading, syncState, lastSyncedAt, refresh, saveEvent, deleteEvent } = calendar
  const canEdit = !native || status?.permission === 'authorized'
  const editing = active && draft !== null && (canEdit || !!draft.task)
  useEffect(() => {
    onEditingChange?.(editing)
    return () => onEditingChange?.(false)
  }, [editing, onEditingChange])
  const permission = status?.permission
  useEffect(() => {
    if (permission && permission !== 'authorized') setDraft(d => d?.task ? d : null)
  }, [permission])

  const events = (canEdit ? status?.events ?? [] : []) as CalendarEventWithReminder[]
  const dayEvents = events.filter(ev => eventOnDay(ev, selectedDay))
  const reminders = useMemo(
    () => computeUpcomingReminders(events, nowMs, 15).filter(r => !dismissedReminders.includes(`${r.id}:${r.startMs}`)),
    [events, nowMs, dismissedReminders],
  )
  const topReminder = reminders[0]

  const tasks = planner.todos.filter(task => task.due >= activeRange.startMs && task.due < activeRange.endMs)
  const tasksOn = (day: string) => tasks.filter(task => dateKey(new Date(task.due)) === day)
  const dayTasks = tasksOn(selectedDay)
  const target = planner.target
  useEffect(() => {
    if (!active || !target) return
    selectDateKey(dateKey(new Date(target.time)))
  }, [active, target])
  useEffect(() => {
    if (!active || !target || selectedDay !== dateKey(new Date(target.time))) return
    const node = document.querySelector<HTMLElement>('#panel-calendar [data-locate]')
    if (node || (!loading && (target.source !== 'event' || (status && !canEdit)))) {
      node?.focus()
      planner.locate(undefined)
    }
  }, [active, selectedDay, target, status, loading, canEdit])
  const running = planner.focus && planner.focus > planner.now

  const writableCalendars = (status?.calendars ?? []).filter(c => c.writable)
  const defaultCalId = (writableCalendars.find(c => c.isDefault) ?? writableCalendars[0])?.id ?? ''

  function selectDateKey(key: string) {
    setSelectedDay(key)
    const parsed = parseDateKey(key)
    setCursorMonth({ year: parsed.getFullYear(), month: parsed.getMonth() })
    setDraft(null)
  }

  function stepMonth(delta: number) {
    const next = new Date(cursorMonth.year, cursorMonth.month + delta, 1)
    setCursorMonth({ year: next.getFullYear(), month: next.getMonth() })
    setSelectedDay(dateKey(next))
    setDraft(null)
  }

  function stepCalendarWeek(delta: number) {
    selectDateKey(stepWeek(selectedDay, delta))
  }

  function openNew(task?: Todo | true) {
    const nextHour = new Date()
    nextHour.setMinutes(0, 0, 0)
    nextHour.setHours(nextHour.getHours() + 1)
    const endHour = new Date(nextHour.getTime() + 3600 * 1000)
    setDraft({
      task,
      title: task && task !== true ? task.title : '',
      date: task === true && selectedDay === todayKey ? dateKey(nextHour) : selectedDay,
      startTime: toLocalTimeStr(task && task !== true ? task.due : nextHour.getTime()),
      endTime: toLocalTimeStr(endHour.getTime()),
      allDay: false,
      calendarId: defaultCalId,
      location: '',
      reminderMinutes: task && task !== true ? task.lead || null : 15,
    })
  }

  function openEdit(ev: CalendarEventWithReminder) {
    setDraft({
      id: ev.id,
      title: ev.title,
      date: dateKey(new Date(ev.startMs)),
      startTime: toLocalTimeStr(ev.startMs),
      endTime: toLocalTimeStr(ev.endMs),
      allDay: ev.allDay,
      calendarId: ev.calendarId || defaultCalId,
      location: ev.location,
      reminderMinutes: ev.reminderMinutes === undefined ? 15 : ev.reminderMinutes,
    })
  }

  async function submitDraft() {
    if (!draft) return
    const title = draft.title.trim()
    if (!title) {
      notify(t('calendar.notify.titleRequired'))
      return
    }
    if (draft.task) {
      const old = draft.task === true ? undefined : draft.task
      const due = localDue(draft.date, draft.startTime, old?.due)
      if (!Number.isFinite(due)) return notify(t('calendar.notify.invalidDate'))
      const id = old?.id ?? crypto.randomUUID()
      if (planner.update(id, { id, title, due, done: old?.done ?? false, lead: draft.reminderMinutes ?? 0 })) {
        selectDateKey(draft.date)
        planner.locate({ source: 'todo', key: id, title, time: due })
      }
      return
    }
    const allDayRange = localDayRange(new Date(`${draft.date}T12:00:00`))
    const startMs = draft.allDay
      ? allDayRange.startMs
      : new Date(`${draft.date}T${draft.startTime}:00`).getTime()
    let endMs = draft.allDay
      ? allDayRange.endMs
      : new Date(`${draft.date}T${draft.endTime}:00`).getTime()
    if (!Number.isFinite(startMs)) {
      notify(t('calendar.notify.invalidDate'))
      return
    }
    if (!Number.isFinite(endMs) || endMs <= startMs) {
      endMs = startMs + 3600 * 1000
    }
    setSaving(true)
    try {
      await saveEvent({
        id: draft.id,
        title,
        location: draft.location.trim() || undefined,
        calendarId: draft.calendarId || undefined,
        startMs,
        endMs,
        allDay: draft.allDay,
        reminderMinutes: draft.allDay ? null : draft.reminderMinutes,
      })
      selectDateKey(draft.date)
      notify(status?.nativeSync ? t('calendar.notify.syncedMac') : t('calendar.notify.savedLocal'))
    } catch (err) {
      notify(message(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(id: string) {
    setSaving(true)
    try {
      await deleteEvent(id)
      setDraft(null)
      notify(status?.nativeSync ? t('calendar.notify.deletedMac') : t('calendar.notify.deletedLocal'))
    } catch (err) {
      notify(message(err))
    } finally {
      setSaving(false)
    }
  }

  const [, mStr, dStr] = selectedDay.split('-')
  const selectedLabel = selectedDay === todayKey
    ? t('calendar.day.labelToday', { month: Number(mStr), day: Number(dStr) })
    : t('calendar.day.label', { month: Number(mStr), day: Number(dStr) })

  const weekSpanLabel = `${weekGrid.startDate.getMonth() + 1}/${weekGrid.startDate.getDate()} – ${weekGrid.endDate.getMonth() + 1}/${weekGrid.endDate.getDate()}`
  const syncLabel = formatSyncPill(syncState, Boolean(status?.nativeSync), lastSyncedAt, t)

  return <div className="planner-split">
    {/* Left Column: Month / Week Calendar Switcher */}
    <div className="month-panel">
      <div className="month-head">
        <strong>
          {viewMode === 'month'
            ? t('calendar.month.label', { year: cursorMonth.year, month: cursorMonth.month + 1 })
            : weekSpanLabel}
        </strong>
        <div className="month-nav">
          <div className="cal-view-switch" role="group" aria-label={t('calendar.view.label')}>
            <button className={viewMode === 'month' ? 'active' : ''} aria-pressed={viewMode === 'month'}
              onClick={() => setViewMode('month')}>{t('calendar.view.month')}</button>
            <button className={viewMode === 'week' ? 'active' : ''} aria-pressed={viewMode === 'week'}
              onClick={() => setViewMode('week')}>{t('calendar.view.week')}</button>
          </div>
          <button className="month-btn" title={t('calendar.month.todayTitle')} onClick={() => selectDateKey(todayKey)}>
            {t('calendar.month.today')}
          </button>
          <button className="month-btn" title={viewMode === 'month' ? t('calendar.month.prev') : t('calendar.week.prev')}
            onClick={() => viewMode === 'month' ? stepMonth(-1) : stepCalendarWeek(-1)}>‹</button>
          <button className="month-btn" title={viewMode === 'month' ? t('calendar.month.next') : t('calendar.week.next')}
            onClick={() => viewMode === 'month' ? stepMonth(1) : stepCalendarWeek(1)}>›</button>
        </div>
      </div>

      {viewMode === 'month' ? <>
        <div className="month-weekdays">
          {WEEKDAY_KEYS.map(key => <span key={key}>{t(key)}</span>)}
        </div>

        <div className="month-grid">
          {monthGrid.cells.map(cell => {
            const hasEv = tasksOn(cell.key).length > 0 || events.some(ev => eventOnDay(ev, cell.key))
            const isToday = cell.key === todayKey
            const isSel = cell.key === selectedDay
            return <button key={cell.key}
              className={`day-cell ${cell.inMonth ? '' : 'dim'} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}`}
              onClick={() => { setSelectedDay(cell.key); setDraft(null) }}>
              <span>{cell.date.getDate()}</span>
              {hasEv && <i className="day-dot" />}
            </button>
          })}
        </div>
      </> : <>
        <div className="week-strip" role="list" aria-label={t('calendar.week.daysLabel')}>
          {weekGrid.cells.map((cell, idx) => {
            const count = tasksOn(cell.key).length + events.filter(ev => eventOnDay(ev, cell.key)).length
            const isToday = cell.key === todayKey
            const isSel = cell.key === selectedDay
            return <button key={cell.key}
              className={`week-day-btn ${cell.inMonth ? '' : 'dim'} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}`}
              aria-pressed={isSel}
              onClick={() => selectDateKey(cell.key)}>
              <span className="week-day-name">{t(WEEKDAY_KEYS[idx] ?? 'calendar.weekday.mon')}</span>
              <span className="week-day-num">{cell.date.getDate()}</span>
              {count > 0 && <span className="week-day-count">{count}</span>}
            </button>
          })}
        </div>
        <div className="week-range-note">
          <span>{t('calendar.week.count', { count: events.length + tasks.length })}</span>
          <span>{weekGrid.startDate.getFullYear()}</span>
        </div>
      </>}
    </div>

    {/* Right Column: Selected Day Agenda, Reminders & Inline Editor */}
    <div className="agenda-panel">
      {planner.failed && <span role="alert">{t('plan.failed')}</span>}
      {draft ? <div className="cal-editor">
        <div className="cal-editor-head">
          <strong>{draft.task ? t('plan.local') : draft.id ? t('calendar.editor.edit') : t('calendar.editor.new')}</strong>
          <button data-close-editor disabled={saving} className="icon-btn" onClick={() => setDraft(null)} title={t('calendar.editor.cancel')}>
            <Icon name="close" size={13} />
          </button>
        </div>
        <div className="cal-editor-grid">
          <input className="island-input span2" placeholder={t('calendar.editor.titlePlaceholder')}
            value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} autoFocus />
          <input className="island-input" type="date" aria-label={selectedLabel} value={draft.date}
            onChange={e => setDraft({ ...draft, date: e.target.value })} />
          <div className="cal-time-pair">
            <input className="island-input" type="time" aria-label={draft.task ? t('plan.due') : undefined} disabled={draft.allDay} value={draft.startTime}
              onChange={e => setDraft({ ...draft, startTime: e.target.value })} />
            {!draft.task && <><span>–</span>
            <input className="island-input" type="time" disabled={draft.allDay} value={draft.endTime}
              onChange={e => setDraft({ ...draft, endTime: e.target.value })} /></>}
          </div>
          {!draft.task && writableCalendars.length > 0 && <select className="island-input" value={draft.calendarId}
            onChange={e => setDraft({ ...draft, calendarId: e.target.value })}>
            {writableCalendars.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>}
          <select className="island-input" aria-label={t(draft.task ? 'plan.lead' : 'calendar.reminder.label')} disabled={draft.allDay}
            value={draft.reminderMinutes === null ? 'none' : String(draft.reminderMinutes)}
            onChange={e => setDraft({ ...draft, reminderMinutes: e.target.value === 'none' ? null : Number(e.target.value) })}>
            <option value="none">{t(draft.task ? 'plan.dueOnly' : 'calendar.reminder.none')}</option>
            <option value="5">{t('calendar.reminder.before', { minutes: 5 })}</option>
            <option value="15">{t('calendar.reminder.before', { minutes: 15 })}</option>
            <option value="30">{t('calendar.reminder.before', { minutes: 30 })}</option>
          </select>
          {draft.task ? <span>{t('plan.due')}</span> : <label className="cal-allday">
            <input type="checkbox" checked={draft.allDay}
              onChange={e => setDraft({ ...draft, allDay: e.target.checked })} />
            <span>{t('calendar.allDay')}</span>
          </label>}
        </div>
        <div className="cal-editor-foot">
          {draft.task && draft.task !== true && <button className="pill-btn small danger" onClick={() => {
            if (draft.task && draft.task !== true && planner.update(draft.task.id)) setDraft(null)
          }}>{t('calendar.editor.delete')}</button>}
          {draft.id && <button className="pill-btn small danger" disabled={saving}
            onClick={() => void handleDelete(draft.id!)}>{t('calendar.editor.delete')}</button>}
          <div className="cal-editor-right">
            <button className="pill-btn small" disabled={saving} onClick={() => setDraft(null)}>{t('calendar.editor.cancel')}</button>
            <button className="pill-btn small primary" disabled={saving} onClick={() => void submitDraft()}>
              {saving ? t('calendar.editor.saving') : t('calendar.editor.save')}
            </button>
          </div>
        </div>
      </div> : <>
        <div className="agenda-head">
          <div className="agenda-title-wrap">
            <strong>{selectedLabel}</strong>
            <span className={`cal-sync-pill ${syncState}`} title={calendar.error || syncLabel}>
              <i className="cal-sync-dot" aria-hidden="true" />
              {syncLabel}
            </span>
          </div>
          <div className="cal-toolbar-actions">
            <button className="pill-btn small primary" onClick={() => openNew(true)}>+ {t('plan.todo')}</button>
            {canEdit && <button className="pill-btn small" onClick={() => openNew()}>{t('calendar.agenda.add')}</button>}
            <button className="icon-btn" title={t('calendar.agenda.refresh')} aria-label={t('calendar.agenda.refresh')} onClick={() => void refresh()}>
              <Icon name="refresh" size={13} />
            </button>
          </div>
        </div>

        <button className="pill-btn small" data-locate={target?.source === 'focus' || undefined}
          onClick={planner.toggleFocus}>{running ? t('plan.cancel') + ' · ' + Math.ceil((planner.focus! - planner.now) / 60000) + ' min'
          : t('plan.focus') + ' · 25 min'}</button>
        {topReminder && <div className={`cal-reminder-banner ${topReminder.status === 'in_progress' ? 'live' : ''}`} role="status">
          <div className="cal-reminder-text">
            <span className="cal-reminder-badge">
              {formatReminderCountdown(topReminder.diffMs, topReminder.status, locale)}
            </span>
            <strong title={topReminder.title}>{topReminder.title}</strong>
          </div>
          <button className="reminder-dismiss" aria-label={t('calendar.reminder.dismiss')}
            onClick={() => setDismissedReminders(prev => [...prev, `${topReminder.id}:${topReminder.startMs}`])}>×</button>
        </div>}

        <div className="agenda-list">
          {dayTasks.map(task => <div className="agenda-row" key={task.id}>
            <span className="agenda-time">{toLocalTimeStr(task.due)}</span>
            <input type="checkbox" checked={task.done} aria-label={t(task.done ? 'plan.restore' : 'plan.complete') + ' ' + task.title}
              onChange={() => planner.update(task.id, { ...task, done: !task.done })} />
            <button className="agenda-info" data-locate={target?.source === 'todo' && target.key === task.id || undefined}
              onClick={() => openNew(task)}>
              <strong>{task.done ? <s>{task.title}</s> : task.title}</strong>
              <span>{t('plan.local')} · {task.lead ? t('calendar.reminder.before', { minutes: task.lead }) : t('plan.due')}</span>
            </button>
          </div>)}
          {!canEdit && <div><CalendarAccess calendar={calendar} /></div>}
          {dayEvents.length === 0 && !dayTasks.length && canEdit ? <p className="empty-note">
            {loading ? t('calendar.agenda.loading') : t('calendar.agenda.empty')}
          </p> : dayEvents.map(ev => <div className="agenda-row" tabIndex={-1}
            data-locate={target?.source === 'event' && target.key === ev.id && target.time === ev.startMs || undefined}
            key={`${ev.id}-${ev.startMs}`}>
            <span className="agenda-time">{ev.allDay ? t('calendar.allDay') : toLocalTimeStr(ev.startMs)}</span>
            <i className="agenda-bar" style={{ background: ev.calendarColor }} />
            <div className="agenda-info">
              <strong>{ev.title}</strong>
              <span>{ev.calendarTitle}{ev.location ? ` · ${ev.location}` : ''}</span>
            </div>
            {ev.writable && <button className="icon-btn" title={t('calendar.editor.edit')} onClick={() => openEdit(ev)}>
              <Icon name="edit" size={12} />
            </button>}
          </div>)}
        </div>
      </>}
    </div>
  </div>
}

export function CalendarCompanion({ calendar, onOpen }: {
  calendar: ReturnType<typeof useCalendar>
  onOpen: () => void
}) {
  const { locale, t } = useI18n()
  const { status } = calendar
  const todayKey = dateKey(new Date())
  const events = (status?.events ?? []) as CalendarEventWithReminder[]
  const upcoming = events.filter(ev => eventOnDay(ev, todayKey)).slice(0, 2)
  const nextReminder = computeUpcomingReminders(events, Date.now(), 15)[0]
  return <button className="companion-card" onClick={onOpen} aria-label={t('calendar.companion.open')}>
    <div className="companion-head">
      <Icon name="calendar" size={16} />
      <span>{status?.nativeSync ? t('calendar.source.mac') : t('calendar.companion.title')}</span>
    </div>
    {status && status.permission !== 'authorized' ? <>
      <strong>{t('calendar.companion.pending')}</strong>
      <small>{t('calendar.companion.pendingHint')}</small>
    </> : nextReminder ? <>
      <strong>{formatReminderCountdown(nextReminder.diffMs, nextReminder.status, locale)}</strong>
      <small>{nextReminder.title}</small>
    </> : upcoming.length === 0 ? <>
      <strong>{t('calendar.companion.empty')}</strong>
      <small>{t('calendar.companion.emptyHint')}</small>
    </> : <div className="companion-events">
      {upcoming.map(ev => <div className="companion-ev" key={`${ev.id}-${ev.startMs}`}>
        <i style={{ background: ev.calendarColor }} />
        <span>{ev.title}</span>
        <small>{ev.allDay ? t('calendar.allDay') : toLocalTimeStr(ev.startMs)}</small>
      </div>)}
    </div>}
  </button>
}
