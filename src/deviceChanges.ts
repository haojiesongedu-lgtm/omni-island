export interface DeviceSnapshot {
  percent: number | null
  charging: boolean | null
  bluetooth: string[] | null
}

function valid(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value >= 0 && value <= 100
}

// A missing reading breaks the baseline for that field only.
export function deviceChanges(before: DeviceSnapshot | null, after: DeviceSnapshot) {
  const events: ('charging' | 'stopped' | 'connected' | 'disconnected' | 'battery')[] = []
  if (!before) return events
  if (before.charging !== null && after.charging !== null && before.charging !== after.charging) {
    events.push(after.charging ? 'charging' : 'stopped')
  } else if (valid(before.percent) && valid(after.percent) && before.percent !== after.percent) {
    events.push('battery')
  }
  if (before.bluetooth && after.bluetooth) {
    const previous = new Set(before.bluetooth)
    const current = new Set(after.bluetooth)
    if (before.bluetooth.some(id => !current.has(id))) events.push('disconnected')
    if (after.bluetooth.some(id => !previous.has(id))) events.push('connected')
  }
  return events
}
