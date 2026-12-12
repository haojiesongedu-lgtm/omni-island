import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../locale'
import { Icon } from '../icons'
import type { lowQuota } from '../islandState'
import type { TranslationKey } from '../i18n'

interface Notice {
  id: string
  agent?: string
  value: string
  at: number
  read: boolean
}

export function useNotices(version: string | null, low: ReturnType<typeof lowQuota>) {
  const [list, setList] = useState<Notice[]>([])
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
  const mark = useCallback((id?: string) =>
    setList(old => old.map(n => !id || n.id === id ? { ...n, read: true } : n)), [])
  return { list, mark, unread: list.filter(n => !n.read).length }
}

export function NoticesCard({ notices, id, open, go }: {
  notices: ReturnType<typeof useNotices>; id?: string; open: (id: string) => void; go: (agent: boolean) => void
}) {
  const { locale, t } = useI18n()
  const [filter, setFilter] = useState(0)
  const { list, mark } = notices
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
      <button onClick={() => mark()} disabled={!notices.unread}>{t('notice.readAll')}</button>
    </div>
    <div className="notice-list">{items.length ? items.map(n =>
      <button key={n.id} className="reading-line" onClick={() => open(n.id)}>
        <i className={n.read ? 'agent-dot' : n.agent ? 'agent-dot active' : 'agent-dot idle'} />
        <span>{title(n)}</span><small>{new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-Math.floor((Date.now() - n.at) / 60000), 'minute')}</small>
      </button>) : <p className="empty-note">{t('notice.empty')}</p>}</div>
  </div>
}
