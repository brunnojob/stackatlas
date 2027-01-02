/** Concrete palettes defined in styles.css through CSS variables. */
export const themes = ['light', 'matte', 'black'] as const
export type Theme = typeof themes[number]

/** Values the theme switcher can store: a palette or the operating system preference. */
export const systemPreference = 'system' as const
export const themePreferences = [...themes, systemPreference] as const
export type ThemePreference = typeof themePreferences[number]

export const defaultThemePreference: ThemePreference = 'matte'
export const darkSchemeQuery = '(prefers-color-scheme: dark)'

/** Matte is the dark palette, so the system preference maps onto light and matte. */
export const themeForScheme = (prefersDark: boolean): Theme => (prefersDark ? 'matte' : 'light')

export function isThemePreference(value: unknown): value is ThemePreference {
  return themePreferences.includes(value as ThemePreference)
}

/** Read the stored switcher value, ignoring anything an older release saved. */
export function readThemePreference(stored: string | null | undefined): ThemePreference {
  return isThemePreference(stored) ? stored : defaultThemePreference
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): Theme {
  return preference === systemPreference ? themeForScheme(prefersDark) : preference
}

/** The palette the quick action switches to, always landing on a concrete theme. */
export function nextTheme(theme: Theme): Theme {
  return theme === 'light' ? 'matte' : 'light'
}

export const themeColors: Record<Theme, string> = { light: '#f8fafc', matte: '#161922', black: '#07080b' }
