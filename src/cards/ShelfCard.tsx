import type { createTranslator } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { fileName } from '../shelf'
import { message, native } from '../native'
import './shelf-clipboard.css'

export const OPEN_LIMIT = 10

function labels(t: ReturnType<typeof createTranslator>) {
  return {
    selected: (count: number) => t('shelf.ui.selected', { count }),
    selectAll: t('shelf.ui.selectAll'),
    deselectAll: t('shelf.ui.deselectAll'),
    copySelected: t('shelf.ui.copySelected'),
    removeSelected: t('shelf.ui.removeSelected'),
    openSelected: t('shelf.ui.openSelected'),
    pin: t('shelf.ui.pin'),
    pinned: t('shelf.ui.pinned'),
    open: t('shelf.ui.open'),
    selectAria: (name: string) => t('shelf.ui.selectAria', { name }),
    pinAria: (name: string) => t('shelf.ui.pinAria', { name }),
    unpinAria: (name: string) => t('shelf.ui.unpinAria', { name }),
    openAria: (name: string) => t('shelf.ui.openAria', { name }),
    copiedPaths: (count: number) => t('shelf.ui.copiedPaths', { count }),
    removed: (count: number) => t('shelf.ui.removed', { count }),
    opened: (count: number) => t('shelf.ui.opened', { count }),
    openSkipped: (count: number) => t('shelf.ui.openSkipped', { count }),
    openFailed: (name: string, reason: string) => t('shelf.ui.openFailed', { name, reason }),
    openFailedMore: (count: number) => t('shelf.ui.openFailedMore', { count }),
  }
}

interface OpenReport {
  opened: number
  failed: { path: string; reason: string }[]
}

interface Props {
  paths: readonly string[]
  dragging: boolean
  add: (paths: string[]) => void
  pinned: string[]
  setPinned: (pins: string[]) => void
  remove: (paths: string[]) => void
  notify: (text: string) => void
  onPicking: (active: boolean) => void
}

export function toggleSelection(selected: readonly string[], path: string) {
  return selected.includes(path) ? selected.filter(item => item !== path) : [...selected, path]
}

export function rangeSelection(paths: readonly string[], anchor: string | null, target: string) {
  const from = anchor ? paths.indexOf(anchor) : -1
  const to = paths.indexOf(target)
  if (from < 0 || to < 0) return [target]
  return paths.slice(Math.min(from, to), Math.max(from, to) + 1)
}

export function pruneSelection(selected: readonly string[], paths: readonly string[]) {
  const live = new Set(paths)
  return selected.filter(path => live.has(path))
}

export function orderPinned(paths: readonly string[], pinned: ReadonlySet<string>) {
  return [...paths.filter(path => pinned.has(path)), ...paths.filter(path => !pinned.has(path))]
}

export function openTargets(paths: readonly string[]) {
  return { opened: paths.slice(0, OPEN_LIMIT), skipped: Math.max(0, paths.length - OPEN_LIMIT) }
}

export function dragPaths(path: string, selected: string[]) {
  return selected.includes(path) ? selected : [path]
}

export function ShelfCard({ pinned, setPinned, paths, dragging, add, remove, notify, onPicking }: Props) {
  const { t, locale } = useI18n()
  const TEXT = labels(t)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])

  const origin = useRef<{ id: number; x: number; y: number; path: string } | null>(null)
  const suppressClick = useRef(false)
  const [anchor, setAnchor] = useState<string | null>(null)
  useEffect(() => {
    setSelected(current => pruneSelection(current, paths))
    setAnchor(current => current && paths.includes(current) ? current : null)
  }, [paths])
  const livePinned = pruneSelection(pinned, paths)
  const pinnedSet = new Set(livePinned)
  const displayed = orderPinned(paths, pinnedSet)
  const selectedPaths = pruneSelection(selected, displayed)
  const allSelected = displayed.length > 0 && selectedPaths.length === displayed.length

  const pinnedSelection = selectedPaths.every(p => pinnedSet.has(p))

  async function transfer(command: 'shelf_drag' | 'shelf_share' | 'shelf_reveal', files: string[]) {
    if (!native || selecting || !files.length) return
    setSelecting(true)
    onPicking(true)
    try {
      const result = await invoke(command, command === 'shelf_reveal' ? { path: files[0] } : { paths: files })
      if (command === 'shelf_drag' && !result) notify(t('transfer.unavailable'))
      if (command === 'shelf_share') notify(t('transfer.shared'))
    } catch {
      notify(t('transfer.unavailable'))
    } finally {
      setSelecting(false)
      onPicking(false)
    }
  }

  async function choose() {
    if (!native) {
      notify(t('shelf.nativeOnly'))
      return
    }
    setSelecting(true)
    onPicking(true)
    try {
      const chosen = await open({ multiple: true, directory: false, title: t('shelf.dialog.title') })
      if (chosen?.length) add(chosen)
    } catch (error) {
      notify(message(error))
    } finally {
      setSelecting(false)
      onPicking(false)
    }
  }

  async function copy(path: string) {
    try {
      await invoke('shelf_copy_path', { path })
      notify(t('common.copied'))
    } catch (error) {
      notify(message(error))
    }
  }

  async function copySelected() {
    try {
      await invoke('shelf_copy_paths', { paths: selectedPaths })
      notify(TEXT.copiedPaths(selectedPaths.length))
    } catch (error) {
      notify(message(error))
    }
  }

  function removeSelected() {
    remove(selectedPaths)
    setSelected([])
    setAnchor(null)
    notify(TEXT.removed(selectedPaths.length))
  }

  async function openPaths(targets: readonly string[]) {
    if (!native) {
      notify(t('shelf.nativeOnly'))
      return
    }
    if (!targets.length) return
    const { opened, skipped } = openTargets(targets)
    try {
      const report = await invoke<OpenReport>('shelf_open_paths', { paths: opened })
      const notes = [TEXT.opened(report.opened)]
      if (skipped) notes.push(TEXT.openSkipped(skipped))
      for (const failure of report.failed.slice(0, 3)) {
        notes.push(TEXT.openFailed(fileName(failure.path), failure.reason))
      }
      if (report.failed.length > 3) notes.push(TEXT.openFailedMore(report.failed.length - 3))
      notify(notes.join(locale === 'zh-CN' ? '；' : ' · '))
    } catch (error) {
      notify(message(error))
    }
  }

  function select(path: string, extend: boolean) {
    setSelected(current => extend && anchor
      ? rangeSelection(displayed, anchor, path)
      : toggleSelection(current, path))
    setAnchor(path)
  }

  function togglePin(path: string) {
    setPinned(toggleSelection(livePinned, path))
  }

  return <div className="shelf-wrap">
    <div className="shelf-toolbar">
      <span className="shelf-count">{TEXT.selected(selectedPaths.length)}</span>
      <div className="shelf-actions">
        <button className="pill-btn small" disabled={!displayed.length}
          onClick={() => { setSelected(allSelected ? [] : displayed); setAnchor(null) }}>
          {allSelected ? TEXT.deselectAll : TEXT.selectAll}
        </button>
        <button className="pill-btn small" disabled={!selectedPaths.length}
          onClick={() => void copySelected()}>{TEXT.copySelected}</button>
        <button className="pill-btn small" disabled={!selectedPaths.length}
          onClick={() => void openPaths(selectedPaths)}>{TEXT.openSelected}</button>
        {selectedPaths.length > 0 && <>
          <button className="pill-btn small" disabled={selecting}
            onClick={() => setPinned(pinnedSelection ? livePinned.filter(p => !selectedPaths.includes(p))
              : [...new Set([...livePinned, ...selectedPaths])])}>
            {t(pinnedSelection ? 'transfer.unpin' : 'transfer.pin')}
          </button>
          <button className="pill-btn small" disabled={selecting} onClick={() => void transfer('shelf_share', selectedPaths)}>
            {t('transfer.share')}
          </button>
        </>}
        <button className="pill-btn small danger" disabled={!selectedPaths.length}
          onClick={removeSelected}>{TEXT.removeSelected}</button>
      </div>
    </div>
    <div className="shelf-grid">
      <button className={`shelf-drop ${dragging ? 'dragging' : ''}`} disabled={selecting}
        onClick={() => void choose()} aria-label={t('shelf.drop.aria')}>
        <Icon name="upload" size={22} />
        <span>{dragging ? t('shelf.drop.dragging') : t('shelf.drop.idle')}</span>
        <small>{t('shelf.drop.hint')}</small>
      </button>
      {displayed.length ? <ul className="shelf-files" aria-label={t('shelf.list.aria')}>
        {displayed.map(path => {
          const name = fileName(path)
          const isSelected = selectedPaths.includes(path)
          const isPinned = pinnedSet.has(path)
          return <li className={`file-chip${isSelected ? ' selected' : ''}${isPinned ? ' pinned' : ''}`} key={path}>
            <button className="shelf-select" role="checkbox" aria-checked={isSelected}
              aria-label={TEXT.selectAria(name)}
              onClick={event => select(path, event.shiftKey)}>
              {isSelected ? <Icon name="check" size={12} /> : null}
            </button>
            <button className="file-copy" title={path + ' · ' + t('transfer.drag')} aria-label={t('shelf.copy.aria', { name })}
              onPointerDown={event => {
                if (event.button !== 0 || !event.isPrimary || !event.isTrusted) return
                suppressClick.current = false
                event.currentTarget.setPointerCapture(event.pointerId)
                origin.current = { id: event.pointerId, x: event.clientX, y: event.clientY, path }
              }}
              onPointerMove={event => {
                const from = origin.current
                if (!event.isTrusted || event.buttons !== 1 || !from || from.id !== event.pointerId ||
                    from.path !== path || Math.hypot(event.clientX - from.x, event.clientY - from.y) < 7) return
                origin.current = null
                suppressClick.current = true
                event.currentTarget.releasePointerCapture(event.pointerId)
                void transfer('shelf_drag', dragPaths(path, selectedPaths))
              }}
              onLostPointerCapture={() => { origin.current = null }}
              onClick={e => { if (!suppressClick.current || !e.detail) void copy(path) }}>
              <Icon name="file" size={21} /><strong>{name}</strong><span>{t('shelf.copy')}</span>
            </button>
            <button className="icon-btn remove" aria-label={t('shelf.remove.aria', { name })} onClick={() => remove([path])}><Icon name="close" size={13} /></button>
            <div className="shelf-chip-actions">
              <button className="shelf-mini" aria-pressed={isPinned}
                aria-label={isPinned ? TEXT.unpinAria(name) : TEXT.pinAria(name)}
                onClick={() => togglePin(path)}>{isPinned ? TEXT.pinned : TEXT.pin}</button>
              <button className="shelf-mini" onClick={() => void transfer('shelf_reveal', [path])}>{t('transfer.reveal')}</button>
              <button className="shelf-mini" aria-label={TEXT.openAria(name)}
                onClick={() => void openPaths([path])}>{TEXT.open}</button>
            </div>
          </li>
        })}
      </ul> : <p className="empty-note">{t('shelf.empty')}</p>}
    </div>
  </div>
}
