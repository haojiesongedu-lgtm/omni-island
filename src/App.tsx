import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, WheelEvent } from 'react'
import { Ear, Icon } from './icons'
import type { IconName } from './icons'
import {
  createDwell,
  createWheelPager,
  hoverDelay,
  initialPreferences,
  parsePreferences,
  SETTINGS_KEY,
  visibleCardIds,
} from './interaction'
import type { IslandCardId, Preferences } from './interaction'
import { AgentsCard, AgentsCompanion, useAgentsUsage } from './cards/AgentsCard'
import { CalendarCard, CalendarCompanion, useCalendar } from './cards/CalendarCard'
import { ClipboardCard } from './cards/ClipboardCard'
import { Equalizer, MediaCard, useMedia } from './cards/MediaCard'
import { ShelfCard } from './cards/ShelfCard'
import { defineCards } from './cards/types'
import { formatTemp, useWeather, WeatherCard, WeatherCompanion } from './cards/WeatherCard'
import { message, native, syncShape } from './native'
import type { IslandState, Mode, PlatformInfo } from './native'
import { addPaths } from './shelf'

interface CardsContext {
  media: ReturnType<typeof useMedia>
  weather: ReturnType<typeof useWeather>
  calendar: ReturnType<typeof useCalendar>
  agents: ReturnType<typeof useAgentsUsage>
  prefs: Preferences
  calendarSupported: boolean
  paths: string[]
  dragging: boolean
  onPicking: (active: boolean) => void
  onEditingCalendar: (active: boolean) => void
  add: (paths: string[]) => void
  remove: (path: string) => void
  notify: (text: string) => void
  openCard: (id: IslandCardId) => void
  openSettingsTab: (tab?: string) => void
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
      } else if (context.prefs.homeCompanion === 'calendar' && context.calendarSupported) {
        companion = <CalendarCompanion calendar={context.calendar} onOpen={() => context.openCard('calendar')} />
      } else if (context.prefs.homeCompanion === 'agents') {
        companion = <AgentsCompanion usage={context.agents} onOpen={() => context.openCard('agents')} />
      }
      return <MediaCard media={context.media} companion={companion} />
    },
  },
  {
    id: 'shelf',
    title: '文件架',
    icon: 'shelf',
    render: context => <ShelfCard paths={context.paths} dragging={context.dragging} add={context.add}
      remove={context.remove} notify={context.notify} onPicking={context.onPicking} />,
  },
  {
    id: 'weather',
    title: '天气',
    icon: 'weather',
    render: context => <WeatherCard weather={context.weather} unit={context.prefs.weatherUnit}
      onOpenSettings={() => context.openSettingsTab('modules')} />,
  },
  {
    id: 'calendar',
    title: '日历',
    icon: 'calendar',
    render: context => <CalendarCard calendar={context.calendar} days={context.prefs.calendarDays}
      notify={context.notify} onEditingChange={context.onEditingCalendar} />,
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

const platformLabels: Record<Mode, string> = {
  mac_top: 'macOS 贴顶',
  win32: 'Windows 悬浮',
  x11: 'X11 悬浮',
  layer_shell: 'Wayland layer-shell 悬浮',
  floating_window: '普通窗口模式，当前环境无法提供原生悬浮',
}

type StableState = Exclude<IslandState, 'hud'>
type Presentation = 'normal' | 'maximized' | 'fullscreen'
interface SystemHud { label: string; icon: IconName; percent: number }
interface WindowInfo { mode: Mode; notchWidth: number | null; passthrough: boolean; foregroundDetection: boolean }

function getPreferences(): Preferences {
  try { return parsePreferences(localStorage.getItem(SETTINGS_KEY)) }
  catch { return initialPreferences }
}

export function App() {
  const [mode, setMode] = useState<Mode>('floating_window')
  const [notchWidth, setNotchWidth] = useState(0)
  const [calendarSupported, setCalendarSupported] = useState(true)
  const [prefs, setPrefs] = useState(getPreferences)
  const [canPass, setCanPass] = useState(false)
  const [shortcut, setShortcut] = useState(false)
  const [presentation, setPresentation] = useState<Presentation>('normal')
  const [picking, setPicking] = useState(false)
  const [editingCalendar, setEditingCalendar] = useState(false)
  const [ready, setReady] = useState(false)
  const [layout, setLayout] = useState<IslandState>('compact')
  const [selected, setSelected] = useState<IslandCardId>('media')
  const [hud, setHud] = useState<{ text: string; serial: number; signal?: SystemHud }>({ text: '', serial: 0 })
  const [paths, setPaths] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [inputWarning, setInputWarning] = useState(false)
  const island = useRef<HTMLDivElement>(null)
  const compact = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<StableState>('compact')
  const [manual, setManual] = useState(false)
  const hovered = useRef(false)
  const suppressHover = useRef(false)
  const dragOrigin = useRef<{ state: StableState; card: IslandCardId } | null>(null)
  const hudTimeout = useRef<number | undefined>(undefined)

  const expanded = layout === 'expanded'
  const media = useMedia()
  const weather = useWeather(prefs.weatherCity)
  const calendar = useCalendar(calendarSupported, prefs.calendarDays)
  const agents = useAgentsUsage(expanded && selected === 'agents')

  const cards = useMemo(() => {
    const ids = visibleCardIds(prefs, calendarSupported)
    return ids.map(id => cardMap[id]).filter(Boolean)
  }, [prefs, calendarSupported])

  useEffect(() => {
    if (!cards.some(c => c.id === selected) && cards[0]) {
      setSelected(cards[0].id)
    }
  }, [cards, selected])

  const passthrough = prefs.passthrough && canPass && shortcut
  const indicator = prefs.maximizeHint && presentation === 'maximized' && layout === 'compact'
  const capsule = layout === 'compact' ? (indicator ? 'indicator' : 'compact-music') : layout
  const busy = picking || dragging || editingCalendar
  const latest = useRef({ manual, picking, dragging, editingCalendar, prefs, passthrough, expanded, selected, layout })
  latest.current = { manual, picking, dragging, editingCalendar, prefs, passthrough, expanded, selected, layout }

  const change = useCallback((next: StableState) => {
    window.clearTimeout(hudTimeout.current)
    returnTo.current = next
    setLayout(next)
    if (next === 'compact') {
      setManual(false)
      setEditingCalendar(false)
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
    if (current.picking || current.editingCalendar || current.manual || dragOrigin.current ||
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
  }, [dwell, prefs.trigger, passthrough, manual, picking, editingCalendar])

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
      locked: current.manual || current.picking || current.editingCalendar || current.dragging || current.layout === 'hud',
      cancelled: suppressHover.current,
    })
    dwell.schedule(phase, delay)
  }, [dwell])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_KEY) setPrefs(parsePreferences(e.newValue))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    if (!native) return
    let gone = false
    const subscriptions = [
      listen<Preferences>('omni:prefs-changed', ({ payload }) => {
        setPrefs(parsePreferences(JSON.stringify(payload)))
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
        } else if (!latest.current.picking && !latest.current.editingCalendar && !dragOrigin.current) {
          change('compact')
        }
      }),
      listen('island-blur', () => {
        const current = latest.current
        if (current.expanded && !current.picking && !current.editingCalendar && !dragOrigin.current &&
            (current.manual || current.prefs.trigger === 'click')) {
          change('compact')
        }
      }),
      listen<Presentation>('island-presentation', ({ payload }) => setPresentation(payload)),
      listen<number>('island-display', ({ payload }) => setNotchWidth(payload)),
      listen<SystemHud>('island-system-hud', ({ payload }) => {
        if (!latest.current.picking && !latest.current.editingCalendar && !dragOrigin.current) showHud(payload.label, payload)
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

    void invoke<PlatformInfo>('app_platform_info').then(info => {
      if (!gone) setCalendarSupported(info.calendarSupported)
    }).catch(() => {})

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
    setSelected(card)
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
    if (native) void invoke('open_settings', { tab: tab ?? null }).catch(err => notify(message(err)))
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && layout !== 'compact') {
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
    if (!expanded || editingCalendar || picking || dragging) return
    if (hasScrollableRoom(event.target, event.deltaX, event.deltaY)) return
    const moved = wheelPager(event.deltaX, event.deltaY)
    if (moved !== 0) event.preventDefault()
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (offset === 0) return
    event.preventDefault()
    const card = cards[(index + offset + cards.length) % cards.length]
    if (card) {
      setSelected(card.id)
      document.getElementById(`tab-${card.id}`)?.focus()
    }
  }

  const context: CardsContext = {
    media,
    weather,
    calendar,
    agents,
    prefs,
    calendarSupported,
    paths,
    dragging,
    add,
    remove: path => setPaths(current => current.filter(item => item !== path)),
    notify,
    onPicking: active => {
      if (active) setManual(true)
      setPicking(active)
    },
    onEditingCalendar: active => {
      if (active) setManual(true)
      setEditingCalendar(active)
    },
    openCard: id => {
      if (cards.some(c => c.id === id)) setSelected(id)
    },
    openSettingsTab,
  }

  const codexAgent = agents.data?.agents.find(a => a.id === 'codex')
  const activeAgentCount = agents.data?.agents.filter(a => a.status === 'active').length ?? 0

  return <main className="anchor" data-mode={mode} data-native={native}
    data-notch={notchWidth > 0} data-wide-notch={notchWidth > 160}
    style={{ '--accent': media.accent } as CSSProperties} onKeyDown={onKeyDown}>
    <Ear side="left" />
    <div className={`island ${capsule}`} ref={island} onWheel={onWheel} onPointerEnter={() => handlePointer('enter')} onPointerLeave={() => handlePointer('leave')}>
      <button ref={compact} className="compact-view compact-expand" tabIndex={layout === 'compact' ? 0 : -1}
        aria-hidden={layout !== 'compact'} disabled={passthrough && layout === 'compact'} aria-label="展开 OmniIsland"
        title={platformLabels[mode]} onClick={() => {
          if (!passthrough) expand(selected, prefs.trigger === 'click')
        }}>
        {indicator ? <span className="indicator-dots" /> : prefs.compactDisplay === 'weather' && weather.data ? <>
          <span className="mini-cover"><Icon name={weather.data.code <= 1 ? 'sun' : 'weather'} size={14} /></span>
          <span className="compact-metric">{formatTemp(weather.data.tempC, prefs.weatherUnit)}</span>
        </> : prefs.compactDisplay === 'agents' ? <>
          <span className="mini-cover"><Icon name="agents" size={14} /></span>
          <span className="compact-metric">
            {codexAgent?.primaryQuota ? `${Math.round(codexAgent.primaryQuota.usedPercent)}%` : `${activeAgentCount} 活跃`}
          </span>
        </> : <>
          {media.artwork ? <img className="mini-cover" src={media.artwork} alt="" /> :
            <span className="mini-cover"><Icon name="music" size={14} /></span>}
          <Equalizer playing={media.session?.playing ?? false} />
        </>}
      </button>

      <button className={`hud-view ${hud.signal ? 'system-hud' : ''}`} tabIndex={layout === 'hud' ? 0 : -1}
        aria-hidden={layout !== 'hud'} aria-label={`${hud.text}${hud.signal ? ` ${hud.signal.percent}%` : ''}，关闭提示`} title={hud.text}
        onClick={() => change(returnTo.current)}>
        <span className="hud-icon"><Icon name={hud.signal?.icon ?? 'check'} size={16} /></span>
        <span className="hud-label" role="status">{hud.text}</span>
        {hud.signal && <span className="hud-percent">{hud.signal.percent}%</span>}
        <span className="hud-track" aria-hidden="true"><span key={hud.serial} style={hud.signal ? { width: `${hud.signal.percent}%` } : undefined} /></span>
      </button>

      <div className="expanded-view" inert={!expanded}>
        <div className="exp-top-nav">
          <div className="card-tabs" role="tablist" aria-label="OmniIsland 卡片">
            {cards.map((card, index) => <button className="top-icon-btn" key={card.id}
              role="tab" id={`tab-${card.id}`} aria-controls={`panel-${card.id}`} aria-selected={selected === card.id}
              title={card.title} aria-label={card.title}
              tabIndex={selected === card.id ? 0 : -1} onKeyDown={event => onTabKey(event, index)}
              onClick={() => setSelected(card.id)}>
              <Icon name={card.icon} />
            </button>)}
          </div>
          <div className="window-controls">
            <button className="top-icon-btn" title="偏好设置与页面编辑" aria-label="偏好设置与页面编辑"
              onClick={() => openSettingsTab()}><Icon name="settings" /></button>
          </div>
        </div>
        <div className="card-stage">
          {cards.map(card => <section key={card.id} id={`panel-${card.id}`} className="card-pane"
            role="tabpanel" aria-labelledby={`tab-${card.id}`} hidden={selected !== card.id}>
            {card.render(context, expanded && selected === card.id)}
          </section>)}
        </div>
        {(mode === 'floating_window' || inputWarning) && native &&
          <div className="platform-note">{inputWarning ? '部分原生窗口能力不可用' : platformLabels[mode]}</div>}
      </div>
    </div>
    <Ear side="right" />
  </main>
}
