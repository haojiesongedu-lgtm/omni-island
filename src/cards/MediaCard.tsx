import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { artworkAccent, DEFAULT_ACCENT } from '../artwork'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import {
  canCommitScrub,
  clampSeekSeconds,
  findActiveLyricIndex,
  sessionTrackKey,
} from '../mediaHelpers'
import type { AudioDevicesSnapshot, LyricsSnapshot } from '../mediaHelpers'
import { message, native } from '../native'
import type { MediaAction, MediaSession } from '../native'
import './media-pro.css'

export function useMedia() {
  const [connected, setConnected] = useState(false)
  const [session, setSession] = useState<MediaSession | null>(null)
  const [error, setError] = useState('')
  const [nativeOnly, setNativeOnly] = useState(false)
  const [loading, setLoading] = useState(false)
  const [cover, setCover] = useState<{ key: string; art: string } | null>(null)
  const [accent, setAccent] = useState(DEFAULT_ACCENT)
  const [controlling, setControlling] = useState(false)
  const generation = useRef(0)
  const latestTrackKey = useRef<string | null>(null)

  useEffect(() => {
    latestTrackKey.current = sessionTrackKey(session)
  }, [session])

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
    image.onerror = () => setCover(current => current?.art === artwork ? null : current)
    image.src = artwork
    return () => { image.onload = null; image.onerror = null }
  }, [artwork])

  function connect() {
    setLoading(native)
    setError('')
    setNativeOnly(!native)
    setConnected(true)
  }

  function disconnect() {
    ++generation.current
    setConnected(false)
    setSession(null)
    setCover(null)
    setError('')
    setNativeOnly(false)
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

  const seek = useCallback(async (seconds: number, expectedTrackKey?: string | null) => {
    if (!session?.seek || controlling) return
    const clamped = clampSeekSeconds(seconds, session.duration)
    if (clamped === null) return
    const currentKey = sessionTrackKey(session)
    if (expectedTrackKey && expectedTrackKey !== currentKey) return
    const version = generation.current
    setControlling(true)
    try {
      await invoke('media_seek', { id: session.id, seconds: clamped })
      if (generation.current === version && latestTrackKey.current === currentKey) {
        setSession(old => sessionTrackKey(old) === currentKey && old ? { ...old, seconds: clamped } : old)
      }
    } catch (error) {
      if (generation.current === version) setError(message(error))
    } finally {
      setControlling(false)
    }
  }, [session, controlling])

  return { seek, connected, session, loading, controlling, error, nativeOnly, connect, disconnect, control, artwork, accent }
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
  const { session, error, nativeOnly, connected, loading, controlling, connect, disconnect, control, artwork } = media
  const currentKey = sessionTrackKey(session)

  const [preview, setPreview] = useState<number | null>(null)
  const scrubRef = useRef<{ key: string | null; cancelled: boolean }>({ key: null, cancelled: false })

  const [rightMode, setRightMode] = useState<'companion' | 'lyrics' | 'devices'>('companion')
  const [lyrics, setLyrics] = useState<{ key: string | null; data: LyricsSnapshot | null; loading: boolean; error: string }>({
    key: null, data: null, loading: false, error: '',
  })
  const [devices, setDevices] = useState<{ data: AudioDevicesSnapshot | null; loading: boolean; switching: boolean; error: string }>({
    data: null, loading: false, switching: false, error: '',
  })

  // Abort any in-flight scrub immediately when the track changes
  useEffect(() => {
    scrubRef.current = { key: null, cancelled: true }
    setPreview(null)
  }, [currentKey])

  // Load real lyrics only when lyrics panel is open and a session is active
  useEffect(() => {
    if (rightMode !== 'lyrics' || !session || !native) return
    let cancelled = false
    const key = sessionTrackKey(session)
    setLyrics(prev => ({ ...prev, key, loading: true, error: '' }))
    void invoke<LyricsSnapshot>('media_lyrics', {
      title: session.title,
      artist: session.artist,
      source: session.source,
    }).then(data => {
      if (!cancelled) setLyrics({ key, data, loading: false, error: '' })
    }).catch(err => {
      if (!cancelled) setLyrics({ key, data: null, loading: false, error: message(err) })
    })
    return () => { cancelled = true }
  }, [rightMode, currentKey, session])

  const refreshDevices = useCallback(async () => {
    if (!native) return
    setDevices(prev => ({ ...prev, loading: true, error: '' }))
    try {
      const data = await invoke<AudioDevicesSnapshot>('media_output_devices')
      setDevices({ data, loading: false, switching: false, error: '' })
    } catch (err) {
      setDevices(prev => ({ ...prev, loading: false, switching: false, error: message(err) }))
    }
  }, [])

  useEffect(() => {
    if (rightMode === 'devices') void refreshDevices()
  }, [rightMode, refreshDevices])

  async function selectDevice(deviceId: string) {
    if (!native || devices.switching) return
    setDevices(prev => ({ ...prev, switching: true, error: '' }))
    try {
      const data = await invoke<AudioDevicesSnapshot>('media_set_output_device', { deviceId })
      setDevices({ data, loading: false, switching: false, error: '' })
    } catch (err) {
      setDevices(prev => ({ ...prev, switching: false, error: message(err) }))
    }
  }

  function startScrub(value: number) {
    scrubRef.current = { key: currentKey, cancelled: false }
    setPreview(value)
  }

  function cancelScrub() {
    scrubRef.current = { key: null, cancelled: true }
    setPreview(null)
  }

  function commitScrub(value: number) {
    const { key, cancelled } = scrubRef.current
    scrubRef.current = { key: null, cancelled: false }
    const nextPreview = preview ?? value
    setPreview(null)
    if (canCommitScrub(key, currentKey, cancelled, nextPreview)) {
      void media.seek(nextPreview, key)
    }
  }

  function onScrubKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      cancelScrub()
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      if (!scrubRef.current.key) {
        scrubRef.current = { key: currentKey, cancelled: false }
      }
    }
  }

  const canSeek = Boolean(session?.seek && session.duration && session.duration > 0 && session.seconds !== null)
  const displaySeconds = preview ?? session?.seconds ?? null
  const fraction = session?.duration && displaySeconds !== null
    ? Math.max(0, Math.min(100, 100 * displaySeconds / session.duration))
    : 0
  const activeLyricIdx = lyrics.data?.synced
    ? findActiveLyricIndex(lyrics.data.lines, displaySeconds)
    : -1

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
          <p className="media-hint">{error || (nativeOnly ? t('media.nativeOnly') : connected ? t('media.empty.hintConnected') : t('media.empty.hintDisconnected'))}</p>
          <div className="media-controls">
            <button className="pill-btn media-connect" onClick={connected ? disconnect : connect}>{connected ? t('media.disconnect') : t('media.connect')}</button>
            <button className={`media-tool-btn ${rightMode === 'devices' ? 'active' : ''}`}
              onClick={() => setRightMode(m => m === 'devices' ? 'companion' : 'devices')}>
              {t('media.tool.output')}
            </button>
          </div>
        </> : <>
          <div className="track-header">
            <div className="track-title" title={session.title}>{session.title}</div>
            <Equalizer playing={session.playing} />
            <div className="media-tools-row">
              <button className={`media-tool-btn ${rightMode === 'lyrics' ? 'active' : ''}`}
                aria-pressed={rightMode === 'lyrics'}
                onClick={() => setRightMode(m => m === 'lyrics' ? 'companion' : 'lyrics')}>
                {t('media.tool.lyrics')}
              </button>
              <button className={`media-tool-btn ${rightMode === 'devices' ? 'active' : ''}`}
                aria-pressed={rightMode === 'devices'}
                onClick={() => setRightMode(m => m === 'devices' ? 'companion' : 'devices')}>
                {t('media.tool.devices')}
              </button>
            </div>
          </div>
          <div className="track-artist" title={`${session.artist} · ${session.source}`}>{session.artist || t('media.artist.unknown')} <span className="media-source-text">· {session.source}</span></div>
          <div className="scrubber" aria-label={t('media.scrubber')}>
            <div className="scrubber-head">
              {preview !== null
                ? <span className="scrub-preview-tag">{t('media.scrub.preview', { time: time(preview) })}</span>
                : !canSeek
                  ? <span className="scrub-disabled-note">{t('media.scrub.unavailable')}</span>
                  : <span />}
            </div>
            {canSeek
              ? <input type="range" min={0} max={session.duration!} step={1} disabled={controlling}
                  value={displaySeconds ?? 0} aria-label={t('media.scrubber')}
                  onPointerDown={e => startScrub(e.currentTarget.valueAsNumber)}
                  onChange={e => startScrub(e.currentTarget.valueAsNumber)}
                  onPointerUp={e => commitScrub(e.currentTarget.valueAsNumber)}
                  onPointerCancel={cancelScrub}
                  onKeyDown={onScrubKeyDown}
                  onKeyUp={e => { if (e.key !== 'Escape') commitScrub(e.currentTarget.valueAsNumber) }} />
              : <span className="prog-track" aria-disabled="true"><span style={{ width: `${fraction}%` }} /></span>}
            <span className="scrubber-times"><span>{time(displaySeconds)}</span><span>{time(session.duration)}</span></span>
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

    <div className="home-companion">
      {rightMode === 'lyrics' ? <div className="media-subpanel" aria-label={t('media.lyrics.panelLabel')}>
        <div className="media-subpanel-head">
          <strong>{t('media.lyrics.title')}</strong>
          {lyrics.data?.source && <span className="media-source-pill">{lyrics.data.source}</span>}
        </div>
        {lyrics.loading ? <p className="lyric-empty">{t('media.lyrics.searching')}</p>
          : lyrics.error ? <p className="lyric-empty" role="status">{lyrics.error}</p>
          : !lyrics.data?.available ? <p className="lyric-empty">{lyrics.data?.note || t('media.lyrics.empty')}</p>
          : <div className="lyrics-scroll">
              {lyrics.data.lines.map((line, idx) => (
                <div key={`${line.timeMs ?? 'u'}-${idx}`} className={`lyric-line ${idx === activeLyricIdx ? 'active' : ''}`}>
                  {line.text}
                </div>
              ))}
            </div>}
      </div> : rightMode === 'devices' ? <div className="media-subpanel" aria-label={t('media.devices.panelLabel')}>
        <div className="media-subpanel-head">
          <strong>{t('media.devices.title')}</strong>
          <button className="media-tool-btn" disabled={devices.loading} onClick={() => void refreshDevices()}>
            {t('media.devices.refresh')}
          </button>
        </div>
        {devices.loading && !devices.data ? <p className="lyric-empty">{t('media.devices.detecting')}</p>
          : devices.error ? <p className="lyric-empty" role="status">{devices.error}</p>
          : !devices.data?.available || devices.data.devices.length === 0
            ? <p className="lyric-empty">{devices.data?.note || t('media.devices.empty')}</p>
            : <>
                <div className="device-list">
                  {devices.data.devices.map(dev => (
                    <button key={dev.id}
                      className={`device-row ${dev.isDefault ? 'current' : ''}`}
                      disabled={!devices.data?.canSwitch || devices.switching || dev.isDefault}
                      onClick={() => void selectDevice(dev.id)}>
                      <span className="device-row-name" title={dev.name}>{dev.name}</span>
                      {dev.isDefault && <span className="device-row-tag">{t('media.devices.current')}</span>}
                    </button>
                  ))}
                </div>
                {devices.data.note && <p className="device-note">{devices.data.note}</p>}
              </>}
      </div> : companion}
    </div>
  </div>
}

// The side player shares transport and artwork with the full media page.
export function SidePlayer({ media, open }: { media: ReturnType<typeof useMedia>; open: () => void }) {
  const { t } = useI18n()
  const { session, artwork, connected, loading, error, controlling, control } = media
  const [lyrics, setLyrics] = useState<LyricsSnapshot | null>(null)
  const title = session?.title
  const artist = session?.artist
  const source = session?.source
  useEffect(() => {
    setLyrics(null)
    if (!native || !title) return
    let stale = false
    void invoke<LyricsSnapshot>('media_lyrics', { title, artist, source })
      .then(result => { if (!stale) setLyrics(result) }).catch(() => {})
    return () => { stale = true }
  }, [title, artist, source])
  const line = lyrics?.synced ? lyrics.lines[findActiveLyricIndex(lyrics.lines, session?.seconds ?? null)] : null
  return <section className="side-player" aria-label={t('app.card.media')}>
    <div className="side-track">
      {artwork ? <img className="artwork" src={artwork} alt={t('media.artwork.alt')} /> :
        <div className="artwork cover-empty"><Icon name="music" size={32} /></div>}
      <div>
        <strong title={title}>{title || t(loading ? 'media.empty.searching' : 'media.empty.noSession')}</strong>
        <span>{session ? artist || t('media.artist.unknown') : t(connected ? 'media.empty.hintConnected' : 'media.empty.hintDisconnected')}</span>
        {session && <small title={line?.text || source}>{line?.text || source}</small>}
      </div>
    </div>
    {error ? <span role="status" title={error}>{error}</span> : session &&
      <div className="side-time">{time(session.seconds)}
        <progress aria-label={t('media.scrubber')} max={session.duration || 1} value={session.duration ? session.seconds ?? 0 : 0} />
        {time(session.duration)}</div>}
    <div className="side-actions">
      {session ? (['previous', 'toggle', 'next'] as const).map(action =>
        <button key={action} disabled={controlling || !session[action]} onClick={() => void control(action)}
          aria-label={t(action === 'toggle' ? session.playing ? 'media.control.pause' : 'media.control.play' :
            action === 'next' ? 'media.control.next' : 'media.control.previous')}>
          <Icon name={action === 'toggle' ? session.playing ? 'pause' : 'play' : action} size={15} />
        </button>) : <button disabled={loading} onClick={connected ? media.disconnect : media.connect}>
          {t(connected ? 'media.disconnect' : 'media.connect')}</button>}
      <button onClick={open}>{t('desk.details')} ›</button>
    </div>
  </section>
}
