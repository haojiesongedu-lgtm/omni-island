import { describe, expect, it } from 'vitest'
import { createTranslator, messages, resolveLocale, t } from './i18n'
import type { TranslationKey } from './i18n'

const locales = ['zh-CN', 'en-US'] as const

const NEW_KEYS: TranslationKey[] = [
  'notice.dnd',
  'agents.col.sessions',
  'agents.origin.desktop',
  'agents.origin.installed',
  'agents.origin.notInstalled',
  'agents.source.desktopPriority',
  'agents.quota.label.window5h',
  'agents.quota.label.weekly',
  'agents.quota.label.primary',
  'agents.quota.label.secondary',
  'agents.quota.reset.days',
  'agents.quota.reset.hours',
  'agents.quota.reset.minutes',
  'agents.quota.reset.label',
  'calendar.sync.syncing',
  'calendar.sync.permissionRequired',
  'calendar.sync.error',
  'calendar.sync.local',
  'calendar.view.label',
  'calendar.view.month',
  'calendar.view.week',
  'calendar.week.prev',
  'calendar.week.next',
  'calendar.week.daysLabel',
  'calendar.week.count',
  'calendar.reminder.label',
  'calendar.reminder.none',
  'calendar.reminder.before',
  'calendar.reminder.dismiss',
  'weather.city.quickSwitch',
  'weather.forecast.alerts',
  'weather.alerts.panelLabel',
  'weather.alerts.official',
  'weather.alerts.officialFallback',
  'weather.alerts.unavailable',
  'weather.alerts.officialUnavailable',
  'weather.alerts.officialEmpty',
  'weather.alerts.local',
  'weather.alerts.localEmpty',
  'weather.alerts.localTag',
  'media.tool.output',
  'media.tool.lyrics',
  'media.tool.devices',
  'media.scrub.preview',
  'media.scrub.unavailable',
  'media.lyrics.panelLabel',
  'media.lyrics.title',
  'media.lyrics.searching',
  'media.lyrics.empty',
  'media.devices.panelLabel',
  'media.devices.title',
  'media.devices.refresh',
  'media.devices.detecting',
  'media.devices.empty',
  'media.devices.current',
  'settings.compactClock.label',
  'settings.compactClock.desc',
]

const INTENTIONALLY_SAME: TranslationKey[] = []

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

describe('migrated inline copy', () => {
  it('keeps every migrated key non-blank in both locales', () => {
    for (const key of NEW_KEYS) {
      for (const locale of locales) {
        expect(messages[locale][key].trim(), `${locale} ${key}`).not.toBe('')
      }
    }
  })

  it('uses the same placeholder names on both sides of every migrated key', () => {
    for (const key of NEW_KEYS) {
      expect(placeholderNames(messages['en-US'][key]), key).toEqual(placeholderNames(messages['zh-CN'][key]))
    }
  })

  it('translates every migrated key unless it is listed as intentionally identical', () => {
    for (const key of NEW_KEYS) {
      if (INTENTIONALLY_SAME.includes(key)) continue
      expect(messages['en-US'][key], key).not.toBe(messages['zh-CN'][key])
    }
  })

  it('interpolates the migrated templated keys', () => {
    expect(t('zh-CN', 'agents.quota.reset.days', { days: 2, hours: 3 })).toBe('2 天 3 时后')
    expect(t('en-US', 'agents.quota.reset.days', { days: 2, hours: 3 })).toBe('2d 3h')
    expect(t('zh-CN', 'agents.quota.reset.hours', { hours: 4, mins: 5 })).toBe('4 时 5 分后')
    expect(t('en-US', 'agents.quota.reset.hours', { hours: 4, mins: 5 })).toBe('4h 5m')
    expect(t('zh-CN', 'agents.quota.reset.minutes', { mins: 9 })).toBe('9 分后')
    expect(t('en-US', 'agents.quota.reset.minutes', { mins: 9 })).toBe('9m')
    expect(t('zh-CN', 'agents.quota.reset.label', { label: '12/31 09:00' })).toBe('12/31 09:00 重置')
    expect(t('en-US', 'agents.quota.reset.label', { label: '12/31 09:00' })).toBe('12/31 09:00 reset')
    expect(t('zh-CN', 'calendar.week.count', { count: 3 })).toBe('本周共 3 项日程')
    expect(t('en-US', 'calendar.week.count', { count: 3 })).toBe('3 events this week')
    expect(t('zh-CN', 'calendar.reminder.before', { minutes: 15 })).toBe('提前 15 分钟')
    expect(t('en-US', 'calendar.reminder.before', { minutes: 15 })).toBe('15m before')
    expect(t('zh-CN', 'media.scrub.preview', { time: '1:05' })).toBe('预览 1:05（Esc 取消）')
    expect(t('en-US', 'media.scrub.preview', { time: '1:05' })).toBe('Preview 1:05 (Esc cancel)')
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
      days: 2, hours: 3, mins: 5, minutes: 15,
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
