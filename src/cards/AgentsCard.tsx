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
    if (active) void refresh()
    const timer = window.setInterval(() => void refresh(), active ? 30_000 : 120_000)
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

export function AgentsCard({ usage, id, onOpen }: { usage: ReturnType<typeof useAgentsUsage>; id?: string; onOpen: (id: string) => void }) {
  const { data, loading, refresh } = usage
  const { locale, t } = useI18n()

  const [page, setPage] = useState(0)
  const pages = Math.ceil((data?.agents.length ?? 0) / 4)
  const detail = data?.agents.find(a => a.id === id)
  if (detail) return <div className="reading detail-content">
    <strong className="agent-name"><i className={`agent-dot ${detail.status}`} />{detail.name}</strong>
    {[detail.primaryQuota, detail.secondaryQuota].map(quota => quota && <div className="quota-row" key={quota.label}>
      <div className="quota-meta"><span>{formatQuotaLabel(quota.label, locale)} · {formatResetLabel(quota.resetLabel, locale)}</span>
        <b>{t('agents.quota.remaining', { percent: Math.round(quota.remainingPercent) })}</b></div>
      <div className="quota-bar"><span className={quotaBarClass(quota.remainingPercent)} style={{ width: quota.remainingPercent + '%' }} /></div>
    </div>)}
    {!detail.primaryQuota && !detail.secondaryQuota && <span>{t('agents.quota.unknown')}</span>}
    <div className="reading-line"><span>{t('desk.sessions')}</span><b>{detail.todaySessions?.toLocaleString(locale) ?? '—'}</b></div>
    <div className="reading-line"><span>{t(detail.id === 'codex' ? 'desk.dayTokens' : 'desk.tokens')}</span>
      <b>{detail.totalTokens?.toLocaleString(locale) ?? '—'}</b></div>
    <small>{t('desk.source')} · {detail.id === 'codex' ? '$CODEX_HOME/sessions · ~/.codex/sessions'
      : detail.id === 'claude' ? '~/.claude/stats-cache.json · ~/.claude/projects' : t('desk.detect')}</small>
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
      <div className="agents-grid">
        {data.agents.slice(page * 4, page * 4 + 4).map(agent => <button data-agent={agent.id} onClick={() => onOpen(agent.id)} className={`agent-tile ${agent.status}`} key={agent.id}>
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
          {!agent.primaryQuota && !agent.secondaryQuota &&
            <span className="agent-summary">{t('agents.quota.unknown')} · {t('desk.sessions')} {agent.todaySessions ?? '—'}</span>}
          {[agent.primaryQuota ?? agent.secondaryQuota].map(quota => {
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
        </button>)}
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
