import React from 'react'

interface CardProps {
  title?: string
  subtitle?: string
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
  bodyClassName?: string
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
  bodyClassName = 'p-5',
}: CardProps) {
  return (
    <section
      className={`rounded-xl border border-pp-border bg-pp-surface shadow-pp-card ${className}`}
    >
      {(title || action) && (
        <div className="flex flex-col gap-3 border-b border-pp-border-subtle px-5 py-4 sm:flex-row sm:flex-nowrap sm:items-start sm:justify-between">
          <div className="min-w-0 sm:flex-1">
            {title && (
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-pp-text">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-xs leading-relaxed text-pp-text-secondary">
                {subtitle}
              </p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}
