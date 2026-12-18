import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useI18n } from '../locale'
import { message, native } from '../native'
import './shelf-clipboard.css'

import type { ClipEntry as ClipEntryView, ClipboardSnapshot as ClipboardView } from '../native'
export type { ClipEntryView, ClipboardView }
import { createTranslator } from '../i18n'

function labels(t: ReturnType<typeof createTranslator>) {
  return {
    searchPlaceholder: t('clipboard.ui.searchPlaceholder'),
    searchClear: t('clipboard.ui.searchClear'),
    searchEmpty: t('clipboard.ui.searchEmpty'),
    pin: t('clipboard.ui.pin'),
    unpin: t('clipboard.ui.unpin'),
    pinAria: t('clipboard.ui.pinAria'),
    unpinAria: t('clipboard.ui.unpinAria'),
    keptPinned: (count: number) => t('clipboard.ui.keptPinned', { count }),
    blocked: (count: number) => t('clipboard.ui.blocked', { count }),
    dropped: (count: number) => t('clipboard.ui.dropped', { count }),
    imageSkipped: (count: number) => t('clipboard.ui.imageSkipped', { count }),
    imageUnsupported: t('clipboard.ui.imageUnsupported'),
  }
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

export function imageLabel(entry: ClipEntryView, t = createTranslator('zh-CN')) {
  return entry.image ? `${t('clipboard.ui.image')} ${entry.image.width}×${entry.image.height}` : ''
}

export function orderPinned(entries: readonly ClipEntryView[]) {
  return [...entries.filter(entry => entry.pinned), ...entries.filter(entry => !entry.pinned)]
}

const categories = ['all', 'text', 'link', 'path', 'image'] as const
type Category = typeof categories[number]

export function categoryOf(entry: ClipEntryView): Category {
  if (entry.image) return 'image'
  const text = entry.text.trim()
  if (/^https?:\/\/[^\s]+$/i.test(text)) return 'link'
  if (/^(?:\/|~\/|[a-z]:[\\/]|\\\\|file:\/\/)[^\r\n]+$/i.test(text)) return 'path'
  return 'text'
}

export function filterEntries(entries: readonly ClipEntryView[], query: string, t = createTranslator('zh-CN')) {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...entries]
  return entries.filter(entry =>
    entry.note?.toLowerCase().includes(needle) || entry.text.toLowerCase().includes(needle) || imageLabel(entry, t).toLowerCase().includes(needle))
}

export function clipboardNotices(view: ClipboardView, t = createTranslator('zh-CN')) {
  const TEXT = labels(t)
  const notes: string[] = []
  if (!view.imageSupport) notes.push(TEXT.imageUnsupported)
  if (view.blocked > 0) notes.push(TEXT.blocked(view.blocked))
  if (view.dropped > 0) notes.push(TEXT.dropped(view.dropped))
  if (view.imageSkipped > 0) notes.push(TEXT.imageSkipped(view.imageSkipped))
  return notes
}

export async function pasteOnce(id: number, current: () => boolean, call: typeof invoke = invoke) {
  const ticket = await call<number>('paste_begin')
  try {
    if (!current()) return
    const ready = await call<boolean>('clipboard_prepare', { ticket, id })
    if (!current()) return
    if (!ready) return 'transfer.fallback'
    return await call<boolean>('paste_finish', { ticket }) ? 'transfer.sent' : 'transfer.changed'
  } finally {
    await call('paste_cancel').catch(() => {})
  }
}

export function ClipboardCard({ active, notify, onSearch }: { onSearch: (active: boolean) => void; active: boolean; notify: (text: string) => void }) {
  const { t } = useI18n()
  const TEXT = labels(t)
  const [snapshot, setSnapshot] = useState(empty)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category>('all')
  const [draft, setDraft] = useState<{ id: number; note: string }>()
  const composing = useRef(false)
  const compositionEnded = useRef(-Infinity)
  const pending = useRef(0)
  const serial = useRef(0)
  const lastPaste = useRef(-Infinity)
  const input = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const searchLock = useRef(onSearch)
  searchLock.current = onSearch

  useEffect(() => {
    if (!active || (draft && !snapshot.entries.some(e => e.id === draft.id))) {
      if (draft) searchLock.current(false)
      setDraft(undefined)
    }
  }, [active, snapshot.entries, draft])

  useEffect(() => {
    if (!active) return
    const cancel = () => {
      pending.current = 0
      if (native) void invoke('paste_cancel').catch(() => {})
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.isComposing || e.keyCode === 229) cancel() }
    const start = () => { composing.current = true; cancel() }
    const end = () => { composing.current = false; compositionEnded.current = performance.now() }
    window.addEventListener('keydown', key, true)
    window.addEventListener('compositionstart', start)
    window.addEventListener('compositionend', end)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      composing.current = false
      searchLock.current(false)
      setSnapshot(empty)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('compositionstart', start)
      window.removeEventListener('compositionend', end)
      window.removeEventListener('blur', cancel)
    }
  }, [active])

  async function paste(id: number) {
    if (!native || !active || busy || composing.current || pending.current ||
      performance.now() - compositionEnded.current < 300 || performance.now() - lastPaste.current < 800 || !snapshot.entries.some(e => e.id === id)) return
    lastPaste.current = performance.now()
    const operation = ++serial.current
    pending.current = operation
    setBusy(true)
    ++revision.current
    try {
      const feedback = await pasteOnce(id, () => pending.current === operation && !composing.current)
      if (feedback) setError(t(feedback))
    } catch {
      setError(t('transfer.failed'))
    } finally {
      pending.current = 0
      ++revision.current
      setBusy(false)
    }
  }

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
      setError(t(error === 'invalid-note' ? 'transfer.bad' : 'transfer.failed'))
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

  const entries = filterEntries(orderPinned(snapshot.entries), query, t)
    .filter(entry => category === 'all' || categoryOf(entry) === category)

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
      <select className="clip-category" aria-label={t('transfer.category')} value={category}
        onChange={event => setCategory(event.target.value as Category)}>
        {categories.map(key => <option key={key} value={key}>{t(`transfer.${key}`)}</option>)}
      </select>
      <input ref={input} className="clip-search-input" type="search" onFocus={() => onSearch(true)} onBlur={() => onSearch(false)}
        value={query} placeholder={TEXT.searchPlaceholder}
        aria-label={TEXT.searchPlaceholder} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.stopPropagation()
          event.preventDefault()
          if (query) setQuery('')
          else {
            event.currentTarget.blur()
            requestAnimationFrame(() => document.getElementById('tab-clipboard')?.focus())
          }
        }} />
      {query ? <button className="pill-btn small" onMouseDown={event => event.preventDefault()}
        onClick={() => { setQuery(''); input.current?.focus() }}>{TEXT.searchClear}</button> : null}
    </div>
    <p className="clip-privacy" role="status">{error || snapshot.error || t('clipboard.privacy')}</p>
    <p className="clip-notice">{t('transfer.policy')}</p>
    {draft && <div className="clip-search">
      <input autoFocus className="clip-search-input" maxLength={120} aria-label={t('transfer.note')} value={draft.note}
        onFocus={() => onSearch(true)} onBlur={() => onSearch(false)}
        onChange={e => setDraft({ ...draft, note: e.target.value })}
        onKeyDown={e => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.stopPropagation()
            e.currentTarget.blur()
            setDraft(undefined)
          }
        }} />
      <button className="pill-btn small" disabled={busy} onClick={async () => {
        if (await action('clipboard_note', draft)) setDraft(undefined)
      }}>{t('transfer.save')}</button>
      <button className="pill-btn small" onClick={() => setDraft(undefined)}>{t('transfer.cancel')}</button>
    </div>}
    {clipboardNotices(snapshot, t).map(note => <p className="clip-notice" role="status" key={note}>{note}</p>)}
    {entries.length ? <ul className="clip-list" aria-label={t('clipboard.list.aria')}>
      {entries.map(entry => <li className={entry.pinned ? 'clip-row pinned' : 'clip-row'} key={entry.id}>
        <button className="clip-item" disabled={busy}
          onClick={() => void action('clipboard_restore', { id: entry.id }, t('common.copied'))}>
          {entry.image
            ? <span className="clip-image">
              <img className="clip-thumb" src={entry.image.thumbnail} alt="" />
              <span className="clip-text">{imageLabel(entry, t)}</span>
            </span>
            : <span className="clip-text">{entry.text}</span>}
          {entry.note && <small className="clip-text">{entry.note}</small>}
          <time className="clip-time" dateTime={new Date(entry.copiedAt).toISOString()}>
            {new Date(entry.copiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
        </button>
        <div className="clip-tools">
        <button className="clip-pin" disabled={busy} onClick={() => setDraft({ id: entry.id, note: entry.note ?? '' })}>{t('transfer.note')}</button>
        <button className="clip-pin" title={t('transfer.policy')} disabled={busy || !!draft}
          onClick={event => { if (event.isTrusted && event.detail <= 1) void paste(entry.id) }}>{t('transfer.paste')}</button>
        <button className="clip-pin" aria-pressed={entry.pinned} disabled={busy}
          aria-label={entry.pinned ? TEXT.unpinAria : TEXT.pinAria}
          onClick={() => void action('clipboard_pin', { id: entry.id, pinned: !entry.pinned })}>
          {entry.pinned ? TEXT.unpin : TEXT.pin}
        </button>
        </div>
      </li>)}
    </ul> : <p className="empty-note">{snapshot.entries.length ? TEXT.searchEmpty : t('clipboard.empty')}</p>}
  </>
}
