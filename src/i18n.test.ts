import { describe, expect, it } from 'vitest'
import { createTranslator, messages, resolveLocale, t } from './i18n'
import type { TranslationKey } from './i18n'

const locales = ['zh-CN', 'en-US'] as const

function placeholderNames(template: string): string[] {
  const names: string[] = []
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    const name = match[1]
    if (name) names.push(name)
  }
  return names.sort()
}

describe('i18n dictionary', () => {
  it('keeps the zh-CN and en-US key sets identical', () => {
    expect(Object.keys(messages['zh-CN']).sort()).toEqual(Object.keys(messages['en-US']).sort())
  })

  it('has no blank entry in either locale', () => {
    for (const locale of locales) {
      for (const [key, value] of Object.entries(messages[locale])) {
        expect(value.trim(), `${locale} ${key}`).not.toBe('')
      }
    }
  })

  it('uses the same placeholder names on both sides of every key', () => {
    for (const key of Object.keys(messages['zh-CN']) as TranslationKey[]) {
      expect(placeholderNames(messages['en-US'][key]), key).toEqual(placeholderNames(messages['zh-CN'][key]))
    }
  })
})

describe('resolveLocale', () => {
  it('follows the navigator language in system mode', () => {
    expect(resolveLocale('system', 'zh-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'zh-TW')).toBe('zh-CN')
    expect(resolveLocale('system', 'zh')).toBe('zh-CN')
    expect(resolveLocale('system', 'ZH-Hans')).toBe('zh-CN')
    expect(resolveLocale('system', 'en-US')).toBe('en-US')
    expect(resolveLocale('system', 'ja-JP')).toBe('en-US')
    expect(resolveLocale('system', '')).toBe('en-US')
    expect(resolveLocale('system')).toBe('en-US')
  })

  it('ignores the navigator language for an explicit mode', () => {
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN')
    expect(resolveLocale('en-US', 'zh-CN')).toBe('en-US')
    expect(resolveLocale('zh-CN')).toBe('zh-CN')
    expect(resolveLocale('en-US')).toBe('en-US')
  })
})

describe('t and createTranslator', () => {
  it('returns the raw template without params', () => {
    expect(t('zh-CN', 'app.card.weather')).toBe('天气')
    expect(t('en-US', 'app.card.weather')).toBe('Weather')
    expect(t('zh-CN', 'agents.quota.remaining')).toBe('剩余 {percent}%')
  })

  it('interpolates string and number params', () => {
    expect(t('zh-CN', 'agents.quota.remaining', { percent: 42 })).toBe('剩余 42%')
    expect(t('en-US', 'agents.quota.remaining', { percent: 42 })).toBe('42% left')
    expect(t('en-US', 'weather.city.remove', { name: 'Tokyo' })).toBe('Remove Tokyo')
    expect(t('zh-CN', 'app.compact.agentsActive', { count: 3 })).toBe('3 活跃')
  })

  it('keeps placeholders that the params do not provide', () => {
    expect(t('en-US', 'agents.quota.remaining', {})).toBe('{percent}% left')
    expect(t('zh-CN', 'app.hud.dismissPercent', { text: '音量' })).toBe('音量 {percent}%，关闭提示')
    expect(t('en-US', 'shelf.copy.aria', { other: 'x' })).toBe('Copy the path of {name}')
  })

  it('returns the same result as t for every key', () => {
    const params = {
      name: 'Tokyo', percent: 42, count: 3, text: 'Volume', label: '5h', time: '12/31 09:00',
      source: 'Music', os: 'macos', arch: 'aarch64', month: 12, day: 31, year: 2026, hour: 14, version: '0.3.2',
    }
    for (const locale of locales) {
      const translate = createTranslator(locale)
      for (const key of Object.keys(messages[locale]) as TranslationKey[]) {
        expect(translate(key)).toBe(t(locale, key))
        expect(translate(key, params)).toBe(t(locale, key, params))
      }
    }
  })
})
