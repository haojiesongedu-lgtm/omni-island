import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { fileName } from '../shelf'
import { message, native } from '../native'

interface Props {
  paths: readonly string[]
  dragging: boolean
  add: (paths: string[]) => void
  remove: (path: string) => void
  notify: (text: string) => void
  onPicking: (active: boolean) => void
}

export function ShelfCard({ paths, dragging, add, remove, notify, onPicking }: Props) {
  const { t } = useI18n()
  const [selecting, setSelecting] = useState(false)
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

  return <div className="shelf-grid">
    <button className={`shelf-drop ${dragging ? 'dragging' : ''}`} disabled={selecting}
      onClick={() => void choose()} aria-label={t('shelf.drop.aria')}>
      <Icon name="upload" size={22} />
      <span>{dragging ? t('shelf.drop.dragging') : t('shelf.drop.idle')}</span>
      <small>{t('shelf.drop.hint')}</small>
    </button>
    {paths.length ? <ul className="shelf-files" aria-label={t('shelf.list.aria')}>
      {paths.map(path => <li className="file-chip" key={path}>
        <button className="file-copy" title={path} aria-label={t('shelf.copy.aria', { name: fileName(path) })} onClick={() => void copy(path)}>
          <Icon name="file" size={21} /><strong>{fileName(path)}</strong><span>{t('shelf.copy')}</span>
        </button>
        <button className="icon-btn remove" aria-label={t('shelf.remove.aria', { name: fileName(path) })} onClick={() => remove(path)}><Icon name="close" size={13} /></button>
      </li>)}
    </ul> : <p className="empty-note">{t('shelf.empty')}</p>}
  </div>
}
