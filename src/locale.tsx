import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { createTranslator, resolveLocale } from './i18n'
import type { LocaleMode, ResolvedLocale, TranslationKey } from './i18n'

interface I18nValue {
  locale: ResolvedLocale
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
}

const fallbackLocale: ResolvedLocale = resolveLocale(
  'system',
  typeof navigator !== 'undefined' ? navigator.language : 'zh-CN',
)

const I18nContext = createContext<I18nValue>({
  locale: fallbackLocale,
  t: createTranslator(fallbackLocale),
})

export function I18nProvider({ mode, children }: { mode: LocaleMode; children: ReactNode }) {
  const value = useMemo(() => {
    const locale = resolveLocale(mode, typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
    return { locale, t: createTranslator(locale) }
  }, [mode])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}
