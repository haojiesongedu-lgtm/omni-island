import { invoke } from '@tauri-apps/api/core'

export const native = '__TAURI_INTERNALS__' in window

export type Mode = 'mac_top' | 'win32' | 'x11' | 'layer_shell' | 'floating_window'
export type MediaAction = 'previous' | 'toggle' | 'next'

export interface MediaSession {
  trackId?: string | null
  instance?: string | null
  id: string
  title: string
  artist: string
  source: string
  playing: boolean
  seconds: number | null
  duration: number | null
  seek: boolean
  previous: boolean
  toggle: boolean
  next: boolean
}

export interface ClipImage { width: number; height: number; thumbnail: string }
export interface ClipEntry {
  note?: string
  pinned: boolean
  kind: 'text' | 'image'
  image: ClipImage | null
  id: number
  text: string
  copiedAt: number
}

export interface ClipboardSnapshot {
  blocked: number
  dropped: number
  imageSkipped: number
  imageSupport: boolean
  active: boolean
  entries: ClipEntry[]
  error: string | null
}

export interface PlatformInfo {
  os: 'macos' | 'windows' | 'linux'
  arch: string
  version: string
  autostartSupported: boolean
  calendarSupported: boolean
  calendarNativeSync: boolean
  foregroundDetection: boolean
  globalShortcut: boolean
  trayAvailable: boolean
}

export interface HourlySlot {
  time: string
  tempC: number
  code: number
  precipProb: number
}

export interface DailySlot {
  date: string
  code: number
  condition: string
  highC: number
  lowC: number
}

export interface WeatherCityCandidate {
  id: number
  name: string
  region: string
  latitude: number
  longitude: number
}

export interface WeatherSnapshot {
  city: string
  condition: string
  code: number
  tempC: number
  feelsLikeC: number
  highC: number
  lowC: number
  humidity: number
  windKmh: number
  windDir: string
  pressureHpa: number
  aqi: number | null
  uvIndex: number | null
  sunrise: string
  sunset: string
  precipHint: string
  hourly: HourlySlot[]
  daily: DailySlot[]
  updatedAt: number
}

export interface CalendarSource {
  id: string
  title: string
  writable: boolean
  isDefault: boolean
  color: string
}

export interface CalendarEventItem {
  id: string
  title: string
  notes: string
  location: string
  calendarId: string
  calendarTitle: string
  calendarColor: string
  writable: boolean
  allDay: boolean
  startMs: number
  endMs: number
}

export interface CalendarStatus {
  available: boolean
  nativeSync?: boolean
  permission: 'authorized' | 'not_determined' | 'denied' | 'restricted' | 'write_only' | 'unsupported'
  calendarCount: number
  calendars: CalendarSource[]
  events: CalendarEventItem[]
}

export interface CalendarUpsertPayload {
  id?: string
  title: string
  notes?: string
  location?: string
  calendarId?: string
  startMs: number
  endMs: number
  allDay: boolean
}

export interface AgentQuota {
  sampledAtMs?: number
  expiresAtMs: number
  label: string
  usedPercent: number
  remainingPercent: number
  resetAtMs: number | null
  resetLabel: string | null
}

export type AgentSource = 'local' | 'desktop' | 'cli' | 'cache' | 'both'

export interface AgentUsage {
  todayFiles?: number | null
  fileAtMs?: number | null
  fileSource?: AgentSource | null
  activitySource?: AgentSource | null
  sessionSource?: AgentSource | null
  tokenSource?: AgentSource | null
  statsAtMs?: number | null
  dailyTokens?: boolean
  id: string
  name: string
  installed: boolean
  sourceKind?: 'desktop' | 'cli' | 'none'
  status: 'active' | 'idle' | 'not_found' | 'unknown'
  todaySessions: number | null
  totalTokens: number | null
  quotaScope?: string | null
  primaryQuota: AgentQuota | null
  secondaryQuota: AgentQuota | null
  lastActiveMs: number | null
  summary: string
}

export interface AgentsUsageSnapshot {
  checkedAt: number
  agents: AgentUsage[]
}

export function message(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '操作失败'
}

export function syncShape(element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const top = parseFloat(style.borderTopLeftRadius)
  const bottom = parseFloat(style.borderBottomLeftRadius)
  const scale = Math.min(1, rect.width / (2 * Math.max(top, bottom) || 1), rect.height / (top + bottom || 1))
  // Match the wrapper's six-pixel hover buffer. Keep attached ears decorative.
  const pad = 6
  const attached = rect.y < 1 && top === 0
  const up = attached ? 0 : Math.min(rect.y, pad)
  return invoke('window_shape', {
    shape: {
      x: rect.x - pad,
      y: rect.y - up,
      width: rect.width + pad * 2,
      height: rect.height + up + pad,
      topRadius: attached ? 0 : top * scale + up,
      bottomRadius: bottom * scale + pad,
    },
  })
}
