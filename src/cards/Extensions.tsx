import { Icon } from '../icons'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { extensionItems, hiddenIds } from '../extensions'
import { useI18n } from '../locale'

interface Snapshot { path: string; available: boolean; items: unknown[]; error: string | null }
const key = 'omni-island.extensions.hidden.v1'
const revision = 'omni-island.extensions.refresh'

export function Extensions({ active, manage = false }: { active: boolean; manage?: boolean }) {
  const { t } = useI18n()
  const [data, setData] = useState<Snapshot>()
  const [hidden, setHidden] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++request.current
    setData(undefined)
    try {
      const result = await invoke<Snapshot>('extensions_list')
      if (typeof result?.available !== 'boolean' || !Array.isArray(result.items) || typeof result.path !== 'string') throw Error()
      if (request.current === id) setData(result)
    } catch {
      if (request.current === id) setData({ path: '', available: false, items: [], error: 'error' })
    }
  }, [])
  useEffect(() => {
    if (!active) return
    const sync = () => {
      try { setHidden(hiddenIds(localStorage.getItem(key))) } catch { setFailed(true) }
    }
    const listener = (event: StorageEvent) => {
      if (!event.key || event.key === key) sync()
      if (event.key === revision) void refresh()
    }
    sync()
    void refresh()
    window.addEventListener('storage', listener)
    return () => { request.current++; window.removeEventListener('storage', listener) }
  }, [active, refresh])
  function save(name: string, value: string) {
    try { localStorage.setItem(name, value); setFailed(false); return true }
    catch { setFailed(true); return false }
  }
  const items = data?.available && data.error == null ? extensionItems(data.items) : []
  const visible = items.filter(item => manage || !hidden.includes(item.id))
  const status = !data ? 'extensions.loading' : data.error != null ? 'extensions.error'
    : !data.available ? 'extensions.missing' : !items.length ? 'extensions.empty'
    : !visible.length ? 'extensions.hidden' : null
  return <div className={manage ? 'settings-card' : 'reading'} style={{ overflow: 'auto', maxHeight: '100%', overflowWrap: 'anywhere' }}>
    <div className="reading-line">
      <strong>{t('app.card.extensions')}</strong>
      <button className="mini-btn" aria-label={t('extensions.refresh')} title={t('extensions.refresh')} onClick={() => { void refresh(); save(revision, String(Date.now())) }}><Icon name="refresh" size={14} /></button>
    </div>
    {manage && <p>{data?.path || '~/.omni-island/extensions.json'}</p>}
    {status && <p role="status">{t(status)}</p>}
    {failed && <p role="alert">{t('extensions.save')}</p>}
    {visible.map(item => <label style={{ flexShrink: 0 }} className="reading-line" key={item.id}>
      {manage && <input type="checkbox" checked={!hidden.includes(item.id)} onChange={e => {
        const next = e.target.checked ? hidden.filter(id => id !== item.id) : [...hidden, item.id]
        if (save(key, JSON.stringify(next))) setHidden(next)
      }} />}
      <span style={{ whiteSpace: 'normal' }}><bdi>{item.title}</bdi> <small>{item.subtitle}</small></span>
      <bdi>{item.value} {item.badge}</bdi>
    </label>)}
  </div>
}
