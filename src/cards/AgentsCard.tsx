import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { native } from '../native'
import type { AgentsUsageSnapshot, AgentUsage } from '../native'
import './agents-brimdeck.css'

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
    if (active) void refresh()
    const timer = window.setInterval(() => void refresh(), active ? 30_000 : 120_000)
    return () => window.clearInterval(timer)
  }, [active, refresh])

  return { data, loading, refresh }
}

function formatQuotaLabel(label: string, locale: 'zh-CN' | 'en-US') {
  if (locale === 'zh-CN') {
    if (label === '5h 额度') return '5 小时'
    if (label === '周额度') return '每周'
    return label
  }
  if (label === '5h 额度') return '5h Window'
  if (label === '周额度') return 'Weekly'
  if (label === '主窗口额度') return 'Primary'
  if (label === '次窗口额度') return 'Secondary'
  return label
}

function formatRelativeReset(resetAtMs: number | null | undefined, resetLabel: string | null | undefined, locale: 'zh-CN' | 'en-US') {
  if (typeof resetAtMs === 'number' && Number.isFinite(resetAtMs)) {
    const diffMin = Math.max(0, Math.round((resetAtMs - Date.now()) / 60_000))
    const days = Math.floor(diffMin / 1440)
    const hours = Math.floor((diffMin % 1440) / 60)
    const mins = diffMin % 60
    if (locale === 'zh-CN') {
      if (days > 0) return `${days} 天 ${hours} 时后`
      if (hours > 0) return `${hours} 时 ${mins} 分后`
      return `${mins} 分后`
    }
    if (days > 0) return `${days}d ${hours}h`
    if (hours > 0) return `${hours}h ${mins}m`
    return `${mins}m`
  }
  if (!resetLabel) return ''
  return locale === 'zh-CN' ? resetLabel : resetLabel.replace(/\s*重置$/, ' reset')
}

function formatCompactTokens(tokens: number | null | undefined) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens)) return '—'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return String(tokens)
}

function originLabel(agent: AgentUsage, locale: 'zh-CN' | 'en-US') {
  const zh = locale === 'zh-CN'
  if (agent.sourceKind === 'desktop') return zh ? '桌面端' : 'Desktop'
  if (agent.sourceKind === 'cli') return 'CLI'
  return agent.installed ? (zh ? '已安装' : 'Installed') : (zh ? '未安装' : 'Missing')
}

export function AgentsCard({ usage, id, onOpen }: { usage: ReturnType<typeof useAgentsUsage>; id?: string; onOpen: (id: string) => void }) {
  const { data, loading, refresh } = usage
  const { locale, t } = useI18n()
  const zh = locale === 'zh-CN'

  const [page, setPage] = useState(0)
  const agents = data?.agents ?? []
  const pages = Math.ceil(agents.length / 4)
  const visibleAgents = agents.slice(page * 4, page * 4 + 4)
  const detail = agents.find(a => a.id === id)

  if (detail) return <div className="reading detail-content">
    <strong className="agent-name">
      <i className={`agent-dot ${detail.status}`} />
      {detail.name}
      <span className="agent-origin-pill">{originLabel(detail, locale)}</span>
    </strong>
    {[detail.primaryQuota, detail.secondaryQuota].map(quota => quota && <div className="quota-row" key={quota.label}>
      <div className="quota-meta">
        <span>{formatQuotaLabel(quota.label, locale)} · {formatRelativeReset(quota.resetAtMs, quota.resetLabel, locale)}</span>
        <b>{t('agents.quota.remaining', { percent: Math.round(quota.remainingPercent) })}</b>
      </div>
      <div className={`brim-bar ${detail.id}`}>
        <span className={quota.remainingPercent <= 15 ? 'warn' : ''} style={{ width: `${Math.max(0, Math.min(100, quota.remainingPercent))}%` }} />
      </div>
    </div>)}
    {!detail.primaryQuota && !detail.secondaryQuota && <span>{t('agents.quota.unknown')}</span>}
    <div className="reading-line"><span>{t('desk.sessions')}</span><b>{detail.todaySessions?.toLocaleString(locale) ?? '—'}</b></div>
    <div className="reading-line"><span>{t(detail.id === 'codex' ? 'desk.dayTokens' : 'desk.tokens')}</span>
      <b>{detail.totalTokens?.toLocaleString(locale) ?? '—'}</b></div>
    <small>{t('desk.source')} · {detail.sourceKind === 'desktop' ? (zh ? '桌面端应用优先' : 'Desktop app priority') : detail.sourceKind === 'cli' ? 'CLI' : t('desk.detect')}</small>
  </div>

  return <div className="agents-pane">
    <div className="agents-toolbar">
      <span>{t('agents.toolbar')}</span>
      {pages > 1 && <button className="agent-page" onClick={() => setPage((page + 1) % pages)}
        aria-label={t('agents.nextPage')}>{page + 1} / {pages} ›</button>}
      <button className="icon-btn" title={t('agents.refresh')} aria-label={t('agents.refresh')} onClick={() => void refresh()}>
        <Icon name="refresh" size={14} />
      </button>
    </div>
    {!data ? <p className="empty-note">{loading ? t('agents.empty.scanning') : t('agents.empty.none')}</p> :
      <div className="agents-brim-columns"
        style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, visibleAgents.length))}, minmax(0, 1fr))` }}>
        {visibleAgents.map(agent => {
          const quotas = [agent.primaryQuota, agent.secondaryQuota].filter((q): q is NonNullable<typeof q> => Boolean(q))
          return <button data-agent={agent.id} onClick={() => onOpen(agent.id)} className="agent-col" key={agent.id}>
            <div className="agent-col-head">
              <span className="agent-col-title">{agent.name}</span>
              <span className="agent-origin-pill">{originLabel(agent, locale)}</span>
            </div>

            <div className="agent-col-body">
              {quotas.length > 0 ? quotas.map(quota => {
                const pct = Math.round(quota.remainingPercent)
                const reset = formatRelativeReset(quota.resetAtMs, quota.resetLabel, locale)
                return <div className="brim-quota" key={quota.label}>
                  <span className="brim-quota-label">{formatQuotaLabel(quota.label, locale)}</span>
                  <div className="brim-quota-row">
                    <span className="brim-quota-pct">{pct}%<small>{zh ? '剩余' : 'left'}</small></span>
                    {reset && <span className="brim-quota-reset">{reset}</span>}
                  </div>
                  <div className={`brim-bar ${agent.id}`}>
                    <span className={quota.remainingPercent <= 15 ? 'warn' : ''}
                      style={{ width: `${Math.max(0, Math.min(100, quota.remainingPercent))}%` }} />
                  </div>
                </div>
              }) : <div className="agent-col-empty">
                {agent.installed ? t('agents.quota.unknown') : t('agents.status.notInstalled')}
              </div>}
            </div>

            <div className="agent-col-foot">
              <div className="agent-foot-row">
                <span>{zh ? '今日会话' : 'Today'}</span>
                <strong>{agent.todaySessions ?? '—'} ›</strong>
              </div>
              <div className="agent-foot-row">
                <span>Tokens</span>
                <strong>{formatCompactTokens(agent.totalTokens)}</strong>
              </div>
            </div>
          </button>
        })}
      </div>}
  </div>
}

export function AgentsCompanion({ usage, onOpen }: {
  usage: ReturnType<typeof useAgentsUsage>
  onOpen: () => void
}) {
  const { locale, t } = useI18n()
  const agents = usage.data?.agents ?? []
  const codex = agents.find(a => a.id === 'codex')
  const activeCount = agents.filter(a => a.status === 'active').length
  const installedCount = agents.filter(a => a.installed).length

  return <button className="companion-card" onClick={onOpen} aria-label={t('agents.companion.open')}>
    <div className="companion-head">
      <Icon name="agents" size={16} />
      <span>{t('app.card.agents')}</span>
    </div>
    <strong>{codex?.primaryQuota ? `${Math.round(codex.primaryQuota.remainingPercent)}%` : `${activeCount}/${installedCount}`}</strong>
    <small>{codex?.primaryQuota
      ? t('agents.companion.quotaLeft', { label: formatQuotaLabel(codex.primaryQuota.label, locale) })
      : t('agents.companion.activeCount', { count: activeCount })}</small>
  </button>
}
