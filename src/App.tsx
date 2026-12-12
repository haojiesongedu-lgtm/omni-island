import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { check } from '@tauri-apps/plugin-updater'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, WheelEvent } from 'react'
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
} from './interaction'
import type { IslandCardId, Preferences } from './interaction'
import { AgentsCard, AgentsCompanion, useAgentsUsage } from './cards/AgentsCard'
import { CalendarCard, CalendarCompanion } from './cards/CalendarCard'
import { useCalendar, useCalendarRequesting } from './calendar'
import { localDayRange } from './calendarDates'
import { ClipboardCard } from './cards/ClipboardCard'
import { Equalizer, MediaCard, useMedia } from './cards/MediaCard'
import { ShelfCard } from './cards/ShelfCard'
import { defineCards } from './cards/types'
import { formatTemp, useWeather, WeatherCard, WeatherCompanion } from './cards/WeatherCard'
import { message, native, syncShape } from './native'
import type { IslandState, Mode } from './native'
import { addPaths } from './shelf'
import { changeWeatherCity } from './weatherCities'
import type { CityAction } from './weatherCities'

interface CardsContext {
  media: ReturnType<typeof useMedia>
  weather: ReturnType<typeof useWeather>
  calendar: ReturnType<typeof useCalendar>
  agents: ReturnType<typeof useAgentsUsage>
  prefs: Preferences
  paths: string[]
  dragging: boolean
  onPicking: (active: boolean) => void
  onModalBusy: (active: boolean) => void
  add: (paths: string[]) => void
  remove: (path: string) => void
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
    render: context => <ShelfCard paths={context.paths} dragging={context.dragging} add={context.add}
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
    render: (context, active) => <CalendarCard active={active}
      notify={context.notify} onEditingChange={context.onModalBusy} />,
  },
  {
    id: 'clipboard',
    title: '剪贴板',
    icon: 'clipboard',
    render: (context, active) => <ClipboardCard active={active} notify={context.notify} />,
  },
  {
    id: 'agents',
    title: 'Agent 用量',
    icon: 'agents',
    render: context => <AgentsCard usage={context.agents} />,
  },
)

const cardMap = Object.fromEntries(allCards.map(c => [c.id, c])) as Record<IslandCardId, (typeof allCards)[number]>

type StableState = Exclude<IslandState, 'hud'>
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
  const modalBusy = calendarEditing || calendarRequesting || weatherPicker
  const [ready, setReady] = useState(false)
  const [layout, setLayout] = useState<IslandState>('compact')
  const [selected, setSelected] = useState<IslandCardId>('media')
  const [hud, setHud] = useState<{ text: string; serial: number; signal?: SystemHud }>({ text: '', serial: 0 })
  const [paths, setPaths] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [inputWarning, setInputWarning] = useState(false)
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null)
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(getDismissedUpdate)

  const island = useRef<HTMLDivElement>(null)
  const compact = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<StableState>('compact')
  const [manual, setManual] = useState(false)
  const hovered = useRef(false)
  const suppressHover = useRef(false)
  const dragOrigin = useRef<{ state: StableState; card: IslandCardId } | null>(null)
  const hudTimeout = useRef<number | undefined>(undefined)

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
    prefs.compactDisplay === 'weather' || prefs.homeCompanion === 'weather' || (expanded && selected === 'weather'))
  const calendar = useCalendar(localDayRange(new Date()), prefs.homeCompanion === 'calendar')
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

  const hasUpdateBadge = hasPendingUpdateBadge(prefs.autoCheckUpdate, availableUpdateVersion, dismissedUpdateVersion)

  const cards = useMemo(() => {
    const ids = visibleCardIds(prefs)
    return ids.map(id => cardMap[id]).filter(Boolean)
  }, [prefs])
  const calendarEnabled = prefs.enabledCards.calendar
  const mountedCards = calendarEnabled ? cards : [...cards, cardMap.calendar]

  useEffect(() => {
    if (!cards.some(c => c.id === selected) && cards[0]) {
      setSelected(cards[0].id)
    }
  }, [cards, selected])

  const passthrough = prefs.passthrough && canPass && shortcut
  const indicator = prefs.maximizeHint && presentation === 'maximized' && layout === 'compact'
  const capsule = layout === 'compact'
    ? (indicator ? 'indicator' : hasUpdateBadge ? 'compact-music has-update-badge' : 'compact-music')
    : layout
  const busy = picking || dragging || modalBusy
  const latest = useRef({ manual, picking, dragging, modalBusy, prefs, passthrough, expanded, selected, layout })
  latest.current = { manual, picking, dragging, modalBusy, prefs, passthrough, expanded, selected, layout }

  const change = useCallback((next: StableState) => {
    window.clearTimeout(hudTimeout.current)
    returnTo.current = next
    setLayout(next)
    if (next === 'compact') {
      setManual(false)
      setCalendarEditing(false)
      setWeatherPicker(false)
      suppressHover.current = hovered.current
      if (native) void invoke('window_release').catch(() => setInputWarning(true))
    }
  }, [])

  const showHud = useCallback((text: string, signal?: SystemHud) => {
    window.clearTimeout(hudTimeout.current)
    setHud(previous => ({ text, serial: previous.serial + 1, signal }))
    setLayout('hud')
    hudTimeout.current = window.setTimeout(() => setLayout(returnTo.current), 2100)
  }, [])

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
      prefs: { ...prefs, passthrough },
      expanded: expanded || (layout === 'hud' && returnTo.current === 'expanded'),
      busy,
    }).catch(() => setInputWarning(true))
  }, [prefs, passthrough, expanded, layout, busy, ready])

  const add = useCallback((incoming: string[]) => {
    setPaths(current => addPaths(current, incoming))
    notify(incoming.length === 1 ? '已暂存' : '已更新')
  }, [notify])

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
      listen<boolean>('island-hover', ({ payload }) => {
        handlePointer(payload ? 'enter' : 'leave')
      }),
      listen<'open' | 'close'>('island-request', ({ payload }) => {
        dwell.cancel()
        if (payload === 'open') {
          setManual(true)
          change('expanded')
          requestAnimationFrame(() => document.getElementById(`tab-${latest.current.selected}`)?.focus())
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
        if (!latest.current.picking && !latest.current.modalBusy && !dragOrigin.current) showHud(payload.label, payload)
      }),
      listen('island-input-warning', () => setInputWarning(true)),
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        const current = latest.current
        if (current.passthrough && !current.expanded && !dragOrigin.current) return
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
  }, [add, change, dwell, handlePointer, showHud])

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
    element.addEventListener('transitionend', schedule)
    schedule()
    void invoke('window_ready').catch(() => setInputWarning(true))
    return () => {
      disposed = true
      observer.disconnect()
      element.removeEventListener('transitionend', schedule)
      cancelAnimationFrame(frame)
    }
  }, [ready])

  function expand(card = selected, keepOpen = false) {
    if (passthrough && layout === 'compact' && !keepOpen) return
    selectCard(card)
    if (keepOpen) setManual(true)
    change('expanded')
    dwell.cancel()
    if (native) void invoke('window_engage').catch(() => setInputWarning(true))
    requestAnimationFrame(() => document.getElementById(`tab-${card}`)?.focus())
  }

  function collapse() {
    dwell.cancel()
    change('compact')
    requestAnimationFrame(() => compact.current?.focus())
  }

  function openSettingsTab(tab?: string) {
    const target = tab ?? (hasUpdateBadge ? 'updates' : 'pages')
    if (weatherPicker) change('compact')
    if (native) void invoke('open_settings', { tab: target }).catch(err => notify(message(err)))
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && layout !== 'compact') {
      collapse()
    }
  }

  function stepCard(delta: -1 | 1) {
    if (cards.length <= 1) return
    const index = cards.findIndex(card => card.id === selected)
    const nextIndex = (Math.max(0, index) + delta + cards.length) % cards.length
    const nextCard = cards[nextIndex]
    if (nextCard) setSelected(nextCard.id)
  }

  const latestWheel = useRef(stepCard)
  latestWheel.current = stepCard
  const wheelPager = useMemo(() => createWheelPager(delta => latestWheel.current(delta)), [])

  function hasScrollableRoom(target: EventTarget | null, dx: number, dy: number): boolean {
    let node = target instanceof HTMLElement ? target : null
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

  function onWheel(event: WheelEvent<HTMLDivElement>) {
    if (!expanded || modalBusy || picking || dragging) return
    if (hasScrollableRoom(event.target, event.deltaX, event.deltaY)) return
    const moved = wheelPager(event.deltaX, event.deltaY, event.deltaMode)
    if (moved !== 0) event.preventDefault()
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (offset === 0) return
    event.preventDefault()
    const card = cards[(index + offset + cards.length) % cards.length]
    if (card) {
      selectCard(card.id)
      document.getElementById(`tab-${card.id}`)?.focus()
    }
  }

  const context: CardsContext = {
    media,
    weather,
    calendar,
    agents,
    prefs,
    paths,
    dragging,
    add,
    remove: path => setPaths(current => current.filter(item => item !== path)),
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

  const resolvedLocale = resolveLocale(prefs.locale, typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
  const t = createTranslator(resolvedLocale)
  const cardTitleKeys: Record<IslandCardId, TranslationKey> = {
    media: 'app.card.media',
    shelf: 'app.card.shelf',
    weather: 'app.card.weather',
    calendar: 'app.card.calendar',
    clipboard: 'app.card.clipboard',
    agents: 'app.card.agents',
  }
  const platformLabelKeys: Record<Mode, TranslationKey> = {
    mac_top: 'app.platform.macTop',
    win32: 'app.platform.win32',
    x11: 'app.platform.x11',
    layer_shell: 'app.platform.layerShell',
    floating_window: 'app.platform.floatingWindow',
  }

  const codexAgent = agents.data?.agents.find(a => a.id === 'codex')
  const activeAgentCount = agents.data?.agents.filter(a => a.status === 'active').length ?? 0

  return <I18nProvider mode={prefs.locale}><main className="anchor" data-mode={mode} data-native={native}
    data-theme={resolvedTheme}
    data-notch={notchWidth > 0} data-wide-notch={notchWidth > 160}
    style={{ '--accent': media.accent } as CSSProperties} onKeyDown={onKeyDown}>
    <Ear side="left" />
    <div className={`island ${capsule}`} ref={island} onWheel={onWheel}
      onPointerEnter={() => handlePointer('enter')} onPointerLeave={() => handlePointer('leave')}>
      <div className="compact-view">
        <button ref={compact} className="compact-expand" tabIndex={layout === 'compact' ? 0 : -1}
          aria-hidden={layout !== 'compact'} disabled={passthrough && layout === 'compact'} aria-label={t('app.expand')}
          title={t(platformLabelKeys[mode])} onClick={() => {
            if (!passthrough) expand(selected, prefs.trigger === 'click')
          }}>
          {indicator ? <span className="indicator-dots" /> : prefs.compactDisplay === 'weather' && weather.data ? <>
            <span className="mini-cover"><Icon name={weather.data.code <= 1 ? 'sun' : 'weather'} size={14} /></span>
            <span className="compact-metric">{formatTemp(weather.data.tempC, prefs.weatherUnit)}</span>
          </> : prefs.compactDisplay === 'agents' ? <>
            <span className="mini-cover"><Icon name="agents" size={14} /></span>
            <span className="compact-metric">
              {codexAgent?.primaryQuota ? `${Math.round(codexAgent.primaryQuota.remainingPercent)}%` : t('app.compact.agentsActive', { count: activeAgentCount })}
            </span>
          </> : <>
            {media.artwork ? <img className="mini-cover" src={media.artwork} alt="" /> :
              <span className="mini-cover"><Icon name="music" size={14} /></span>}
            <Equalizer playing={media.session?.playing ?? false} />
          </>}
        </button>
        {hasUpdateBadge && !indicator && <button className="compact-gear-btn"
          tabIndex={layout === 'compact' ? 0 : -1}
          aria-label={t('update.badge.found')} title={t('update.badge.available')}
          onClick={e => { e.stopPropagation(); openSettingsTab('updates') }}>
          <Icon name="settings" size={14} />
          <span className="update-dot" />
        </button>}
      </div>

      <button className={`hud-view ${hud.signal ? 'system-hud' : ''}`} tabIndex={layout === 'hud' ? 0 : -1}
        aria-hidden={layout !== 'hud'}
        aria-label={hud.signal ? t('app.hud.dismissPercent', { text: hud.text, percent: hud.signal.percent }) : t('app.hud.dismiss', { text: hud.text })}
        title={hud.text}
        onClick={() => change(returnTo.current)}>
        <span className="hud-icon"><Icon name={hud.signal?.icon ?? 'check'} size={16} /></span>
        <span className="hud-label" role="status">{hud.text}</span>
        {hud.signal && <span className="hud-percent">{hud.signal.percent}%</span>}
        <span className="hud-track" aria-hidden="true"><span key={hud.serial} style={hud.signal ? { width: `${hud.signal.percent}%` } : undefined} /></span>
      </button>

      <div className="expanded-view" inert={!expanded}>
        <div className="exp-top-nav">
          <div className="card-tabs" role="tablist" aria-label={t('app.tabs.label')}>
            {cards.map((card, index) => {
              const cardTitle = t(cardTitleKeys[card.id])
              return <button className="top-icon-btn" key={card.id}
                role="tab" id={`tab-${card.id}`} aria-controls={`panel-${card.id}`} aria-selected={selected === card.id}
                title={cardTitle} aria-label={cardTitle}
                tabIndex={selected === card.id ? 0 : -1} onKeyDown={event => onTabKey(event, index)}
                onClick={() => selectCard(card.id)}>
                <Icon name={card.icon} />
              </button>
            })}
          </div>
          <div className="window-controls">
            <button className="top-icon-btn gear-btn"
              title={hasUpdateBadge ? t('update.badge.found') : t('app.settings.title')}
              aria-label={hasUpdateBadge ? t('update.badge.found') : t('app.settings.title')}
              onClick={() => openSettingsTab(hasUpdateBadge ? 'updates' : 'pages')}>
              <Icon name="settings" />
              {hasUpdateBadge && <span className="update-dot" />}
            </button>
          </div>
        </div>
        <div className="card-stage">
          {mountedCards.map(card => <section
            key={card.id} id={`panel-${card.id}`} className="card-pane" role="tabpanel"
            aria-labelledby={`tab-${card.id}`} hidden={selected !== card.id || card.id === 'calendar' && !calendarEnabled}>
            {card.render(context, expanded && selected === card.id && (card.id !== 'calendar' || calendarEnabled))}
          </section>)}
        </div>
        {(mode === 'floating_window' || inputWarning) && native &&
          <div className="platform-note">{inputWarning ? t('app.platform.degraded') : t(platformLabelKeys[mode])}</div>}
      </div>
    </div>
    <Ear side="right" />
  </main></I18nProvider>
}
