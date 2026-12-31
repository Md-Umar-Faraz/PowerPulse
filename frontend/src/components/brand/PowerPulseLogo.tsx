import { useTheme } from '../../context/ThemeContext'

export interface PowerPulseLogoProps {
  variant?: 'full' | 'compact' | 'icon'
  tone?: 'auto' | 'light' | 'dark'
  size?: number
  cutoutColor?: string
  showTagline?: boolean
  className?: string
}

/**
 * Custom geometric PowerPulse brand mark recreated as scalable inline SVG:
 * slanted uppercase P monogram, integrated lightning bolt, ascending analytics bars,
 * and dynamic orbital swoosh arcs.
 */
export function PowerPulseLogo({
  variant = 'compact',
  tone = 'auto',
  size = 36,
  cutoutColor,
  showTagline = true,
  className = '',
}: PowerPulseLogoProps) {
  const { theme } = useTheme()
  const resolvedTone = tone === 'auto' ? theme : tone
  const isDark = resolvedTone === 'dark'

  const monogramFill = isDark ? '#F5C542' : '#17243D'
  const secondaryFill = isDark ? '#F5C542' : '#54718F'
  const boltFill = '#F5C542'
  const cutout = cutoutColor ?? (isDark ? 'var(--pp-sidebar-bg, #14161A)' : 'var(--pp-sidebar-bg, #FFFFFF)')

  const wordPrimary = isDark ? '#F5F5F5' : '#17243D'
  const wordSecondary = isDark ? '#F5C542' : '#54718F'
  const taglineColor = isDark ? '#A9ADB5' : '#64748B'
  const ruleColor = isDark ? '#F5C542' : '#54718F'

  const mark = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      aria-hidden={variant !== 'icon'}
      role={variant === 'icon' ? 'img' : undefined}
      aria-label={variant === 'icon' ? 'PowerPulse' : undefined}
      className="shrink-0"
    >
      {/* Upper-right orbital swoosh */}
      <path
        d="M58 18 C84 5 110 15 108 38 C106 53 96 66 80 76 C92 63 99 48 97 35 C95 21 79 16 58 22 Z"
        fill={secondaryFill}
      />
      {/* Lower-left orbital swoosh */}
      <path
        d="M47 54 C24 64 9 79 12 95 C15 107 28 111 46 105 C30 106 20 101 19 92 C18 79 30 67 51 58 Z"
        fill={secondaryFill}
      />
      {/* Geometric slanted uppercase P monogram */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M36 22 H77 C96 22 105 34 100 52 C96 68 81 77 62 77 H48 L39 106 H24 L36 22 Z M52 36 L47 64 H63 C74 64 83 58 85 49 C87 40 81 36 71 36 H52 Z"
        fill={monogramFill}
      />
      {/* Three ascending analytics bars nested in counter */}
      <rect x="54" y="54" width="6.5" height="9" rx="1.2" fill={secondaryFill} />
      <rect x="63.5" y="48" width="6.5" height="15" rx="1.2" fill={secondaryFill} />
      <rect x="73" y="41" width="6.5" height="22" rx="1.2" fill={secondaryFill} />
      {/* Integrated lightning bolt cutting cleanly through lower-left stem */}
      <path
        d="M49 54 L31 81 H42 L26 112 L59 73 H47 L58 54 Z"
        fill={boltFill}
        stroke={cutout}
        strokeWidth="3.8"
        strokeLinejoin="round"
      />
    </svg>
  )

  if (variant === 'icon') {
    return <span className={`inline-flex items-center ${className}`}>{mark}</span>
  }

  if (variant === 'full') {
    return (
      <span
        className={`inline-flex items-center gap-3 select-none ${className}`}
        aria-label="PowerPulse — Intelligent Energy Analytics"
      >
        {mark}
        <span className="flex flex-col leading-none">
          <span
            className="font-sans text-[1.65rem] font-extrabold tracking-[-0.04em]"
            style={{ lineHeight: 1.02 }}
          >
            <span style={{ color: wordPrimary }}>Power</span>
            <span style={{ color: wordSecondary }}>Pulse</span>
          </span>
          {showTagline && (
            <span className="mt-1.5 flex items-center gap-1.5">
              <span
                className="h-[1.5px] w-3 rounded-full"
                style={{ backgroundColor: ruleColor }}
                aria-hidden="true"
              />
              <span
                className="whitespace-nowrap text-[9.5px] font-semibold uppercase tracking-[0.14em]"
                style={{ color: taglineColor }}
              >
                Intelligent Energy Analytics
              </span>
              <span
                className="h-[1.5px] w-3 rounded-full"
                style={{ backgroundColor: ruleColor }}
                aria-hidden="true"
              />
            </span>
          )}
        </span>
      </span>
    )
  }

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      {mark}
      <span className="flex flex-col leading-none">
        <span className="font-sans text-[1.125rem] font-extrabold tracking-[-0.03em]">
          <span style={{ color: wordPrimary }}>Power</span>
          <span style={{ color: wordSecondary }}>Pulse</span>
        </span>
        {showTagline && (
          <span
            className="mt-0.5 text-[9.5px] font-medium uppercase tracking-[0.1em]"
            style={{ color: taglineColor }}
          >
            Intelligent Energy Analytics
          </span>
        )}
      </span>
    </span>
  )
}
