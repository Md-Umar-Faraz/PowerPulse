import React from 'react'

export type BadgeVariant =
  | 'brand'
  | 'navy'
  | 'steel'
  | 'positive'
  | 'warning'
  | 'danger'
  | 'neutral'
  // Backward-compatible semantic aliases
  | 'emerald'
  | 'sky'
  | 'amber'
  | 'rose'
  | 'slate'

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  brand: 'bg-pp-primary text-pp-primary-fg border border-transparent',
  navy: 'bg-pp-accent-soft text-pp-accent-soft-fg border border-pp-border',
  steel: 'bg-pp-muted text-pp-text border border-pp-border',
  positive: 'bg-pp-success-bg text-pp-success border border-pp-success-border',
  warning: 'bg-pp-warning-bg text-pp-warning border border-pp-warning-border',
  danger: 'bg-pp-danger-bg text-pp-danger border border-pp-danger-border',
  neutral: 'bg-pp-muted text-pp-text-secondary border border-pp-border-subtle',
  // Mapped aliases ensuring zero harsh neon or off-brand hues
  emerald: 'bg-pp-accent-soft text-pp-accent-soft-fg border border-pp-border',
  sky: 'bg-pp-muted text-pp-text-secondary border border-pp-border',
  amber: 'bg-pp-warning-bg text-pp-warning border border-pp-warning-border',
  rose: 'bg-pp-danger-bg text-pp-danger border border-pp-danger-border',
  slate: 'bg-pp-muted text-pp-text-secondary border border-pp-border-subtle',
}

export function Badge({
  children,
  variant = 'neutral',
  className = '',
}: {
  children: React.ReactNode
  variant?: BadgeVariant
  className?: string
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold tracking-[0.01em] whitespace-nowrap ${VARIANT_CLASSES[variant]} ${className}`}
    >
      {children}
    </span>
  )
}
