import type { AgentUsage, Mode } from './native'

export type IslandState = 'silent' | 'activity' | 'hud' | 'expanded' | 'detail'
export type Detail = { kind: 'media' | 'agent' | 'notice' | 'monitor'; id: string }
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

export function lowQuota(agents: AgentUsage[], displayed?: AgentUsage) {
  const shown = displayed?.primaryQuota ?? displayed?.secondaryQuota
  return agents.flatMap(agent => [agent.primaryQuota, agent.secondaryQuota]
    .filter(quota => quota && quota.remainingPercent <= 25 &&
      !(agent.id === displayed?.id && agent.quotaScope === displayed?.quotaScope &&
        quota.label === shown?.label && quota.resetAtMs === shown.resetAtMs))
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

export function freshAgent(agent: AgentUsage, now: number, checkedAt = now): AgentUsage {
  const valid = (quota: AgentUsage['primaryQuota']) =>
    agent.quotaScope && quota && quota.expiresAtMs > now && (quota.resetAtMs == null || quota.resetAtMs > now)
      && quota.remainingPercent >= 0 && quota.remainingPercent <= 100 ? quota : null
  const stale = new Date(checkedAt).toDateString() !== new Date(now).toDateString()
  const last = agent.lastActiveMs
  if (agent.status === 'active' && (last == null || last > now || now - last >= 900_000)) {
    agent = { ...agent, status: last != null && last <= now ? 'idle' : 'unknown' }
  }
  if (stale) agent = { ...agent, todaySessions: null, todayFiles: null, sessionSource: null,
    ...(agent.dailyTokens ? { totalTokens: null, tokenSource: null } : {}) }
  return { ...agent, primaryQuota: valid(agent.primaryQuota), secondaryQuota: valid(agent.secondaryQuota) }
}

export function crossings(previous: Map<string, number>, agents: AgentUsage[]) {
  const events = []
  const observed = new Set<string>()
  for (const agent of agents) {
    if (!agent.quotaScope) continue
    for (const quota of [agent.primaryQuota, agent.secondaryQuota]) {
      if (!quota) continue
      const key = JSON.stringify([agent.id, agent.quotaScope, quota.label, quota.resetAtMs])
      observed.add(key)
      const before = previous.get(key)
      previous.set(key, quota.remainingPercent)
      if (before !== undefined && before > 25 && quota.remainingPercent <= 25) {
        events.push({ agent: agent.name, value: String(Math.round(quota.remainingPercent)) })
      }
    }
  }
  for (const key of previous.keys()) if (!observed.has(key)) previous.delete(key)
  return events
}

export function compactActivities(input: {
  order?: import('./interaction').Activity[]
  dual: boolean; dnd: boolean; alert: boolean; low: boolean; playing: boolean
  pin: 'agent' | 'weather' | null; agent: boolean; load: boolean
}) {
  const { dual, dnd, alert, low, playing, pin, agent, load } = input
  if (input.order?.length) {
    const available = { media: playing, quota: !dnd && low, alert: !dnd && alert,
      agent: agent || pin === 'agent', load, weather: pin === 'weather' }
    const ordered = input.order.filter(key => available[key])
    const secondary = dual ? ordered[1] : undefined
    return { primary: ordered[0] ?? null, secondary, quotaBadge: secondary === 'quota', noticeBadge: secondary === 'alert' }
  }
  const focus = pin ?? (playing ? 'media' : null)
  const primary = dual && focus ? focus : activityFor(alert, playing, agent, load, pin, low, dnd)
  return {
    primary,
    quotaBadge: dual && !dnd && low && primary !== 'quota',
    noticeBadge: dual && !dnd && alert && primary !== 'alert',
  }
}

export function islandShortcut(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>, editing: boolean) {
  if (editing || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return null
  switch (event.key.toLowerCase()) {
    case 'd': return 'dnd'
    case 's': return 'settings'
    case ' ': return 'toggle'
    case 'arrowleft': return 'previous'
    case 'arrowright': return 'next'
    default: return null
  }
}
