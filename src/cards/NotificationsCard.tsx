import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../locale'
import { Icon } from '../icons'
import type { lowQuota } from '../islandState'
import type { ResolvedLocale, TranslationKey } from '../i18n'

interface Notice {
  id: string
  agent?: string
  value: string
  at: number
  read: boolean
}

export const DND_KEY = 'omni-island.notifications.dnd'

export function readDnd() {
  try { return localStorage.getItem(DND_KEY) === '1' } catch { return false }
}

export function writeDnd(dnd: boolean) {
  try { localStorage.setItem(DND_KEY, dnd ? '1' : '0') } catch { /* ignore */ }
}

export function relativeTime(at: number, now: number, locale: ResolvedLocale) {
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-Math.floor((now - at) / 60000), 'minute')
}

export function unreadCount(list: readonly Notice[], dnd: boolean) {
  return dnd ? 0 : list.filter(n => !n.read).length
}

export function useNotices(version: string | null, low: ReturnType<typeof lowQuota>) {
  const [list, setList] = useState<Notice[]>([])
  const [dnd, setDnd] = useState(readDnd)
  const agent = low?.agent.name
  const percent = low && Math.round(low.quota.remainingPercent)
  const reset = low?.quota.resetAtMs
  useEffect(() => {
    const incoming: Notice[] = []
    if (version) incoming.push({ id: 'update-' + version, value: version, at: Date.now(), read: false })
    if (agent && percent !== undefined) incoming.push({
      id: [agent, reset, percent <= 15 ? 'critical' : 'low'].join('-'), agent,
      value: String(percent), at: Date.now(), read: false,
    })
    setList(old => [...incoming.filter(n => !old.some(o => o.id === n.id)),
      ...old.filter(n => n.agent || n.value === version)].slice(0, 30))
  }, [version, agent, percent, reset])
  useEffect(() => { writeDnd(dnd) }, [dnd])
  const mark = useCallback((id?: string) =>
    setList(old => old.map(n => !id || n.id === id ? { ...n, read: true } : n)), [])
  return { list, mark, dnd, setDnd, unread: unreadCount(list, dnd) }
}

export function NoticesCard({ notices, id, open, go, active }: {
  notices: ReturnType<typeof useNotices>; id?: string; open: (id: string) => void; go: (agent: boolean) => void; active: boolean
}) {
  const { locale, t } = useI18n()
  const [filter, setFilter] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const { list, mark, dnd, setDnd } = notices
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [active])
  const items = list.filter(n => filter === 0 || (filter === 1 ? !n.read : filter === 2 ? !!n.agent : !n.agent))
  const title = (n: Notice) => n.agent ? t('notice.low', { name: n.agent, value: n.value }) : t('notice.new', { version: n.value })
  const current = list.find(n => n.id === id)
  if (id) return current ? <div className="reading detail-content">
    <Icon name={current.agent ? 'agents' : 'download'} size={24} />
    <strong>{title(current)}</strong><span>{new Date(current.at).toLocaleString(locale)}</span>
    <div className="notice-actions">
      {!current.read && <button className="pill-btn" onClick={() => mark(id)}>{t('notice.mark')}</button>}
      <button className="pill-btn" onClick={() => { mark(id); go(!!current.agent) }}>
        {t(current.agent ? 'notice.agent' : 'notice.upgrade')}</button>
    </div>
  </div> : <p className="empty-note">{t('notice.empty')}</p>

  const filters: TranslationKey[] = ['notice.all', 'notice.unread', 'app.card.agents', 'notice.update']
  return <div className="notice-layout">
    <div className="notice-options">{filters.map((key, i) =>
      <button key={key} aria-pressed={filter === i} onClick={() => setFilter(i)}>{t(key)}</button>)}
      <button aria-pressed={dnd} onClick={() => setDnd(!dnd)}>{locale === 'zh-CN' ? '免打扰' : 'Do not disturb'}</button>
      <button onClick={() => mark()} disabled={!list.some(n => !n.read)}>{t('notice.readAll')}</button>
    </div>
    <div className="notice-list">{items.length ? items.map(n =>
      <button key={n.id} className="reading-line" onClick={() => open(n.id)}>
        <i className={n.read ? 'agent-dot' : n.agent ? 'agent-dot active' : 'agent-dot idle'} />
        <span>{title(n)}</span><small>{relativeTime(n.at, now, locale)}</small>
      </button>) : <p className="empty-note">{t('notice.empty')}</p>}</div>
  </div>
}
