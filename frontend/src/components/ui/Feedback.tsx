import { AlertCircle, Inbox, Loader2, RefreshCw } from 'lucide-react'

export function LoadingState({ message = 'Loading data...' }: { message?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 rounded-xl border border-pp-border-subtle bg-pp-surface px-6 py-12 text-xs font-medium text-pp-text-secondary"
    >
      <Loader2 className="h-5 w-5 animate-spin text-pp-accent" aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-lg bg-pp-muted ${className}`}
    />
  )
}

export function ErrorBanner({
  title = 'Unable to load data',
  message,
  code,
  onRetry,
}: {
  title?: string
  message: string
  code?: string
  onRetry?: () => void
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-pp-danger-border bg-pp-danger-bg px-4 py-3.5 text-pp-danger"
    >
      <div className="flex min-w-0 items-start gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-0.5 text-xs leading-relaxed opacity-90">{message}</p>
          {code && (
            <p className="mt-1 font-mono text-[11px] opacity-80">Code: {code}</p>
          )}
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-pp-danger-border bg-pp-surface px-3 py-1.5 text-xs font-semibold text-pp-danger transition-colors hover:opacity-85"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </button>
      )}
    </div>
  )
}

export function EmptyState({
  message,
  description,
}: {
  message: string
  description?: string
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-pp-border bg-pp-muted/50 px-6 py-10 text-center">
      <Inbox className="h-5 w-5 text-pp-text-muted" aria-hidden="true" />
      <p className="text-sm font-medium text-pp-text">{message}</p>
      {description && (
        <p className="max-w-sm text-xs text-pp-text-secondary">{description}</p>
      )}
    </div>
  )
}
