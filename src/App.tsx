import { Extensions } from './cards/Extensions'
import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { check } from '@tauri-apps/plugin-updater'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { Ear, Icon } from './icons'
import type { IconName } from './icons'
import { createTranslator, resolveLocale } from './i18n'
import type { TranslationKey } from './i18n'
import { I18nProvider } from './locale'
import {
  createDwell,
  createWheelPager,
  DISMISSED_UPDATE_KEY,
  hasPendingUpdateBadge,
  hoverDelay,
  parsePreferences,
  readPreferences,
  resolveTheme,
  SETTINGS_KEY,
  visibleCardIds,
  WHEEL_GAP_MS,
} from './interaction'
import type { IslandCardId, Preferences } from './interaction'
import { AgentsCard, AgentsCompanion, formatQuotaLabel, useAgentsUsage } from './cards/AgentsCard'
import { CalendarCard, CalendarCompanion } from './cards/CalendarCard'
import { useCalendar, useCalendarRequesting } from './calendar'
import { localDayRange } from './calendarDates'
import { ClipboardCard } from './cards/ClipboardCard'
import { deviceChanges } from './deviceChanges'
import type { DeviceSnapshot } from './deviceChanges'
import { CompactSong, Equalizer, MediaCard, SidePlayer, useMedia } from './cards/MediaCard'
import { ShelfCard } from './cards/ShelfCard'
import { defineCards } from './cards/types'
import { formatTemp, useWeather, WeatherCard, WeatherCompanion } from './cards/WeatherCard'
import { message, native, syncShape } from './native'
import type { Mode } from './native'
import { compactActivities, islandShortcut, hudDuration, islandState, lowQuota, screenFor, tabTarget } from './islandState'
import type { Detail } from './islandState'
import { LoadIcon, MonitorCard, useMonitor } from './cards/MonitorCard'
import { usePlanner } from './planner'
import type { Planner, Target } from './planner'
import { alarmText, NoticesCard, useNotices } from './cards/NotificationsCard'
import { PIN_KEY, readPins, stagePaths } from './shelf'
import { changeWeatherCity } from './weatherCities'
import type { CityAction } from './weatherCities'

interface CardsContext {
  detail: Detail | null
  openDetail: (detail: Detail) => void
  monitor: ReturnType<typeof useMonitor>
  notices: ReturnType<typeof useNotices>
  planner: Planner
  go: (agent: boolean, target?: Target) => void

  media: ReturnType<typeof useMedia>
  weather: ReturnType<typeof useWeather>
  calendar: ReturnType<typeof useCalendar>
  agents: ReturnType<typeof useAgentsUsage>
  prefs: Preferences
  pins: string[]
  setPins: (pins: string[]) => void
  onSearch: (active: boolean) => void
  paths: string[]
  dragging: boolean
  onPicking: (active: boolean) => void
  onModalBusy: (active: boolean) => void
  add: (paths: string[]) => void
  remove: (paths: string[]) => void
  notify: (text: string) => void
  openCard: (id: IslandCardId) => void
  weatherPicker: boolean
  onWeatherPickerChange: (active: boolean) => void
  onCityChange: (action: CityAction) => void
}

const allCards = defineCards<CardsContext, IslandCardId>(
  {
    id: 'media',
    title: '主页 · 媒体',
    icon: 'home',
    render: context => {
      let companion = null
      if (context.prefs.homeCompanion === 'weather') {
        companion = <WeatherCompanion weather={context.weather} unit={context.prefs.weatherUnit}
          onOpen={() => context.openCard('weather')} />
      } else if (context.prefs.homeCompanion === 'calendar') {
        companion = <CalendarCompanion calendar={context.calendar} onOpen={() => context.openCard('calendar')} />
      } else if (context.prefs.homeCompanion === 'agents') {
        companion = <AgentsCompanion usage={context.agents} onOpen={() => context.openCard('agents')} />
      }
      return <MediaCard media={context.media} companion={companion} />
    },
  },
  {
    id: 'shelf',
    title: '文件中转架',
    icon: 'shelf',
    render: context => <ShelfCard pinned={context.pins} setPinned={context.setPins} paths={context.paths} dragging={context.dragging} add={context.add}
      remove={context.remove} notify={context.notify} onPicking={context.onPicking} />,
  },
  {
    id: 'weather',
    title: '天气',
    icon: 'weather',
    render: (context, active) => <WeatherCard weather={context.weather} prefs={context.prefs}
      cityPicker={active && context.weatherPicker}
      onPickerChange={context.onWeatherPickerChange}
      onCityChange={context.onCityChange} />,
  },
  {
    id: 'calendar',
    title: '日历日程',
    icon: 'calendar',
    render: (context, active) => <CalendarCard planner={context.planner} active={active}
      notify={context.notify} onEditingChange={context.onModalBusy} />,
  },
  {
    id: 'clipboard',
    title: '剪贴板',
    icon: 'clipboard',
    render: (context, active) => <ClipboardCard onSearch={context.onSearch} active={active} notify={context.notify} />,
  },
  {
    id: 'extensions', title: '本地扩展', icon: 'extensions',
    render: (_, active) => <Extensions active={active} />,
  },
  {
    id: 'agents',
    title: 'Agent 用量',
    icon: 'agents',
    render: c => <AgentsCard usage={c.agents} id={c.detail?.kind === 'agent' ? c.detail.id : undefined}
      onOpen={id => c.openDetail({ kind: 'agent', id })} />,
  },
  {
    id: 'notifications', title: '通知中心', icon: 'bell',
    render: (c, active) => <NoticesCard notices={c.notices} id={c.detail?.kind === 'notice' ? c.detail.id : undefined}
      active={active} go={c.go} open={id => c.openDetail({ kind: 'notice', id })} />,
  },
  {
    id: 'monitor', title: '系统监控', icon: 'pulse',
    render: c => <MonitorCard monitor={c.monitor} detail={c.detail?.kind === 'monitor'}
      onOpen={() => c.openDetail({ kind: 'monitor', id: 'monitor' })} />,
  },
)

const cardMap = Object.fromEntries(allCards.map(c => [c.id, c])) as Record<IslandCardId, (typeof allCards)[number]>

type StableState = 'compact' | 'expanded'
type Presentation = 'normal' | 'maximized' | 'fullscreen'
interface SystemHud { label: string; icon: IconName; percent: number }
interface WindowInfo { mode: Mode; notchWidth: number | null; passthrough: boolean; foregroundDetection: boolean }

function getDismissedUpdate(): string | null {
  try { return localStorage.getItem(DISMISSED_UPDATE_KEY) }
  catch { return null }
}

export function App() {
  const [mode, setMode] = useState<Mode>('floating_window')
  const [notchWidth, setNotchWidth] = useState(0)
  const [prefs, setPrefs] = useState(() => readPreferences())
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true)
  const [canPass, setCanPass] = useState(false)
  const [shortcut, setShortcut] = useState(false)
  const [presentation, setPresentation] = useState<Presentation>('normal')
  const [picking, setPicking] = useState(false)
  const [calendarEditing, setCalendarEditing] = useState(false)
  const [weatherPicker, setWeatherPicker] = useState(false)
  const calendarRequesting = useCalendarRequesting()
  const [detail, setDetail] = useState<Detail | null>(null)
  const [visible, setVisible] = useState(true)
  const [pageVisible, setPageVisible] = useState(!document.hidden)
  const [searching, setSearching] = useState(false)
  const locked = searching || !!detail || calendarEditing || weatherPicker
  const modalBusy = locked || calendarRequesting
  const returnFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const update = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  const [ready, setReady] = useState(false)
  const [layout, setLayout] = useState<StableState | 'hud'>('compact')
  const [selected, setSelected] = useState<IslandCardId>(() => prefs.enabledCards.media ? 'media' : visibleCardIds(prefs)[0] ?? 'media')
  const [hud, setHud] = useState<{ text: string; serial: number; signal?: SystemHud; warning?: boolean; device?: boolean }>({ text: '', serial: 0 })
  const [pins, setPins] = useState<string[]>(readPins)
  const [paths, setPaths] = useState<string[]>(pins)
  const pinRef = useRef(pins)
  pinRef.current = pins
  useEffect(() => {
    try { localStorage.setItem(PIN_KEY, JSON.stringify(pins)) } catch { setInputWarning(true) }
  }, [pins])
  useEffect(() => { if (selected !== 'clipboard') setSearching(false) }, [selected])
  const [dragging, setDragging] = useState(false)
  const [inputWarning, setInputWarning] = useState(false)
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null)
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(getDismissedUpdate)
  const [now, setNow] = useState(() => Date.now())

  const island = useRef<HTMLDivElement>(null)
  const compact = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<StableState>('compact')
  const [manual, setManual] = useState(false)
  const hovered = useRef(false)
  const suppressHover = useRef(false)
  const dragOrigin = useRef<{ state: StableState; card: IslandCardId } | null>(null)
  const hudTimeout = useRef<number | undefined>(undefined)

  const resolvedLocale = resolveLocale(prefs.locale, typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
  const t = useMemo(() => createTranslator(resolvedLocale), [resolvedLocale])
  const resolvedTheme = resolveTheme(prefs.theme, systemDark)
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const expanded = layout === 'expanded'
  const media = useMedia()
  const weather = useWeather(prefs.weatherCity, prefs.weatherLocations[prefs.weatherCity],
    (prefs.activityOrder.length > 0 && prefs.enabledCards.weather) || prefs.compactDisplay === 'weather' || prefs.homeCompanion === 'weather' || (expanded && selected === 'weather'))
  const range = localDayRange(new Date(now))
  const calendar = useCalendar({ startMs: range.startMs, endMs: localDayRange(new Date(range.endMs)).endMs },
    prefs.enabledCards.calendar || prefs.homeCompanion === 'calendar')
  const planner = usePlanner(calendar.status?.events.length ? calendar.status.events : undefined, prefs.enabledCards.calendar &&
    calendar.status?.permission === 'authorized' && !calendar.requesting, now)
  const agents = useAgentsUsage(expanded && selected === 'agents')

  const updatePrefs = useCallback((next: Preferences) => {
    setPrefs(next)
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)) } catch { /* ignore */ }
    if (native) void emit('omni:prefs-changed', next)
  }, [])

  // Background auto-update polling
  useEffect(() => {
    if (!native || !prefs.autoCheckUpdate) {
      if (!prefs.autoCheckUpdate) setAvailableUpdateVersion(null)
      return
    }
    let cancelled = false
    const runCheck = async () => {
      try {
        const res = await check()
        if (!cancelled) {
          setAvailableUpdateVersion(res ? res.version : null)
        }
      } catch {
        // Silent background poll failure
      }
    }
    const initTimer = window.setTimeout(() => void runCheck(), 4500)
    const interval = window.setInterval(() => void runCheck(), 30 * 60 * 1000)
    return () => {
      cancelled = true
      window.clearTimeout(initTimer)
      window.clearInterval(interval)
    }
  }, [prefs.autoCheckUpdate])

  const pendingUpdate = hasPendingUpdateBadge(prefs.autoCheckUpdate, availableUpdateVersion, dismissedUpdateVersion)

  const enabledAgents = useMemo(() => prefs.enabledCards.agents ? agents.data?.agents ?? [] : [], [prefs.enabledCards.agents, agents.data])
  const activeAgent = enabledAgents.find(a => a.status === 'active')
  const pinnedAgent = !prefs.activityOrder.length && prefs.compactDisplay === 'agents' ? enabledAgents.find(a => a.primaryQuota || a.secondaryQuota) : undefined
  const low = lowQuota(enabledAgents, prefs.dualActivity ? pinnedAgent : undefined)
  const pinnedWeather = (prefs.activityOrder.length || prefs.compactDisplay === 'weather') && prefs.enabledCards.weather ? weather.data : null
  const notices = useNotices(pendingUpdate ? availableUpdateVersion : null, enabledAgents, planner.alarms, now, prefs.enabledCards.notifications, calendar.lastSyncedAt ?? 0)
  const hasUpdateBadge = pendingUpdate && !notices.dnd
  const monitor = useMonitor(visible && pageVisible && prefs.enabledCards.monitor,
    expanded && selected === 'monitor', detail?.kind === 'monitor')
  const { primary: activity, secondary, quotaBadge, noticeBadge } = compactActivities({
    order: prefs.activityOrder,
    dual: prefs.dualActivity, dnd: notices.dnd, low: !!low,
    alert: hasUpdateBadge || (prefs.enabledCards.notifications && notices.unread > 0),
    playing: !!media.session?.playing && prefs.enabledCards.media,
    agent: !!activeAgent, load: prefs.enabledCards.monitor && monitor.high,
    pin: pinnedWeather ? 'weather' : pinnedAgent ? 'agent' : null,
  })
  const state = islandState({ detail: locked, expanded, hud: layout === 'hud', activity: !!activity })
  const screen = screenFor(mode, notchWidth)

  useEffect(() => {
    const tick = () => setNow(Date.now())
    const nextAt = planner.alarms.find(a => a.at > now)?.at ?? Infinity
    const deadline = Math.min(nextAt, now + 60000 - now % 60000)
    const timeout = window.setTimeout(() => {
      tick()
      if (planner.alarms.some(a => a.source === 'event' && a.at > now && a.at <= Date.now())) void calendar.refresh()
    }, Math.max(1, deadline - Date.now()))
    window.addEventListener('focus', tick)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('focus', tick)
    }
  }, [now, planner.alarms, calendar.refresh])

  const cards = useMemo(() => {
    const ids = visibleCardIds(prefs)
    return ids.map(id => cardMap[id]).filter(Boolean)
  }, [prefs])
  const calendarEnabled = prefs.enabledCards.calendar
  const mountedCards = calendarEnabled ? cards : [...cards, cardMap.calendar]

  useEffect(() => {
    if (!cards.some(c => c.id === selected) && cards[0]) {
      setDetail(null)
      setSelected(cards[0].id)
    }
  }, [cards, selected])

  const passthrough = prefs.passthrough && canPass && shortcut
  const indicator = prefs.maximizeHint && presentation === 'maximized' && layout === 'compact'
  const capsule = layout === 'compact' ? (indicator ? 'indicator' : 'compact-music') : layout
  const busy = picking || dragging || modalBusy
  const latest = useRef({ manual, picking, dragging, modalBusy, prefs, passthrough, expanded, selected, layout, visible, locked })
  latest.current = { manual, picking, dragging, modalBusy, prefs, passthrough, expanded, selected, layout, visible, locked }

  const change = useCallback((next: StableState) => {
    window.clearTimeout(hudTimeout.current)
    setHud(prev => ({ text: '', serial: prev.serial }))
    returnTo.current = next
    setLayout(next)
    if (next === 'compact') {
      setManual(false)
      setDetail(null)
      setCalendarEditing(false)
      setWeatherPicker(false)
      suppressHover.current = hovered.current
      if (native) void invoke('window_release').catch(() => setInputWarning(true))
    }
  }, [])

  const showHud = useCallback((text: string, signal?: SystemHud, warning = false, device = false) => {
    const current = latest.current
    if (!current.visible || ((signal || warning || device) && (current.picking || current.modalBusy || current.dragging))) return
    window.clearTimeout(hudTimeout.current)
    const inline = returnTo.current === 'expanded'
    setHud(previous => ({ text, serial: previous.serial + 1, signal, warning, device }))
    if (!inline) setLayout('hud')
    hudTimeout.current = window.setTimeout(() => {
      setHud(previous => ({ text: '', serial: previous.serial }))
      setLayout(returnTo.current)
    }, hudDuration(inline, warning))
  }, [])

  const deviceEnabled = native && prefs.deviceHud && visible && pageVisible && !notices.dnd
  useEffect(() => {
    if (!deviceEnabled) return
    let previous: DeviceSnapshot | null = null
    let stopped = false
    let timer: number | undefined
    async function poll() {
      try {
        const next = await invoke<DeviceSnapshot>('device_snapshot')
        if (stopped) return
        const changes = deviceChanges(previous, next)
        previous = next
        if (!changes.length || latest.current.layout === 'hud') return
        const text = changes.map(key => {
          const label = t(`layout.${key}`)
          return key === 'connected' || key === 'disconnected' || next.percent === null
            ? label : label + ' ' + next.percent + '%'
        }).join(' · ')
        showHud(text, undefined, false, true)
      } catch { previous = null }
      finally { if (!stopped) timer = window.setTimeout(() => void poll(), 45_000) }
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [deviceEnabled, showHud, t])

  useEffect(() => {
    if (!deviceEnabled && hud.device) change(returnTo.current)
  }, [deviceEnabled, hud.device, change])

  const seenNotice = useRef('')
  useEffect(() => {
    const n = notices.latest
    if ((notices.dnd || !prefs.enabledCards.notifications || (!n && seenNotice.current)) && hud.warning) {
      window.clearTimeout(hudTimeout.current)
      setHud(prev => ({ text: '', serial: prev.serial }))
      setLayout(returnTo.current)
    }
    if (!n || seenNotice.current === n.id) return
    seenNotice.current = n.id
    if (n.read || notices.dnd || !prefs.enabledCards.notifications) return
    showHud(n.target ? alarmText(n.target, t) : n.agent ? t('notice.low', { name: n.agent, value: n.value })
      : t('notice.new', { version: n.value }), undefined, true)
  }, [notices.latest, notices.dnd, hud.warning, prefs.enabledCards.notifications, showHud, t])

  const notify = showHud
  const dwell = useMemo(() => createDwell(phase => {
    const current = latest.current
    if (current.picking || current.modalBusy || current.manual || dragOrigin.current ||
        current.prefs.trigger !== 'hover' || current.passthrough || current.layout === 'hud') return
    if (phase === 'enter' && hovered.current && !suppressHover.current) change('expanded')
    if (phase === 'leave' && !hovered.current) change('compact')
  }), [change])

  useEffect(() => () => {
    window.clearTimeout(hudTimeout.current)
    dwell.cancel()
  }, [dwell])

  useEffect(() => {
    dwell.cancel()
  }, [dwell, prefs.trigger, passthrough, manual, picking, modalBusy])

  useEffect(() => {
    if (!native || !ready) return
    let cancelled = false
    void invoke<boolean>('configure_shortcut', { choice: prefs.shortcut }).then(available => {
      if (!cancelled) setShortcut(available)
    }).catch(() => {
      if (!cancelled) setShortcut(false)
    })
    return () => { cancelled = true }
  }, [prefs.shortcut, ready])

  useEffect(() => {
    if (!native || !ready) return
    void invoke('window_interaction', {
      prefs: { trigger: prefs.trigger, avoidFullscreen: prefs.avoidFullscreen, passthrough },
      expanded,
      detail: locked,
      busy,
    }).catch(() => setInputWarning(true))
  }, [prefs, passthrough, expanded, layout, busy, ready, locked])

  const add = useCallback((incoming: string[]) => {
    setPaths(current => stagePaths(current, incoming, pinRef.current))
    notify(t(incoming.length === 1 ? 'app.notify.staged' : 'app.notify.updated'))
  }, [notify, t])

  const handlePointer = useCallback((phase: 'enter' | 'leave') => {
    hovered.current = phase === 'enter'
    if (phase === 'leave') suppressHover.current = false
    const current = latest.current
    const delay = hoverDelay(phase, {
      expanded: current.expanded,
      enabled: current.prefs.trigger === 'hover' && !current.passthrough,
      locked: current.manual || current.picking || current.modalBusy || current.dragging || current.layout === 'hud',
      cancelled: suppressHover.current,
    })
    dwell.schedule(phase, delay)
  }, [dwell])

  const onCalendarEditing = useCallback((active: boolean) => {
    setCalendarEditing(active)
    if (!active) return
    setManual(true)
    if (native) void invoke('window_engage').catch(() => setInputWarning(true))
  }, [])

  function onWeatherPickerChange(active: boolean) {
    setWeatherPicker(active)
    dwell.cancel()
    if (active) {
      setManual(true)
      if (native) void invoke('window_engage').catch(() => setInputWarning(true))
    } else {
      if (!manual && native) {
        void invoke('window_release', { keepExpanded: true }).catch(() => setInputWarning(true))
      }
      requestAnimationFrame(() => {
        if (!hovered.current && !latest.current.manual) handlePointer('leave')
        if (latest.current.selected === 'weather' && document.hasFocus()) {
          document.querySelector<HTMLElement>('#panel-weather [data-weather-picker-trigger]')?.focus()
        }
      })
    }
  }

  function selectCard(id: IslandCardId) {
    setDetail(null)
    if (id !== 'weather' && weatherPicker) onWeatherPickerChange(false)
    setSelected(id)
  }

  useEffect(() => {
    if (weatherPicker && selected !== 'weather') onWeatherPickerChange(false)
  }, [weatherPicker, selected])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_KEY) setPrefs(readPreferences(parsePreferences(e.newValue)))
      if (e.key === DISMISSED_UPDATE_KEY) setDismissedUpdateVersion(e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    if (!native) return
    let gone = false
    const subscriptions = [
      listen<Preferences>('omni:prefs-changed', ({ payload }) => {
        setPrefs(readPreferences(parsePreferences(JSON.stringify(payload))))
      }),
      listen<{ version: string | null }>('omni:update-status', ({ payload }) => {
        setAvailableUpdateVersion(payload.version)
      }),
      listen<{ version: string }>('omni:update-dismissed', ({ payload }) => {
        setDismissedUpdateVersion(payload.version)
      }),
      listen<boolean>('island-visibility', ({ payload }) => setVisible(payload)),
      listen('island-back', () => document.querySelector<HTMLButtonElement>('[data-detail-back]')?.click()),
      listen<boolean>('island-hover', ({ payload }) => {
        handlePointer(payload ? 'enter' : 'leave')
      }),
      listen<'open' | 'close'>('island-request', ({ payload }) => {
        dwell.cancel()
        if (latest.current.locked) return
        if (payload === 'open') {
          setManual(true)
          change('expanded')
          requestAnimationFrame(() => { if (!latest.current.locked) document.getElementById(`tab-${latest.current.selected}`)?.focus() })
        } else if (!latest.current.picking && !latest.current.modalBusy && !dragOrigin.current) {
          change('compact')
        }
      }),
      listen('island-blur', () => {
        const current = latest.current
        if (current.expanded && !current.picking && !current.modalBusy && !dragOrigin.current &&
            (current.manual || current.prefs.trigger === 'click')) {
          change('compact')
        }
      }),
      listen<Presentation>('island-presentation', ({ payload }) => setPresentation(payload)),
      listen<number>('island-display', ({ payload }) => setNotchWidth(payload)),
      listen<SystemHud>('island-system-hud', ({ payload }) => {
        const labels: Record<string, TranslationKey> = { 音量: 'desk.volume', 静音: 'desk.mute', 亮度: 'desk.screen', 键盘背光: 'desk.keys' }
        const key = labels[payload.label]
        if (!dragOrigin.current) showHud(key ? t(key) : payload.label, payload)
      }),
      listen('island-input-warning', () => setInputWarning(true)),
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        const current = latest.current
        if (current.modalBusy || current.picking || (current.passthrough && !current.expanded && !dragOrigin.current)) return
        if (payload.type === 'enter' && payload.paths.length && !dragOrigin.current) {
          dwell.cancel()
          dragOrigin.current = { state: returnTo.current, card: current.selected }
          setDragging(true)
          setSelected('shelf')
          change('expanded')
        } else if (payload.type === 'drop') {
          dragOrigin.current = null
          setDragging(false)
          setSelected('shelf')
          change('expanded')
          if (payload.paths.length) add(payload.paths)
        } else if (payload.type === 'leave' && dragOrigin.current) {
          const { state, card } = dragOrigin.current
          dragOrigin.current = null
          setDragging(false)
          setSelected(card)
          change(state)
        }
      }),
    ]
    for (const subscription of subscriptions) void subscription.catch(() => setInputWarning(true))

    void invoke<WindowInfo>('window_mode').then(value => {
      if (!gone) {
        setMode(value.mode)
        setNotchWidth(value.notchWidth ?? 0)
        setCanPass(value.passthrough)
      }
    }).catch(() => setInputWarning(true)).finally(() => {
      if (!gone) setReady(true)
    })
    return () => {
      gone = true
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten()).catch(() => {})
    }
  }, [add, change, dwell, handlePointer, showHud, t])

  useEffect(() => {
    if (!native || !ready) return
    const element = island.current
    if (!element) return
    let sent = ''
    let frame = 0
    let pending = false
    let disposed = false
    function schedule() {
      if (!disposed && !frame) frame = requestAnimationFrame(report)
    }
    function report() {
      frame = 0
      if (disposed || pending || !element) return
      const style = getComputedStyle(element)
      const rect = element.getBoundingClientRect()
      const key = [rect.x, rect.y, rect.width, rect.height, style.borderTopLeftRadius, style.borderBottomLeftRadius].join(',')
      if (key === sent) return
      sent = key
      pending = true
      void syncShape(element).catch(() => setInputWarning(true)).finally(() => {
        pending = false
        schedule()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener('resize', schedule)
    element.addEventListener('transitionend', schedule)
    report()
    void invoke('window_ready').catch(() => setInputWarning(true))
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      element.removeEventListener('transitionend', schedule)
      cancelAnimationFrame(frame)
    }
  }, [ready])

  function expand(card = selected, keepOpen = false) {
    if (passthrough && layout === 'compact' && !keepOpen) return
    selectCard(card)
    if (keepOpen || prefs.trigger === 'click') setManual(true)
    change('expanded')
    dwell.cancel()
    if (native) void invoke('window_engage').catch(() => setInputWarning(true))
    requestAnimationFrame(() => { if (!latest.current.locked && !document.activeElement?.closest('#panel-calendar')) document.getElementById(`tab-${card}`)?.focus() })
  }

  function collapse() {
    dwell.cancel()
    change('compact')
    if (!native) requestAnimationFrame(() => compact.current?.focus())
  }

  function openSettingsTab(tab?: string) {
    const target = tab ?? (hasUpdateBadge ? 'updates' : 'pages')
    if (weatherPicker) change('compact')
    if (native) void invoke('open_settings', { tab: target }).catch(err => notify(message(err)))
    else window.open('?view=settings&tab=' + target, 'omni-settings', 'width=820,height=600')
  }

  function openDetail(next: Detail) {
    returnFocus.current = document.activeElement as HTMLElement
    dwell.cancel()
    setManual(true)
    setDetail(next)
    if (native) void invoke('window_engage').catch(() => setInputWarning(true))
    requestAnimationFrame(() => island.current?.querySelector<HTMLElement>('[data-detail-back]')?.focus())
  }

  function back() {
    if (searching) setSearching(false)
    else if (calendarEditing) island.current?.querySelector<HTMLButtonElement>('[data-close-editor]')?.click()
    else if (weatherPicker) onWeatherPickerChange(false)
    else setDetail(null)
    const agentId = detail?.kind === 'agent' ? detail.id : null
    requestAnimationFrame(() => {
      const target = agentId ? island.current?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(agentId)}"]`) : returnFocus.current
      if (mediaDetail) island.current?.querySelector<HTMLElement>('.side-actions button:last-child')?.focus()
      else if (target?.isConnected && target.offsetWidth) target.focus()
      else document.getElementById('tab-' + latest.current.selected)?.focus()
      returnFocus.current = null
    })
  }

  // A just-unmounted control may leave focus on body until the next frame.
  useLayoutEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  function onKeyDown(event: globalThis.KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
    if (event.key === 'Escape' && layout !== 'compact' && !calendarRequesting && !picking) {
      event.preventDefault()
      if (locked) back()
      else collapse()
    }
    const target = event.target as HTMLElement
    const shortcut = islandShortcut(event, target instanceof Element && !!target.closest('input,textarea,select,[contenteditable],[role="textbox"],[role="slider"]'))
    if (event.repeat && (shortcut === 'dnd' || shortcut === 'settings' || shortcut === 'toggle')) {
      event.preventDefault()
      return
    }
    if (shortcut && !picking && !calendarRequesting && !calendarEditing && !weatherPicker && !searching) {
      if (shortcut === 'dnd') notices.setDnd(!notices.dnd)
      else if (shortcut === 'settings') openSettingsTab('appearance')
      else if (shortcut === 'toggle' && prefs.enabledCards.media && media.session?.toggle) void media.control('toggle')
      else if (expanded && !locked && (shortcut === 'next' || shortcut === 'previous')) {
        const next = stepCard(shortcut === 'next' ? 1 : -1)
        if (next) document.getElementById('tab-' + next)?.focus()
      } else return
      event.preventDefault()
      return
    }
    if (event.key !== 'Tab') return
    const controls = Array.from(island.current?.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]') ?? [])
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert], [hidden]') && node.offsetWidth)
    if (controls.length === 0) return
    const index = controls.indexOf(document.activeElement as HTMLElement)
    if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
      event.preventDefault()
      controls[event.shiftKey ? controls.length - 1 : 0]?.focus()
    }
  }

  function stepCard(delta: -1 | 1) {
    if (cards.length <= 1) return
    const index = cards.findIndex(card => card.id === selected)
    const nextIndex = (Math.max(0, index) + delta + cards.length) % cards.length
    const nextCard = cards[nextIndex]
    if (nextCard) setSelected(nextCard.id)
    return nextCard?.id
  }

  const latestWheel = useRef(stepCard)
  latestWheel.current = stepCard
  const wheelPager = useMemo(() => createWheelPager(delta => latestWheel.current(delta)), [])

  function hasScrollableRoom(target: EventTarget | null, dx: number, dy: number): boolean {
    let node = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null
    const vertical = Math.abs(dy) >= Math.abs(dx)
    while (node && node !== island.current) {
      if (vertical && node.scrollHeight > node.clientHeight + 2) {
        const overflowY = getComputedStyle(node).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') {
          if ((dy < 0 && node.scrollTop > 1) || (dy > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1)) {
            return true
          }
        }
      } else if (!vertical && node.scrollWidth > node.clientWidth + 2) {
        const overflowX = getComputedStyle(node).overflowX
        if (overflowX === 'auto' || overflowX === 'scroll') {
          if ((dx < 0 && node.scrollLeft > 1) || (dx > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1)) {
            return true
          }
        }
      }
      node = node.parentElement
    }
    return false
  }

  useEffect(() => {
    const element = island.current
    if (!element || !expanded || busy || locked) return
    let scrollingUntil = 0
    function onWheel(event: WheelEvent) {
      if (event.ctrlKey) return
      const now = performance.now()
      // Keep an inner scroll's inertia on that list even after reaching its edge.
      if ((event.deltaMode === 0 && now < scrollingUntil) ||
          hasScrollableRoom(event.target, event.deltaX, event.deltaY)) {
        scrollingUntil = now + WHEEL_GAP_MS
        return
      }
      if (event.cancelable) event.preventDefault()
      wheelPager(event.deltaX, event.deltaY, event.deltaMode)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [expanded, busy, locked, wheelPager])

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return
    const target = tabTarget(event.key, index, cards.length)
    if (target === null) return
    event.preventDefault()
    const card = cards[target]
    if (card) {
      selectCard(card.id)
      document.getElementById(`tab-${card.id}`)?.focus()
    }
  }

  const context: CardsContext = {
    detail, openDetail, monitor, notices,
    planner,
    go: (agent, target) => {
      if (target) {
        if (!prefs.enabledCards.calendar) return openSettingsTab('pages')
        planner.locate({ ...target })
        selectCard('calendar')
        return
      }
      setDetail(null)
      if (agent && prefs.enabledCards.agents) selectCard('agents')
      else openSettingsTab(agent ? 'pages' : 'updates')
    },
    media,
    weather,
    calendar,
    agents,
    prefs,
    paths,
    dragging,
    add,
    pins, setPins,
    onSearch: active => {
      setSearching(active)
      if (active) {
        dwell.cancel()
        setManual(true)
        if (native) void invoke('window_engage').catch(() => setInputWarning(true))
      }
    },
    remove: removed => {
      const keep = (path: string) => !removed.includes(path)
      setPaths(current => current.filter(keep))
      setPins(current => current.filter(keep))
    },
    notify,
    onPicking: active => {
      if (active) setManual(true)
      setPicking(active)
    },
    onModalBusy: onCalendarEditing,
    weatherPicker,
    onWeatherPickerChange,
    onCityChange: action => updatePrefs(changeWeatherCity(readPreferences(prefs), action)),
    openCard: id => {
      if (cards.some(c => c.id === id)) selectCard(id)
    },
  }

  const cardTitleKeys: Record<IslandCardId, TranslationKey> = {
    media: 'app.card.media',
    shelf: 'app.card.shelf',
    weather: 'app.card.weather',
    calendar: 'app.card.calendar',
    clipboard: 'app.card.clipboard',
    notifications: 'app.card.notifications', monitor: 'app.card.monitor',
    extensions: 'app.card.extensions', agents: 'app.card.agents',
  }
  const platformLabelKeys: Record<Mode, TranslationKey> = {
    mac_top: 'app.platform.macTop',
    win32: 'app.platform.win32',
    x11: 'app.platform.x11',
    layer_shell: 'app.platform.layerShell',
    floating_window: 'app.platform.floatingWindow',
  }

  const mediaDetail = detail?.kind === 'media'
  const panel = mediaDetail ? 'media' : selected
  const split = prefs.sidePlayer !== 'none' && !locked && prefs.enabledCards.media && ['agents', 'calendar', 'weather', 'clipboard'].includes(selected)
  const upcoming = state === 'silent' && !notices.dnd && prefs.enabledCards.calendar ? planner.next : undefined
  const primaryCard = upcoming ? 'calendar' : activity === 'media' || activity === 'weather' ? activity
    : activity === 'quota' || activity === 'agent' ? 'agents'
    : activity === 'load' ? 'monitor' : activity === 'alert' ? 'notifications' : selected
  const song = [media.session?.title, media.session?.artist].filter(Boolean).join(' · ')
  const displayedAgent = activity === 'quota' ? low?.agent : activity === 'agent' ? pinnedAgent ?? activeAgent : undefined
  const quota = activity === 'quota' ? low?.quota : displayedAgent?.primaryQuota ?? displayedAgent?.secondaryQuota
  const metric = (name: string, q: NonNullable<typeof quota>) => {
    const label = formatQuotaLabel(q.label, t)
    const percent = Math.round(q.remainingPercent) + '%'
    const short = q.label === '5h 额度' ? '5h' : q.label === '周额度' ? '7d' : label
    return {
      text: [name, label, percent].join(' · '),
      content: <span className="quota-value" data-level={q.remainingPercent <= 15 ? 'critical' : q.remainingPercent <= 25 ? 'low' : 'normal'}>
        <b>{name}</b><small>{short}</small><strong>{percent}</strong>
      </span>,
    }
  }
  const mainMetric = displayedAgent && quota ? metric(displayedAgent.name, quota) : undefined
  const badge = low && metric(low.agent.name, low.quota)
  const live = visible && pageVisible && !indicator && state !== 'silent'
  const clock = new Date(now)
  const clockText = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
  return <I18nProvider mode={prefs.locale}><main className="anchor" data-mode={mode} data-native={native}
    data-static-wave={prefs.reduceMotion} data-theme={resolvedTheme} data-screen={screen} data-state={state} data-live={live}
    data-notch={notchWidth > 0} data-wide-notch={notchWidth > 160}
    style={{ '--accent': media.accent, '--notch': notchWidth + 'px' } as CSSProperties}>
    <Ear side="left" />
    <div className="hit-buffer" onPointerEnter={() => handlePointer('enter')} onPointerLeave={() => handlePointer('leave')}>
      <div className={`island ${capsule}`} ref={island}>
      <div className="compact-view" data-activity={activity} aria-hidden={layout !== 'compact'} inert={layout !== 'compact'}>
        <button ref={compact} className="compact-expand" tabIndex={layout === 'compact' ? 0 : -1}
          aria-hidden={layout !== 'compact'} disabled={passthrough && layout === 'compact'} aria-label={upcoming ? (upcoming.title || t('plan.focus')) + ' ' + new Date(upcoming.time).toLocaleString(resolvedLocale) : activity ? t('app.expand') + ' · ' + (mainMetric?.text ?? displayedAgent?.name ?? t(cardTitleKeys[primaryCard])) : t('app.expand')}
          title={t(platformLabelKeys[mode])} onClick={() => {
            if (passthrough) return
            if (activity === 'alert' && !prefs.enabledCards.notifications) openSettingsTab('updates')
            else {
              if (upcoming) planner.locate({ ...upcoming })
              expand(primaryCard, true)
            }
          }}>
          {indicator ? <span className="indicator-dots" /> : upcoming ? <>
            <Icon name="calendar" /><span className="song-title">{upcoming.title || t('plan.focus')}</span>
            <span>{new Date(upcoming.time).toLocaleString(resolvedLocale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          </> : state === 'silent' ? (prefs.compactClock
            ? <><i className="silent-dot" /><span className="silent-clock">{clockText}</span>
              {notices.dnd && <span className="muted-label">{t('notice.dnd')}</span>}</>
            : <><i className="silent-dot" /><span className="silent-brand">OmniIsland</span></>) : activity === 'media' ? <>
            {media.artwork ? <img className="mini-cover" src={media.artwork} alt="" /> :
              <span className="mini-cover"><Icon name="music" size={14} /></span>}
            <CompactSong session={media.session} fallback={song} enabled={prefs.compactLyrics && live && layout === 'compact'} />
            <Equalizer playing={live && !!media.session?.playing} />
          </> : activity === 'weather' && pinnedWeather ? <>
            <Icon name={pinnedWeather.code <= 1 ? 'sun' : 'weather'} />
            <span className="compact-metric">{formatTemp(pinnedWeather.tempC, prefs.weatherUnit)}</span>
          </> : activity === 'load' ? <>
            <LoadIcon /><span className="compact-metric">{Math.round(Math.max(monitor.sample?.cpu ?? 0, monitor.sample?.memory ?? 0))}%</span>
          </> : activity === 'agent' || activity === 'quota' ? <>
            {mainMetric?.content ?? <span className="compact-metric">{displayedAgent?.name} · {t('desk.activity')}</span>}
          </> : <>
            <Icon name="bell" /><span className="compact-metric">{notices.unread || ''}</span>
          </>}
        </button>
        {!indicator && secondary && secondary !== 'quota' && secondary !== 'alert' &&
          <button className="activity-chip" title={t(`layout.${secondary}`)} aria-label={t(`layout.${secondary}`)}
            onClick={() => expand(secondary === 'agent' ? 'agents' : secondary === 'load' ? 'monitor' : secondary, true)}>
            {secondary === 'media' ? <Equalizer playing={live && !!media.session?.playing} />
              : secondary === 'weather' && pinnedWeather ? formatTemp(pinnedWeather.tempC, prefs.weatherUnit)
              : secondary === 'agent' ? <Icon name="agents" /> : <LoadIcon />}
          </button>}
        {!indicator && quotaBadge && badge && <button className="activity-chip quota-chip"
          aria-label={badge.text} title={badge.text}
          onClick={() => expand('agents', true)}>{badge.content}</button>}
        {!indicator && noticeBadge && prefs.enabledCards.notifications && notices.unread > 0 &&
          <button className="activity-chip unread-chip" aria-label={t('notice.unread') + ' ' + notices.unread}
            onClick={() => expand('notifications', true)}>{notices.unread} <span>{t('notice.unread')}</span></button>}
        {hasUpdateBadge && !indicator && <button className="compact-gear-btn"
          tabIndex={layout === 'compact' ? 0 : -1}
          aria-label={t('update.badge.found')} title={t('update.badge.available')}
          onClick={e => { e.stopPropagation(); openSettingsTab('updates') }}>
          <Icon name="settings" size={14} />
          <span className="update-dot" />
        </button>}
      </div>

      <button className={`hud-view ${hud.signal ? 'system-hud' : ''}`} tabIndex={layout === 'hud' ? 0 : -1}
        inert={layout !== 'hud'} aria-hidden={layout !== 'hud'}
        aria-label={hud.signal ? t('app.hud.dismissPercent', { text: hud.text, percent: hud.signal.percent }) : t('app.hud.dismiss', { text: hud.text })}
        title={hud.text}
        onClick={() => hud.warning && prefs.enabledCards.notifications ? expand('notifications', true) : change(returnTo.current)}>
        <span className="hud-icon"><Icon name={hud.signal?.icon ?? (hud.warning ? 'bell' : 'check')} size={16} /></span>
        <span className="hud-label" role="status">{hud.text}</span>
        {hud.signal && <span className="hud-percent">{hud.signal.percent}%</span>}
        <span className="hud-track" aria-hidden="true"><span key={hud.serial} style={hud.signal ? { width: `${Math.min(hud.signal.percent, 100)}%` } : undefined} /></span>
      </button>

      <div className="expanded-view" inert={!expanded} aria-hidden={!expanded}>
        <div className="exp-top-nav">
          {locked && <button className="back-btn" onMouseDown={event => event.preventDefault()} onClick={back} data-detail-back>
            <Icon name="back" size={14} />{t('desk.back')}</button>}
          {detail && <strong className="detail-title">{t(cardTitleKeys[panel])} · {t('desk.details')}</strong>}
          <div hidden={locked} className="card-tabs" role="tablist" aria-label={t('app.tabs.label')}>
            {cards.map((card, index) => {
              const cardTitle = t(cardTitleKeys[card.id])
              return <button className="top-icon-btn" key={card.id}
                role="tab" id={`tab-${card.id}`} aria-controls={`panel-${card.id}`} aria-selected={selected === card.id}
                title={cardTitle} aria-label={cardTitle}
                tabIndex={selected === card.id ? 0 : -1} onKeyDown={event => onTabKey(event, index)}
                onClick={() => selectCard(card.id)}>
                <Icon name={card.icon} />
                {card.id === 'notifications' && notices.unread > 0 && <i className="update-dot" />}
              </button>
            })}
          </div>
          {hud.text && (!locked || (!hud.signal && !hud.warning)) && <span className="inline-hud" title={hud.text} role="status">
            <Icon name={hud.signal?.icon ?? 'check'} size={13} />{hud.text} {hud.signal && hud.signal.percent + '%'}
          </span>}
          <div className="window-controls" hidden={locked}>
            {(mode === 'floating_window' || inputWarning) && native &&
              <span role="status" className="platform-note" title={inputWarning ? t('app.platform.degraded') : t(platformLabelKeys[mode])}>
                {inputWarning ? t('app.platform.degraded') : t(platformLabelKeys[mode])}</span>}
            <button className="top-icon-btn" aria-pressed={notices.dnd}
              title={t('notice.dnd')} aria-label={t('notice.dnd')}
              onClick={() => notices.setDnd(!notices.dnd)}>
              <Icon name="bell" />
            </button>
            <button className="top-icon-btn" title={t('desk.collapse')} aria-label={t('desk.collapse')} onClick={collapse}><Icon name="up" /></button>
            <button className="top-icon-btn gear-btn"
              title={hasUpdateBadge ? t('update.badge.found') : t('app.settings.title')}
              aria-label={hasUpdateBadge ? t('update.badge.found') : t('app.settings.title')}
              onClick={() => openSettingsTab(hasUpdateBadge ? 'updates' : 'appearance')}>
              <Icon name="settings" />
              {hasUpdateBadge && <span className="update-dot" />}
            </button>
          </div>
        </div>
        <div className={split ? 'card-stage split-stage' : 'card-stage'} data-player={prefs.sidePlayer}>
          {split && expanded && <SidePlayer media={media} open={() => openDetail({ kind: 'media', id: 'media' })} />}
          {mountedCards.map(card => <section
            key={card.id} id={`panel-${card.id}`} className="card-pane" role="tabpanel"
            aria-hidden={panel !== card.id} inert={panel !== card.id}
            aria-labelledby={`tab-${card.id}`} hidden={panel !== card.id || card.id === 'calendar' && !calendarEnabled}>
            {card.render(context, expanded && panel === card.id && (card.id !== 'calendar' || calendarEnabled))}
          </section>)}
        </div>
      </div>
    </div>
    </div>
    <Ear side="right" />
  </main></I18nProvider>
}
