import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Icon } from '../icons'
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
  const [selecting, setSelecting] = useState(false)
  async function choose() {
    if (!native) {
      notify('请在桌面应用中选择文件')
      return
    }
    setSelecting(true)
    onPicking(true)
    try {
      const chosen = await open({ multiple: true, directory: false, title: '选择要暂存路径的文件' })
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
      notify('已复制')
    } catch (error) {
      notify(message(error))
    }
  }

  return <div className="shelf-grid">
    <button className={`shelf-drop ${dragging ? 'dragging' : ''}`} disabled={selecting}
      onClick={() => void choose()} aria-label="拖入或选择文件暂存路径">
      <Icon name="upload" size={22} />
      <span>{dragging ? '松手暂存文件路径' : '拖入文件暂存'}</span>
      <small>或点击选择</small>
    </button>
    {paths.length ? <ul className="shelf-files" aria-label="已暂存路径">
      {paths.map(path => <li className="file-chip" key={path}>
        <button className="file-copy" title={path} aria-label={`复制 ${fileName(path)} 的路径`} onClick={() => void copy(path)}>
          <Icon name="file" size={21} /><strong>{fileName(path)}</strong><span>复制路径</span>
        </button>
        <button className="icon-btn remove" aria-label={`移除 ${fileName(path)} 的记录`} onClick={() => remove(path)}><Icon name="close" size={13} /></button>
      </li>)}
    </ul> : <p className="empty-note">还没有暂存路径。</p>}
  </div>
}
