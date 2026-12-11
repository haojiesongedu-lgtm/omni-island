export const HOVER_OPEN_MS = 150
export const HOVER_CLOSE_MS = 260

export type IslandCardId = 'media' | 'shelf' | 'weather' | 'calendar' | 'clipboard' | 'agents'
export type CompanionId = 'none' | 'weather' | 'calendar' | 'agents'
export type CompactDisplayId = 'media' | 'weather' | 'agents'

export const ALL_CARDS: readonly IslandCardId[] = ['media', 'shelf', 'weather', 'calendar', 'clipboard', 'agents']

export interface CardMeta {
  id: IslandCardId
  title: string
  description: string
  macosOnly?: boolean
}

export const CARD_CATALOG: Record<IslandCardId, CardMeta> = {
  media: { id: 'media', title: '主页 · 媒体', description: '播放控制、专辑封面取色与右侧伴随区' },
  shelf: { id: 'shelf', title: '文件中转架', description: '拖放暂存常用文件、一键复制路径' },
  weather: { id: 'weather', title: '实时天气', description: '自动定位或指定城市的实时天气与逐三小时预报' },
  calendar: { id: 'calendar', title: '系统日历', description: '双向同步并编辑 macOS 日历日程', macosOnly: true },
  clipboard: { id: 'clipboard', title: '剪贴板历史', description: '按需开启的纯文本历史记录与一键恢复' },
  agents: { id: 'agents', title: 'Agent 用量', description: '查看本机 Codex / Claude / Gemini / Qoder 会话与额度' },
}

export interface Preferences {
  trigger: 'hover' | 'click'
  shortcut: 'shift_space' | 'alt_space' | 'off'
  passthrough: boolean
  avoidFullscreen: boolean
  maximizeHint: boolean
  cardOrder: IslandCardId[]
  enabledCards: Record<IslandCardId, boolean>
  homeCompanion: CompanionId
  compactDisplay: CompactDisplayId
  weatherCity: string
  weatherUnit: 'C' | 'F'
  calendarDays: number
}

export const initialPreferences: Preferences = {
  trigger: 'hover',
  shortcut: 'shift_space',
  passthrough: false,
  avoidFullscreen: true,
  maximizeHint: false,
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
  weatherUnit: 'C',
  calendarDays: 3,
}

export const SETTINGS_KEY = 'omni-island.preferences'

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
  // Ensure at least one non-calendar card stays enabled across all platforms
  const fallbackOn = ALL_CARDS.some(id => id !== 'calendar' && base[id])
  if (!fallbackOn) base.media = true
  return base
}

export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return initialPreferences
  try {
    const value: Partial<Preferences> | null = JSON.parse(raw)
    if (!value || typeof value !== 'object') return initialPreferences
    const companion = value.homeCompanion
    const compact = value.compactDisplay
    const days = typeof value.calendarDays === 'number' && Number.isFinite(value.calendarDays)
      ? Math.max(1, Math.min(14, Math.round(value.calendarDays)))
      : initialPreferences.calendarDays

    return {
      trigger: value.trigger === 'click' ? 'click' : 'hover',
      shortcut: value.shortcut === 'alt_space' || value.shortcut === 'off' ? value.shortcut : 'shift_space',
      passthrough: value.shortcut !== 'off' && value.passthrough === true,
      avoidFullscreen: value.avoidFullscreen !== false,
      maximizeHint: value.maximizeHint === true,
      cardOrder: normalizeOrder(value.cardOrder),
      enabledCards: normalizeEnabled(value.enabledCards),
      homeCompanion: companion === 'none' || companion === 'weather' || companion === 'calendar' || companion === 'agents'
        ? companion
        : initialPreferences.homeCompanion,
      compactDisplay: compact === 'weather' || compact === 'agents' || compact === 'media'
        ? compact
        : initialPreferences.compactDisplay,
      weatherCity: typeof value.weatherCity === 'string' ? value.weatherCity.slice(0, 80) : '',
      weatherUnit: value.weatherUnit === 'F' ? 'F' : 'C',
      calendarDays: days,
    }
  } catch {
    return initialPreferences
  }
}

export function visibleCardIds(prefs: Preferences, calendarSupported: boolean): IslandCardId[] {
  const list = prefs.cardOrder.filter(id => {
    if (id === 'calendar' && !calendarSupported) return false
    return prefs.enabledCards[id] !== false
  })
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
