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

export function activityFor(alert: boolean, playing: boolean, agent: boolean, load: boolean) {
  return alert ? 'alert' : playing ? 'media' : agent ? 'agent' : load ? 'load' : null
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
