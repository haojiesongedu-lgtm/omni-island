import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
import { message, native } from '../native'
import type { CalendarEventItem, CalendarStatus, CalendarUpsertPayload } from '../native'

function pad(n: number) {
  return String(n).padStart(2, '0')
}

function toLocalDateStr(ms: number) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function toLocalTimeStr(ms: number) {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatEventTime(ev: CalendarEventItem) {
  const start = new Date(ev.startMs)
  const now = new Date()
  const sameDay = start.toDateString() === now.toDateString()
  const dayLabel = sameDay ? '今天' : `${start.getMonth() + 1}/${start.getDate()}`
  if (ev.allDay) return `${dayLabel} 全天`
  return `${dayLabel} ${toLocalTimeStr(ev.startMs)}`
}

export function useCalendar(enabled: boolean, days: number) {
  const [status, setStatus] = useState<CalendarStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!native || !enabled) return
    setLoading(true)
    setError('')
    try {
      const res = await invoke<CalendarStatus>('calendar_status', { days })
      setStatus(res)
    } catch (err) {
      setError(message(err))
    } finally {
      setLoading(false)
    }
  }, [enabled, days])

  useEffect(() => {
    void refresh()
    if (!enabled) return
    const timer = window.setInterval(() => void refresh(), 60 * 1000)
    return () => window.clearInterval(timer)
  }, [enabled, refresh])

  async function requestAccess() {
    setError('')
    try {
      await invoke('calendar_request_access')
      await refresh()
    } catch (err) {
      setError(message(err))
    }
  }

  async function saveEvent(payload: CalendarUpsertPayload) {
    const res = await invoke<{ ok: boolean; error?: string }>('calendar_upsert_event', { payload })
    if (!res.ok) throw new Error(res.error || '保存失败')
    await refresh()
  }

  async function deleteEvent(id: string) {
    const res = await invoke<{ ok: boolean; error?: string }>('calendar_delete_event', { id })
    if (!res.ok) throw new Error(res.error || '删除失败')
    await refresh()
  }

  return { status, loading, error, refresh, requestAccess, saveEvent, deleteEvent }
}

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

export function CalendarCard({ calendar, days, notify, onEditingChange }: {
  calendar: ReturnType<typeof useCalendar>
  days: number
  notify: (msg: string) => void
  onEditingChange?: (editing: boolean) => void
}) {
  const { status, loading, error, refresh, requestAccess, saveEvent, deleteEvent } = calendar
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    onEditingChange?.(draft !== null)
  }, [draft, onEditingChange])

  if (!status || status.permission !== 'authorized') {
    const denied = status?.permission === 'denied' || status?.permission === 'restricted'
    return <div className="module-empty">
      <Icon name="calendar" size={26} />
      <div>
        <strong>{denied ? 'macOS 日历访问被拒绝' : '同步 macOS 系统日历'}</strong>
        <p>{error || (denied ? '请在「系统设置 → 隐私与安全性 → 日历」中允许 OmniIsland。' : '授权后可直接查看、创建和修改 Mac「日历」里的日程。')}</p>
      </div>
      <div className="module-empty-actions">
        {!denied && <button className="pill-btn small primary" onClick={() => void requestAccess()}>授权日历访问</button>}
        <button className="pill-btn small" onClick={() => void refresh()}>刷新状态</button>
      </div>
    </div>
  }

  const writableCalendars = status.calendars.filter(c => c.writable)
  const defaultCalId = (writableCalendars.find(c => c.isDefault) ?? writableCalendars[0])?.id ?? ''

  function openNew() {
    const now = new Date()
    const nextHour = new Date(now.getTime() + 3600 * 1000)
    nextHour.setMinutes(0, 0, 0)
    const endHour = new Date(nextHour.getTime() + 3600 * 1000)
    setDraft({
      title: '',
      date: toLocalDateStr(nextHour.getTime()),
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
      date: toLocalDateStr(ev.startMs),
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
    const startMs = draft.allDay
      ? new Date(`${draft.date}T00:00:00`).getTime()
      : new Date(`${draft.date}T${draft.startTime}:00`).getTime()
    let endMs = draft.allDay
      ? new Date(`${draft.date}T23:59:59`).getTime()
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
      setDraft(null)
      notify(draft.id ? '已同步修改到 Mac 日历' : '已添加到 Mac 日历')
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
      notify('已从 Mac 日历删除')
    } catch (err) {
      notify(message(err))
    } finally {
      setSaving(false)
    }
  }

  if (draft) {
    return <div className="cal-editor">
      <div className="cal-editor-head">
        <strong>{draft.id ? '编辑 Mac 日历日程' : '新建 Mac 日历日程'}</strong>
        <button className="icon-btn" onClick={() => setDraft(null)} title="取消">
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="cal-editor-grid">
        <input className="island-input span2" placeholder="日程标题（同步至 Mac 日历）"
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
        <select className="island-input" value={draft.calendarId}
          onChange={e => setDraft({ ...draft, calendarId: e.target.value })}>
          {writableCalendars.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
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
            {saving ? '同步中…' : '保存并同步'}
          </button>
        </div>
      </div>
    </div>
  }

  return <div className="cal-pane">
    <div className="cal-toolbar">
      <span className="cal-summary">Mac 日历 · 未来 {days} 天（{status.events.length} 项）</span>
      <div className="cal-toolbar-actions">
        <button className="pill-btn small primary" onClick={openNew}>+ 新建</button>
        <button className="icon-btn" title="同步 Mac 日历" aria-label="同步 Mac 日历" onClick={() => void refresh()}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
    </div>
    {status.events.length === 0 ? <p className="empty-note">
      {loading ? '正在读取 macOS 日历…' : `未来 ${days} 天暂无日程，点击右上角「+ 新建」即可写入 Mac 日历。`}
    </p> : <div className="cal-list">
      {status.events.slice(0, 6).map(ev => <div className="cal-row" key={`${ev.id}-${ev.startMs}`}>
        <span className="cal-dot" style={{ background: ev.calendarColor }} />
        <div className="cal-row-main">
          <strong>{ev.title}</strong>
          <span>{formatEventTime(ev)} · {ev.calendarTitle}{ev.location ? ` · ${ev.location}` : ''}</span>
        </div>
        {ev.writable && <button className="icon-btn" title="编辑日程" aria-label={`编辑 ${ev.title}`}
          onClick={() => openEdit(ev)}><Icon name="edit" size={13} /></button>}
      </div>)}
    </div>}
  </div>
}

export function CalendarCompanion({ calendar, onOpen }: {
  calendar: ReturnType<typeof useCalendar>
  onOpen: () => void
}) {
  const { status } = calendar
  const upcoming = status?.events.slice(0, 2) ?? []
  return <button className="companion-card" onClick={onOpen} aria-label="打开 Mac 日历">
    <div className="companion-head">
      <Icon name="calendar" size={16} />
      <span>Mac 日历</span>
    </div>
    {status?.permission !== 'authorized' ? <>
      <strong>待授权</strong>
      <small>点击授权并同步系统日程</small>
    </> : upcoming.length === 0 ? <>
      <strong>暂无日程</strong>
      <small>点击新建或管理日程</small>
    </> : <div className="companion-events">
      {upcoming.map(ev => <div className="companion-ev" key={`${ev.id}-${ev.startMs}`}>
        <i style={{ background: ev.calendarColor }} />
        <span>{ev.title}</span>
        <small>{formatEventTime(ev)}</small>
      </div>)}
    </div>}
  </button>
}
