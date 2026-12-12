import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { message, native } from '../native'
import type { ClipboardSnapshot } from '../native'

const empty: ClipboardSnapshot = { active: native, entries: [], error: null }

export function ClipboardCard({ active, notify }: { active: boolean; notify: (text: string) => void }) {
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
        <span aria-hidden="true">●</span> {snapshot.active ? '记录中' : '已暂停'}
      </span>
      <div className="clip-actions">
        <button className="pill-btn small" disabled={!native || busy}
          onClick={() => void action('clipboard_recording', { enabled: !snapshot.active })}>
          {snapshot.active ? '暂停' : '启用记录'}
        </button>
        <button className="pill-btn small" disabled={!native || busy || !snapshot.entries.length}
          onClick={() => void action('clipboard_clear', undefined, '已清空')}>清空</button>
      </div>
    </div>
    <p className="clip-privacy" role="status">{error || snapshot.error || '仅记录启用后复制的文本，最多 24 条，退出即清空。'}</p>
    {snapshot.entries.length ? <ul className="clip-list" aria-label="剪贴板历史">
      {snapshot.entries.map(entry => <li key={entry.id}>
        <button className="clip-item" disabled={busy}
          onClick={() => void action('clipboard_restore', { id: entry.id }, '已复制')}>
          <span className="clip-text">{entry.text}</span>
          <time className="clip-time" dateTime={new Date(entry.copiedAt).toISOString()}>
            {new Date(entry.copiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
        </button>
      </li>)}
    </ul> : <p className="empty-note">暂无剪贴板记录。</p>}
  </>
}
