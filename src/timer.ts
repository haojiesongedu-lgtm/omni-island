export const FOCUS_MS = 25 * 60 * 1000

export type Timer =
  | { state: 'idle' | 'paused'; left: number }
  | { state: 'running'; deadline: number }

export const initialTimer: Timer = { state: 'idle', left: FOCUS_MS }

export function remaining(timer: Timer, now: number) {
  return timer.state === 'running' ? Math.max(0, timer.deadline - now) : timer.left
}

export function toggle(timer: Timer, now: number): Timer {
  if (timer.state === 'running') {
    const left = remaining(timer, now)
    return left > 0 ? { state: 'paused', left } : initialTimer
  }
  return { state: 'running', deadline: now + (timer.left || FOCUS_MS) }
}

export function clock(milliseconds: number) {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000)
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}
