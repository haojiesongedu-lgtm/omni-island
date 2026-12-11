export const HOVER_OPEN_MS = 150
export const HOVER_CLOSE_MS = 260

export interface Preferences {
  trigger: 'hover' | 'click'
  shortcut: 'shift_space' | 'alt_space' | 'off'
  passthrough: boolean
  avoidFullscreen: boolean
  maximizeHint: boolean
}

export const initialPreferences: Preferences = {
  trigger: 'hover',
  shortcut: 'shift_space',
  passthrough: false,
  avoidFullscreen: true,
  maximizeHint: false,
}

export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return initialPreferences
  try {
    const value: Partial<Preferences> | null = JSON.parse(raw)
    if (!value) return initialPreferences
    return {
      trigger: value.trigger === 'click' ? 'click' : 'hover',
      shortcut: value.shortcut === 'alt_space' || value.shortcut === 'off' ? value.shortcut : 'shift_space',
      passthrough: value.shortcut !== 'off' && value.passthrough === true,
      avoidFullscreen: value.avoidFullscreen !== false,
      maximizeHint: value.maximizeHint === true,
    }
  } catch {
    return initialPreferences
  }
}

export function hoverDelay(
  phase: 'enter' | 'leave',
  condition: { expanded: boolean; enabled: boolean; locked: boolean; cancelled: boolean },
) {
  if (!condition.enabled || condition.locked || condition.cancelled) return null
  if (phase === 'enter' && !condition.expanded) return HOVER_OPEN_MS
  if (phase === 'leave' && condition.expanded) return HOVER_CLOSE_MS
  return null
}

export function createDwell(callback: (phase: 'enter' | 'leave') => void) {
  let pending: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    clearTimeout(pending)
    pending = undefined
  }
  return {
    cancel,
    schedule(phase: 'enter' | 'leave', delay: number | null) {
      cancel()
      if (delay !== null) pending = setTimeout(() => {
        pending = undefined
        callback(phase)
      }, delay)
    },
  }
}
