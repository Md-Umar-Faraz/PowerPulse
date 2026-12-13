import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, Filter } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ConsumptionRecord } from '../types/api'
import {
  addHoursNaive,
  formatKwh,
  formatNaiveTimestamp,
  isValidNaiveDateTimeInput,
} from '../utils/format'
import { exportToCsv } from '../utils/exportToCsv'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'

export function ConsumptionAnalyticsPage() {
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [includeInvalid, setIncludeInvalid] = useState(false)
  const [limit, setLimit] = useState(168)
  const [offset, setOffset] = useState(0)

  const [initialized, setInitialized] = useState(false)
  const [loading, setLoading] = useState(true)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [error, setError] = useState<NormalizedApiError | null>(null)
  const [records, setRecords] = useState<ConsumptionRecord[]>([])
  const [total, setTotal] = useState(0)
  const [latestTs, setLatestTs] = useState<string | null>(null)
  const [appliedQuery, setAppliedQuery] = useState<{
    start: string
    end: string
    offset: number
  }>({ start: '', end: '', offset: 0 })

  const validateDateRange = (qStart: string, qEnd: string): string | null => {
    const trimmedStart = qStart.trim()
    const trimmedEnd = qEnd.trim()
    if (trimmedStart && !isValidNaiveDateTimeInput(trimmedStart)) {
      return 'Start timestamp must be a valid date and time (YYYY-MM-DDTHH:MM).'
    }
    if (trimmedEnd && !isValidNaiveDateTimeInput(trimmedEnd)) {
      return 'End timestamp must be a valid date and time (YYYY-MM-DDTHH:MM).'
    }
    if (trimmedStart && trimmedEnd && trimmedStart.slice(0, 16) > trimmedEnd.slice(0, 16)) {
      return 'Start timestamp cannot be later than end timestamp.'
    }
    return null
  }

  const fetchConsumption = useCallback(
    async (qStart: string, qEnd: string, qInvalid: boolean, qLimit: number, qOffset: number) => {
      setLoading(true)
      setError(null)
      try {
        const resp = await powerpulseApi.getConsumptionHistory({
          start: qStart ? `${qStart}:00`.slice(0, 19) : undefined,
          end: qEnd ? `${qEnd}:00`.slice(0, 19) : undefined,
          include_invalid: qInvalid,
          limit: qLimit,
          offset: qOffset,
        })
        const sorted = [...resp.items].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        setRecords(sorted)
        setTotal(resp.total)
        setAppliedQuery({ start: qStart, end: qEnd, offset: qOffset })
      } catch (err) {
        setError(
          err instanceof NormalizedApiError
            ? err
            : new NormalizedApiError('Failed to fetch consumption records.', 'unexpected_error')
        )
      } finally {
        setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    let active = true
    async function init() {
      try {
        const latest = await powerpulseApi.getConsumptionLatest()
        if (!active) return
        const defaultEnd = latest.timestamp.slice(0, 16)
        const defaultStart = addHoursNaive(latest.timestamp, -167).slice(0, 16)
        setLatestTs(latest.timestamp)
        setStart(defaultStart)
        setEnd(defaultEnd)
        setInitialized(true)
        await fetchConsumption(defaultStart, defaultEnd, false, 168, 0)
      } catch (err) {
        if (!active) return
        setError(
          err instanceof NormalizedApiError
            ? err
            : new NormalizedApiError('Failed to initialize consumption analytics.', 'unexpected_error')
        )
        setLoading(false)
      }
    }
    void init()
    return () => {
      active = false
    }
  }, [fetchConsumption])

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault()
    const rangeError = validateDateRange(start, end)
    if (rangeError) {
      setValidationError(rangeError)
      return
    }
    setValidationError(null)
    setOffset(0)
    void fetchConsumption(start, end, includeInvalid, limit, 0)
  }

  const handleReset = () => {
    if (!latestTs) return
    const defaultEnd = latestTs.slice(0, 16)
    const defaultStart = addHoursNaive(latestTs, -167).slice(0, 16)
    setStart(defaultStart)
    setEnd(defaultEnd)
    setIncludeInvalid(false)
    setLimit(168)
    setOffset(0)
    setValidationError(null)
    void fetchConsumption(defaultStart, defaultEnd, false, 168, 0)
  }

  const handlePage = (nextOffset: number) => {
    const rangeError = validateDateRange(start, end)
    if (rangeError) {
      setValidationError(rangeError)
      return
    }
    setValidationError(null)
    setOffset(nextOffset)
    void fetchConsumption(start, end, includeInvalid, limit, nextOffset)
  }

  const chartData = useMemo(
    () =>
      records.map((r) => ({
        timestamp: r.timestamp,
        energy_kwh: r.energy_kwh,
        label: r.is_valid ? `${r.coverage_pct.toFixed(0)}% coverage` : 'Invalid hour (<90%)',
      })),
    [records]
  )

  const handleExportCsv = () => {
    if (loading || records.length === 0) return
    const startSlug = (appliedQuery.start || 'start').replace(/[:T]/g, '-')
    const endSlug = (appliedQuery.end || 'end').replace(/[:T]/g, '-')
    const filename = `powerpulse-consumption-${startSlug}_to_${endSlug}-offset-${appliedQuery.offset}.csv`
    exportToCsv(filename, records, [
      { header: 'timestamp', accessor: (r) => r.timestamp },
      { header: 'energy_kwh', accessor: (r) => r.energy_kwh },
      { header: 'valid_minutes', accessor: (r) => r.valid_minutes },
      { header: 'expected_minutes', accessor: (r) => r.expected_minutes },
      { header: 'coverage_pct', accessor: (r) => r.coverage_pct },
      { header: 'is_valid', accessor: (r) => r.is_valid },
      { header: 'data_split', accessor: (r) => r.data_split },
    ])
  }

  return (
    <div className="space-y-6">
      <Card
        title="Filter Historical Observations"
        subtitle="Timestamps are naive dataset local hours (2006-12-16 17:00 to 2010-11-26 21:00)"
      >
        <form onSubmit={handleApply} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label
              htmlFor="consumption-start-input"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Start Timestamp
            </label>
            <input
              id="consumption-start-input"
              type="datetime-local"
              value={start}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? 'consumption-date-error' : undefined}
              onChange={(e) => {
                setStart(e.target.value)
                if (validationError) setValidationError(null)
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label
              htmlFor="consumption-end-input"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              End Timestamp
            </label>
            <input
              id="consumption-end-input"
              type="datetime-local"
              value={end}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? 'consumption-date-error' : undefined}
              onChange={(e) => {
                setEnd(e.target.value)
                if (validationError) setValidationError(null)
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label
              htmlFor="consumption-page-size"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Page Size
            </label>
            <select
              id="consumption-page-size"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value={48}>48 hours (2 days)</option>
              <option value={168}>168 hours (7 days)</option>
              <option value={336}>336 hours (14 days)</option>
              <option value={720}>720 hours (30 days)</option>
            </select>
          </div>
          <div className="flex items-end pb-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeInvalid}
                onChange={(e) => setIncludeInvalid(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              Include invalid (&lt;90% coverage)
            </label>
          </div>
          <div className="flex items-end gap-2">
            <button
              type="submit"
              disabled={!initialized || loading}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
              Apply
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={!initialized || loading}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Reset
            </button>
          </div>
        </form>
      </Card>

      {validationError && (
        <div id="consumption-date-error">
          <ErrorBanner
            title="Invalid Date Range"
            message={validationError}
          />
        </div>
      )}

      {error && (
        <ErrorBanner
          message={error.message}
          code={error.code}
          onRetry={() => fetchConsumption(start, end, includeInvalid, limit, offset)}
        />
      )}

      {loading ? (
        <LoadingState message="Loading historical consumption..." />
      ) : (
        <>
          <Card
            title="Hourly Consumption Trend"
            subtitle={`Showing ${records.length} of ${total.toLocaleString()} matching hourly observations`}
          >
            {records.length > 0 ? (
              <EnergyChart
                data={chartData}
                color="#0ea5e9"
                seriesName="Consumption"
                height={320}
              />
            ) : (
              <EmptyState message="No consumption records match the selected date range." />
            )}
          </Card>

          <Card
            title="Hourly Observations"
            action={
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={loading || records.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export CSV
                </button>
                <span>
                  {total === 0 ? 0 : offset + 1}–{Math.min(offset + records.length, total)} of{' '}
                  {total.toLocaleString()}
                </span>
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={offset === 0}
                  onClick={() => handlePage(Math.max(0, offset - limit))}
                  className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={offset + limit >= total}
                  onClick={() => handlePage(offset + limit)}
                  className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            }
          >
            {records.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="pb-2.5 font-medium">Timestamp</th>
                      <th scope="col" className="pb-2.5 font-medium">Energy</th>
                      <th scope="col" className="pb-2.5 font-medium">Minutes</th>
                      <th scope="col" className="pb-2.5 font-medium">Coverage</th>
                      <th scope="col" className="pb-2.5 font-medium">Status</th>
                      <th scope="col" className="pb-2.5 font-medium">Split</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {records.map((r) => (
                      <tr key={r.timestamp}>
                        <td className="py-2 font-mono text-slate-800 dark:text-slate-200">
                          {formatNaiveTimestamp(r.timestamp)}
                        </td>
                        <td className="py-2 font-mono font-medium text-slate-900 dark:text-white">
                          {formatKwh(r.energy_kwh, 4)}
                        </td>
                        <td className="py-2 text-slate-600 dark:text-slate-400">
                          {r.valid_minutes} / {r.expected_minutes}
                        </td>
                        <td className="py-2 text-slate-600 dark:text-slate-400">
                          {r.coverage_pct.toFixed(1)}%
                        </td>
                        <td className="py-2">
                          <Badge variant={r.is_valid ? 'emerald' : 'rose'}>
                            {r.is_valid ? 'Valid' : 'Invalid'}
                          </Badge>
                        </td>
                        <td className="py-2">
                          <Badge variant="slate">{r.data_split}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState message="No rows to display." />
            )}
          </Card>
        </>
      )}
    </div>
  )
}
