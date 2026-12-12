import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { relaunch } from '@tauri-apps/plugin-process'
import { check } from '@tauri-apps/plugin-updater'
import type { Update } from '@tauri-apps/plugin-updater'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from './icons'
import type { IconName } from './icons'
import {
  CARD_CATALOG,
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
  agents: 'agents',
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
    version: '0.3.1',
    autostartSupported: false,
    calendarSupported: true,
    calendarNativeSync: true,
    trayAvailable: true,
  })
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
    setUpdateMsg('已跳过当前更新提醒，蓝色提示点已清除。')
  }

  const activePreview = visibleCardIds(prefs)

  return <div className="settings-shell" data-theme={resolvedTheme}>
    <aside className="settings-sidebar">
      <div className="settings-brand">
        <span className="settings-logo" />
        <div>
          <strong>OmniIsland</strong>
          <small>v{info.version} · {info.os.toUpperCase()}</small>
        </div>
      </div>

      <nav className="settings-nav" aria-label="设置分类">
        <button className={tab === 'pages' ? 'active' : ''} onClick={() => setTab('pages')}>
          <Icon name="home" size={15} /><span>页面与顺序</span>
        </button>
        <button className={tab === 'appearance' ? 'active' : ''} onClick={() => setTab('appearance')}>
          <Icon name="sun" size={15} /><span>主题与外观</span>
        </button>
        <button className={tab === 'modules' ? 'active' : ''} onClick={() => setTab('modules')}>
          <Icon name="weather" size={15} /><span>天气与日历</span>
        </button>
        <button className={tab === 'behavior' ? 'active' : ''} onClick={() => setTab('behavior')}>
          <Icon name="settings" size={15} /><span>触发与系统</span>
        </button>
        <button className={tab === 'updates' ? 'active' : ''} onClick={() => setTab('updates')}>
          <Icon name="download" size={15} /><span>自动更新</span>
        </button>
      </nav>

      <div className="settings-sidebar-foot">
        <button className="danger-btn" onClick={() => { if (native) void invoke('window_quit') }}>
          {info.os === 'macos' ? '关闭偏好设置' : '彻底退出 OmniIsland'}
        </button>
      </div>
    </aside>

    <main className="settings-content">
      {tab === 'pages' && <section className="settings-section">
        <header>
          <h1>灵动岛页面编辑</h1>
          <p>开关卡片或调整顶部图标顺序，修改即时同步到灵动岛。</p>
        </header>

        <div className="preview-strip-card">
          <span className="preview-label">顶栏实时预览</span>
          <div className="preview-island-bar">
            <div className="preview-icons">
              {activePreview.map(id => <span className="preview-icon" key={id} title={CARD_CATALOG[id].title}>
                <Icon name={cardIcons[id]} size={15} />
              </span>)}
            </div>
            <span className="preview-icon" title="设置"><Icon name="settings" size={15} /></span>
          </div>
        </div>

        <div className="editor-list">
          {prefs.cardOrder.map((id, index) => {
            const meta = CARD_CATALOG[id]
            const enabled = prefs.enabledCards[id] !== false
            const activeCount = activePreview.length
            return <div className="editor-row" key={id}>
              <div className="editor-row-info">
                <span className="editor-row-icon"><Icon name={cardIcons[id]} size={16} /></span>
                <div>
                  <strong>{meta.title}</strong>
                  <p>{meta.description}</p>
                </div>
              </div>
              <div className="editor-row-actions">
                <button className="mini-btn" disabled={index === 0} title="上移" onClick={() => reorderCard(id, -1)}>
                  <Icon name="up" size={13} />
                </button>
                <button className="mini-btn" disabled={index === prefs.cardOrder.length - 1} title="下移" onClick={() => reorderCard(id, 1)}>
                  <Icon name="down" size={13} />
                </button>
                <label className="switch">
                  <input type="checkbox" checked={enabled} disabled={enabled && activeCount <= 1}
                    onChange={() => toggleCard(id)} />
                  <span>{enabled ? '启用' : '隐藏'}</span>
                </label>
              </div>
            </div>
          })}
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>主页右侧伴随模块</strong>
              <p>选择展开主页右侧展示的快捷信息卡片</p>
            </div>
            <select value={prefs.homeCompanion} onChange={e => commitPrefs({ ...prefs, homeCompanion: e.target.value as CompanionId })}>
              <option value="none">留白（纯享媒体）</option>
              <option value="weather">实时天气</option>
              <option value="calendar">今日日程</option>
              <option value="agents">Agent 用量</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>收起态胶囊显示</strong>
              <p>灵动岛未展开时默认展示的内容</p>
            </div>
            <select value={prefs.compactDisplay} onChange={e => commitPrefs({ ...prefs, compactDisplay: e.target.value as CompactDisplayId })}>
              <option value="media">媒体波形</option>
              <option value="weather">城市温度</option>
              <option value="agents">Agent 状态</option>
            </select>
          </div>
        </div>
      </section>}

      {tab === 'appearance' && <section className="settings-section">
        <header>
          <h1>主题与外观</h1>
          <p>支持纯黑、纯白两套极简纯色主题，或跟随操作系统外观自动切换。</p>
        </header>

        <div className="theme-grid">
          {([
            { id: 'dark', title: '纯黑深色', desc: '纯粹黑底，与 Mac 刘海融为一体' },
            { id: 'light', title: '纯白浅色', desc: '高对比纯白卡片，日间清晰通透' },
            { id: 'system', title: '跟随系统', desc: '随系统深色 / 浅色模式自动切换' },
          ] as Array<{ id: ThemeMode; title: string; desc: string }>).map(opt => (
            <button key={opt.id}
              className={`theme-card ${prefs.theme === opt.id ? 'active' : ''}`}
              onClick={() => commitPrefs({ ...prefs, theme: opt.id })}>
              <span className={`theme-swatch ${opt.id}`} />
              <strong>{opt.title}</strong>
              <small>{opt.desc}</small>
            </button>
          ))}
        </div>
      </section>}

      {tab === 'modules' && <section className="settings-section">
        <header>
          <h1>天气与日历设置</h1>
          <p>管理多城市天气关注列表以及日历同步来源。</p>
        </header>

        <div className="settings-card">
          <WeatherCityManager prefs={prefs} onChange={action => commitPrefs(changeWeatherCity(readPreferences(prefs), action))} />

          <div className="field-row">
            <div>
              <strong>温度单位</strong>
              <p>统一作用于灵动岛天气页与胶囊温度</p>
            </div>
            <select value={prefs.weatherUnit} onChange={e => commitPrefs({ ...prefs, weatherUnit: e.target.value === 'F' ? 'F' : 'C' })}>
              <option value="C">摄氏度 (℃)</option>
              <option value="F">华氏度 (℉)</option>
            </select>
          </div>
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>{info.calendarNativeSync ? 'macOS 系统日历双向同步' : '本地月历与日程存储'}</strong>
              {!info.calendarNativeSync && <p>当前系统使用本地 JSON 持久化日程。</p>}
            </div>
            {info.calendarNativeSync ? (calStatus?.permission === 'authorized'
              ? <span className="status-pill ok">已授权 · {calStatus.calendarCount} 个日历</span>
              : null)
              : <span className="status-pill ok">本地存储已就绪</span>}
          </div>
          {info.calendarNativeSync && (calendar.requesting || calStatus?.permission !== 'authorized') &&
            <div className="field-row"><CalendarAccess calendar={calendar} /></div>}
        </div>
      </section>}

      {tab === 'behavior' && <section className="settings-section">
        <header>
          <h1>触发与系统行为</h1>
          <p>配置悬停展开、全局快捷键及后台驻留策略。</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>展开触发方式</strong>
              <p>悬停模式移入 150ms 自动展开，移出 260ms 自动收起</p>
            </div>
            <select value={prefs.trigger} onChange={e => commitPrefs({ ...prefs, trigger: e.target.value === 'click' ? 'click' : 'hover' })}>
              <option value="hover">悬停展开</option>
              <option value="click">点击展开</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>全局呼出快捷键</strong>
              <p>在任意应用中展开或收起灵动岛</p>
            </div>
            <select value={prefs.shortcut} onChange={e => {
              const v = e.target.value
              const shortcut = v === 'alt_space' || v === 'off' ? v : 'shift_space'
              commitPrefs({ ...prefs, shortcut, passthrough: shortcut === 'off' ? false : prefs.passthrough })
            }}>
              <option value="shift_space">{info.os === 'macos' ? '⌘ + Shift + Space' : 'Ctrl + Shift + Space'}</option>
              <option value="alt_space">{info.os === 'macos' ? 'Option + Shift + Space' : 'Alt + Shift + Space'}</option>
              <option value="off">关闭</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>收起时鼠标穿透</strong>
              <p>鼠标点击与悬停直接穿透到底层窗口，仅通过快捷键展开</p>
            </div>
            <input type="checkbox" checked={prefs.passthrough} disabled={prefs.shortcut === 'off'}
              onChange={e => commitPrefs({ ...prefs, passthrough: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>全屏自动避让</strong>
              <p>全屏应用前台时自动隐藏灵动岛</p>
            </div>
            <input type="checkbox" checked={prefs.avoidFullscreen} disabled={info.os !== 'macos'}
              onChange={e => commitPrefs({ ...prefs, avoidFullscreen: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>最大化时收成指示条</strong>
              <p>最大化应用窗口时避免遮挡标题栏</p>
            </div>
            <input type="checkbox" checked={prefs.maximizeHint} disabled={info.os !== 'macos'}
              onChange={e => commitPrefs({ ...prefs, maximizeHint: e.target.checked })} />
          </div>
        </div>

        <div className="settings-card">
          {info.autostartSupported ? <div className="field-row">
            <div>
              <strong>开机自动启动</strong>
              <p>{info.os === 'windows' ? '随 Windows 登录静默启动至托盘' : '写入 XDG autostart 随桌面登录启动'}</p>
            </div>
            <input type="checkbox" checked={autostart} onChange={e => void toggleAutostart(e.target.checked)} />
          </div> : <div className="field-row">
            <div>
              <strong>macOS ⌘Q 驻留模式</strong>
              <p>按 ⌘Q 仅退出程序坞（Dock），灵动岛与顶部菜单栏图标保持运行；右键菜单栏图标可随时打开设置或彻底退出。</p>
            </div>
          </div>}
        </div>
      </section>}

      {tab === 'updates' && <section className="settings-section">
        <header>
          <h1>自动更新与关于</h1>
          <p>开启自动检查后，发现新版将在灵动岛设置图标右上角显示蓝色提示点。</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>自动检查更新</strong>
              <p>后台定期轮询 GitHub Release；检测到新版本时在收起态与展开态显示蓝色提示点</p>
            </div>
            <input type="checkbox" checked={prefs.autoCheckUpdate}
              onChange={e => commitPrefs({ ...prefs, autoCheckUpdate: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>OmniIsland v{info.version}</strong>
              <p>平台：{info.os} ({info.arch})</p>
            </div>
            <button className="pill-btn small primary" disabled={updateState === 'checking' || updateState === 'downloading'}
              onClick={() => void checkForUpdate(true)}>
              {updateState === 'checking' ? '检查中…' : '立即检查更新'}
            </button>
          </div>

          {updateState === 'prompt' && pendingUpdate && <div className="update-box">
            <div className="update-box-head">
              <strong>发现新版本 v{pendingUpdate.version}，是否下载更新？</strong>
            </div>
            <p className="update-notes">{pendingUpdate.body || '包含功能升级与三端稳定性优化。'}</p>
            <div className="update-actions">
              <button className="pill-btn small primary" onClick={() => void confirmDownloadUpdate()}>是，立即下载并重启</button>
              <button className="pill-btn small" onClick={declineUpdate}>否，暂不更新</button>
            </div>
          </div>}

          {updateState === 'downloading' && <div className="update-box">
            <strong>正在下载更新安装包… {progress}%</strong>
            <div className="update-prog"><span style={{ width: `${progress}%` }} /></div>
            <p className="update-notes">下载并校验签名完成后将自动重启应用。</p>
          </div>}

          {updateMsg && <p className={`update-status ${updateState === 'error' ? 'err' : ''}`}>{updateMsg}</p>}
        </div>
      </section>}
    </main>
  </div>
}
