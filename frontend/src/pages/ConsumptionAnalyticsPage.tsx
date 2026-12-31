import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, ChevronLeft, ChevronRight, Download, Filter, Gauge, RotateCcw } from 'lucide-react'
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
import { StatCard } from '../components/ui/StatCard'
import { Button } from '../components/ui/Button'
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

  const pageSummary = useMemo(() => {
    const valid = records.map((r) => r.energy_kwh).filter((v): v is number => v !== null)
    if (valid.length === 0) return { total: null, avg: null, validCount: 0 }
    const sum = valid.reduce((a, b) => a + b, 0)
    return { total: sum, avg: sum / valid.length, validCount: valid.length }
  }, [records])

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
        <form onSubmit={handleApply} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <div className="min-w-0">
            <label htmlFor="consumption-start-input" className="pp-label">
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
              className="pp-input-sm mt-1"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="consumption-end-input" className="pp-label">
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
              className="pp-input-sm mt-1"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="consumption-page-size" className="pp-label">
              Page Size
            </label>
            <select
              id="consumption-page-size"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="pp-input-sm mt-1"
            >
              <option value={48}>48 hours (2 days)</option>
              <option value={168}>168 hours (7 days)</option>
              <option value={336}>336 hours (14 days)</option>
              <option value={720}>720 hours (30 days)</option>
            </select>
          </div>
          <div className="flex items-end pb-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-pp-text-secondary">
              <input
                type="checkbox"
                checked={includeInvalid}
                onChange={(e) => setIncludeInvalid(e.target.checked)}
                className="h-4 w-4 rounded border-pp-border accent-[var(--pp-primary)]"
              />
              Include invalid (&lt;90% coverage)
            </label>
          </div>
          <div className="flex min-w-0 items-end gap-2 sm:col-span-2 xl:col-span-1">
            <Button
              type="submit"
              variant="primary"
              disabled={!initialized || loading}
              icon={<Filter className="h-3.5 w-3.5" aria-hidden="true" />}
              className="flex-1"
            >
              Apply
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleReset}
              disabled={!initialized || loading}
              icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Reset
            </Button>
          </div>
        </form>
      </Card>

      {validationError && (
        <div id="consumption-date-error">
          <ErrorBanner title="Invalid Date Range" message={validationError} />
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
          {/* Summary KPIs for currently displayed slice */}
          {records.length > 0 && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatCard
                label="Slice Total Energy"
                value={formatKwh(pageSummary.total, 2)}
                helper={`${pageSummary.validCount} valid hourly points shown`}
                icon={Activity}
                accent="primary"
              />
              <StatCard
                label="Slice Average Hourly"
                value={formatKwh(pageSummary.avg, 3)}
                helper="Mean consumption across visible rows"
                icon={Gauge}
                accent="accent"
              />
              <StatCard
                label="Matching Records"
                value={total.toLocaleString()}
                helper={`Showing ${offset + 1}–${Math.min(offset + records.length, total)}`}
                icon={Filter}
                accent="subtle"
              />
            </div>
          )}

          <Card
            title="Hourly Consumption Trend"
            subtitle={`Showing ${records.length} of ${total.toLocaleString()} matching hourly observations`}
          >
            {records.length > 0 ? (
              <EnergyChart
                data={chartData}
                variant="historical"
                seriesName="Consumption"
                height={330}
              />
            ) : (
              <EmptyState message="No consumption records match the selected date range." />
            )}
          </Card>

          <Card
            title="Hourly Observations"
            action={
              <div className="flex flex-wrap items-center gap-2 text-xs text-pp-text-secondary">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleExportCsv}
                  disabled={loading || records.length === 0}
                  icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Export CSV
                </Button>
                <span className="tabular-nums">
                  {total === 0 ? 0 : offset + 1}–{Math.min(offset + records.length, total)} of{' '}
                  {total.toLocaleString()}
                </span>
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={offset === 0}
                  onClick={() => handlePage(Math.max(0, offset - limit))}
                  className="rounded-md border border-pp-border bg-pp-surface p-1 text-pp-text transition-colors hover:bg-pp-muted disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={offset + limit >= total}
                  onClick={() => handlePage(offset + limit)}
                  className="rounded-md border border-pp-border bg-pp-surface p-1 text-pp-text transition-colors hover:bg-pp-muted disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            }
          >
            {records.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="pp-table">
                  <thead>
                    <tr>
                      <th scope="col" className="!pl-0">Timestamp</th>
                      <th scope="col">Energy</th>
                      <th scope="col">Minutes</th>
                      <th scope="col">Coverage</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="!pr-0">Split</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((r) => (
                      <tr key={r.timestamp}>
                        <td className="!pl-0 font-mono text-pp-text tabular-nums">
                          {formatNaiveTimestamp(r.timestamp)}
                        </td>
                        <td className="font-mono font-semibold text-pp-text tabular-nums">
                          {formatKwh(r.energy_kwh, 4)}
                        </td>
                        <td className="text-pp-text-secondary tabular-nums">
                          {r.valid_minutes} / {r.expected_minutes}
                        </td>
                        <td className="text-pp-text-secondary tabular-nums">
                          {r.coverage_pct.toFixed(1)}%
                        </td>
                        <td>
                          <Badge variant={r.is_valid ? 'positive' : 'danger'}>
                            {r.is_valid ? 'Valid' : 'Invalid'}
                          </Badge>
                        </td>
                        <td className="!pr-0">
                          <Badge variant="neutral">{r.data_split}</Badge>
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
