export const HOVER_OPEN_MS = 150
export const HOVER_CLOSE_MS = 260

export type IslandCardId = 'media' | 'shelf' | 'weather' | 'calendar' | 'clipboard' | 'agents'
export type CompanionId = 'none' | 'weather' | 'calendar' | 'agents'
export type CompactDisplayId = 'media' | 'weather' | 'agents'
export type ThemeMode = 'system' | 'dark' | 'light'

export const ALL_CARDS: readonly IslandCardId[] = ['media', 'shelf', 'weather', 'calendar', 'clipboard', 'agents']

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
  clipboard: { id: 'clipboard', title: '剪贴板历史', description: '按需开启的纯文本历史记录与一键恢复' },
  agents: { id: 'agents', title: 'Agent 用量', description: '查看本机 Codex / Claude / Gemini / Qoder 会话与额度' },
}

export interface Preferences {
  theme: ThemeMode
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
  weatherCity: string
  weatherCities: string[]
  weatherUnit: 'C' | 'F'
  calendarDays: number
}

export const initialPreferences: Preferences = {
  theme: 'system',
  trigger: 'hover',
  shortcut: 'shift_space',
  passthrough: false,
  avoidFullscreen: true,
  maximizeHint: false,
  autoCheckUpdate: true,
  cardOrder: ['media', 'shelf', 'weather', 'calendar', 'clipboard', 'agents'],
  enabledCards: {
    media: true,
    shelf: true,
    weather: true,
    calendar: true,
    clipboard: true,
    agents: true,
  },
  homeCompanion: 'calendar',
  compactDisplay: 'media',
  weatherCity: '',
  weatherCities: [''],
  weatherUnit: 'C',
  calendarDays: 45,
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

function normalizeCities(input: unknown, activeCity: string): string[] {
  const seen = new Set<string>([''])
  const out: string[] = ['']
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        const trimmed = item.trim().slice(0, 80)
        if (!seen.has(trimmed)) {
          seen.add(trimmed)
          out.push(trimmed)
        }
      }
    }
  }
  const activeTrimmed = activeCity.trim().slice(0, 80)
  if (!seen.has(activeTrimmed)) out.push(activeTrimmed)
  return out.slice(0, 12)
}

export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return initialPreferences
  try {
    const value: Partial<Preferences> | null = JSON.parse(raw)
    if (!value || typeof value !== 'object') return initialPreferences
    const companion = value.homeCompanion
    const compact = value.compactDisplay
    const theme = value.theme === 'dark' || value.theme === 'light' ? value.theme : 'system'
    const days = typeof value.calendarDays === 'number' && Number.isFinite(value.calendarDays)
      ? Math.max(1, Math.min(90, Math.round(value.calendarDays)))
      : initialPreferences.calendarDays
    const weatherCity = typeof value.weatherCity === 'string' ? value.weatherCity.trim().slice(0, 80) : ''

    return {
      theme,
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
      weatherCity,
      weatherCities: normalizeCities(value.weatherCities, weatherCity),
      weatherUnit: value.weatherUnit === 'F' ? 'F' : 'C',
      calendarDays: days,
    }
  } catch {
    return initialPreferences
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
export const WHEEL_COOLDOWN_MS = 320
export const WHEEL_GAP_MS = 180

export function createWheelPager(
  onStep: (delta: -1 | 1) => void,
  nowFn: () => number = () => Date.now(),
) {
  let accum = 0
  let lastEventAt = 0
  let cooldownUntil = 0

  return function handleWheel(dx: number, dy: number): -1 | 1 | 0 {
    const dominant = Math.abs(dy) >= Math.abs(dx) ? dy : dx
    if (!Number.isFinite(dominant) || Math.abs(dominant) < 1) return 0

    const now = nowFn()
    if (now < cooldownUntil) {
      accum = 0
      lastEventAt = now
      return 0
    }
    if (now - lastEventAt > WHEEL_GAP_MS || (accum !== 0 && Math.sign(dominant) !== Math.sign(accum))) {
      accum = 0
    }
    lastEventAt = now
    accum += dominant

    if (Math.abs(accum) >= WHEEL_THRESHOLD) {
      const dir: -1 | 1 = accum > 0 ? 1 : -1
      accum = 0
      cooldownUntil = now + WHEEL_COOLDOWN_MS
      onStep(dir)
      return dir
    }
    return 0
  }
}
