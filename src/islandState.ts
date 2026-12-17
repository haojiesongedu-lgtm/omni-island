import type { AgentUsage, Mode } from './native'

export type IslandState = 'silent' | 'activity' | 'hud' | 'expanded' | 'detail'
export type Detail = { kind: 'agent' | 'notice' | 'monitor'; id: string }
export type Screen = 'mac_notch' | 'mac_external' | 'float_pill'

export function screenFor(mode: Mode, notch: number): Screen {
  return mode !== 'mac_top' ? 'float_pill' : notch > 0 ? 'mac_notch' : 'mac_external'
}

export function islandState(input: {
  detail: boolean; expanded: boolean; hud: boolean; activity: boolean
}): IslandState {
  if (input.detail) return 'detail'
  if (input.expanded) return 'expanded'
  if (input.hud) return 'hud'
  return input.activity ? 'activity' : 'silent'
}

export function lowQuota(agents: AgentUsage[]) {
  return agents.flatMap(agent => [agent.primaryQuota, agent.secondaryQuota]
    .filter(quota => quota && quota.remainingPercent <= 25)
    .map(quota => ({ agent, quota: quota! })))
    .sort((a, b) => a.quota.remainingPercent - b.quota.remainingPercent)[0]
}

export function activityFor(alert: boolean, playing: boolean, agent: boolean, load: boolean,
  pin: 'agent' | 'weather' | null = null, low = false, dnd = false) {
  if (!dnd && low) return 'quota'
  if (!dnd && alert) return 'alert'
  return pin ?? (playing ? 'media' : agent ? 'agent' : load ? 'load' : null)
}

export function hudDuration(expanded: boolean, warning: boolean) {
  return expanded ? 2200 : warning ? 2800 : 1600
}

export function tabTarget(key: string, index: number, count: number) {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowLeft') return (index + count - 1) % count
  if (key === 'ArrowRight') return (index + 1) % count
  return null
}

export function freshAgent(agent: AgentUsage, now: number): AgentUsage {
  const valid = (quota: AgentUsage['primaryQuota']) =>
    agent.quotaScope && quota && quota.expiresAtMs > now && (quota.resetAtMs == null || quota.resetAtMs > now)
      && quota.remainingPercent >= 0 && quota.remainingPercent <= 100 ? quota : null
  return { ...agent, primaryQuota: valid(agent.primaryQuota), secondaryQuota: valid(agent.secondaryQuota) }
}

export function crossings(previous: Map<string, number>, agents: AgentUsage[]) {
  const events = []
  for (const agent of agents) {
    if (!agent.quotaScope) continue
    for (const quota of [agent.primaryQuota, agent.secondaryQuota]) {
      if (!quota) continue
      const key = JSON.stringify([agent.id, agent.quotaScope, quota.label, quota.resetAtMs])
      const before = previous.get(key)
      previous.set(key, quota.remainingPercent)
      if (before !== undefined && before > 25 && quota.remainingPercent <= 25) {
        events.push({ agent: agent.name, value: String(Math.round(quota.remainingPercent)) })
      }
    }
  }
  return events
}
