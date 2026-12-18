import { crossings, freshAgent } from '../islandState'
import type { AgentUsage } from '../native'
import { afterEach, describe, expect, it } from 'vitest'
import { matchesFilter, reconcile, DND_KEY, readDnd, relativeTime, unreadCount, writeDnd } from './NotificationsCard'

const scope = globalThis as unknown as { localStorage?: unknown }
const originalStorage = scope.localStorage

function stubStorage(seed: Record<string, string> = {}, broken = false) {
  const values = new Map(Object.entries(seed))
  scope.localStorage = {
    getItem: (key: string) => {
      if (broken) throw new Error('storage denied')
      return values.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (broken) throw new Error('storage denied')
      values.set(key, value)
    },
  }
  return values
}

afterEach(() => {
  scope.localStorage = originalStorage
})

describe('notification relative time', () => {
  const at = 1_760_000_000_000

  it('floors the elapsed time to whole minutes', () => {
    expect(relativeTime(at, at + 119_000, 'en-US')).toBe('1 minute ago')
    expect(relativeTime(at, at + 120_000, 'en-US')).toBe('2 minutes ago')
    expect(relativeTime(at, at + 90 * 60_000, 'zh-CN')).toContain('90')
  })

  it('keeps advancing with the clock instead of freezing at the opening moment', () => {
    const opened = relativeTime(at, at + 30_000, 'en-US')
    const later = relativeTime(at, at + 5 * 60_000 + 30_000, 'en-US')
    expect(opened).not.toBe(later)
    expect(later).toBe('5 minutes ago')
  })

  it('never reports a future notice as already elapsed', () => {
    expect(relativeTime(at + 60_000, at, 'en-US')).toBe('in 1 minute')
  })
})

describe('do not disturb', () => {
  const list = [
    { id: 'update-1.2.0', value: '1.2.0', at: 0, read: false },
    { id: 'codex-low', agent: 'codex', value: '12', at: 0, read: true },
  ]

  it('mutes the unread count while the list stays intact', () => {
    expect(unreadCount(list, false)).toBe(1)
    expect(unreadCount(list, true)).toBe(0)
    expect(unreadCount([], false)).toBe(0)
  })

  it('defaults to off and round-trips through localStorage', () => {
    const values = stubStorage()
    expect(readDnd()).toBe(false)
    writeDnd(true)
    expect(values.get(DND_KEY)).toBe('1')
    expect(readDnd()).toBe(true)
    writeDnd(false)
    expect(values.get(DND_KEY)).toBe('0')
    expect(readDnd()).toBe(false)
  })

  it('falls back to off when storage is unavailable', () => {
    stubStorage({}, true)
    expect(readDnd()).toBe(false)
    expect(() => writeDnd(true)).not.toThrow()
  })
})

describe('local quota snapshots', () => {
  const sample = (remainingPercent: number, quotaScope = 'a', resetAtMs = 200) => ({
    id: 'codex', name: 'Codex', quotaScope,
    primaryQuota: { remainingPercent, label: '5h', resetAtMs, expiresAtMs: 150 },
  } as AgentUsage)

  it('requires an observed crossing per account and reset window', () => {
    const previous = new Map<string, number>()
    const count = (value: number, scope?: string, reset?: number) =>
      crossings(previous, [sample(value, scope, reset)]).length
    expect([count(20), count(26), count(25, 'b'), count(25), count(15), count(0)]).toEqual([0, 0, 0, 0, 0, 0])
    expect([count(80), count(10, 'a', 300), count(24), count(26), count(25)]).toEqual([0, 0, 0, 0, 1])
    count(90)
    crossings(previous, [sample(0, '')])
    expect(count(5)).toBe(0)
  })

  it('expires at the first deadline and drops unidentified accounts', () => {
    expect(freshAgent(sample(0), 149).primaryQuota?.remainingPercent).toBe(0)
    expect(freshAgent(sample(0), 150).primaryQuota).toBeNull()
    expect(freshAgent(sample(100, 'a', 110), 110).primaryQuota).toBeNull()
    expect(freshAgent(sample(23, ''), 10).primaryQuota).toBeNull()
  })
})

it('keeps unrelated sources while dropping cancelled, rescheduled or revoked reminders', () => {
  const base = { id: 'event', value: 'A', at: 10, read: false }
  const target = { id: base.id, source: 'event' as const, key: 'a', time: 20, at: 10, title: 'A' }
  const update = { ...base, id: 'update' }
  const notice = { ...base, target }
  expect(matchesFilter(notice, 4)).toBe(true)
  expect(matchesFilter(notice, 3)).toBe(false)
  expect(matchesFilter(update, 3)).toBe(true)
  expect(matchesFilter({ ...notice, target: { ...target, source: 'todo' } }, 5)).toBe(true)
  expect(matchesFilter({ ...notice, target: { ...target, source: 'focus' } }, 6)).toBe(true)
  expect(reconcile([notice, update], [])).toEqual([update])
  expect(reconcile([notice, update], [{ ...target, id: 'changed' }])).toEqual([update])
  expect(reconcile([notice], [{ ...target, title: 'B' }])[0]?.value).toBe('B')
})
