import { expect, it } from 'vitest'
import { createTranslator } from '../i18n'
import { fieldSource, tokenLabel } from './agentFields'

it('distinguishes desktop activity from CLI statistics and missing evidence', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const t = createTranslator(locale)
    expect(fieldSource('desktop', t)).toBe(t('agents.origin.desktop'))
    expect(fieldSource('cache', t)).toContain('CLI')
    expect(fieldSource(null, t)).toBe('—')
    expect(t(tokenLabel({ id: 'claude', dailyTokens: true }))).toBe(t('desk.dayTokens'))
    expect(t(tokenLabel({ id: 'claude', dailyTokens: false }))).toBe(t('desk.tokens'))
  }
})
