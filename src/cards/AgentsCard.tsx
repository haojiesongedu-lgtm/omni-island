import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
import { native } from '../native'
import type { AgentsUsageSnapshot } from '../native'

export function useAgentsUsage(active: boolean) {
  const [data, setData] = useState<AgentsUsageSnapshot | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    if (!native) return
    setLoading(true)
    try {
      const res = await invoke<AgentsUsageSnapshot>('agents_usage_snapshot')
      setData(res)
    } catch {
      // keep previous snapshot
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!active) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => window.clearInterval(timer)
  }, [active, refresh])

  return { data, loading, refresh }
}

export function AgentsCard({ usage }: { usage: ReturnType<typeof useAgentsUsage> }) {
  const { data, loading, refresh } = usage

  return <div className="agents-pane">
    <div className="agents-toolbar">
      <span>本机编码代理状态与额度</span>
      <button className="icon-btn" title="刷新用量" aria-label="刷新用量" onClick={() => void refresh()}>
        <Icon name="refresh" size={14} />
      </button>
    </div>
    {!data ? <p className="empty-note">{loading ? '正在扫描本机代理会话…' : '暂无可用代理数据'}</p> :
      <div className="agents-grid">
        {data.agents.map(agent => <div className={`agent-tile ${agent.status}`} key={agent.id}>
          <div className="agent-tile-head">
            <span className="agent-name">
              <i className={`agent-dot ${agent.status}`} />
              {agent.name}
            </span>
            <span className="agent-badge">
              {agent.status === 'active' ? '活跃' : agent.installed ? '已安装' : '未安装'}
            </span>
          </div>
          <p className="agent-summary" title={agent.summary}>{agent.summary}</p>
          {agent.primaryQuota && <div className="quota-row">
            <div className="quota-meta">
              <span>{agent.primaryQuota.label}</span>
              <strong>{Math.round(agent.primaryQuota.usedPercent)}%</strong>
            </div>
            <div className="quota-bar">
              <span className={agent.primaryQuota.usedPercent >= 85 ? 'warn' : ''}
                style={{ width: `${agent.primaryQuota.usedPercent}%` }} />
            </div>
          </div>}
        </div>)}
      </div>}
  </div>
}

export function AgentsCompanion({ usage, onOpen }: {
  usage: ReturnType<typeof useAgentsUsage>
  onOpen: () => void
}) {
  const agents = usage.data?.agents ?? []
  const codex = agents.find(a => a.id === 'codex')
  const activeCount = agents.filter(a => a.status === 'active').length
  const installedCount = agents.filter(a => a.installed).length

  return <button className="companion-card" onClick={onOpen} aria-label="查看 Agent 用量">
    <div className="companion-head">
      <Icon name="agents" size={16} />
      <span>Agent 用量</span>
    </div>
    <strong>{codex?.primaryQuota ? `${Math.round(codex.primaryQuota.usedPercent)}%` : `${activeCount}/${installedCount}`}</strong>
    <small>{codex?.primaryQuota ? `Codex ${codex.primaryQuota.label}` : `${activeCount} 个活跃代理`}</small>
  </button>
}
