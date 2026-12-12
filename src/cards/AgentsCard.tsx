import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../icons'
import { useI18n } from '../locale'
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

function formatQuotaLabel(label: string, locale: 'zh-CN' | 'en-US') {
  if (locale === 'zh-CN') return label
  if (label === '5h 额度') return '5h Window'
  if (label === '周额度') return 'Weekly'
  if (label === '主窗口额度') return 'Primary'
  if (label === '次窗口额度') return 'Secondary'
  return label
}

function formatResetLabel(resetLabel: string | null | undefined, locale: 'zh-CN' | 'en-US') {
  if (!resetLabel) return ''
  if (locale === 'zh-CN') return resetLabel
  return resetLabel.replace(/\s*重置$/, ' reset')
}

function quotaBarClass(remainingPercent: number) {
  if (remainingPercent <= 15) return 'warn'
  if (remainingPercent <= 40) return 'mid'
  return ''
}

export function AgentsCard({ usage }: { usage: ReturnType<typeof useAgentsUsage> }) {
  const { data, loading, refresh } = usage
  const { locale, t } = useI18n()

  return <div className="agents-pane">
    <div className="agents-toolbar">
      <span>{t('agents.toolbar')}</span>
      <button className="icon-btn" title={t('agents.refresh')} aria-label={t('agents.refresh')} onClick={() => void refresh()}>
        <Icon name="refresh" size={14} />
      </button>
    </div>
    {!data ? <p className="empty-note">{loading ? t('agents.empty.scanning') : t('agents.empty.none')}</p> :
      <div className="agents-grid">
        {data.agents.map(agent => <div className={`agent-tile ${agent.status}`} key={agent.id}>
          <div className="agent-tile-head">
            <span className="agent-name">
              <i className={`agent-dot ${agent.status}`} />
              {agent.name}
            </span>
            <span className="agent-badge">
              {agent.status === 'active'
                ? t('agents.status.active')
                : agent.status === 'unknown'
                  ? t('agents.status.unknown')
                  : agent.installed
                    ? t('agents.status.installed')
                    : t('agents.status.notInstalled')}
            </span>
          </div>
          <p className="agent-summary" title={agent.summary}>{agent.summary}</p>
          {agent.installed && !agent.primaryQuota && !agent.secondaryQuota &&
            <p className="agent-summary">{t('agents.quota.unknown')}</p>}
          {[agent.primaryQuota, agent.secondaryQuota].map(quota => {
            if (!quota) return null
            const label = formatQuotaLabel(quota.label, locale)
            const reset = formatResetLabel(quota.resetLabel, locale)
            const pct = Math.round(quota.remainingPercent)
            return <div className="quota-row" key={quota.label}>
              <div className="quota-meta" title={reset || undefined}>
                <span>{label}{reset ? ` · ${reset}` : ''}</span>
                <strong>{t('agents.quota.remaining', { percent: pct })}</strong>
              </div>
              <div className="quota-bar">
                <span className={quotaBarClass(quota.remainingPercent)}
                  style={{ width: `${Math.max(0, Math.min(100, quota.remainingPercent))}%` }} />
              </div>
            </div>
          })}
        </div>)}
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
