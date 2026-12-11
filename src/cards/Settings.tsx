import type { Preferences } from '../interaction'

interface Props {
  prefs: Preferences
  canPass: boolean
  canDetect: boolean
  shortcutStatus: string
  change: (prefs: Preferences) => void
  minimize: () => void
  quit: () => void
}

export function Settings({ prefs, canPass, canDetect, shortcutStatus, change, minimize, quit }: Props) {
  return <div className="window-menu" role="dialog" aria-label="灵动岛设置">
    <label>展开方式
      <select autoFocus value={prefs.trigger} onChange={event => change({ ...prefs, trigger: event.target.value === 'click' ? 'click' : 'hover' })}>
        <option value="hover">悬停</option><option value="click">点击</option>
      </select>
    </label>
    <label>全局快捷键
      <select value={prefs.shortcut} onChange={event => {
        const value = event.target.value
        const shortcut = value === 'alt_space' || value === 'off' ? value : 'shift_space'
        change({ ...prefs, shortcut, passthrough: shortcut === 'off' ? false : prefs.passthrough })
      }}>
        <option value="shift_space">⌘ / Ctrl + Shift + Space</option>
        <option value="alt_space">Option / Alt + Shift + Space</option>
        <option value="off">关闭</option>
      </select>
    </label>
    <label>收起时鼠标穿透
      <input type="checkbox" checked={prefs.passthrough} disabled={!canPass || prefs.shortcut === 'off'}
        onChange={event => change({ ...prefs, passthrough: event.target.checked })} />
    </label>
    <label>全屏自动避让
      <input type="checkbox" checked={prefs.avoidFullscreen} disabled={!canDetect}
        onChange={event => change({ ...prefs, avoidFullscreen: event.target.checked })} />
    </label>
    <label>最大化时收成指示条
      <input type="checkbox" checked={prefs.maximizeHint} disabled={!canDetect}
        onChange={event => change({ ...prefs, maximizeHint: event.target.checked })} />
    </label>
    {shortcutStatus && <p role="status">{shortcutStatus}</p>}
    <div className="window-menu-actions"><button onClick={minimize}>最小化</button><button onClick={quit}>退出</button></div>
  </div>
}
