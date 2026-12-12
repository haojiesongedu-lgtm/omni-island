import { useEffect, useMemo, useState } from 'react'
import { CalendarAccess } from '../CalendarAccess'
import { useCalendar } from '../calendar'
import { buildMonthGrid, dateKey, eventOnDay, localDayRange, pad } from '../calendarDates'
import { Icon } from '../icons'
import type { TranslationKey } from '../i18n'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { CalendarEventItem } from '../native'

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
}

export function CalendarCard({ active, notify, onEditingChange }: {
  active: boolean
  notify: (msg: string) => void
  onEditingChange?: (editing: boolean) => void
}) {
  const { t } = useI18n()
  const today = new Date()
  const todayKey = dateKey(today)

  const [cursorMonth, setCursorMonth] = useState(() => ({ year: today.getFullYear(), month: today.getMonth() }))
  const [selectedDay, setSelectedDay] = useState(todayKey)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)

  const { cells, range } = useMemo(() => buildMonthGrid(cursorMonth.year, cursorMonth.month), [cursorMonth])
  const calendar = useCalendar(range, active)
  const { status, loading, refresh, saveEvent, deleteEvent } = calendar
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

  const events = status?.events ?? []
  const dayEvents = events.filter(ev => eventOnDay(ev, selectedDay))

  if (native && (!canEdit || calendar.requesting)) {
    return <div className="module-empty">
      <Icon name="calendar" size={26} />
      <CalendarAccess calendar={calendar} />
    </div>
  }

  const writableCalendars = (status?.calendars ?? []).filter(c => c.writable)
  const defaultCalId = (writableCalendars.find(c => c.isDefault) ?? writableCalendars[0])?.id ?? ''

  function stepMonth(delta: number) {
    const next = new Date(cursorMonth.year, cursorMonth.month + delta, 1)
    setCursorMonth({ year: next.getFullYear(), month: next.getMonth() })
    setSelectedDay(dateKey(next))
    setDraft(null)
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
    })
  }

  function openEdit(ev: CalendarEventItem) {
    setDraft({
      id: ev.id,
      title: ev.title,
      date: dateKey(new Date(ev.startMs)),
      startTime: toLocalTimeStr(ev.startMs),
      endTime: toLocalTimeStr(ev.endMs),
      allDay: ev.allDay,
      calendarId: ev.calendarId || defaultCalId,
      location: ev.location,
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
      })
      setSelectedDay(draft.date)
      setDraft(null)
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

  return <div className="planner-split">
    {/* Left Column: Full Monthly Calendar Grid (BrimDeck style) */}
    <div className="month-panel">
      <div className="month-head">
        <strong>{t('calendar.month.label', { year: cursorMonth.year, month: cursorMonth.month + 1 })}</strong>
        <div className="month-nav">
          <button className="month-btn" title={t('calendar.month.todayTitle')} onClick={() => {
            setCursorMonth({ year: today.getFullYear(), month: today.getMonth() })
            setSelectedDay(todayKey)
            setDraft(null)
          }}>{t('calendar.month.today')}</button>
          <button className="month-btn" title={t('calendar.month.prev')} onClick={() => stepMonth(-1)}>‹</button>
          <button className="month-btn" title={t('calendar.month.next')} onClick={() => stepMonth(1)}>›</button>
        </div>
      </div>

      <div className="month-weekdays">
        {WEEKDAY_KEYS.map(key => <span key={key}>{t(key)}</span>)}
      </div>

      <div className="month-grid">
        {cells.map(cell => {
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
    </div>

    {/* Right Column: Selected Day Agenda & Inline Editor */}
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
            <span className="agenda-tag">{status?.nativeSync ? t('calendar.source.mac') : t('calendar.source.local')}</span>
          </div>
          <div className="cal-toolbar-actions">
            <button className="pill-btn small primary" onClick={openNew}>{t('calendar.agenda.add')}</button>
            <button className="icon-btn" title={t('calendar.agenda.refresh')} aria-label={t('calendar.agenda.refresh')} onClick={() => void refresh()}>
              <Icon name="refresh" size={13} />
            </button>
          </div>
        </div>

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
  const { t } = useI18n()
  const { status } = calendar
  const todayKey = dateKey(new Date())
  const upcoming = (status?.events ?? []).filter(ev => eventOnDay(ev, todayKey)).slice(0, 2)
  return <button className="companion-card" onClick={onOpen} aria-label={t('calendar.companion.open')}>
    <div className="companion-head">
      <Icon name="calendar" size={16} />
      <span>{status?.nativeSync ? t('calendar.source.mac') : t('calendar.companion.title')}</span>
    </div>
    {status && status.permission !== 'authorized' ? <>
      <strong>{t('calendar.companion.pending')}</strong>
      <small>{t('calendar.companion.pendingHint')}</small>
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
