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
  const { locale, t } = useI18n()
  const zh = locale === 'zh-CN'
  const { session, error, connected, loading, controlling, connect, disconnect, control, artwork } = media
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
          <p className="media-hint">{error || (connected ? t('media.empty.hintConnected') : t('media.empty.hintDisconnected'))}</p>
          <div className="media-controls">
            <button className="pill-btn media-connect" onClick={connected ? disconnect : connect}>{connected ? t('media.disconnect') : t('media.connect')}</button>
            <button className={`media-tool-btn ${rightMode === 'devices' ? 'active' : ''}`}
              onClick={() => setRightMode(m => m === 'devices' ? 'companion' : 'devices')}>
              {zh ? '输出设备' : 'Output'}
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
                {zh ? '词' : 'LRC'}
              </button>
              <button className={`media-tool-btn ${rightMode === 'devices' ? 'active' : ''}`}
                aria-pressed={rightMode === 'devices'}
                onClick={() => setRightMode(m => m === 'devices' ? 'companion' : 'devices')}>
                {zh ? '设备' : 'Out'}
              </button>
            </div>
          </div>
          <div className="track-artist" title={`${session.artist} · ${session.source}`}>{session.artist || t('media.artist.unknown')} <span className="media-source-text">· {session.source}</span></div>
          <div className="scrubber" aria-label={t('media.scrubber')}>
            <div className="scrubber-head">
              {preview !== null
                ? <span className="scrub-preview-tag">{zh ? `预览 ${time(preview)}（Esc 取消）` : `Preview ${time(preview)} (Esc cancel)`}</span>
                : !canSeek
                  ? <span className="scrub-disabled-note">{zh ? '当前播放器不支持拖动进度' : 'Seeking unavailable'}</span>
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
      {rightMode === 'lyrics' ? <div className="media-subpanel" aria-label={zh ? '同步歌词' : 'Lyrics'}>
        <div className="media-subpanel-head">
          <strong>{zh ? '歌词' : 'Lyrics'}</strong>
          {lyrics.data?.source && <span className="media-source-pill">{lyrics.data.source}</span>}
        </div>
        {lyrics.loading ? <p className="lyric-empty">{zh ? '正在查找本机 .lrc 或播放器歌词…' : 'Searching local .lrc / player lyrics…'}</p>
          : lyrics.error ? <p className="lyric-empty" role="status">{lyrics.error}</p>
          : !lyrics.data?.available ? <p className="lyric-empty">{lyrics.data?.note || (zh ? '暂无可用歌词（支持本机 .lrc 或 Apple Music 内置歌词）。' : 'No local .lrc or player lyrics found.')}</p>
          : <div className="lyrics-scroll">
              {lyrics.data.lines.map((line, idx) => (
                <div key={`${line.timeMs ?? 'u'}-${idx}`} className={`lyric-line ${idx === activeLyricIdx ? 'active' : ''}`}>
                  {line.text}
                </div>
              ))}
            </div>}
      </div> : rightMode === 'devices' ? <div className="media-subpanel" aria-label={zh ? '音频输出设备' : 'Audio output devices'}>
        <div className="media-subpanel-head">
          <strong>{zh ? '输出设备' : 'Audio Output'}</strong>
          <button className="media-tool-btn" disabled={devices.loading} onClick={() => void refreshDevices()}>
            {zh ? '刷新' : 'Refresh'}
          </button>
        </div>
        {devices.loading && !devices.data ? <p className="lyric-empty">{zh ? '正在探测输出设备…' : 'Detecting output devices…'}</p>
          : devices.error ? <p className="lyric-empty" role="status">{devices.error}</p>
          : !devices.data?.available || devices.data.devices.length === 0
            ? <p className="lyric-empty">{devices.data?.note || (zh ? '未检测到可用输出设备。' : 'No audio output devices found.')}</p>
            : <>
                <div className="device-list">
                  {devices.data.devices.map(dev => (
                    <button key={dev.id}
                      className={`device-row ${dev.isDefault ? 'current' : ''}`}
                      disabled={!devices.data?.canSwitch || devices.switching || dev.isDefault}
                      onClick={() => void selectDevice(dev.id)}>
                      <span className="device-row-name" title={dev.name}>{dev.name}</span>
                      {dev.isDefault && <span className="device-row-tag">{zh ? '当前' : 'Active'}</span>}
                    </button>
                  ))}
                </div>
                {devices.data.note && <p className="device-note">{devices.data.note}</p>}
              </>}
      </div> : companion}
    </div>
  </div>
}
