export const readingDensities = ['comfortable', 'compact'] as const
export type ReadingDensity = (typeof readingDensities)[number]

export function normalizeReadingDensity(value: unknown): ReadingDensity {
  return value === 'compact' ? 'compact' : 'comfortable'
}

const preferenceCookie = { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', path: '/' } as const

/** Browser-local presentation preferences, shared by settings and app chrome. */
export function useUiPreferences() {
  const store = useAppStore()
  const { locale, locales, setLocale } = useI18n()
  const densityCookie = useCookie<ReadingDensity>('aw-reading-density', preferenceCookie)
  const density = useState('aw:reading-density', () => normalizeReadingDensity(densityCookie.value))
  const localeCookie = useCookie<string>('aw.locale', preferenceCookie)

  const readingDensity = computed(() => density.value)
  const themeMode = computed(() => store.isDark ? 'dark' : 'light')
  const accent = computed(() => store.accent)
  const localeOptions = computed(() => locales.value.map(option => ({ label: option.name, value: option.code })))

  function setReadingDensity(value: unknown) {
    if (value !== 'comfortable' && value !== 'compact') return
    density.value = value
    // A cookie (not account/server config) lets SSR start with the same density.
    densityCookie.value = value
  }

  function setThemeMode(value: unknown) {
    // Reuse the existing local override and theme-cookie synchronization.
    if ((value === 'light' || value === 'dark') && value !== themeMode.value) store.toggleDark()
  }

  async function switchLocale(value: unknown) {
    if ((value !== 'zh-CN' && value !== 'en') || value === locale.value) return
    localeCookie.value = value
    try {
      localStorage.setItem('aw.locale', value)
    }
    catch { /* The SSR cookie still carries the choice if local storage is unavailable. */ }
    await setLocale(value)
    await nextTick()
    // Some existing panes translate static option labels during setup.
    window.location.reload()
  }

  return {
    readingDensity,
    setReadingDensity,
    themeMode,
    setThemeMode,
    toggleTheme: store.toggleDark,
    accent,
    setAccent: store.setAccent,
    locale,
    localeOptions,
    switchLocale,
  }
}
