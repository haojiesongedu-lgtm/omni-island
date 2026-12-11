import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { relaunch } from '@tauri-apps/plugin-process'
import { check } from '@tauri-apps/plugin-updater'
import { useEffect, useState } from 'react'
import { Icon } from './icons'
import type { IconName } from './icons'
import {
  CARD_CATALOG,
  initialPreferences,
  moveCardOrder,
  parsePreferences,
  SETTINGS_KEY,
  visibleCardIds,
} from './interaction'
import type { CompactDisplayId, CompanionId, IslandCardId, Preferences } from './interaction'
import { message, native } from './native'
import type { CalendarStatus, PlatformInfo } from './native'

type Tab = 'pages' | 'modules' | 'behavior' | 'updates'

const cardIcons: Record<IslandCardId, IconName> = {
  media: 'home',
  shelf: 'shelf',
  weather: 'weather',
  calendar: 'calendar',
  clipboard: 'clipboard',
  agents: 'agents',
}

function loadPrefs(): Preferences {
  try { return parsePreferences(localStorage.getItem(SETTINGS_KEY)) }
  catch { return initialPreferences }
}

export function SettingsWindow() {
  const initialTab = new URLSearchParams(window.location.search).get('tab')
  const [tab, setTab] = useState<Tab>(
    initialTab === 'modules' || initialTab === 'behavior' || initialTab === 'updates' ? initialTab : 'pages',
  )
  const [prefs, setPrefs] = useState<Preferences>(loadPrefs)
  const [info, setInfo] = useState<PlatformInfo>({
    os: 'macos',
    arch: 'aarch64',
    version: '0.2.0',
    autostartSupported: false,
    calendarSupported: true,
    trayAvailable: true,
  })
  const [autostart, setAutostart] = useState(false)
  const [calStatus, setCalStatus] = useState<CalendarStatus | null>(null)
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'available' | 'latest' | 'downloading' | 'error'>('idle')
  const [updateMsg, setUpdateMsg] = useState('')
  const [updateVersion, setUpdateVersion] = useState('')
  const [updateNotes, setUpdateNotes] = useState('')
  const [progress, setProgress] = useState(0)
  const [cityDraft, setCityDraft] = useState(prefs.weatherCity)

  useEffect(() => {
    document.body.classList.add('settings-body')
    return () => document.body.classList.remove('settings-body')
  }, [])

  useEffect(() => {
    if (!native) return
    void invoke<PlatformInfo>('app_platform_info').then(res => {
      setInfo(res)
      if (res.autostartSupported) {
        void invoke<boolean>('autostart_get').then(setAutostart).catch(() => {})
      }
      if (res.calendarSupported) {
        void invoke<CalendarStatus>('calendar_status', { days: prefs.calendarDays }).then(setCalStatus).catch(() => {})
      }
    }).catch(() => {})

    const unlistenTab = listen<string>('settings-tab', ({ payload }) => {
      if (payload === 'pages' || payload === 'modules' || payload === 'behavior' || payload === 'updates') {
        setTab(payload)
      }
    })
    return () => {
      void unlistenTab.then(fn => fn()).catch(() => {})
    }
  }, [prefs.calendarDays])

  function commitPrefs(next: Preferences) {
    setPrefs(next)
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)) } catch { /* ignore */ }
    if (native) void emit('omni:prefs-changed', next)
  }

  function toggleCard(id: IslandCardId) {
    const currentlyOn = prefs.enabledCards[id] !== false
    const activeCount = visibleCardIds(prefs, info.calendarSupported).length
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

  async function requestCalendar() {
    if (!native) return
    try {
      await invoke('calendar_request_access')
      const res = await invoke<CalendarStatus>('calendar_status', { days: prefs.calendarDays })
      setCalStatus(res)
    } catch { /* ignore */ }
  }

  async function checkUpdate(installNow = false) {
    if (!native) return
    setUpdateState('checking')
    setUpdateMsg('')
    try {
      const update = await check()
      if (!update) {
        setUpdateState('latest')
        setUpdateMsg(`当前已是最新版本 v${info.version}`)
        return
      }
      setUpdateVersion(update.version)
      setUpdateNotes(update.body || '包含体验优化与跨平台问题修复。')
      if (!installNow) {
        setUpdateState('available')
        return
      }
      setUpdateState('downloading')
      let total = 0
      let loaded = 0
      await update.downloadAndInstall(event => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          loaded += event.data.chunkLength
          if (total > 0) setProgress(Math.min(100, Math.round((loaded / total) * 100)))
        } else if (event.event === 'Finished') {
          setProgress(100)
        }
      })
      await relaunch()
    } catch (err) {
      setUpdateState('error')
      setUpdateMsg(message(err))
    }
  }

  const editableCards = prefs.cardOrder.filter(id => id !== 'calendar' || info.calendarSupported)
  const activePreview = visibleCardIds(prefs, info.calendarSupported)

  return <div className="settings-shell">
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
          <Icon name="home" size={15} /><span>灵动岛页面编辑</span>
        </button>
        <button className={tab === 'modules' ? 'active' : ''} onClick={() => setTab('modules')}>
          <Icon name="weather" size={15} /><span>天气 · 日历 · 剪贴板</span>
        </button>
        <button className={tab === 'behavior' ? 'active' : ''} onClick={() => setTab('behavior')}>
          <Icon name="settings" size={15} /><span>触发与系统行为</span>
        </button>
        <button className={tab === 'updates' ? 'active' : ''} onClick={() => setTab('updates')}>
          <Icon name="download" size={15} /><span>关于与软件内更新</span>
        </button>
      </nav>

      <div className="settings-sidebar-foot">
        <button className="danger-btn" onClick={() => { if (native) void invoke('window_quit') }}>
          彻底退出 OmniIsland
        </button>
      </div>
    </aside>

    <main className="settings-content">
      {tab === 'pages' && <section className="settings-section">
        <header>
          <h1>灵动岛页面编辑</h1>
          <p>自定义灵动岛顶栏显示的页面、排序顺序、主页右侧伴随区及收起胶囊形态，修改后即时同步生效。</p>
        </header>

        <div className="preview-strip-card">
          <span className="preview-label">顶栏实时排列预览</span>
          <div className="preview-island-bar">
            <div className="preview-icons">
              {activePreview.map(id => <span className="preview-icon" key={id} title={CARD_CATALOG[id].title}>
                <Icon name={cardIcons[id]} size={15} />
              </span>)}
            </div>
            <span className="preview-icon" title="偏好设置"><Icon name="settings" size={15} /></span>
          </div>
        </div>

        <div className="editor-list">
          {editableCards.map((id, index) => {
            const meta = CARD_CATALOG[id]
            const enabled = prefs.enabledCards[id] !== false
            const activeCount = activePreview.length
            return <div className="editor-row" key={id}>
              <div className="editor-row-info">
                <span className="editor-row-icon"><Icon name={cardIcons[id]} size={16} /></span>
                <div>
                  <strong>{meta.title} {meta.macosOnly ? <em>仅 macOS</em> : null}</strong>
                  <p>{meta.description}</p>
                </div>
              </div>
              <div className="editor-row-actions">
                <button className="mini-btn" disabled={index === 0} title="上移" onClick={() => reorderCard(id, -1)}>
                  <Icon name="up" size={13} />
                </button>
                <button className="mini-btn" disabled={index === editableCards.length - 1} title="下移" onClick={() => reorderCard(id, 1)}>
                  <Icon name="down" size={13} />
                </button>
                <label className="switch">
                  <input type="checkbox" checked={enabled} disabled={enabled && activeCount <= 1}
                    onChange={() => toggleCard(id)} />
                  <span>{enabled ? '显示' : '隐藏'}</span>
                </label>
              </div>
            </div>
          })}
        </div>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>主页右侧伴随模块</strong>
              <p>选择展开主页右侧栏展示的快捷信息卡片</p>
            </div>
            <select value={prefs.homeCompanion} onChange={e => commitPrefs({ ...prefs, homeCompanion: e.target.value as CompanionId })}>
              <option value="none">留白（纯享媒体）</option>
              <option value="weather">实时天气摘要</option>
              {info.calendarSupported && <option value="calendar">Mac 日历日程</option>}
              <option value="agents">Agent 用量状态</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>收起态胶囊优先显示</strong>
              <p>未展开时顶部小胶囊呈现的状态摘要</p>
            </div>
            <select value={prefs.compactDisplay} onChange={e => commitPrefs({ ...prefs, compactDisplay: e.target.value as CompactDisplayId })}>
              <option value="media">媒体封面与波形</option>
              <option value="weather">实时城市温度</option>
              <option value="agents">本机 Agent 状态</option>
            </select>
          </div>
        </div>
      </section>}

      {tab === 'modules' && <section className="settings-section">
        <header>
          <h1>模块与数据源配置</h1>
          <p>调整天气定位、系统日历同步窗口和本地剪贴板策略。</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>天气城市</strong>
              <p>留空则通过本机网络自动识别所在城市</p>
            </div>
            <div className="inline-input-group">
              <input type="text" placeholder="自动定位（或输入如 北京 / Shanghai）"
                value={cityDraft} onChange={e => setCityDraft(e.target.value)} />
              <button className="pill-btn small primary" onClick={() => commitPrefs({ ...prefs, weatherCity: cityDraft.trim() })}>
                应用
              </button>
            </div>
          </div>

          <div className="field-row">
            <div>
              <strong>温度单位</strong>
              <p>切换摄氏度或华氏度显示</p>
            </div>
            <select value={prefs.weatherUnit} onChange={e => commitPrefs({ ...prefs, weatherUnit: e.target.value === 'F' ? 'F' : 'C' })}>
              <option value="C">摄氏度 (℃)</option>
              <option value="F">华氏度 (℉)</option>
            </select>
          </div>
        </div>

        {info.calendarSupported ? <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>macOS 系统日历双向同步</strong>
              <p>当前授权：{calStatus?.permission === 'authorized' ? '已授权读写 Mac 日历' : calStatus?.permission ?? '未检测'}</p>
            </div>
            {calStatus?.permission === 'authorized'
              ? <span className="status-pill ok">已同步 {calStatus.calendars.length} 个日历</span>
              : <button className="pill-btn small primary" onClick={() => void requestCalendar()}>授权访问日历</button>}
          </div>
          <div className="field-row">
            <div>
              <strong>日程显示范围</strong>
              <p>同步今天起未来几天的 Mac 日历事件</p>
            </div>
            <select value={String(prefs.calendarDays)} onChange={e => commitPrefs({ ...prefs, calendarDays: Number(e.target.value) })}>
              <option value="1">仅今天</option>
              <option value="3">未来 3 天</option>
              <option value="7">未来 7 天</option>
              <option value="14">未来 14 天</option>
            </select>
          </div>
        </div> : <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>系统日历模块</strong>
              <p>日历双向同步为 macOS 独占功能，当前系统（{info.os}）已自动隐藏该页面。</p>
            </div>
          </div>
        </div>}
      </section>}

      {tab === 'behavior' && <section className="settings-section">
        <header>
          <h1>触发与系统行为</h1>
          <p>控制灵动岛的展开方式、全局快捷键以及各操作系统的后台驻留习惯。</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>展开触发方式</strong>
              <p>参考 BrimDeck：悬停移入 150ms 自动展开，移出 260ms 自动收起</p>
            </div>
            <select value={prefs.trigger} onChange={e => commitPrefs({ ...prefs, trigger: e.target.value === 'click' ? 'click' : 'hover' })}>
              <option value="hover">悬停自动展开（推荐）</option>
              <option value="click">点击胶囊展开</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>全局呼出快捷键</strong>
              <p>无论当前焦点在哪个应用均可一键展开或收起灵动岛</p>
            </div>
            <select value={prefs.shortcut} onChange={e => {
              const v = e.target.value
              const shortcut = v === 'alt_space' || v === 'off' ? v : 'shift_space'
              commitPrefs({ ...prefs, shortcut, passthrough: shortcut === 'off' ? false : prefs.passthrough })
            }}>
              <option value="shift_space">{info.os === 'macos' ? '⌘ + Shift + Space' : 'Ctrl + Shift + Space'}</option>
              <option value="alt_space">{info.os === 'macos' ? 'Option + Shift + Space' : 'Alt + Shift + Space'}</option>
              <option value="off">关闭全局快捷键</option>
            </select>
          </div>

          <div className="field-row">
            <div>
              <strong>收起时鼠标穿透</strong>
              <p>开启后鼠标移到收起态胶囊会直接穿过到底层窗口，仅通过快捷键展开</p>
            </div>
            <input type="checkbox" checked={prefs.passthrough} disabled={prefs.shortcut === 'off'}
              onChange={e => commitPrefs({ ...prefs, passthrough: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>全屏应用自动避让</strong>
              <p>全屏看视频或玩游戏时自动隐藏灵动岛</p>
            </div>
            <input type="checkbox" checked={prefs.avoidFullscreen} disabled={info.os !== 'macos'}
              onChange={e => commitPrefs({ ...prefs, avoidFullscreen: e.target.checked })} />
          </div>

          <div className="field-row">
            <div>
              <strong>窗口最大化时收成指示条</strong>
              <p>避免遮挡最大化应用顶部工具栏</p>
            </div>
            <input type="checkbox" checked={prefs.maximizeHint} disabled={info.os !== 'macos'}
              onChange={e => commitPrefs({ ...prefs, maximizeHint: e.target.checked })} />
          </div>
        </div>

        <div className="settings-card">
          {info.autostartSupported ? <div className="field-row">
            <div>
              <strong>开机自动启动</strong>
              <p>{info.os === 'windows' ? '随 Windows 登录自动在系统托盘静默启动' : '写入 XDG autostart 配置随桌面会话启动'}</p>
            </div>
            <input type="checkbox" checked={autostart} onChange={e => void toggleAutostart(e.target.checked)} />
          </div> : <div className="field-row">
            <div>
              <strong>macOS 后台常驻与 Command + Q 行为</strong>
              <p>按下 ⌘Q 时仅退出程序坞（Dock）图标，灵动岛进程与右上角菜单栏图标继续保留。如需彻底结束进程，请右键顶部菜单栏图标选择「退出 OmniIsland」。</p>
            </div>
          </div>}
        </div>
      </section>}

      {tab === 'updates' && <section className="settings-section">
        <header>
          <h1>关于与软件内更新</h1>
          <p>自动检测 GitHub Release 最新构建，支持签名校验与软件内一键升级重启。</p>
        </header>

        <div className="settings-card">
          <div className="field-row">
            <div>
              <strong>OmniIsland v{info.version}</strong>
              <p>运行平台：{info.os} ({info.arch}) · Tauri v2 + Rust + TypeScript</p>
            </div>
            <button className="pill-btn small primary" disabled={updateState === 'checking' || updateState === 'downloading'}
              onClick={() => void checkUpdate(false)}>
              {updateState === 'checking' ? '检查中…' : '检查更新'}
            </button>
          </div>

          {updateState === 'available' && <div className="update-box">
            <div className="update-box-head">
              <strong>发现新版本 v{updateVersion}</strong>
              <button className="pill-btn small primary" onClick={() => void checkUpdate(true)}>立即下载并更新</button>
            </div>
            <p className="update-notes">{updateNotes}</p>
          </div>}

          {updateState === 'downloading' && <div className="update-box">
            <strong>正在下载并校验更新签名… {progress}%</strong>
            <div className="update-prog"><span style={{ width: `${progress}%` }} /></div>
          </div>}

          {updateMsg && <p className={`update-status ${updateState === 'error' ? 'err' : ''}`}>{updateMsg}</p>}
        </div>
      </section>}
    </main>
  </div>
}
