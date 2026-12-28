'use client'

import * as React from 'react'
import { NextIntlClientProvider } from 'next-intl'
import type { Locale } from '@/lib/locale'
import en from '@/messages/en.json'
import es from '@/messages/es.json'

const LocaleContext = React.createContext<{ locale: Locale; setLocale: (locale: Locale) => boolean }>({ locale: 'en', setLocale: () => false })

export function useAppLocale() {
  return React.useContext(LocaleContext)
}

export function LocaleProvider({ initialLocale, children }: { initialLocale: Locale; children: React.ReactNode }) {
  const [locale, setCurrentLocale] = React.useState(initialLocale)
  function setLocale(value: Locale) {
    setCurrentLocale(value)
    document.documentElement.lang = value
    try {
      const path = process.env.NEXT_PUBLIC_BASE_PATH || '/'
      document.cookie = `ff_locale=${value}; path=${path}; max-age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
      return document.cookie.split(';').some((part) => part.trim() === `ff_locale=${value}`)
    } catch {
      return false
    }
  }
  return <LocaleContext.Provider value={{ locale, setLocale }}>
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={locale === 'es' ? es : en}>{children}</NextIntlClientProvider>
  </LocaleContext.Provider>
}
