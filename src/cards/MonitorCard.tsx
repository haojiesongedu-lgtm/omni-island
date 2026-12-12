import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { useI18n } from '../locale'
import { native } from '../native'
import { Icon } from '../icons'

interface Sample {
  cpu: number | null
  memory: number | null
  transfer: [number, number] | null
  temperature: number | null
  processes: [string, number][]
}

export function useMonitor(enabled: boolean, visible: boolean, detail: boolean) {
  const [sample, setSample] = useState<Sample | null>(null)
  const [history, setHistory] = useState<number[]>([])
  useEffect(() => {
    if (!enabled || !native) {
      setSample(null)
      return
    }
    let gone = false
    let timer: number
    async function read() {
      try {
        const next = await invoke<Sample>('monitor_sample', { visible, detail })
        if (gone) return
        setSample(next)
        const value = next.cpu
        if (value !== null) setHistory(old => [...old.slice(-29), value])
      } catch {
        if (!gone) setSample(null)
      }
      if (!gone) timer = window.setTimeout(read, visible ? 2000 : 15000)
    }
    void read()
    return () => { gone = true; clearTimeout(timer) }
  }, [enabled, visible, detail])
  return { sample, history, high: (sample?.cpu ?? 0) >= 85 || (sample?.memory ?? 0) >= 88 }
}

function rate(bytes: number) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MiB/s' : (bytes / 1024).toFixed(1) + ' KiB/s'
}

export function MonitorCard({ monitor, onOpen, detail }: {
  monitor: ReturnType<typeof useMonitor>; onOpen: () => void; detail: boolean
}) {
  const { t } = useI18n()
  const { sample, history } = monitor
  if (!sample) return <p className="empty-note">{native ? t('monitor.wait') : t('monitor.empty')}</p>
  if (detail) return <div className="reading detail-content">
    <strong>{t('monitor.history')}</strong>
    <div className="history">{history.map((value, i) =>
      <i key={i} title={value.toFixed(1) + '%'} style={{ height: value + '%' }} />)}</div>
    <strong>{t('monitor.process')}</strong>
    {sample.processes.length ? sample.processes.map(([name, cpu], i) =>
      <div key={i} className="reading-line"><span>{name}</span><b>{cpu.toFixed(1)}%</b></div>)
      : <small>{t('monitor.empty')}</small>}
  </div>

  const { cpu, memory, transfer, temperature } = sample
  return <div className="metrics">
    {([['CPU', cpu, 85], [t('monitor.memory'), memory, 88]] as const).map(([label, value, limit]) =>
      <button key={label} className="reading" onClick={onOpen}>
        <span>{label}</span><strong>{value === null ? '—' : value.toFixed(1) + '%'}</strong>
        {value !== null && <div className="quota-bar"><span className={value >= limit ? 'warn' : ''} style={{ width: value + '%' }} /></div>}
      </button>)}
    <button className="reading" onClick={onOpen}><span>{t('monitor.network')}</span>
      <b>{transfer ? '↑ ' + rate(transfer[0]) + '   ↓ ' + rate(transfer[1]) : '—'}</b></button>
    <button className="reading" onClick={onOpen}><span>{t('monitor.temp')}</span>
      <strong>{temperature === null ? '—' : temperature.toFixed(1) + ' °C'}</strong></button>
  </div>
}

export function LoadIcon() {
  const { t } = useI18n()
  return <span className="load-icon" title={t('monitor.busy')}><Icon name="pulse" /></span>
}
