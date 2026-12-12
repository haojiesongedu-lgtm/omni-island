export interface LyricLine {
  timeMs: number | null
  text: string
}

export interface LyricsSnapshot {
  available: boolean
  source: string | null
  synced: boolean
  lines: LyricLine[]
  note: string | null
}

export interface AudioDevice {
  id: string
  name: string
  isDefault: boolean
  transport: string | null
}

export interface AudioDevicesSnapshot {
  available: boolean
  canSwitch: boolean
  devices: AudioDevice[]
  note: string | null
}

export function sessionTrackKey(
  session: { id: string; title: string; artist: string } | null | undefined,
): string | null {
  if (!session) return null
  return `${session.id}\u0000${session.title}\u0000${session.artist}`
}

export function clampSeekSeconds(seconds: number, duration: number | null | undefined): number | null {
  if (!Number.isFinite(seconds) || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    return null
  }
  return Math.max(0, Math.min(duration, seconds))
}

export function canCommitScrub(
  dragKey: string | null,
  currentKey: string | null,
  cancelled: boolean,
  previewSeconds: number | null,
): boolean {
  if (cancelled || previewSeconds === null || !dragKey || !currentKey) return false
  return dragKey === currentKey
}

export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  currentSeconds: number | null | undefined,
): number {
  if (!lines.length || typeof currentSeconds !== 'number' || !Number.isFinite(currentSeconds) || currentSeconds < 0) {
    return -1
  }
  const nowMs = currentSeconds * 1000
  let active = -1
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]?.timeMs
    if (typeof t === 'number' && t <= nowMs) {
      active = i
    } else if (typeof t === 'number' && t > nowMs) {
      break
    }
  }
  return active
}
