import type { AgentUsage, AgentSource } from '../native'
import type { createTranslator } from '../i18n'

export function fieldSource(source: AgentSource | null | undefined, t: ReturnType<typeof createTranslator>) {
  if (source === 'both') return t('agents.origin.desktop') + ' + CLI'
  if (source === 'desktop') return t('agents.origin.desktop')
  if (source === 'cli') return 'CLI'
  if (source === 'cache') return t('desk.cache')
  if (source === 'local') return t('desk.local')
  return '—'
}

export function tokenLabel(agent: Pick<AgentUsage, 'dailyTokens' | 'id'>) {
  return agent.dailyTokens || agent.id === 'codex' ? 'desk.dayTokens' : 'desk.tokens'
}
