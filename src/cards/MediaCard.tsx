import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { artworkAccent, DEFAULT_ACCENT } from '../artwork'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { message, native } from '../native'
import type { MediaAction, MediaSession } from '../native'

export function useMedia() {
  const [connected, setConnected] = useState(false)
  const [session, setSession] = useState<MediaSession | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [cover, setCover] = useState<{ key: string; art: string } | null>(null)
  const [accent, setAccent] = useState(DEFAULT_ACCENT)
  const [controlling, setControlling] = useState(false)
  const generation = useRef(0)

  useEffect(() => {
    if (!connected || !native) return
    const version = ++generation.current
    let poll: number | undefined
    async function refresh() {
      try {
        const result = await invoke<MediaSession | null>('media_snapshot')
        if (generation.current !== version) return
        setSession(result)
        setError('')
      } catch (error) {
        if (generation.current === version) {
          setSession(null)
          setError(message(error))
        }
      } finally {
        if (generation.current === version) {
          setLoading(false)
          poll = window.setTimeout(() => void refresh(), 2000)
        }
      }
    }
    void refresh()
    return () => {
      ++generation.current
      window.clearTimeout(poll)
    }
  }, [connected])

  const id = session?.id
  const coverKey = session && JSON.stringify([session.id, session.title, session.artist])
  useEffect(() => {
    if (!id || !coverKey) return
    let cancelled = false
    void invoke<string | null>('media_artwork', { id }).then(art => {
      if (!cancelled) setCover(art ? { key: coverKey, art } : null)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [id, coverKey])

  const artwork = cover?.key === coverKey ? cover?.art : undefined
  useEffect(() => {
    setAccent(DEFAULT_ACCENT)
    if (!artwork) return
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 24
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return
      context.drawImage(image, 0, 0, 24, 24)
      setAccent(artworkAccent(context.getImageData(0, 0, 24, 24).data))
    }
    image.src = artwork
    return () => { image.onload = null }
  }, [artwork])

  function connect() {
    setLoading(native)
    setError(native ? '' : '请在桌面应用中连接播放器')
    setConnected(true)
  }

  function disconnect() {
    ++generation.current
    setConnected(false)
    setSession(null)
    setCover(null)
    setError('')
  }

  const control = useCallback(async (action: MediaAction) => {
    if (!session || controlling) return
    const version = generation.current
    setControlling(true)
    try {
      await invoke('media_control', { id: session.id, action })
    } catch (error) {
      if (generation.current === version) setError(message(error))
    } finally {
      setControlling(false)
    }
  }, [session, controlling])
  const seek = async (seconds: number) => {
    if (!session?.seek || controlling) return
    const version = generation.current
    setControlling(true)
    try {
      await invoke('media_seek', { id: session.id, seconds })
      if (generation.current === version) setSession(old => old?.id === session.id ? { ...old, seconds } : old)
    } catch (error) {
      if (generation.current === version) setError(message(error))
    } finally {
      setControlling(false)
    }
  }
  return { seek, connected, session, loading, controlling, error, connect, disconnect, control, artwork, accent }
}

export function Equalizer({ playing }: { playing: boolean }) {
  return <span className={playing ? 'eq' : 'eq paused'} aria-hidden="true"><i /><i /><i /><i /></span>
}

function time(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '–:––'
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export function MediaCard({ media, companion }: { media: ReturnType<typeof useMedia>; companion?: ReactNode }) {
  const { t } = useI18n()
  const { session, error, connected, loading, controlling, connect, disconnect, control, artwork } = media
  const [preview, setPreview] = useState<number | null>(null)
  useEffect(() => setPreview(null), [session?.id, session?.title])
  const fraction = session?.duration && session.seconds !== null
    ? Math.max(0, Math.min(100, 100 * session.seconds / session.duration))
    : 0

  return <div className="home-split">
    <div className="media-hero">
      <div className="artwork-wrap">
        {artwork ? <img src={artwork} className="artwork" alt={t('media.artwork.alt')} /> :
          <div className="artwork cover-empty" aria-label={t('media.artwork.empty')}><Icon name="music" size={34} /></div>}
        {session && <button className="source-badge" onClick={disconnect}
          title={t('media.disconnect.title', { source: session.source })} aria-label={t('media.disconnect.aria', { source: session.source })}>
          <Icon name="music" size={14} />
        </button>}
      </div>
      <div className="media-col">
        {!session ? <>
          <div className="track-title">{loading ? t('media.empty.searching') : t('media.empty.noSession')}</div>
          <p className="media-hint">{error || (connected ? t('media.empty.hintConnected') : t('media.empty.hintDisconnected'))}</p>
          <button className="pill-btn media-connect" onClick={connected ? disconnect : connect}>{connected ? t('media.disconnect') : t('media.connect')}</button>
        </> : <>
          <div className="track-header"><div className="track-title" title={session.title}>{session.title}</div><Equalizer playing={session.playing} /></div>
          <div className="track-artist" title={`${session.artist} · ${session.source}`}>{session.artist || t('media.artist.unknown')} <span className="media-source-text">· {session.source}</span></div>
          <div className="scrubber" aria-label={t('media.scrubber')}>
            {session.seek && session.duration && session.seconds !== null
              ? <input type="range" min={0} max={session.duration} disabled={controlling}
                  value={preview ?? session.seconds} aria-label={t('media.scrubber')}
                  onChange={e => setPreview(e.currentTarget.valueAsNumber)}
                  onPointerUp={e => { setPreview(null); void media.seek(e.currentTarget.valueAsNumber) }}
                  onPointerCancel={() => setPreview(null)}
                  onKeyUp={e => { if (preview !== null) { setPreview(null); void media.seek(e.currentTarget.valueAsNumber) } }} />
              : <span className="prog-track"><span style={{ width: `${fraction}%` }} /></span>}
            <span className="scrubber-times"><span>{time(preview ?? session.seconds)}</span><span>{time(session.duration)}</span></span>
          </div>
          <div className="media-controls">
            <button className="ctrl-btn" aria-label={t('media.control.previous')} disabled={controlling || !session.previous} onClick={() => void control('previous')}><Icon name="previous" size={18} /></button>
            <button className="ctrl-btn" aria-label={session.playing ? t('media.control.pause') : t('media.control.play')} disabled={controlling || !session.toggle} onClick={() => void control('toggle')}><Icon name={session.playing ? 'pause' : 'play'} size={22} /></button>
            <button className="ctrl-btn" aria-label={t('media.control.next')} disabled={controlling || !session.next} onClick={() => void control('next')}><Icon name="next" size={18} /></button>
          </div>
          {error && <div className="media-error" role="status">{error}</div>}
        </>}
      </div>
    </div>
    <div className="home-companion">{companion}</div>
  </div>
}
