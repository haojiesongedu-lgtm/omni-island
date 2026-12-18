import { eventLeads, rememberLead } from './planner'
import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CalendarRange } from './calendarDates'
import { message, native } from './native'
import type { CalendarStatus, CalendarUpsertPayload } from './native'

const CALENDAR_ACCESS_SETTLED = 'omni:calendar-access-settled'
let accessRequest: Promise<void> | undefined
const accessListeners = new Set<() => void>()
const accessRefreshers = new Set<() => Promise<void>>()

function subscribeToAccess(listener: () => void) {
  accessListeners.add(listener)
  return () => { accessListeners.delete(listener) }
}

export function useCalendarRequesting() {
  return useSyncExternalStore(subscribeToAccess, () => accessRequest !== undefined)
}

const CALENDAR_CHANGED = 'omni:calendar-changed'

export const calendarPermissionLabels: Record<CalendarStatus['permission'], string> = {
  authorized: '已授权读写 Mac 日历',
  not_determined: '尚未授权',
  write_only: '仅可添加日程，需要完整访问权限',
  denied: '日历访问已关闭',
  restricted: '日历访问受系统限制',
  unsupported: '当前无法访问系统日历',
}

export type CalendarSyncState = 'idle' | 'syncing' | 'synced' | 'error' | 'permission_required'

export type CalendarStatusExtended = CalendarStatus & {
  syncedAtMs?: number
}

export type CalendarUpsertExtended = CalendarUpsertPayload & {
  reminderMinutes?: number | null
}

export function useCalendar(range?: CalendarRange, enabled = true) {
  const startMs = range?.startMs
  const endMs = range?.endMs
  const [snapshot, setSnapshot] = useState<{ startMs?: number; endMs?: number; status: CalendarStatusExtended }>()
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const requesting = useCalendarRequesting()
  const revision = useRef(0)
  const query = useRef({ startMs, endMs, enabled })
  const forcedRefresh = useRef<Promise<void> | undefined>(undefined)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; ++revision.current }
  }, [])
  useLayoutEffect(() => {
    query.current = { startMs, endMs, enabled }
    ++revision.current
    if (!enabled && !forcedRefresh.current) setLoading(false)
  }, [startMs, endMs, enabled])
  const status = snapshot
    ? snapshot.startMs === startMs && snapshot.endMs === endMs
      ? snapshot.status
      : { ...snapshot.status, events: [] }
    : null

  const fetchStatus = useCallback(async () => {
    const { startMs, endMs } = query.current
    const request = ++revision.current
    setLoading(true)
    setError('')
    try {
      const status = await invoke<CalendarStatusExtended>('calendar_status', { startMs, endMs })
      if (request === revision.current) {
        if (status.nativeSync && status.permission === 'authorized') {
          const leads = eventLeads()
          status.events = status.events.map(event => {
            const row = leads.find(([id, start]) => id === event.id && start === event.startMs)
            return row ? { ...event, reminderMinutes: row[2] } : event
          })
        }
        setSnapshot({ startMs, endMs, status })
        if (status.permission === 'authorized') {
          setLastSyncedAt(typeof status.syncedAtMs === 'number' ? status.syncedAtMs : Date.now())
        }
      }
    } catch (err) {
      if (request === revision.current) {
        setSnapshot(undefined)
        setError(message(err))
      }
    } finally {
      if (request === revision.current) setLoading(false)
    }
    return request === revision.current
  }, [])

  const refresh = useCallback(async () => {
    if (!native || !query.current.enabled) return
    if (forcedRefresh.current) return forcedRefresh.current
    if (accessRequest) return
    await fetchStatus()
  }, [fetchStatus])

  const refreshAfterAccess = useCallback(() => {
    // A pending read may have started before this consent decision.
    ++revision.current
    if (!forcedRefresh.current) {
      const pending = (async () => {
        while (mounted.current && !await fetchStatus()) {
          // Retry with the committed range if it changed during the read.
        }
      })()
      forcedRefresh.current = pending.finally(() => { forcedRefresh.current = undefined })
    }
    return forcedRefresh.current
  }, [fetchStatus])

  useEffect(() => {
    if (!native) return
    accessRefreshers.add(refreshAfterAccess)
    const settled = listen<string>(CALENDAR_ACCESS_SETTLED, ({ payload }) => {
      if (payload !== getCurrentWindow().label) void refreshAfterAccess()
    })
    return () => {
      accessRefreshers.delete(refreshAfterAccess)
      void settled.then(stop => stop()).catch(() => {})
    }
  }, [refreshAfterAccess])

  useEffect(() => {
    if (!native || !enabled) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const focus = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) void refresh()
    })
    const changed = listen(CALENDAR_CHANGED, () => void refresh())
    return () => {
      window.clearInterval(timer)
      for (const subscription of [focus, changed]) void subscription.then(stop => stop()).catch(() => {})
    }
  }, [refresh, startMs, endMs, enabled])

  async function requestAccess() {
    if (!native || accessRequest) return
    ++revision.current
    setActionError('')
    accessRequest = (async () => {
      try {
        const result = await invoke<{ granted: boolean; error: string | null }>('calendar_request_access')
        if (!result.granted && result.error) setActionError(result.error)
      } catch (err) {
        setActionError(message(err))
      } finally {
        const broadcast = emit(CALENDAR_ACCESS_SETTLED, getCurrentWindow().label).catch(() => {})
        await Promise.all([broadcast, ...Array.from(accessRefreshers, refresh => refresh())])
      }
    })()
    accessListeners.forEach(listener => listener())
    try {
      await accessRequest
    } finally {
      accessRequest = undefined
      accessListeners.forEach(listener => listener())
    }
  }

  async function openSettings() {
    setActionError('')
    try { await invoke('calendar_open_settings') }
    catch (err) { setActionError(message(err)) }
  }

  async function saveEvent(payload: CalendarUpsertExtended) {
    const result = await invoke<{ ok: boolean; error?: string; id?: string }>('calendar_upsert_event', { payload })
    if (!result.ok) throw new Error(result.error || '保存失败')
    if (status?.nativeSync && result.id) rememberLead(result.id, payload.startMs, payload.reminderMinutes)
    await refresh()
    void emit(CALENDAR_CHANGED)
  }

  async function deleteEvent(id: string) {
    const result = await invoke<{ ok: boolean; error?: string }>('calendar_delete_event', { id })
    if (!result.ok) throw new Error(result.error || '删除失败')
    if (status?.nativeSync) rememberLead(id)
    await refresh()
    void emit(CALENDAR_CHANGED)
  }

  const effectiveError = error || (status?.permission === 'authorized' ? '' : actionError)
  const syncState: CalendarSyncState = requesting || loading
    ? 'syncing'
    : effectiveError
      ? 'error'
      : status && status.permission !== 'authorized'
        ? 'permission_required'
        : status
          ? 'synced'
          : 'idle'

  return {
    status,
    loading,
    error: effectiveError,
    requesting,
    syncState,
    lastSyncedAt,
    refresh,
    requestAccess,
    openSettings,
    saveEvent,
    deleteEvent,
  }
}
