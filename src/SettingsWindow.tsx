import { Extensions } from './cards/Extensions'
import { useDnd } from './cards/NotificationsCard'
import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { relaunch } from '@tauri-apps/plugin-process'
import { check } from '@tauri-apps/plugin-updater'
import type { Update } from '@tauri-apps/plugin-updater'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from './icons'
import type { IconName } from './icons'
import type { LocaleMode, TranslationKey } from './i18n'
import { createTranslator, resolveLocale } from './i18n'
import { I18nProvider } from './locale'
import {
  activities,
  DISMISSED_UPDATE_KEY,
  moveCardOrder,
  parsePreferences,
  readPreferences,
  resolveTheme,
  SETTINGS_KEY,
  visibleCardIds,
} from './interaction'
import type { CompactDisplayId, CompanionId, IslandCardId, Preferences, ThemeMode } from './interaction'
import { message, native } from './native'
import type { PlatformInfo } from './native'
import { CalendarAccess } from './CalendarAccess'
import { useCalendar } from './calendar'
import { WeatherCityManager } from './WeatherCityManager'
import { changeWeatherCity } from './weatherCities'

type Tab = 'pages' | 'appearance' | 'modules' | 'behavior' | 'updates'

const cardIcons: Record<IslandCardId, IconName> = {
  media: 'home',
  shelf: 'shelf',
  weather: 'weather',
  calendar: 'calendar',
  clipboard: 'clipboard',
  notifications: 'bell', monitor: 'pulse',
  extensions: 'extensions',
  agents: 'agents',
}

const cardTitleKeys: Record<IslandCardId, TranslationKey> = {
  media: 'app.card.media',
  shelf: 'app.card.shelf',
  weather: 'settings.cards.weather.title',
  calendar: 'app.card.calendar',
  clipboard: 'settings.cards.clipboard.title',
  notifications: 'app.card.notifications', monitor: 'app.card.monitor',
  extensions: 'app.card.extensions', agents: 'app.card.agents',
}

const cardDescKeys: Record<IslandCardId, TranslationKey> = {
  media: 'settings.cards.media.desc',
  shelf: 'settings.cards.shelf.desc',
  weather: 'settings.cards.weather.desc',
  calendar: 'settings.cards.calendar.desc',
  clipboard: 'settings.cards.clipboard.desc',
  notifications: 'notice.desc', monitor: 'monitor.desc',
  extensions: 'extensions.description',
  agents: 'settings.cards.agents.desc',
}

export function SettingsWindow() {
  const initialTab = new URLSearchParams(window.location.search).get('tab')
  const [tab, setTab] = useState<Tab>(
    initialTab === 'appearance' || initialTab === 'modules' || initialTab === 'behavior' || initialTab === 'updates'
      ? initialTab
      : 'pages',
  )
  const [prefs, setPrefs] = useState(() => readPreferences())
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true)
  const [info, setInfo] = useState<PlatformInfo>({
    os: 'macos',
    arch: 'aarch64',
    version: '—',
    autostartSupported: false,
    calendarSupported: true,
    calendarNativeSync: true,
    globalShortcut: false,
    foregroundDetection: false,
    trayAvailable: true,
  })
  const resolvedLocale = resolveLocale(prefs.locale, typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
  const t = createTranslator(resolvedLocale)
  const [autostart, setAutostart] = useState(false)
  const calendar = useCalendar(undefined, info.calendarNativeSync)
  const calStatus = calendar.status
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null)
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'prompt' | 'latest' | 'downloading' | 'error'>('idle')
  const [updateMsg, setUpdateMsg] = useState('')
  const [progress, setProgress] = useState(0)

  const resolvedTheme = resolveTheme(prefs.theme, systemDark)

  useEffect(() => {
    document.body.classList.add('settings-body')
    return () => document.body.classList.remove('settings-body')
  }, [])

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

  const checkForUpdate = useCallback(async (forceClearDismiss = false) => {
    if (!native) return
    setUpdateState('checking')
    setUpdateMsg('')
    try {
      const update = await check()
      if (!update) {
        setPendingUpdate(null)
        setUpdateState('latest')
        setUpdateMsg(`当前已是最新版本 v${info.version}`)
        void emit('omni:update-status', { version: null })
        return
      }
      if (forceClearDismiss) {
        try { localStorage.removeItem(DISMISSED_UPDATE_KEY) } catch { /* ignore */ }
      }
      setPendingUpdate(update)
      setUpdateState('prompt')
      void emit('omni:update-status', { version: update.version })
    } catch (err) {
      setUpdateState('error')
      setUpdateMsg(message(err))
    }
  }, [info.version])

  useEffect(() => {
    if (!native) return
    void invoke<PlatformInfo>('app_platform_info').then(res => {
      setInfo(res)
      if (res.autostartSupported) {
        void invoke<boolean>('autostart_get').then(setAutostart).catch(() => {})
      }
    }).catch(() => {})

    const unlistenTab = listen<string>('settings-tab', ({ payload }) => {
      if (payload === 'pages' || payload === 'appearance' || payload === 'modules' || payload === 'behavior' || payload === 'updates') {
        setTab(payload)
      }
    })
    const unlistenPrefs = listen<Preferences>('omni:prefs-changed', ({ payload }) => {
      setPrefs(readPreferences(parsePreferences(JSON.stringify(payload))))
    })
    return () => {
      for (const subscription of [unlistenTab, unlistenPrefs]) void subscription.then(stop => stop()).catch(() => {})
    }
  }, [])

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === SETTINGS_KEY) setPrefs(readPreferences(parsePreferences(event.newValue)))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Auto-load prompt when user arrives at Updates tab
  useEffect(() => {
    if (tab === 'updates' && updateState === 'idle' && native) {
      void checkForUpdate(false)
    }
  }, [tab, updateState, checkForUpdate])

  function commitPrefs(next: Preferences) {
    setPrefs(next)
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)) } catch { /* ignore */ }
    if (native) void emit('omni:prefs-changed', next)
  }

  function toggleCard(id: IslandCardId) {
    const currentlyOn = prefs.enabledCards[id] !== false
    const activeCount = visibleCardIds(prefs).length
    if (currentlyOn && activeCount <= 1) return
    commitPrefs({
      ...prefs,
      enabledCards: { ...prefs.enabledCards, [id]: !currentlyOn },
    })
  }

  function reorderCard(id: IslandCardId, delta: -1 | 1) {
    commitPrefs({
      ...prefs,
      cardOrder: moveCardOrder(prefs.cardOrder, id, delta),
    })
  }

  async function toggleAutostart(enabled: boolean) {
    if (!native) return
    try {
      const actual = await invoke<boolean>('autostart_set', { enabled })
      setAutostart(actual)
    } catch (err) {
      setUpdateMsg(message(err))
    }
  }

  async function confirmDownloadUpdate() {
    if (!pendingUpdate) return
    setUpdateState('downloading')
    setUpdateMsg('')
    setProgress(0)
    try {
      let total = 0
      let loaded = 0
      await pendingUpdate.downloadAndInstall(event => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          loaded += event.data.chunkLength
          if (total > 0) setProgress(Math.min(100, Math.round((loaded / total) * 100)))
        } else if (event.event === 'Finished') {
          setProgress(100)
        }
      })
      try { localStorage.removeItem(DISMISSED_UPDATE_KEY) } catch { /* ignore */ }
      void emit('omni:update-status', { version: null })
      await relaunch()
    } catch (err) {
      setUpdateState('error')
      setUpdateMsg(message(err))
    }
  }

  function declineUpdate() {
    const version = pendingUpdate?.version ?? ''
    if (version) {
      try { localStorage.setItem(DISMISSED_UPDATE_KEY, version) } catch { /* ignore */ }
      void emit('omni:update-dismissed', { version })
    }
    setPendingUpdate(null)
    setUpdateState('idle')
    setUpdateMsg(t('update.dismissed'))
  }

  const { dnd, setDnd } = useDnd()
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
          (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]'))) return
      if (native) void invoke('close_settings')
      else window.close()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [])

  const activePreview = visibleCardIds(prefs)

  return <I18nProvider mode={prefs.locale}><div className="settings-shell" data-theme={resolvedTheme}>
    <aside className="settings-sidebar">
      <div className="settings-brand">
        <span className="settings-logo" />
        <div>
          <strong>OmniIsland</strong>
          <small>v{info.version} · {info.os.toUpperCase()}</small>
        </div>
      </div>

      <nav className="settings-nav" aria-label={t('settings.nav.label')}>
        <button className={tab === 'pages' ? 'active' : ''} onClick={() => setTab('pages')}>
          <Icon name="home" size={14} /><span>{t('settings.nav.pages')}</span>
        </button>
        <button className={tab === 'appearance' ? 'active' : ''} onClick={() => setTab('appearance')}>
          <Icon name="sun" size={14} /><span>{t('settings.nav.appearance')}</span>
        </button>
        <button className={tab === 'modules' ? 'active' : ''} onClick={() => setTab('modules')}>
          <Icon name="weather" size={14} /><span>{t('settings.nav.modules')}</span>
        </button>
        <button className={tab === 'behavior' ? 'active' : ''} onClick={() => setTab('behavior')}>
          <Icon name="settings" size={14} /><span>{t('settings.nav.behavior')}</span>
        </button>
        <button className={tab === 'updates' ? 'active' : ''} onClick={() => setTab('updates')}>
          <Icon name="download" size={14} /><span>{t('settings.nav.updates')}</span>
        </button>
      </nav>

      <div className="settings-sidebar-foot">
        <button className="danger-btn" onClick={() => { if (native) void invoke('window_quit') }}>
          {info.os === 'macos' ? t('settings.quit.closePreferences') : t('settings.quit.quitApp')}
        </button>
      </div>
    </aside>

    <main className="settings-content">
      {tab === 'pages' && <section className="settings-section">
        <header>
          <h1>{t('settings.pages.title')}</h1>
          <p>{t('settings.pages.desc')}</p>
        </header>

        <div className="preview-strip-card">
          <span className="preview-label">{t('settings.preview.label')}</span>
          <div className="preview-island-bar">
            <div className="preview-icons">
              {activePreview.map(id => <span className="preview-icon" key={id} title={t(cardTitleKeys[id])}>
                <Icon name={cardIcons[id]} size={14} />
              </span>)}
            </div>
            <span className="preview-icon" title={t('settings.preview.settings')}><Icon name="settings" size={14} /></span>
          </div>
        </div>

        <Extensions active manage />
        <div className="editor-list">
          {prefs.cardOrder.map((id, index) => {
            const enabled = prefs.enabledCards[id] !== false
            const activeCount = activePreview.length
            return <div className="editor-row" key={id}>
              <div className="editor-row-info">
                <span className="editor-row-icon"><Icon name={cardIcons[id]} size={15} /></span>
                <div>
                  <strong>{t(cardTitleKeys[id])}</strong>
                  <p>{t(cardDescKeys[id])}</p>
                </div>
              </div>
              <div className="editor-row-actions">
                <button className="mini-btn" disabled={index === 0} title={t('settings.editor.moveUp')} onClick={() => reorderCard(id, -1)}>
                  <Icon name="up" size={13} />
                </button>
                <button className="mini-btn" disabled={index === prefs.cardOrder.length - 1} title={t('settings.editor.moveDown')} onClick={() => reorderCard(id, 1)}>
                  <Icon name="down" size={13} />
                </button>
                <label className="switch">
                  <input type="checkbox" checked={enabled} disabled={enabled && activeCount <= 1}
                    aria-label={t(cardTitleKeys[id])}
                    onChange={() => toggleCard(id)} />
                </label>
              </div>
            </div>
          })}
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{t('settings.pages.companion.title')}</strong>
              <p>{t('settings.pages.companion.desc')}</p>
            </div>
            <select value={prefs.homeCompanion} onChange={e => commitPrefs({ ...prefs, homeCompanion: e.target.value as CompanionId })}>
              <option value="none">{t('settings.pages.companion.none')}</option>
              <option value="weather">{t('settings.cards.weather.title')}</option>
              <option value="calendar">{t('calendar.companion.title')}</option>
              <option value="agents">{t('app.card.agents')}</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.pages.compact.title')}</strong>
              <p>{t('settings.pages.compact.desc')}</p>
            </div>
            <select disabled={!!prefs.activityOrder.length} value={prefs.compactDisplay} onChange={e => commitPrefs({ ...prefs, compactDisplay: e.target.value as CompactDisplayId })}>
              <option value="media">{t('settings.pages.compact.media')}</option>
              <option value="weather">{t('settings.pages.compact.weather')}</option>
              <option value="agents">{t('settings.pages.compact.agents')}</option>
            </select>
          </div>
          <label className="field-row">
            <div><strong>{t('layout.order')}</strong><p>{t('layout.orderHint')}</p></div>
            <input type="checkbox" checked={!!prefs.activityOrder.length}
              onChange={e => commitPrefs({ ...prefs, activityOrder: e.target.checked ? [...activities] : [] })} />
          </label>
          {prefs.activityOrder.map((item, index) => <label className="field-row" key={index}>
            <strong>{index + 1}</strong>
            <select value={item} onChange={e => {
              const order = [...prefs.activityOrder]
              const target = order.findIndex(v => v === e.target.value)
              if (target < 0) return
              order[index] = order[target]!
              order[target] = item
              commitPrefs({ ...prefs, activityOrder: order })
            }}>
              {activities.map(key => <option key={key} value={key}>{t(`layout.${key}`)}</option>)}
            </select>
          </label>)}
          <label className="field-row">
            <strong>{t('layout.side')}</strong>
            <select value={prefs.sidePlayer} onChange={e => commitPrefs({ ...prefs, sidePlayer: e.target.value as Preferences['sidePlayer'] })}>
              {(['left', 'right', 'none'] as const).map(key => <option key={key} value={key}>{t(`layout.${key}`)}</option>)}
            </select>
          </label>
        </div>
      </section>}

      {tab === 'appearance' && <section className="settings-section">
        <header>
          <h1>{t('settings.appearance.title')}</h1>
          <p>{t('settings.appearance.desc')}</p>
        </header>

        <div className="theme-grid">
          {([
            { id: 'dark', title: t('settings.appearance.dark.title'), desc: t('settings.appearance.dark.desc') },
            { id: 'light', title: t('settings.appearance.light.title'), desc: t('settings.appearance.light.desc') },
            { id: 'system', title: t('common.followSystem'), desc: t('settings.appearance.system.desc') },
          ] as Array<{ id: ThemeMode; title: string; desc: string }>).map(opt => (
            <button key={opt.id}
              aria-pressed={prefs.theme === opt.id} className={`theme-card ${prefs.theme === opt.id ? 'active' : ''}`}
              onClick={() => commitPrefs({ ...prefs, theme: opt.id })}>
              <span className={`theme-swatch ${opt.id}`} />
              <strong>{opt.title}</strong>
              <small>{opt.desc}</small>
            </button>
          ))}
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{t('settings.language.title')}</strong>
              <p>{t('settings.language.desc')}</p>
            </div>
            <select aria-label={t('settings.language.title')} value={prefs.locale}
              onChange={e => {
                const v = e.target.value
                const locale: LocaleMode = v === 'zh-CN' || v === 'en-US' ? v : 'system'
                commitPrefs({ ...prefs, locale })
              }}>
              <option value="system">{t('common.followSystem')}</option>
              <option value="zh-CN">{t('settings.language.zh')}</option>
              <option value="en-US">{t('settings.language.en')}</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.compactClock.label')}</strong>
              <p>{t('settings.compactClock.desc')}</p>
            </div>
            <input type="checkbox" aria-label={t('settings.compactClock.label')} checked={prefs.compactClock}
              onChange={e => commitPrefs({ ...prefs, compactClock: e.target.checked })} />
          </div>
          <label className="field-row">
            <div><strong>{t('desk.dual')}</strong><p>{t('desk.dualHint')}</p></div>
            <input type="checkbox" checked={prefs.dualActivity}
              onChange={e => commitPrefs({ ...prefs, dualActivity: e.target.checked })} />
          </label>
          {(['compactLyrics', 'reduceMotion', 'deviceHud'] as const).map(key => <label className="field-row" key={key}>
            <div><strong>{t(`layout.${key}`)}</strong>
              {key !== 'compactLyrics' && <p>{t(key === 'deviceHud' ? 'layout.deviceHint' : 'layout.wave')}</p>}
            </div>
            <input type="checkbox" checked={prefs[key]} onChange={e => commitPrefs({ ...prefs, [key]: e.target.checked })} />
          </label>)}
          <label className="field-row">
            <div><strong>{t('notice.dnd')}</strong><p>{t('desk.dndHint')}</p></div>
            <input type="checkbox" checked={dnd} onChange={e => setDnd(e.target.checked)} />
          </label>
          <div className="field-row"><p>{t('desk.shortcuts')}</p></div>
        </div>
      </section>}

      {tab === 'modules' && <section className="settings-section">
        <header>
          <h1>{t('settings.modules.title')}</h1>
          <p>{t('settings.modules.desc')}</p>
        </header>

        <div className="settings-card">
          <WeatherCityManager prefs={prefs} onChange={action => commitPrefs(changeWeatherCity(readPreferences(prefs), action))} />

          <div className="field-row">
            <div>
              <strong>{t('settings.modules.unit.title')}</strong>
              <p>{t('settings.modules.unit.desc')}</p>
            </div>
            <select value={prefs.weatherUnit} onChange={e => commitPrefs({ ...prefs, weatherUnit: e.target.value === 'F' ? 'F' : 'C' })}>
              <option value="C">{t('settings.modules.unit.celsius')}</option>
              <option value="F">{t('settings.modules.unit.fahrenheit')}</option>
            </select>
          </div>
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{info.calendarNativeSync ? t('settings.modules.calendar.native.title') : t('settings.modules.calendar.local.title')}</strong>
              {!info.calendarNativeSync && <p>{t('settings.modules.calendar.local.desc')}</p>}
            </div>
            {info.calendarNativeSync ? (calStatus?.permission === 'authorized'
              ? <span className="status-pill ok">{t('settings.modules.calendar.authorized', { count: calStatus.calendarCount })}</span>
              : null)
              : <span className="status-pill ok">{t('settings.modules.calendar.localReady')}</span>}
          </div>
          {info.calendarNativeSync && (calendar.requesting || calStatus?.permission !== 'authorized') &&
            <div className="field-row"><CalendarAccess calendar={calendar} /></div>}
        </div>
      </section>}

      {tab === 'behavior' && <section className="settings-section">
        <header>
          <h1>{t('settings.behavior.title')}</h1>
          <p>{t('settings.behavior.desc')}</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{t('settings.behavior.trigger.title')}</strong>
              <p>{t('settings.behavior.trigger.desc')}</p>
            </div>
            <select value={prefs.trigger} onChange={e => commitPrefs({ ...prefs, trigger: e.target.value === 'click' ? 'click' : 'hover' })}>
              <option value="hover">{t('settings.behavior.trigger.hover')}</option>
              <option value="click">{t('settings.behavior.trigger.click')}</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.behavior.shortcut.title')}</strong>
              <p>{t(info.globalShortcut ? 'settings.behavior.shortcut.desc' : 'settings.behavior.noShortcut')}</p>
            </div>
            <select disabled={!info.globalShortcut} value={prefs.shortcut} onChange={e => {
              const v = e.target.value
              const shortcut = v === 'alt_space' || v === 'off' ? v : 'shift_space'
              commitPrefs({ ...prefs, shortcut, passthrough: shortcut === 'off' ? false : prefs.passthrough })
            }}>
              <option value="shift_space">{info.os === 'macos' ? '⌘ + Shift + Space' : 'Ctrl + Shift + Space'}</option>
              <option value="alt_space">{info.os === 'macos' ? 'Option + Shift + Space' : 'Alt + Shift + Space'}</option>
              <option value="off">{t('settings.behavior.shortcut.off')}</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.behavior.passthrough.title')}</strong>
              <p>{t('settings.behavior.passthrough.desc')}</p>
            </div>
            <input type="checkbox" checked={prefs.passthrough} disabled={!info.globalShortcut || prefs.shortcut === 'off'}
              onChange={e => commitPrefs({ ...prefs, passthrough: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.behavior.fullscreen.title')}</strong>
              <p>{t(info.foregroundDetection ? 'settings.behavior.fullscreen.desc' : 'settings.behavior.noForeground')}</p>
            </div>
            <input type="checkbox" checked={prefs.avoidFullscreen} disabled={!info.foregroundDetection}
              onChange={e => commitPrefs({ ...prefs, avoidFullscreen: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>{t('settings.behavior.maximize.title')}</strong>
              <p>{t('settings.behavior.maximize.desc')}</p>
            </div>
            <input type="checkbox" checked={prefs.maximizeHint} disabled={!info.foregroundDetection}
              onChange={e => commitPrefs({ ...prefs, maximizeHint: e.target.checked })} />
          </div>
        </div>

        <div className="settings-card">
          {info.autostartSupported ? <div className="field-row">
            <div>
              <strong>{t('settings.behavior.autostart.title')}</strong>
              <p>{info.os === 'windows' ? t('settings.behavior.autostart.windows') : t('settings.behavior.autostart.linux')}</p>
            </div>
            <input type="checkbox" checked={autostart} onChange={e => void toggleAutostart(e.target.checked)} />
          </div> : <div className="field-row">
            <div>
              <strong>{t('settings.behavior.resident.title')}</strong>
              <p>{t('settings.behavior.resident.desc')}</p>
            </div>
          </div>}
        </div>
      </section>}

      {tab === 'updates' && <section className="settings-section">
        <header>
          <h1>{t('update.page.title')}</h1>
          <p>{t('update.page.desc')}</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{t('update.autoCheck.title')}</strong>
              <p>{t('update.autoCheck.desc')}</p>
            </div>
            <input type="checkbox" checked={prefs.autoCheckUpdate}
              onChange={e => commitPrefs({ ...prefs, autoCheckUpdate: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>OmniIsland v{info.version}</strong>
              <p>{t('update.about.platform', { os: info.os, arch: info.arch })}</p>
            </div>
            <button className="pill-btn small primary" disabled={updateState === 'checking' || updateState === 'downloading'}
              onClick={() => void checkForUpdate(true)}>
              {updateState === 'checking' ? t('update.checking') : t('update.check')}
            </button>
          </div>

          {updateState === 'prompt' && pendingUpdate && <div className="update-box">
            <div className="update-box-head">
              <strong>{t('update.prompt', { version: pendingUpdate.version })}</strong>
            </div>
            <p className="update-notes">{pendingUpdate.body || t('update.notes.fallback')}</p>
            <div className="update-actions">
              <button className="pill-btn small primary" onClick={() => void confirmDownloadUpdate()}>{t('update.confirm')}</button>
              <button className="pill-btn small" onClick={declineUpdate}>{t('update.decline')}</button>
            </div>
          </div>}

          {updateState === 'downloading' && <div className="update-box">
            <strong>{t('update.progress', { percent: progress })}</strong>
            <div className="update-prog"><span style={{ width: `${progress}%` }} /></div>
            <p className="update-notes">{t('update.restartNote')}</p>
          </div>}

          {updateMsg && <p className={`update-status ${updateState === 'error' ? 'err' : ''}`}>{updateMsg}</p>}
        </div>
      </section>}
    </main>
  </div></I18nProvider>
}
