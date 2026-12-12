import { useEffect, useMemo, useState } from 'react'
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
import type { TranslationKey } from '../i18n'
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
  locale: 'zh-CN' | 'en-US',
) {
  const zh = locale === 'zh-CN'
  if (syncState === 'syncing') return zh ? '同步中…' : 'Syncing…'
  if (syncState === 'permission_required') return zh ? '需日历权限' : 'Permission needed'
  if (syncState === 'error') return zh ? '同步失败' : 'Sync failed'
  const base = nativeSync ? (zh ? 'Mac 日历' : 'Mac Calendar') : (zh ? '本地日程' : 'Local')
  if (lastSyncedAt) {
    return `${base} · ${toLocalTimeStr(lastSyncedAt)}`
  }
  return base
}

export function CalendarCard({ active, notify, onEditingChange }: {
  active: boolean
  notify: (msg: string) => void
  onEditingChange?: (editing: boolean) => void
}) {
  const { locale, t } = useI18n()
  const zh = locale === 'zh-CN'
  const today = new Date()
  const todayKey = dateKey(today)

  const [viewMode, setViewMode] = useState<CalendarViewMode>('month')
  const [cursorMonth, setCursorMonth] = useState(() => ({ year: today.getFullYear(), month: today.getMonth() }))
  const [selectedDay, setSelectedDay] = useState(todayKey)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const [dismissedReminders, setDismissedReminders] = useState<string[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [active])

  const monthGrid = useMemo(() => buildMonthGrid(cursorMonth.year, cursorMonth.month), [cursorMonth])
  const weekGrid = useMemo(() => buildWeekGrid(selectedDay), [selectedDay])
  const activeRange = viewMode === 'month' ? monthGrid.range : weekGrid.range

  const calendar = useCalendar(activeRange, active)
  const { status, loading, syncState, lastSyncedAt, refresh, saveEvent, deleteEvent } = calendar
  const canEdit = !native || status?.permission === 'authorized'
  const editing = active && canEdit && draft !== null
  useEffect(() => {
    onEditingChange?.(editing)
    return () => onEditingChange?.(false)
  }, [editing, onEditingChange])
  const permission = status?.permission
  useEffect(() => {
    if (permission && permission !== 'authorized') setDraft(null)
  }, [permission])

  const events = (status?.events ?? []) as CalendarEventWithReminder[]
  const dayEvents = events.filter(ev => eventOnDay(ev, selectedDay))
  const reminders = useMemo(
    () => computeUpcomingReminders(events, nowMs, 15).filter(r => !dismissedReminders.includes(`${r.id}:${r.startMs}`)),
    [events, nowMs, dismissedReminders],
  )
  const topReminder = reminders[0]

  if (native && (!canEdit || calendar.requesting)) {
    return <div className="module-empty">
      <Icon name="calendar" size={26} />
      <CalendarAccess calendar={calendar} />
    </div>
  }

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

  function openNew() {
    const nextHour = new Date()
    nextHour.setMinutes(0, 0, 0)
    nextHour.setHours(nextHour.getHours() + 1)
    const endHour = new Date(nextHour.getTime() + 3600 * 1000)
    setDraft({
      title: '',
      date: selectedDay,
      startTime: toLocalTimeStr(nextHour.getTime()),
      endTime: toLocalTimeStr(endHour.getTime()),
      allDay: false,
      calendarId: defaultCalId,
      location: '',
      reminderMinutes: 15,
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
  const syncLabel = formatSyncPill(syncState, Boolean(status?.nativeSync), lastSyncedAt, locale)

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
          <div className="cal-view-switch" role="group" aria-label={zh ? '日历视图' : 'Calendar view'}>
            <button className={viewMode === 'month' ? 'active' : ''} aria-pressed={viewMode === 'month'}
              onClick={() => setViewMode('month')}>{zh ? '月' : 'M'}</button>
            <button className={viewMode === 'week' ? 'active' : ''} aria-pressed={viewMode === 'week'}
              onClick={() => setViewMode('week')}>{zh ? '周' : 'W'}</button>
          </div>
          <button className="month-btn" title={t('calendar.month.todayTitle')} onClick={() => selectDateKey(todayKey)}>
            {t('calendar.month.today')}
          </button>
          <button className="month-btn" title={viewMode === 'month' ? t('calendar.month.prev') : (zh ? '上一周' : 'Previous week')}
            onClick={() => viewMode === 'month' ? stepMonth(-1) : stepCalendarWeek(-1)}>‹</button>
          <button className="month-btn" title={viewMode === 'month' ? t('calendar.month.next') : (zh ? '下一周' : 'Next week')}
            onClick={() => viewMode === 'month' ? stepMonth(1) : stepCalendarWeek(1)}>›</button>
        </div>
      </div>

      {viewMode === 'month' ? <>
        <div className="month-weekdays">
          {WEEKDAY_KEYS.map(key => <span key={key}>{t(key)}</span>)}
        </div>

        <div className="month-grid">
          {monthGrid.cells.map(cell => {
            const hasEv = events.some(ev => eventOnDay(ev, cell.key))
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
        <div className="week-strip" role="list" aria-label={zh ? '本周日期' : 'Week days'}>
          {weekGrid.cells.map((cell, idx) => {
            const count = events.filter(ev => eventOnDay(ev, cell.key)).length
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
          <span>{zh ? `本周共 ${events.length} 项日程` : `${events.length} events this week`}</span>
          <span>{weekGrid.startDate.getFullYear()}</span>
        </div>
      </>}
    </div>

    {/* Right Column: Selected Day Agenda, Reminders & Inline Editor */}
    <div className="agenda-panel">
      {draft ? <div className="cal-editor">
        <div className="cal-editor-head">
          <strong>{draft.id ? t('calendar.editor.edit') : t('calendar.editor.new')}</strong>
          <button data-close-editor disabled={saving} className="icon-btn" onClick={() => setDraft(null)} title={t('calendar.editor.cancel')}>
            <Icon name="close" size={13} />
          </button>
        </div>
        <div className="cal-editor-grid">
          <input className="island-input span2" placeholder={t('calendar.editor.titlePlaceholder')}
            value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} autoFocus />
          <input className="island-input" type="date" value={draft.date}
            onChange={e => setDraft({ ...draft, date: e.target.value })} />
          <div className="cal-time-pair">
            <input className="island-input" type="time" disabled={draft.allDay} value={draft.startTime}
              onChange={e => setDraft({ ...draft, startTime: e.target.value })} />
            <span>–</span>
            <input className="island-input" type="time" disabled={draft.allDay} value={draft.endTime}
              onChange={e => setDraft({ ...draft, endTime: e.target.value })} />
          </div>
          {writableCalendars.length > 0 && <select className="island-input" value={draft.calendarId}
            onChange={e => setDraft({ ...draft, calendarId: e.target.value })}>
            {writableCalendars.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>}
          <select className="island-input" aria-label={zh ? '提醒时间' : 'Reminder'} disabled={draft.allDay}
            value={draft.reminderMinutes === null ? 'none' : String(draft.reminderMinutes)}
            onChange={e => setDraft({ ...draft, reminderMinutes: e.target.value === 'none' ? null : Number(e.target.value) })}>
            <option value="none">{zh ? '不提醒' : 'No alert'}</option>
            <option value="5">{zh ? '提前 5 分钟' : '5m before'}</option>
            <option value="15">{zh ? '提前 15 分钟' : '15m before'}</option>
            <option value="30">{zh ? '提前 30 分钟' : '30m before'}</option>
          </select>
          <label className="cal-allday">
            <input type="checkbox" checked={draft.allDay}
              onChange={e => setDraft({ ...draft, allDay: e.target.checked })} />
            <span>{t('calendar.allDay')}</span>
          </label>
        </div>
        <div className="cal-editor-foot">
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
            <button className="pill-btn small primary" onClick={openNew}>{t('calendar.agenda.add')}</button>
            <button className="icon-btn" title={t('calendar.agenda.refresh')} aria-label={t('calendar.agenda.refresh')} onClick={() => void refresh()}>
              <Icon name="refresh" size={13} />
            </button>
          </div>
        </div>

        {topReminder && <div className={`cal-reminder-banner ${topReminder.status === 'in_progress' ? 'live' : ''}`} role="status">
          <div className="cal-reminder-text">
            <span className="cal-reminder-badge">
              {formatReminderCountdown(topReminder.diffMs, topReminder.status, locale)}
            </span>
            <strong title={topReminder.title}>{topReminder.title}</strong>
          </div>
          <button className="reminder-dismiss" aria-label={zh ? '忽略此提醒' : 'Dismiss reminder'}
            onClick={() => setDismissedReminders(prev => [...prev, `${topReminder.id}:${topReminder.startMs}`])}>×</button>
        </div>}

        <div className="agenda-list">
          {dayEvents.length === 0 ? <p className="empty-note">
            {loading ? t('calendar.agenda.loading') : t('calendar.agenda.empty')}
          </p> : dayEvents.map(ev => <div className="agenda-row" key={`${ev.id}-${ev.startMs}`}>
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
