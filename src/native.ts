import { invoke } from '@tauri-apps/api/core'

export const native = '__TAURI_INTERNALS__' in window

export type Mode = 'mac_top' | 'win32' | 'x11' | 'layer_shell' | 'floating_window'
export type IslandState = 'compact' | 'hud' | 'expanded'
export type MediaAction = 'previous' | 'toggle' | 'next'

export interface MediaSession {
  id: string
  title: string
  artist: string
  source: string
  playing: boolean
  seconds: number | null
  duration: number | null
  previous: boolean
  toggle: boolean
  next: boolean
}

export interface ClipEntry {
  id: number
  text: string
  copiedAt: number
}

export interface ClipboardSnapshot {
  active: boolean
  entries: ClipEntry[]
  error: string | null
}

export function message(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '操作失败'
}

export function syncShape(element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const top = parseFloat(style.borderTopLeftRadius)
  const bottom = parseFloat(style.borderBottomLeftRadius)
  const scale = Math.min(1, rect.width / (2 * Math.max(top, bottom) || 1), rect.height / (top + bottom || 1))
  return invoke('window_shape', {
    shape: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      topRadius: top * scale,
      bottomRadius: bottom * scale,
    },
  })
}
