import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CalendarRange } from './calendarDates'
import { message, native } from './native'
import type { CalendarStatus, CalendarUpsertPayload } from './native'

const CALENDAR_CHANGED = 'omni:calendar-changed'

export const calendarPermissionLabels: Record<CalendarStatus['permission'], string> = {
  authorized: '已授权读写 Mac 日历',
  not_determined: '尚未授权',
  write_only: '仅可添加日程，需要完整访问权限',
  denied: '日历访问已关闭',
  restricted: '日历访问受系统限制',
  unsupported: '当前无法访问系统日历',
}

export function useCalendar(range?: CalendarRange, enabled = true) {
  const startMs = range?.startMs
  const endMs = range?.endMs
  const [snapshot, setSnapshot] = useState<{ startMs?: number; endMs?: number; status: CalendarStatus }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [requesting, setRequesting] = useState(false)
  const revision = useRef(0)
  const status = snapshot
    ? snapshot.startMs === startMs && snapshot.endMs === endMs
      ? snapshot.status
      : { ...snapshot.status, events: [] }
    : null

  const refresh = useCallback(async () => {
    if (!native || !enabled) return
    const request = ++revision.current
    setLoading(true)
    setError('')
    try {
      const status = await invoke<CalendarStatus>('calendar_status', { startMs, endMs })
      if (request === revision.current) setSnapshot({ startMs, endMs, status })
    } catch (err) {
      if (request === revision.current) {
        setSnapshot(undefined)
        setError(message(err))
      }
    } finally {
      if (request === revision.current) setLoading(false)
    }
  }, [startMs, endMs, enabled])

  useEffect(() => {
    if (!native || !enabled) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const focus = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) void refresh()
    })
    const changed = listen(CALENDAR_CHANGED, () => void refresh())
    return () => {
      ++revision.current
      window.clearInterval(timer)
      for (const subscription of [focus, changed]) void subscription.then(stop => stop()).catch(() => {})
    }
  }, [refresh, enabled])

  async function requestAccess() {
    setRequesting(true)
    setActionError('')
    try {
      const result = await invoke<{ granted: boolean; error: string | null }>('calendar_request_access')
      if (!result.granted && result.error) setActionError(result.error)
      await refresh()
      await emit(CALENDAR_CHANGED)
    } catch (err) {
      setActionError(message(err))
    } finally {
      setRequesting(false)
    }
  }

  async function openSettings() {
    setActionError('')
    try { await invoke('calendar_open_settings') }
    catch (err) { setActionError(message(err)) }
  }

  async function saveEvent(payload: CalendarUpsertPayload) {
    const result = await invoke<{ ok: boolean; error?: string }>('calendar_upsert_event', { payload })
    if (!result.ok) throw new Error(result.error || '保存失败')
    await refresh()
    void emit(CALENDAR_CHANGED)
  }

  async function deleteEvent(id: string) {
    const result = await invoke<{ ok: boolean; error?: string }>('calendar_delete_event', { id })
    if (!result.ok) throw new Error(result.error || '删除失败')
    await refresh()
    void emit(CALENDAR_CHANGED)
  }

  return { status, loading, error: error || (status?.permission === 'authorized' ? '' : actionError),
    requesting, refresh, requestAccess, openSettings, saveEvent, deleteEvent }
}
