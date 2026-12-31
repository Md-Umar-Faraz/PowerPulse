import { Moon, Sun } from 'lucide-react'
import { useTheme } from '../../context/ThemeContext'

interface ThemeToggleProps {
  compact?: boolean
  className?: string
}

export function ThemeToggle({ compact = false, className = '' }: ThemeToggleProps) {
  const { theme, toggleTheme } = useTheme()
  const isDark = theme === 'dark'

  if (compact) {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        aria-label="Toggle color theme"
        title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-pp-border bg-pp-surface text-pp-text-secondary shadow-pp-card transition-colors hover:bg-pp-muted hover:text-pp-text ${className}`}
      >
        {isDark ? (
          <Sun className="h-4 w-4 text-pp-primary" aria-hidden="true" />
        ) : (
          <Moon className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label="Toggle color theme"
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-pp-border bg-pp-subtle p-0.5 text-[11px] font-semibold ${className}`}
    >
      <span
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${
          !isDark
            ? 'bg-pp-surface text-pp-text shadow-pp-card'
            : 'text-pp-text-secondary hover:text-pp-text'
        }`}
      >
        <Sun className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Light</span>
      </span>
      <span
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${
          isDark
            ? 'bg-pp-primary text-pp-primary-fg shadow-pp-card'
            : 'text-pp-text-secondary hover:text-pp-text'
        }`}
      >
        <Moon className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Dark</span>
      </span>
    </button>
  )
}
