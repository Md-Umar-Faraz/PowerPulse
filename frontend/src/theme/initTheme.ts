export type ThemeMode = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'powerpulse-theme'

export function resolveInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') {
      return saved
    }
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function applyThemeToDocument(theme: ThemeMode): void {
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.setAttribute('data-theme', theme)

  const themeMeta = document.querySelector('meta[name="theme-color"]')
  if (themeMeta) {
    themeMeta.setAttribute('content', theme === 'dark' ? '#101114' : '#FFFFFF')
  }
}

// Run synchronously before first React paint to prevent light/dark theme flashing (CSP-safe module)
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  applyThemeToDocument(resolveInitialTheme())
}
