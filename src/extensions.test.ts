import { expect, it } from 'vitest'
import { extensionItems, hiddenIds } from './extensions'
import { parsePreferences, visibleCardIds } from './interaction'
import { freshAgent } from './islandState'
import type { AgentUsage } from './native'

it('keeps only bounded declarative text, with the first normalized id winning', () => {
  const title = '<img src="https://invalid" onerror="alert()">'
  const items = extensionItems([null, {}, { id: 1, title }, { id: ' a ', title, script: 'bad', url: 'bad' },
    { id: 'a', title: 'duplicate' }, ...Array.from({ length: 20 }, (_, id) => ({ id: String(id), title }))])
  expect(items).toHaveLength(16)
  expect(items[0]).toEqual({ id: 'a', title, subtitle: '', value: '', badge: '' })
  expect(items[1]?.id).toBe('0')
  expect(hiddenIds('invalid')).toEqual([])
  expect(hiddenIds('["a",null]')).toEqual(['a'])
})

it('keeps existing navigation by default and restores persisted extension order', () => {
  expect(visibleCardIds(parsePreferences(null))).not.toContain('extensions')
  const prefs = parsePreferences('{"cardOrder":["extensions","extensions"],"enabledCards":{"extensions":true}}')
  expect(visibleCardIds(prefs)[0]).toBe('extensions')
  prefs.enabledCards.extensions = false
  expect(visibleCardIds(prefs)[0]).toBe('media')
})

it('expires activity at 15 minutes and daily samples at local midnight', () => {
  const now = new Date(2026, 1, 2).getTime()
  const agent = { status: 'active', lastActiveMs: now - 900_000, todaySessions: 2, dailyTokens: true, totalTokens: 3 } as AgentUsage
  expect(freshAgent(agent, now, now - 1)).toMatchObject({ status: 'idle', todaySessions: null, totalTokens: null })
})
