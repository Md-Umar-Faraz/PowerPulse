import type { LucideIcon } from 'lucide-react'

interface StatCardProps {
  label: string
  value: string
  helper?: string
  icon: LucideIcon
  accent?: 'emerald' | 'sky' | 'amber' | 'slate'
}

const ACCENT_CLASSES = {
  emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400',
  sky: 'bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-400',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400',
  slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
}

export function StatCard({
  label,
  value,
  helper,
  icon: Icon,
  accent = 'emerald',
}: StatCardProps) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {label}
          </p>
          <p className="mt-2 break-words text-xl font-semibold tracking-tight text-slate-900 dark:text-white xl:text-2xl">
            {value}
          </p>
          {helper && (
            <p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400">{helper}</p>
          )}
        </div>
        <div className={`rounded-lg p-2.5 ${ACCENT_CLASSES[accent]}`}>
          <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
      </div>
    </div>
  )
}
