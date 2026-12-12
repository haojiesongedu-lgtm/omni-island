import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useI18n } from '../locale'
import { message, native } from '../native'
import './shelf-clipboard.css'

export interface ClipImage {
  width: number
  height: number
  thumbnail: string
}

export interface ClipEntryView {
  id: number
  text: string
  copiedAt: number
  pinned: boolean
  kind: 'text' | 'image'
  image: ClipImage | null
}

export interface ClipboardView {
  active: boolean
  entries: ClipEntryView[]
  error: string | null
  blocked: number
  dropped: number
  imageSkipped: number
  imageSupport: boolean
}

// 新增文案还没有 i18n 键，先用中文字面量；建议键名见交接报告。
const TEXT = {
  searchPlaceholder: '搜索剪贴板记录',
  searchClear: '清除搜索',
  searchEmpty: '没有匹配的记录。',
  pin: '固定',
  unpin: '取消固定',
  pinAria: '固定这条记录',
  unpinAria: '取消固定这条记录',
  keptPinned: (count: number) => `已清空，保留 ${count} 条固定项`,
  blocked: (count: number) => `已拦截 ${count} 条敏感内容，未保存`,
  dropped: (count: number) => `记录已满且全部固定，未记录 ${count} 条`,
  imageSkipped: (count: number) => `有 ${count} 张图片超出限制，未记录`,
  imageUnsupported: '当前构建不支持记录剪贴板图片，仅记录文本',
}

const empty: ClipboardView = {
  active: true,
  entries: [],
  error: null,
  blocked: 0,
  dropped: 0,
  imageSkipped: 0,
  imageSupport: true,
}

export function imageLabel(entry: ClipEntryView) {
  return entry.image ? `图片 ${entry.image.width}×${entry.image.height}` : ''
}

export function orderPinned(entries: readonly ClipEntryView[]) {
  return [...entries.filter(entry => entry.pinned), ...entries.filter(entry => !entry.pinned)]
}

export function filterEntries(entries: readonly ClipEntryView[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...entries]
  return entries.filter(entry =>
    entry.text.toLowerCase().includes(needle) || imageLabel(entry).toLowerCase().includes(needle))
}

export function clipboardNotices(view: ClipboardView) {
  const notes: string[] = []
  if (!view.imageSupport) notes.push(TEXT.imageUnsupported)
  if (view.blocked > 0) notes.push(TEXT.blocked(view.blocked))
  if (view.dropped > 0) notes.push(TEXT.dropped(view.dropped))
  if (view.imageSkipped > 0) notes.push(TEXT.imageSkipped(view.imageSkipped))
  return notes
}

export function ClipboardCard({ active, notify }: { active: boolean; notify: (text: string) => void }) {
  const { t } = useI18n()
  const [snapshot, setSnapshot] = useState(empty)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const revision = useRef(0)

  useEffect(() => {
    if (!active || !native) return
    let cancelled = false
    let timeout: number | undefined
    async function poll() {
      const version = revision.current
      try {
        const status = await invoke<ClipboardView>('clipboard_status')
        if (!cancelled && revision.current === version) setSnapshot(status)
      } catch (error) {
        if (!cancelled && revision.current === version) setError(message(error))
      } finally {
        if (!cancelled) timeout = window.setTimeout(() => void poll(), 850)
      }
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [active])

  async function action(command: string, args?: Record<string, unknown>, feedback?: string) {
    if (!native || busy) return false
    ++revision.current
    setBusy(true)
    try {
      setSnapshot(await invoke<ClipboardView>(command, args))
      setError('')
      if (feedback) notify(feedback)
      return true
    } catch (error) {
      setError(message(error))
      return false
    } finally {
      ++revision.current
      setBusy(false)
    }
  }

  async function clear() {
    const kept = snapshot.entries.filter(entry => entry.pinned).length
    if (await action('clipboard_clear')) {
      notify(kept ? TEXT.keptPinned(kept) : t('clipboard.notify.cleared'))
    }
  }

  const entries = filterEntries(orderPinned(snapshot.entries), query)

  return <>
    <div className="clip-toolbar">
      <span className={snapshot.active ? 'recording on' : 'recording'}>
        <span aria-hidden="true">●</span> {snapshot.active ? t('clipboard.status.recording') : t('clipboard.status.paused')}
      </span>
      <div className="clip-actions">
        <button className="pill-btn small" disabled={!native || busy}
          onClick={() => void action('clipboard_recording', { enabled: !snapshot.active })}>
          {snapshot.active ? t('clipboard.action.pause') : t('clipboard.action.enable')}
        </button>
        <button className="pill-btn small" disabled={!native || busy || !snapshot.entries.length}
          onClick={() => void clear()}>{t('clipboard.action.clear')}</button>
      </div>
    </div>
    <div className="clip-search">
      <input className="clip-search-input" type="search" value={query} placeholder={TEXT.searchPlaceholder}
        aria-label={TEXT.searchPlaceholder} onChange={event => setQuery(event.target.value)} />
      {query ? <button className="pill-btn small" onClick={() => setQuery('')}>{TEXT.searchClear}</button> : null}
    </div>
    <p className="clip-privacy" role="status">{error || snapshot.error || t('clipboard.privacy')}</p>
    {clipboardNotices(snapshot).map(note => <p className="clip-notice" role="status" key={note}>{note}</p>)}
    {entries.length ? <ul className="clip-list" aria-label={t('clipboard.list.aria')}>
      {entries.map(entry => <li className={entry.pinned ? 'clip-row pinned' : 'clip-row'} key={entry.id}>
        <button className="clip-item" disabled={busy}
          onClick={() => void action('clipboard_restore', { id: entry.id }, t('common.copied'))}>
          {entry.image
            ? <span className="clip-image">
              <img className="clip-thumb" src={entry.image.thumbnail} alt="" />
              <span className="clip-text">{imageLabel(entry)}</span>
            </span>
            : <span className="clip-text">{entry.text}</span>}
          <time className="clip-time" dateTime={new Date(entry.copiedAt).toISOString()}>
            {new Date(entry.copiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
        </button>
        <button className="clip-pin" aria-pressed={entry.pinned} disabled={busy}
          aria-label={entry.pinned ? TEXT.unpinAria : TEXT.pinAria}
          onClick={() => void action('clipboard_pin', { id: entry.id, pinned: !entry.pinned })}>
          {entry.pinned ? TEXT.unpin : TEXT.pin}
        </button>
      </li>)}
    </ul> : <p className="empty-note">{snapshot.entries.length ? TEXT.searchEmpty : t('clipboard.empty')}</p>}
  </>
}
