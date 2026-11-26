import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  DEFAULT_LOCALE,
  LOCALE_DIR,
  SUPPORTED_LOCALES,
  getMessages,
  persistLocale,
  resolveInitialLocale,
  type Locale,
  type Messages,
} from './index'

export interface I18nContextValue {
  locale: Locale
  setLocale: (next: Locale) => void
  m: Messages
  availableLocales: readonly Locale[]
}

const DEFAULT_CONTEXT: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  setLocale: () => undefined,
  m: getMessages(DEFAULT_LOCALE),
  availableLocales: SUPPORTED_LOCALES,
}

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT)

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => resolveInitialLocale())

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    persistLocale(next)
  }, [])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale
      document.documentElement.dir = LOCALE_DIR[locale]
    }
  }, [locale])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      m: getMessages(locale),
      availableLocales: SUPPORTED_LOCALES,
    }),
    [locale, setLocale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
