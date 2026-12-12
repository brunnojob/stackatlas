import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { makeTranslator, type Language, type Translator } from './i18n'
import type { Currency } from './model'

export const themes = ['light', 'matte', 'black'] as const
type Theme = typeof themes[number]
const colors: Record<Theme, string> = { light: '#f8fafc', matte: '#161922', black: '#07080b' }

const Preferences = createContext<{
  theme: Theme
  setTheme: (theme: Theme) => void
  language: Language
  setLanguage: (language: Language) => void
  t: Translator
  currency: Currency
  money: (amount: number) => string
  date: (value: string) => string
} | null>(null)

function readPreference(key: string) {
  try { return localStorage.getItem(`stackatlas:${key}`) } catch { return null }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(`stackatlas:${key}`, value) } catch { /* The session still retains the preference. */ }
}

export function PreferencesProvider({ currency, children }: { currency: Currency; children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => themes.find((value) => value === readPreference('theme')) ?? 'matte')
  const [language, setLanguage] = useState<Language>(() => readPreference('language') === 'pt-BR' ? 'pt-BR' : 'en')

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors[theme])
    savePreference('theme', theme)
  }, [theme])

  useLayoutEffect(() => {
    document.documentElement.lang = language
    savePreference('language', language)
  }, [language])

  const locale = language === 'pt-BR' ? 'pt-BR' : 'en-US'
  const money = useMemo(() => new Intl.NumberFormat(locale, { style: 'currency', currency }).format, [locale, currency])
  const localized = useMemo(() => {
    const dateFormat = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    return {
      t: makeTranslator(language),
      date: (value: string) => dateFormat.format(new Date(value)),
    }
  }, [language, locale])
  const value = useMemo(() => ({ theme, setTheme, language, setLanguage, currency, money, ...localized }), [theme, language, currency, money, localized])

  return <Preferences.Provider value={value}>{children}</Preferences.Provider>
}

export function usePreferences() {
  const value = useContext(Preferences)
  if (!value) throw new Error('Missing StackAtlas preferences.')
  return value
}
