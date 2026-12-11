import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { Ear, Icon } from './icons'
import type { IconName } from './icons'
import { createDwell, hoverDelay, initialPreferences, parsePreferences } from './interaction'
import { Settings } from './cards/Settings'
import { ClipboardCard } from './cards/ClipboardCard'
import { Equalizer, MediaCard, useMedia } from './cards/MediaCard'
import { ShelfCard } from './cards/ShelfCard'
import { TimerCard } from './cards/TimerCard'
import { defineCards } from './cards/types'
import { message, native, syncShape } from './native'
import type { IslandState, Mode } from './native'
import { addPaths } from './shelf'
import { clock, FOCUS_MS, initialTimer, remaining, toggle } from './timer'
import type { Timer } from './timer'

interface CardsContext {
  media: ReturnType<typeof useMedia>
  paths: string[]
  dragging: boolean
  onPicking: (active: boolean) => void
  add: (paths: string[]) => void
  remove: (path: string) => void
  notify: (text: string) => void
  remainingMs: number
  running: boolean
  live: boolean
  openTimer: () => void
  timerToggle: () => void
  timerReset: () => void
}

const cards = defineCards<CardsContext>(
  { id: 'media', title: '主页 · 媒体', icon: 'home', render: context => <MediaCard media={context.media} companion={context.live ?
      <button className="companion-timer" onClick={context.openTimer} aria-label="打开专注计时">
        <Icon name="timer" size={21} /><span>{context.running ? '专注计时' : '专注已暂停'}</span>
        <strong>{clock(context.remainingMs)}</strong>
      </button> : null} /> },
  {
    id: 'shelf', title: '文件架', icon: 'shelf',
    render: context => <ShelfCard paths={context.paths} dragging={context.dragging} add={context.add}
      remove={context.remove} notify={context.notify} onPicking={context.onPicking} />,
  },
  {
    id: 'clipboard', title: '剪贴板', icon: 'clipboard',
    render: (context, active) => <ClipboardCard active={active} notify={context.notify} />,
  },
  {
    id: 'timer', title: '计时', icon: 'timer',
    render: context => <TimerCard left={context.remainingMs} running={context.running}
      toggle={context.timerToggle} reset={context.timerReset} />,
  },
)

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
const SETTINGS_KEY = 'omni-island.preferences'

function getPreferences() {
  try { return parsePreferences(localStorage.getItem(SETTINGS_KEY)) }
  catch { return initialPreferences }
}

export function App() {
  const [mode, setMode] = useState<Mode>('floating_window')
  const [notchWidth, setNotchWidth] = useState(0)
  const [prefs, setPrefs] = useState(getPreferences)
  const [canPass, setCanPass] = useState(false)
  const [canDetect, setCanDetect] = useState(false)
  const [shortcut, setShortcut] = useState(false)
  const [shortcutStatus, setShortcutStatus] = useState('')
  const [presentation, setPresentation] = useState<Presentation>('normal')
  const [picking, setPicking] = useState(false)
  const [ready, setReady] = useState(false)
  const [layout, setLayout] = useState<IslandState>('compact')
  const [selected, setSelected] = useState('media')
  const [menu, setMenu] = useState(false)
  const [hud, setHud] = useState<{ text: string; serial: number; signal?: SystemHud }>({ text: '', serial: 0 })
  const [paths, setPaths] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [timer, setTimer] = useState<Timer>(initialTimer)
  const [now, setNow] = useState(Date.now)
  const [inputWarning, setInputWarning] = useState(false)
  const island = useRef<HTMLDivElement>(null)
  const compact = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<StableState>('compact')
  const [manual, setManual] = useState(false)
  const hovered = useRef(false)
  const suppressHover = useRef(false)
  const dragOrigin = useRef<{ state: StableState; card: string } | null>(null)
  const hudTimeout = useRef<number | undefined>(undefined)
  const media = useMedia()
  const left = remaining(timer, now)
  const running = timer.state === 'running' && left > 0
  const live = timer.state !== 'idle' && left > 0
  const expanded = layout === 'expanded'
  const passthrough = prefs.passthrough && canPass && shortcut
  const indicator = prefs.maximizeHint && presentation === 'maximized' && layout === 'compact'
  const capsule = layout === 'compact' ? (live ? 'compact-timer' : indicator ? 'indicator' : 'compact-music') : layout
  const latest = useRef({ manual, menu, picking, prefs, passthrough, expanded, selected, layout })
  latest.current = { manual, menu, picking, prefs, passthrough, expanded, selected, layout }

  const change = useCallback((next: StableState) => {
    window.clearTimeout(hudTimeout.current)
    returnTo.current = next
    setLayout(next)
    setMenu(false)
    if (next === 'compact') {
      setManual(false)
      suppressHover.current = hovered.current
      if (native) void invoke('window_release').catch(() => setInputWarning(true))
    }
  }, [])

  const showHud = useCallback((text: string, signal?: SystemHud) => {
    window.clearTimeout(hudTimeout.current)
    setHud(previous => ({ text, serial: previous.serial + 1, signal }))
    setLayout('hud')
    setMenu(false)
    hudTimeout.current = window.setTimeout(() => setLayout(returnTo.current), 2100)
  }, [])

  const notify = showHud
  const dwell = useMemo(() => createDwell(phase => {
    const current = latest.current
    if (current.picking || current.menu || current.manual || dragOrigin.current ||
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
  }, [dwell, prefs.trigger, passthrough, manual, picking, menu])

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(prefs)) } catch { /* session settings still apply */ }
  }, [prefs])

  useEffect(() => {
    if (!native || !ready) return
    let cancelled = false
    void invoke<boolean>('configure_shortcut', { choice: prefs.shortcut }).then(available => {
      if (cancelled) return
      setShortcut(available)
      setShortcutStatus(!available && prefs.shortcut !== 'off' ? '此环境的全局快捷键不可用，可用托盘呼出。' : '')
    }).catch(error => {
      if (!cancelled) {
        setShortcut(false)
        setShortcutStatus(message(error))
      }
    })
    return () => { cancelled = true }
  }, [prefs.shortcut, ready])

  useEffect(() => {
    if (!native || !ready) return
    void invoke('window_interaction', {
      prefs: { ...prefs, passthrough },
      expanded: expanded || (layout === 'hud' && returnTo.current === 'expanded'),
      busy: picking || dragging,
    }).catch(() => setInputWarning(true))
  }, [prefs, passthrough, expanded, layout, picking, dragging, ready])

  useEffect(() => {
    if (timer.state !== 'running') return
    const update = () => setNow(Date.now())
    const interval = window.setInterval(update, 200)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [timer.state])

  useEffect(() => {
    if (timer.state === 'running' && left === 0) {
      setTimer({ state: 'idle', left: 0 })
      notify('专注结束')
    }
  }, [timer.state, left, notify])

  const add = useCallback((incoming: string[]) => {
    setPaths(current => addPaths(current, incoming))
    notify(incoming.length === 1 ? '已暂存' : '已更新')
  }, [notify])

  useEffect(() => {
    if (!native) return
    let gone = false
    const subscriptions = [
      listen<'open' | 'close'>('island-request', ({ payload }) => {
        dwell.cancel()
        if (payload === 'open') {
          setManual(true)
          change('expanded')
          requestAnimationFrame(() => document.getElementById(`tab-${latest.current.selected}`)?.focus())
        } else if (!latest.current.picking && !dragOrigin.current) change('compact')
      }),
      listen('island-blur', () => {
        const current = latest.current
        if (current.expanded && !current.picking && !dragOrigin.current &&
            (current.manual || current.prefs.trigger === 'click')) change('compact')
      }),
      listen<Presentation>('island-presentation', ({ payload }) => setPresentation(payload)),
      listen<number>('island-display', ({ payload }) => setNotchWidth(payload)),
      listen<SystemHud>('island-system-hud', ({ payload }) => {
        if (!latest.current.menu && !latest.current.picking && !dragOrigin.current) showHud(payload.label, payload)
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
        setCanDetect(value.foregroundDetection)
      }
    }).catch(() => setInputWarning(true)).finally(() => {
      if (!gone) setReady(true)
    })
    return () => {
      gone = true
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten()).catch(() => {})
    }
  }, [add, change, dwell, showHud])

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

  function pointer(phase: 'enter' | 'leave') {
    hovered.current = phase === 'enter'
    if (phase === 'leave') suppressHover.current = false
    const delay = hoverDelay(phase, {
      expanded, enabled: prefs.trigger === 'hover' && !passthrough,
      locked: manual || menu || picking || dragging || layout === 'hud',
      cancelled: suppressHover.current,
    })
    dwell.schedule(phase, delay)
  }

  function collapse() {
    dwell.cancel()
    change('compact')
    requestAnimationFrame(() => compact.current?.focus())
  }

  function closeTimer() {
    setTimer(initialTimer)
    dwell.cancel()
    change('compact')
    requestAnimationFrame(() => compact.current?.focus())
  }

  function switchTimer() {
    const time = Date.now()
    setNow(time)
    setTimer(value => toggle(value, time))
  }

  function resetTimer() {
    setTimer(initialTimer)
    notify('已重置')
  }

  function windowAction(command: 'window_minimize' | 'window_quit') {
    if (native) void invoke(command).catch(error => notify(message(error)))
    setMenu(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      if (menu) setMenu(false)
      else if (layout !== 'compact') collapse()
    }
    if (event.key === 'F10' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'm')) {
      event.preventDefault()
      if (event.key === 'F10') {
        if (layout !== 'expanded') expand(selected, true)
        setMenu(value => !value)
      } else {
        windowAction('window_minimize')
      }
    }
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
    media, paths, dragging, add,
    remove: path => setPaths(current => current.filter(item => item !== path)),
    notify, onPicking: active => {
      if (active) setManual(true)
      setPicking(active)
    }, remainingMs: left, running, live,
    openTimer: () => setSelected('timer'), timerToggle: switchTimer, timerReset: resetTimer,
  }
  return <main className="anchor" data-mode={mode} data-native={native}
    data-notch={notchWidth > 0} data-wide-notch={notchWidth > 160}
    style={{ '--accent': media.accent } as CSSProperties} onKeyDown={onKeyDown}>
    <Ear side="left" />
    <div className={`island ${capsule}`} ref={island} onPointerEnter={() => pointer('enter')} onPointerLeave={() => pointer('leave')}>
      <button ref={compact} className="compact-view compact-expand" tabIndex={layout === 'compact' ? 0 : -1}
        aria-hidden={layout !== 'compact'} disabled={passthrough && layout === 'compact'} aria-label={live ? '展开专注计时' : '展开 OmniIsland'}
        title={platformLabels[mode]} onClick={() => {
          if (!passthrough) expand(live ? 'timer' : selected, prefs.trigger === 'click')
        }}>
        {indicator && !live ? <span className="indicator-dots" /> : live ? <span className="timer-ring"><Icon name="timer" size={20} /></span> : <>
          {media.artwork ? <img className="mini-cover" src={media.artwork} alt="" /> :
            <span className="mini-cover"><Icon name="music" size={14} /></span>}
          <Equalizer playing={media.session?.playing ?? false} />
        </>}
      </button>
      {live && <div className="live-actions" inert={layout !== 'compact' || passthrough}>
        <div className="live-timer-stack">
          <span className="live-timer-num" role="timer">{clock(left)}</span>
          <span className="live-timer-bar" aria-hidden="true"><span style={{ width: `${100 * left / FOCUS_MS}%` }} /></span>
        </div>
        <button className="micro-circle-btn timer-pause" aria-label={running ? '暂停计时' : '继续计时'}
          title={running ? '暂停计时' : '继续计时'} onClick={switchTimer}><Icon name={running ? 'pause' : 'play'} size={12} /></button>
        <button className="micro-circle-btn" aria-label="结束计时" title="结束计时"
          onClick={closeTimer}><Icon name="close" size={12} /></button>
      </div>}

      <button className={`hud-view ${hud.signal ? 'system-hud' : ''}`} tabIndex={layout === 'hud' ? 0 : -1}
        aria-hidden={layout !== 'hud'} aria-label={`${hud.text}${hud.signal ? ` ${hud.signal.percent}%` : ''}，关闭提示`} title={hud.text}
        onClick={() => change(returnTo.current)}>
        <span className="hud-icon"><Icon name={hud.signal?.icon ?? "check"} size={16} /></span>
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
              onClick={() => { setSelected(card.id); setMenu(false) }}>
              <Icon name={card.icon} />
            </button>)}
            <span className="top-icon-btn agent-slot" title="AI 代理插件槽位" aria-label="AI 代理预留"><Icon name="agents" /></span>
          </div>
          <div className="window-controls">
            <button className="top-icon-btn" title="收起" aria-label="收起" onClick={collapse}><Icon name="collapse" /></button>
            <button className="top-icon-btn" title="窗口操作" aria-label="窗口操作" aria-expanded={menu}
              onClick={() => setMenu(value => !value)}><Icon name="settings" /></button>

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
        {menu && <Settings prefs={prefs} canPass={canPass && shortcut} canDetect={canDetect}
          shortcutStatus={shortcutStatus} change={setPrefs}
          minimize={() => windowAction('window_minimize')} quit={() => windowAction('window_quit')} />}
      </div>
    </div>
    <Ear side="right" />
  </main>
}
