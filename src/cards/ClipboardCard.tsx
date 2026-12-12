import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { ClipboardSnapshot } from '../native'

const empty: ClipboardSnapshot = { active: true, entries: [], error: null }

export function ClipboardCard({ active, notify }: { active: boolean; notify: (text: string) => void }) {
  const { t } = useI18n()
  const [snapshot, setSnapshot] = useState(empty)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)

  useEffect(() => {
    if (!active || !native) return
    let cancelled = false
    let timeout: number | undefined
    async function poll() {
      const version = revision.current
      try {
        const status = await invoke<ClipboardSnapshot>('clipboard_status')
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
    if (!native || busy) return
    ++revision.current
    setBusy(true)
    try {
      setSnapshot(await invoke<ClipboardSnapshot>(command, args))
      setError('')
      if (feedback) notify(feedback)
    } catch (error) {
      setError(message(error))
    } finally {
      ++revision.current
      setBusy(false)
    }
  }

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
          onClick={() => void action('clipboard_clear', undefined, t('clipboard.notify.cleared'))}>{t('clipboard.action.clear')}</button>
      </div>
    </div>
    <p className="clip-privacy" role="status">{error || snapshot.error || t('clipboard.privacy')}</p>
    {snapshot.entries.length ? <ul className="clip-list" aria-label={t('clipboard.list.aria')}>
      {snapshot.entries.map(entry => <li key={entry.id}>
        <button className="clip-item" disabled={busy}
          onClick={() => void action('clipboard_restore', { id: entry.id }, t('common.copied'))}>
          <span className="clip-text">{entry.text}</span>
          <time className="clip-time" dateTime={new Date(entry.copiedAt).toISOString()}>
            {new Date(entry.copiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
        </button>
      </li>)}
    </ul> : <p className="empty-note">{t('clipboard.empty')}</p>}
  </>
}
