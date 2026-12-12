import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { fileName } from '../shelf'
import { message, native } from '../native'
import './shelf-clipboard.css'

export const OPEN_LIMIT = 10

// 新增文案还没有 i18n 键，先用中文字面量；建议键名见交接报告。
const TEXT = {
  selected: (count: number) => `已选 ${count} 项`,
  selectAll: '全选',
  deselectAll: '取消全选',
  copySelected: '复制所选路径',
  removeSelected: '移除所选',
  openSelected: '快速打开所选',
  pin: '固定',
  pinned: '已固定',
  open: '打开',
  selectAria: (name: string) => `选择 ${name}`,
  pinAria: (name: string) => `固定 ${name}`,
  unpinAria: (name: string) => `取消固定 ${name}`,
  openAria: (name: string) => `用默认程序打开 ${name}`,
  copiedPaths: (count: number) => `已复制 ${count} 条路径`,
  removed: (count: number) => `已移除 ${count} 项`,
  opened: (count: number) => `已打开 ${count} 个文件`,
  openSkipped: (count: number) => `另有 ${count} 个未打开（一次最多 ${OPEN_LIMIT} 个）`,
  openFailed: (name: string, reason: string) => `${name}：${reason}`,
  openFailedMore: (count: number) => `另有 ${count} 个打开失败`,
}

interface OpenReport {
  opened: number
  failed: { path: string; reason: string }[]
}

interface Props {
  paths: readonly string[]
  dragging: boolean
  add: (paths: string[]) => void
  remove: (path: string) => void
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

export function ShelfCard({ paths, dragging, add, remove, notify, onPicking }: Props) {
  const { t } = useI18n()
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [anchor, setAnchor] = useState<string | null>(null)
  const livePinned = pruneSelection(pinned, paths)
  const pinnedSet = new Set(livePinned)
  const displayed = orderPinned(paths, pinnedSet)
  const selectedPaths = pruneSelection(selected, displayed)
  const allSelected = displayed.length > 0 && selectedPaths.length === displayed.length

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
    for (const path of selectedPaths) remove(path)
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
      notify(notes.join('；'))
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
    setPinned(current => current.includes(path)
      ? current.filter(item => item !== path)
      : [...current, path])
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
            <button className="file-copy" title={path} aria-label={t('shelf.copy.aria', { name })} onClick={() => void copy(path)}>
              <Icon name="file" size={21} /><strong>{name}</strong><span>{t('shelf.copy')}</span>
            </button>
            <button className="icon-btn remove" aria-label={t('shelf.remove.aria', { name })} onClick={() => remove(path)}><Icon name="close" size={13} /></button>
            <div className="shelf-chip-actions">
              <button className="shelf-mini" aria-pressed={isPinned}
                aria-label={isPinned ? TEXT.unpinAria(name) : TEXT.pinAria(name)}
                onClick={() => togglePin(path)}>{isPinned ? TEXT.pinned : TEXT.pin}</button>
              <button className="shelf-mini" aria-label={TEXT.openAria(name)}
                onClick={() => void openPaths([path])}>{TEXT.open}</button>
            </div>
          </li>
        })}
      </ul> : <p className="empty-note">{t('shelf.empty')}</p>}
    </div>
  </div>
}
