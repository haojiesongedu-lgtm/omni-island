import { freshAgent } from '../islandState'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { useI18n } from '../locale'
import { native } from '../native'
import type { AgentsUsageSnapshot, AgentUsage } from '../native'
import type { createTranslator, TranslationKey } from '../i18n'
import { fieldSource, tokenLabel } from './agentFields'
import './agents-columns.css'

export function useAgentsUsage(active: boolean) {
  const [data, setData] = useState<AgentsUsageSnapshot | null>(null)
  const [loading, setLoading] = useState(false)

  const revision = useRef(0)
  useEffect(() => {
    if (!data) return
    const midnight = new Date(data.checkedAt)
    midnight.setHours(24, 0, 0, 0)
    const expiry = Math.min(...data.agents.flatMap(a => [
      ...[a.primaryQuota, a.secondaryQuota].flatMap(q => q ? [q.expiresAtMs, q.resetAtMs ?? Infinity] : []),
      ...(a.status === 'active' && a.lastActiveMs != null ? [a.lastActiveMs + 900_000] : []),
      ...(a.todaySessions != null || a.todayFiles != null || (a.dailyTokens && a.totalTokens != null) ? [midnight.getTime()] : []),
    ]))
    if (!Number.isFinite(expiry)) return
    const timer = window.setTimeout(() => setData(current => current && ({
      ...current, agents: current.agents.map(a => freshAgent(a, Date.now(), current.checkedAt)),
    })), Math.max(0, expiry - Date.now()))
    return () => window.clearTimeout(timer)
  }, [data])

  const refresh = useCallback(async () => {
    if (!native) return
    const request = ++revision.current
    setLoading(true)
    try {
      const res = await invoke<AgentsUsageSnapshot>('agents_usage_snapshot')
      if (request === revision.current) setData({ ...res, agents: res.agents.map(a => freshAgent(a, Date.now(), res.checkedAt)) })
    } catch {
      if (request === revision.current) setData(null)
    } finally {
      if (request === revision.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active || revision.current === 0) void refresh()
    const timer = window.setInterval(() => void refresh(), active ? 30_000 : 120_000)
    return () => window.clearInterval(timer)
  }, [active, refresh])

  return { data, loading, refresh }
}

const QUOTA_LABEL_KEYS: Record<string, TranslationKey> = {
  '5h 额度': 'agents.quota.label.window5h',
  '周额度': 'agents.quota.label.weekly',
  '主窗口额度': 'agents.quota.label.primary',
  '次窗口额度': 'agents.quota.label.secondary',
}

export function formatQuotaLabel(label: string, t: ReturnType<typeof createTranslator>) {
  const key = QUOTA_LABEL_KEYS[label]
  return key ? t(key) : label
}

function formatRelativeReset(
  resetAtMs: number | null | undefined,
  resetLabel: string | null | undefined,
  t: ReturnType<typeof createTranslator>,
) {
  if (typeof resetAtMs === 'number' && Number.isFinite(resetAtMs)) {
    const diffMin = Math.max(0, Math.round((resetAtMs - Date.now()) / 60_000))
    const days = Math.floor(diffMin / 1440)
    const hours = Math.floor((diffMin % 1440) / 60)
    const mins = diffMin % 60
    if (days > 0) return t('agents.quota.reset.days', { days, hours })
    if (hours > 0) return t('agents.quota.reset.hours', { hours, mins })
    return t('agents.quota.reset.minutes', { mins })
  }
  if (!resetLabel) return ''
  return t('agents.quota.reset.label', { label: resetLabel.replace(/\s*重置$/, '') })
}

function formatCompactTokens(tokens: number | null | undefined) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens)) return '—'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return String(tokens)
}

function originLabel(agent: AgentUsage, t: ReturnType<typeof createTranslator>) {
  if (agent.sourceKind === 'desktop') return t('agents.origin.desktop')
  if (agent.sourceKind === 'cli') return 'CLI'
  return t(agent.installed ? 'agents.origin.installed' : 'agents.origin.notInstalled')
}

export function AgentsCard({ usage, id, onOpen }: { usage: ReturnType<typeof useAgentsUsage>; id?: string; onOpen: (id: string) => void }) {
  const { data, loading, refresh } = usage
  const { locale, t } = useI18n()

  const [page, setPage] = useState(0)
  const agents = data?.agents ?? []
  const pages = Math.ceil(agents.length / 3)
  const visibleAgents = agents.slice((page % (pages || 1)) * 3).slice(0, 3)
  const detail = agents.find(a => a.id === id)

  const stamp = (ms?: number | null) => ms == null ? '—' : new Date(ms).toLocaleString(locale, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
  if (detail) return <div className="reading detail-content agent-detail">
    <strong className="agent-name">
      <i className={`agent-dot ${detail.status}`} />
      {detail.name}
      <span className="agent-origin-pill">{originLabel(detail, t)}</span>
    </strong>
    <div className="agent-facts">
      {[detail.primaryQuota, detail.secondaryQuota].map(quota => quota && <div className="quota-row" key={quota.label}>
        <div className="quota-meta">
          <span>{formatQuotaLabel(quota.label, t)} · {formatRelativeReset(quota.resetAtMs, quota.resetLabel, t)}</span>
          <b>{t('agents.quota.remaining', { percent: Math.round(quota.remainingPercent) })}</b>
        </div>
        <span>{t('desk.local')} · {stamp(quota.sampledAtMs)}</span>
        <div className={`brim-bar ${detail.id}`}>
          <span className={quota.remainingPercent <= 15 ? 'warn' : quota.remainingPercent <= 25 ? 'low' : ''} style={{ width: `${Math.max(0, Math.min(100, quota.remainingPercent))}%` }} />
        </div>
      </div>)}
      {!detail.primaryQuota && !detail.secondaryQuota && <span>{t('agents.quota.unknown')}</span>}
      <div className="reading-line"><span>{t('desk.sessions')} · {fieldSource(detail.sessionSource, t)}</span><b>{detail.todaySessions?.toLocaleString(locale) ?? '—'}</b></div>
      <div className="reading-line"><span>{t(tokenLabel(detail))} · {fieldSource(detail.tokenSource, t)}</span>
        <b>{detail.totalTokens?.toLocaleString(locale) ?? '—'}</b></div>
    </div>
    <div className="agent-facts">
      <strong>{t('desk.checked')} · {stamp(data?.checkedAt)}</strong>
      <span>{t('desk.signal')} · {fieldSource(detail.activitySource, t)} · {stamp(detail.lastActiveMs)}</span>
      {detail.fileAtMs != null && <span>{t('desk.fileSignal')} · {fieldSource(detail.fileSource, t)} · {stamp(detail.fileAtMs)}
        {detail.todayFiles != null && <> · {t('desk.files')} {detail.todayFiles}</>}</span>}
      <span>{t('desk.sample')} · {stamp(detail.statsAtMs)}</span>
      {detail.id !== 'gemini' && <span>{t(detail.id === 'codex' ? 'desk.codexSource' : detail.id === 'claude' ? 'desk.claudeSource' : 'desk.otherSource')}</span>}
    </div>
  </div>

  return <div className="agents-pane">
    <div className="agents-toolbar">
      <span>{t('agents.toolbar')} · {t('agents.source.local')}</span>
      {pages > 1 && <button className="agent-page" onClick={() => setPage((page + 1) % pages)}
        aria-label={t('agents.nextPage')}>{page + 1} / {pages} ›</button>}
      <button className="icon-btn" title={t('agents.refresh')} aria-label={t('agents.refresh')} onClick={() => void refresh()}>
        <Icon name="refresh" size={14} />
      </button>
    </div>
    {!agents.length ? <p className="empty-note">{loading ? t('agents.empty.scanning') : t('agents.empty.none')}</p> :
      <div className="agents-brim-columns">
        {visibleAgents.map(agent => {
          const quotas = [agent.primaryQuota, agent.secondaryQuota].filter((q): q is NonNullable<typeof q> => Boolean(q))
          return <button data-agent={agent.id} onClick={() => onOpen(agent.id)} className="agent-col" key={agent.id}>
            <div className="agent-col-head">
              <span className="agent-col-title">{agent.name}</span>
              <span className="agent-origin-pill">{originLabel(agent, t)}</span>
            </div>

            <div className="agent-col-body">
              {quotas.length > 0 ? quotas.map(quota => {
                const pct = Math.round(quota.remainingPercent)
                const reset = formatRelativeReset(quota.resetAtMs, quota.resetLabel, t)
                return <div className="brim-quota" key={quota.label}>
                  <span className="brim-quota-label">{formatQuotaLabel(quota.label, t)}</span>
                  <div className="brim-quota-row">
                    <span className="brim-quota-pct">{pct}%<small>{t('desk.remaining')}</small></span>
                    {reset && <span className="brim-quota-reset">{reset}</span>}
                  </div>
                  <div className={`brim-bar ${agent.id}`}>
                    <span className={quota.remainingPercent <= 15 ? 'warn' : quota.remainingPercent <= 25 ? 'low' : ''}
                      style={{ width: `${Math.max(0, Math.min(100, quota.remainingPercent))}%` }} />
                  </div>
                </div>
              }) : <div className="agent-col-empty">
                {agent.installed || agent.fileAtMs != null || agent.statsAtMs != null ? t('agents.quota.unknown') : t('agents.status.notInstalled')}
              </div>}
            </div>

            <div className="agent-col-foot">
              <div className="agent-foot-row">
                <span>{t('agents.col.sessions')} {agent.sessionSource && fieldSource(agent.sessionSource, t)}</span>
                <strong>{agent.todaySessions ?? '—'} ›</strong>
              </div>
              <div className="agent-foot-row">
                <span>{t(tokenLabel(agent))}</span>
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
  const { t } = useI18n()
  const agents = usage.data?.agents ?? []
  const codex = agents.find(a => a.id === 'codex')
  const activeCount = agents.filter(a => a.status === 'active').length
  const installedCount = agents.filter(a => a.installed || a.status === 'active').length

  return <button className="companion-card" onClick={onOpen} aria-label={t('agents.companion.open')}>
    <div className="companion-head">
      <Icon name="agents" size={16} />
      <span>{t('app.card.agents')}</span>
    </div>
    <strong>{codex?.primaryQuota ? `${Math.round(codex.primaryQuota.remainingPercent)}%` : `${activeCount}/${installedCount}`}</strong>
    <small>{codex?.primaryQuota
      ? t('agents.companion.quotaLeft', { label: formatQuotaLabel(codex.primaryQuota.label, t) })
      : t('agents.companion.activeCount', { count: activeCount })}</small>
  </button>
}
