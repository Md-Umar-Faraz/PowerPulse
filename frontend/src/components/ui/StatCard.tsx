import type { LucideIcon } from 'lucide-react'

interface StatCardProps {
  label: string
  value: string
  helper?: string
  icon: LucideIcon
  accent?: 'primary' | 'accent' | 'subtle' | 'warning' | 'emerald' | 'sky' | 'amber' | 'slate'
}

const ICON_SURFACE_CLASSES: Record<NonNullable<StatCardProps['accent']>, string> = {
  primary: 'bg-pp-primary text-pp-primary-fg',
  accent: 'bg-pp-accent-soft text-pp-accent-soft-fg',
  subtle: 'bg-pp-muted text-pp-text-secondary border border-pp-border-subtle',
  warning: 'bg-pp-warning-bg text-pp-warning border border-pp-warning-border',
  // Backward-compatible semantic aliases
  emerald: 'bg-pp-accent-soft text-pp-accent-soft-fg',
  sky: 'bg-pp-muted text-pp-accent border border-pp-border-subtle',
  amber: 'bg-pp-warning-bg text-pp-warning border border-pp-warning-border',
  slate: 'bg-pp-muted text-pp-text-secondary border border-pp-border-subtle',
}

export function StatCard({
  label,
  value,
  helper,
  icon: Icon,
  accent = 'accent',
}: StatCardProps) {
  return (
    <div className="group rounded-xl border border-pp-border bg-pp-surface p-5 shadow-pp-card transition-colors hover:border-pp-accent/60">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-pp-text-secondary">
            {label}
          </p>
          <p className="mt-2.5 truncate text-lg font-bold tracking-[-0.02em] text-pp-text tabular-nums sm:text-xl">
            {value}
          </p>
          {helper && (
            <p className="mt-1.5 break-words text-xs leading-snug text-pp-text-secondary">
              {helper}
            </p>
          )}
        </div>
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${ICON_SURFACE_CLASSES[accent]}`}
        >
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </div>
      </div>
    </div>
  )
}
