import type { LocaleMode } from './i18n'
import type { WeatherCityCandidate } from './native'
import { normalizeWeatherCities } from './weatherCities'

export const HOVER_OPEN_MS = 150
export const HOVER_CLOSE_MS = 260

export type IslandCardId = 'media' | 'shelf' | 'weather' | 'calendar' | 'clipboard' | 'agents' | 'notifications' | 'monitor' | 'extensions'
export type CompanionId = 'none' | 'weather' | 'calendar' | 'agents'
export type CompactDisplayId = 'media' | 'weather' | 'agents'
export type ThemeMode = 'system' | 'dark' | 'light'

export const ALL_CARDS: readonly IslandCardId[] = ['media', 'shelf', 'weather', 'calendar', 'clipboard', 'agents', 'notifications', 'monitor', 'extensions']

export interface CardMeta {
  id: IslandCardId
  title: string
  description: string
}

export const CARD_CATALOG: Record<IslandCardId, CardMeta> = {
  media: { id: 'media', title: '主页 · 媒体', description: '播放控制、专辑封面取色与右侧伴随区' },
  shelf: { id: 'shelf', title: '文件中转架', description: '拖放暂存常用文件、一键复制路径' },
  weather: { id: 'weather', title: '实时天气', description: '多城市切换、小时曲线、降水概率与多日预报' },
  calendar: { id: 'calendar', title: '日历日程', description: '月历视图与日程管理（macOS 双向同步系统日历）' },
  clipboard: { id: 'clipboard', title: '剪贴板历史', description: '纯文本历史记录与一键恢复' },
  monitor: { id: 'monitor', title: '系统监控', description: '实时系统指标' },
  notifications: { id: 'notifications', title: '通知中心', description: 'Agent 提醒与软件更新' },
  extensions: { id: 'extensions', title: '本地扩展', description: '显示本地清单中的文本卡片' },
  agents: { id: 'agents', title: 'Agent 用量', description: '查看本机 Codex / Claude / Gemini / Qoder 会话与额度' },
}

export const activities = ['media', 'quota', 'alert', 'agent', 'load', 'weather'] as const
export type Activity = typeof activities[number]
export function priorityOrder(input: unknown): Activity[] {
  if (!Array.isArray(input)) return []
  const valid = input.filter((x): x is Activity => activities.includes(x))
  return valid.length ? [...new Set([...valid, ...activities])] : []
}

export interface Preferences {
  activityOrder: Activity[]
  sidePlayer: 'left' | 'right' | 'none'
  compactLyrics: boolean
  deviceHud: boolean
  reduceMotion: boolean
  theme: ThemeMode
  locale: LocaleMode
  trigger: 'hover' | 'click'
  shortcut: 'shift_space' | 'alt_space' | 'off'
  passthrough: boolean
  avoidFullscreen: boolean
  maximizeHint: boolean
  autoCheckUpdate: boolean
  cardOrder: IslandCardId[]
  enabledCards: Record<IslandCardId, boolean>
  homeCompanion: CompanionId
  compactDisplay: CompactDisplayId
  dualActivity: boolean
  compactClock: boolean
  weatherCity: string
  weatherCities: string[]
  weatherLocations: Record<string, WeatherCityCandidate>
  weatherUnit: 'C' | 'F'
}

export const initialPreferences: Preferences = {
  activityOrder: [],
  sidePlayer: 'left',
  compactLyrics: false,
  deviceHud: false,
  reduceMotion: false,
  theme: 'system',
  locale: 'system',
  trigger: 'hover',
  shortcut: 'shift_space',
  passthrough: false,
  avoidFullscreen: true,
  maximizeHint: false,
  autoCheckUpdate: true,
  cardOrder: ['media', 'shelf', 'weather', 'calendar', 'clipboard', 'agents', 'notifications', 'monitor', 'extensions'],
  enabledCards: {
    media: true,
    shelf: true,
    weather: true,
    calendar: true,
    clipboard: true,
    agents: true,
    extensions: false,
    notifications: true,
    monitor: true,
  },
  homeCompanion: 'calendar',
  compactDisplay: 'media',
  dualActivity: true,
  compactClock: true,
  weatherCity: '',
  weatherCities: [''],
  weatherLocations: {},
  weatherUnit: 'C',
}

export const SETTINGS_KEY = 'omni-island.preferences'
export const DISMISSED_UPDATE_KEY = 'omni-island.dismissed-update'

function normalizeOrder(input: unknown): IslandCardId[] {
  const result: IslandCardId[] = []
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string' && ALL_CARDS.includes(item as IslandCardId) && !result.includes(item as IslandCardId)) {
        result.push(item as IslandCardId)
      }
    }
  }
  for (const card of ALL_CARDS) {
    if (!result.includes(card)) result.push(card)
  }
  return result
}

function normalizeEnabled(input: unknown): Record<IslandCardId, boolean> {
  const base = { ...initialPreferences.enabledCards }
  if (input && typeof input === 'object') {
    const obj = input as Partial<Record<IslandCardId, unknown>>
    for (const card of ALL_CARDS) {
      if (typeof obj[card] === 'boolean') {
        base[card] = obj[card] as boolean
      }
    }
  }
  const anyOn = ALL_CARDS.some(id => base[id])
  if (!anyOn) base.media = true
  return base
}

export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return initialPreferences
  try {
    const value: Partial<Preferences> | null = JSON.parse(raw)
    if (!value || typeof value !== 'object') return initialPreferences
    const companion = value.homeCompanion
    const compact = value.compactDisplay
    const theme = value.theme === 'dark' || value.theme === 'light' ? value.theme : 'system'
    const locale: LocaleMode = value.locale === 'zh-CN' || value.locale === 'en-US' ? value.locale : 'system'

    return {
      theme,
      locale,
      activityOrder: priorityOrder(value.activityOrder),
      sidePlayer: value.sidePlayer === 'none' || value.sidePlayer === 'right' ? value.sidePlayer : 'left',
      compactLyrics: value.compactLyrics === true,
      deviceHud: value.deviceHud === true,
      reduceMotion: value.reduceMotion === true,
      trigger: value.trigger === 'click' ? 'click' : 'hover',
      shortcut: value.shortcut === 'alt_space' || value.shortcut === 'off' ? value.shortcut : 'shift_space',
      passthrough: value.shortcut !== 'off' && value.passthrough === true,
      avoidFullscreen: value.avoidFullscreen !== false,
      maximizeHint: value.maximizeHint === true,
      autoCheckUpdate: value.autoCheckUpdate !== false,
      cardOrder: normalizeOrder(value.cardOrder),
      enabledCards: normalizeEnabled(value.enabledCards),
      homeCompanion: companion === 'none' || companion === 'weather' || companion === 'calendar' || companion === 'agents'
        ? companion
        : initialPreferences.homeCompanion,
      compactDisplay: compact === 'weather' || compact === 'agents' || compact === 'media'
        ? compact
        : initialPreferences.compactDisplay,
      dualActivity: value.dualActivity !== false,
      compactClock: typeof value.compactClock === 'boolean' ? value.compactClock : initialPreferences.compactClock,
      ...normalizeWeatherCities(value),
      weatherUnit: value.weatherUnit === 'F' ? 'F' : 'C',
    }
  } catch {
    return initialPreferences
  }
}

export function readPreferences(fallback = initialPreferences): Preferences {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    return raw ? parsePreferences(raw) : fallback
  } catch {
    return fallback
  }
}

export function resolveTheme(theme: ThemeMode, systemDark: boolean): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'light') return theme
  return systemDark ? 'dark' : 'light'
}

export function hasPendingUpdateBadge(
  autoCheckUpdate: boolean,
  availableVersion: string | null,
  dismissedVersion: string | null,
): boolean {
  if (!autoCheckUpdate || !availableVersion) return false
  return availableVersion !== dismissedVersion
}

export function visibleCardIds(prefs: Preferences): IslandCardId[] {
  const list = prefs.cardOrder.filter(id => prefs.enabledCards[id] !== false)
  return list.length > 0 ? list : ['media']
}

export function moveCardOrder(order: IslandCardId[], id: IslandCardId, delta: -1 | 1): IslandCardId[] {
  const idx = order.indexOf(id)
  if (idx < 0) return order
  const target = idx + delta
  if (target < 0 || target >= order.length) return order
  const next = [...order]
  const [item] = next.splice(idx, 1)
  if (!item) return order
  next.splice(target, 0, item)
  return next
}

export function hoverDelay(
  phase: 'enter' | 'leave',
  condition: { expanded: boolean; enabled: boolean; locked: boolean; cancelled: boolean },
) {
  if (!condition.enabled || condition.locked || condition.cancelled) return null
  if (phase === 'enter' && !condition.expanded) return HOVER_OPEN_MS
  if (phase === 'leave' && condition.expanded) return HOVER_CLOSE_MS
  return null
}

export function createDwell(callback: (phase: 'enter' | 'leave') => void) {
  let pending: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    clearTimeout(pending)
    pending = undefined
  }
  return {
    cancel,
    schedule(phase: 'enter' | 'leave', delay: number | null) {
      cancel()
      if (delay !== null) pending = setTimeout(() => {
        pending = undefined
        callback(phase)
      }, delay)
    },
  }
}

export const WHEEL_THRESHOLD = 42
export const WHEEL_GAP_MS = 180

export function createWheelPager(
  onStep: (delta: -1 | 1) => void,
  nowFn: () => number = () => Date.now(),
) {
  let accum = 0
  let lastEventAt = -Infinity
  let latched: -1 | 1 | 0 = 0
  let axis: 'x' | 'y' = 'y'

  return function handleWheel(dx: number, dy: number, deltaMode = 0): -1 | 1 | 0 {
    const dominantAxis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x'
    const dominant = dominantAxis === 'y' ? dy : dx
    if (!Number.isFinite(dominant) || dominant === 0) return 0

    // Line/page events represent discrete wheel ticks.
    if (deltaMode !== 0) {
      const direction = dominant > 0 ? 1 : -1
      onStep(direction)
      return direction
    }

    const now = nowFn()
    if (now - lastEventAt >= WHEEL_GAP_MS) {
      accum = 0
      latched = 0
    }
    lastEventAt = now

    // A pixel stream is one gesture until it goes quiet, including rebound.
    if (latched) return 0
    if (axis !== dominantAxis) accum = 0
    axis = dominantAxis
    const delta = axis === 'y' ? dy : dx
    const direction = delta > 0 ? 1 : -1
    if (accum && Math.sign(accum) !== direction) accum = 0
    accum += delta

    if (Math.abs(accum) < WHEEL_THRESHOLD) return 0
    latched = direction
    accum = 0
    onStep(direction)
    return direction
  }
}
