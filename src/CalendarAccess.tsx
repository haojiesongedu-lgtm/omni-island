import { calendarPermissionLabels, useCalendar } from './calendar'

export function CalendarAccess({ calendar }: { calendar: ReturnType<typeof useCalendar> }) {
  const { error, status, requesting, loading, requestAccess, openSettings, refresh } = calendar
  const permission = status?.permission
  const settingsNeeded = permission === 'denied' || permission === 'restricted' || permission === 'write_only'
  return <>
    <div>
      <strong>{permission ? calendarPermissionLabels[permission] : loading ? '正在检查日历权限' : '日历权限未读取'}</strong>
      <p>{settingsNeeded
        ? '请在「系统设置 → 隐私与安全性 → 日历」中检查 OmniIsland 的完整访问权限。'
        : '完整访问权限可用于显示日程并同步编辑 Mac 日历。'}</p>
      {error && <p role="status">{error}</p>}
    </div>
    <div className="module-empty-actions">
      {(requesting || permission === 'not_determined' || permission === 'write_only') &&
        <button className="pill-btn small primary" disabled={requesting}
          onClick={() => void requestAccess()}>{requesting ? '等待授权…' : '授权完整访问'}</button>}
      {settingsNeeded && <button className="pill-btn small" disabled={requesting} onClick={() => void openSettings()}>打开系统设置</button>}
      <button className="pill-btn small" disabled={loading || requesting} onClick={() => void refresh()}>刷新状态</button>
    </div>
  </>
}
