import { useEffect, useMemo, useState } from 'react'
import { CalendarAccess } from '../CalendarAccess'
import { useCalendar } from '../calendar'
import { buildMonthGrid, dateKey, eventOnDay, localDayRange, pad } from '../calendarDates'
import { Icon } from '../icons'
import { message, native } from '../native'
import type { CalendarEventItem } from '../native'

function toLocalTimeStr(ms: number) {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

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
      notify('请输入日程标题')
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
      notify('日期时间格式无效')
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
      notify(status?.nativeSync ? '已同步到 Mac 日历' : '已保存本地日程')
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
      notify(status?.nativeSync ? '已从 Mac 日历删除' : '已删除本地日程')
    } catch (err) {
      notify(message(err))
    } finally {
      setSaving(false)
    }
  }

  const [, mStr, dStr] = selectedDay.split('-')
  const selectedLabel = selectedDay === todayKey ? `${Number(mStr)}月${Number(dStr)}日 · 今天` : `${Number(mStr)}月${Number(dStr)}日`

  return <div className="planner-split">
    {/* Left Column: Full Monthly Calendar Grid (BrimDeck style) */}
    <div className="month-panel">
      <div className="month-head">
        <strong>{cursorMonth.year}年{cursorMonth.month + 1}月</strong>
        <div className="month-nav">
          <button className="month-btn" title="回到今天" onClick={() => {
            setCursorMonth({ year: today.getFullYear(), month: today.getMonth() })
            setSelectedDay(todayKey)
            setDraft(null)
          }}>今</button>
          <button className="month-btn" title="上个月" onClick={() => stepMonth(-1)}>‹</button>
          <button className="month-btn" title="下个月" onClick={() => stepMonth(1)}>›</button>
        </div>
      </div>

      <div className="month-weekdays">
        {WEEKDAYS.map(w => <span key={w}>{w}</span>)}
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
          <strong>{draft.id ? '编辑日程' : '新建日程'}</strong>
          <button className="icon-btn" onClick={() => setDraft(null)} title="取消">
            <Icon name="close" size={13} />
          </button>
        </div>
        <div className="cal-editor-grid">
          <input className="island-input span2" placeholder="日程标题"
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
            <span>全天</span>
          </label>
        </div>
        <div className="cal-editor-foot">
          {draft.id && <button className="pill-btn small danger" disabled={saving}
            onClick={() => void handleDelete(draft.id!)}>删除</button>}
          <div className="cal-editor-right">
            <button className="pill-btn small" disabled={saving} onClick={() => setDraft(null)}>取消</button>
            <button className="pill-btn small primary" disabled={saving} onClick={() => void submitDraft()}>
              {saving ? '保存中' : '保存'}
            </button>
          </div>
        </div>
      </div> : <>
        <div className="agenda-head">
          <div className="agenda-title-wrap">
            <strong>{selectedLabel}</strong>
            <span className="agenda-tag">{status?.nativeSync ? 'Mac 日历' : '本地日程'}</span>
          </div>
          <div className="cal-toolbar-actions">
            <button className="pill-btn small primary" onClick={openNew}>+ 添加日程</button>
            <button className="icon-btn" title="刷新日程" aria-label="刷新日程" onClick={() => void refresh()}>
              <Icon name="refresh" size={13} />
            </button>
          </div>
        </div>

        <div className="agenda-list">
          {dayEvents.length === 0 ? <p className="empty-note">
            {loading ? '正在加载日程…' : '当日暂无安排，点击右上角「+ 添加日程」。'}
          </p> : dayEvents.map(ev => <div className="agenda-row" key={`${ev.id}-${ev.startMs}`}>
            <span className="agenda-time">{ev.allDay ? '全天' : toLocalTimeStr(ev.startMs)}</span>
            <i className="agenda-bar" style={{ background: ev.calendarColor }} />
            <div className="agenda-info">
              <strong>{ev.title}</strong>
              <span>{ev.calendarTitle}{ev.location ? ` · ${ev.location}` : ''}</span>
            </div>
            {ev.writable && <button className="icon-btn" title="编辑日程" onClick={() => openEdit(ev)}>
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
  const { status } = calendar
  const todayKey = dateKey(new Date())
  const upcoming = (status?.events ?? []).filter(ev => eventOnDay(ev, todayKey)).slice(0, 2)
  return <button className="companion-card" onClick={onOpen} aria-label="打开日历">
    <div className="companion-head">
      <Icon name="calendar" size={16} />
      <span>{status?.nativeSync ? 'Mac 日历' : '今日日程'}</span>
    </div>
    {status && status.permission !== 'authorized' ? <>
      <strong>待授权</strong>
      <small>点击授权并同步系统日程</small>
    </> : upcoming.length === 0 ? <>
      <strong>暂无日程</strong>
      <small>点击查看月历与添加日程</small>
    </> : <div className="companion-events">
      {upcoming.map(ev => <div className="companion-ev" key={`${ev.id}-${ev.startMs}`}>
        <i style={{ background: ev.calendarColor }} />
        <span>{ev.title}</span>
        <small>{ev.allDay ? '全天' : toLocalTimeStr(ev.startMs)}</small>
      </div>)}
    </div>}
  </button>
}
