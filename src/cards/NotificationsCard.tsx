import { crossings } from '../islandState'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../locale'
import { Icon } from '../icons'
import type { AgentUsage } from '../native'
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

export function useDnd() {
  const [dnd, setDnd] = useState(readDnd)
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === DND_KEY) setDnd(readDnd())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  return { dnd, setDnd: (value: boolean) => { writeDnd(value); setDnd(value) } }
}

export function useNotices(version: string | null, agents: AgentUsage[]) {
  const [list, setList] = useState<Notice[]>([])
  const { dnd, setDnd } = useDnd()
  const previous = useRef(new Map<string, number>())
  const versions = useRef(new Set<string>())
  const serial = useRef(0)
  useEffect(() => {
    const at = Date.now()
    const incoming: Notice[] = crossings(previous.current, agents).map(event => ({
      ...event, id: 'quota-' + ++serial.current, at, read: dnd,
    }))
    if (version && !versions.current.has(version)) {
      versions.current.add(version)
      incoming.push({ id: 'update-' + version, value: version, at, read: dnd })
    }
    if (incoming.length) setList(old => [...incoming, ...old].slice(0, 30))
  }, [version, agents, dnd])
  const visible = list.filter(n => n.agent || n.value === version)
  const mark = useCallback((id?: string) =>
    setList(old => old.map(n => !id || n.id === id ? { ...n, read: true } : n)), [])
  return { list: visible, latest: list[0], mark, dnd, setDnd, unread: unreadCount(visible, dnd) }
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
      <button aria-pressed={dnd} onClick={() => setDnd(!dnd)}>{t('notice.dnd')}</button>
      <button onClick={() => mark()} disabled={!list.some(n => !n.read)}>{t('notice.readAll')}</button>
    </div>
    <div className="notice-list">{items.length ? items.map(n =>
      <button key={n.id} className="reading-line" onClick={() => open(n.id)}>
        <i className={n.read ? 'agent-dot' : n.agent ? 'agent-dot active' : 'agent-dot idle'} />
        <span>{title(n)}</span><small>{relativeTime(n.at, now, locale)}</small>
      </button>) : <p className="empty-note">{t('notice.empty')}</p>}</div>
  </div>
}
