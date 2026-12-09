import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ForecastRunResponse, ForecastRunSummary } from '../types/api'
import { formatNaiveTimestamp, formatUtcTimestamp } from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'

export function ForecastHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const initialRunId = searchParams.get('run')

  const [modelFilter, setModelFilter] = useState<string>('')
  const [offset, setOffset] = useState(0)
  const limit = 10

  const [loadingList, setLoadingList] = useState(true)
  const [listError, setListError] = useState<NormalizedApiError | null>(null)
  const [runs, setRuns] = useState<ForecastRunSummary[]>([])
  const [total, setTotal] = useState(0)

  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialRunId)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [detailError, setDetailError] = useState<NormalizedApiError | null>(null)
  const [selectedRun, setSelectedRun] = useState<ForecastRunResponse | null>(null)

  const loadRuns = useCallback(async (qModel: string, qOffset: number) => {
    setLoadingList(true)
    setListError(null)
    try {
      const resp = await powerpulseApi.getForecastHistory({
        model: qModel || undefined,
        limit,
        offset: qOffset,
      })
      setRuns(resp.items)
      setTotal(resp.total)
      if (resp.items.length > 0) {
        setSelectedRunId((prev) => prev ?? resp.items[0].run_id)
      }
    } catch (err) {
      setListError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to fetch forecast history.', 'unexpected_error')
      )
    } finally {
      setLoadingList(false)
    }
  }, [])

  useEffect(() => {
    void loadRuns(modelFilter, offset)
  }, [loadRuns, modelFilter, offset])

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRun(null)
      return
    }
    let active = true
    async function fetchDetail() {
      setLoadingDetail(true)
      setDetailError(null)
      try {
        const detail = await powerpulseApi.getForecastRun(selectedRunId!)
        if (active) setSelectedRun(detail)
      } catch (err) {
        if (active) {
          setDetailError(
            err instanceof NormalizedApiError
              ? err
              : new NormalizedApiError('Failed to load forecast run details.', 'unexpected_error')
          )
        }
      } finally {
        if (active) setLoadingDetail(false)
      }
    }
    void fetchDetail()
    return () => {
      active = false
    }
  }, [selectedRunId])

  const handleSelectRun = (runId: string) => {
    setSelectedRunId(runId)
    setSearchParams({ run: runId })
  }

  const detailChartData = useMemo(
    () =>
      (selectedRun?.points ?? []).map((p) => ({
        timestamp: p.target_hour,
        energy_kwh: p.predicted_energy_kwh,
        label: `Horizon ${p.horizon}`,
      })),
    [selectedRun]
  )

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left: Run List */}
      <div className="xl:col-span-5">
        <Card
          title="Persisted Forecast Runs"
          subtitle={`${total} total run(s)`}
          action={
            <select
              value={modelFilter}
              onChange={(e) => {
                setOffset(0)
                setModelFilter(e.target.value)
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All Models</option>
              <option value="GradientBoosting">GradientBoosting</option>
              <option value="RandomForest">RandomForest</option>
            </select>
          }
        >
          {listError && (
            <ErrorBanner
              message={listError.message}
              code={listError.code}
              onRetry={() => loadRuns(modelFilter, offset)}
            />
          )}

          {loadingList ? (
            <LoadingState message="Loading forecast runs..." />
          ) : runs.length === 0 ? (
            <EmptyState message="No forecast runs found." />
          ) : (
            <div className="space-y-2">
              {runs.map((run) => {
                const isSelected = run.run_id === selectedRunId
                return (
                  <button
                    key={run.run_id}
                    type="button"
                    onClick={() => handleSelectRun(run.run_id)}
                    className={`w-full rounded-lg border p-3 text-left transition-colors ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-500/70 dark:bg-emerald-950/30'
                        : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                        {formatNaiveTimestamp(run.forecast_origin)}
                      </span>
                      <Badge variant={run.model_name === 'GradientBoosting' ? 'emerald' : 'sky'}>
                        {run.model_name}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{run.source} · {run.horizon_count}h</span>
                      <span>{formatUtcTimestamp(run.created_at)}</span>
                    </div>
                  </button>
                )
              })}

              <div className="flex items-center justify-between pt-3 text-xs text-slate-600 dark:text-slate-400">
                <span>
                  {offset + 1}–{Math.min(offset + runs.length, total)} of {total}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - limit))}
                    className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={offset + limit >= total}
                    onClick={() => setOffset(offset + limit)}
                    className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Right: Run Detail */}
      <div className="space-y-6 xl:col-span-7">
        {detailError && <ErrorBanner message={detailError.message} code={detailError.code} />}
        {loadingDetail ? (
          <LoadingState message="Loading 24-hour forecast predictions..." />
        ) : selectedRun ? (
          <>
            <Card
              title={`Forecast Run Details`}
              subtitle={`Run ID: ${selectedRun.run_id}`}
              action={
                <Badge variant={selectedRun.model_name === 'GradientBoosting' ? 'emerald' : 'sky'}>
                  {selectedRun.model_name}
                </Badge>
              }
            >
              <div className="mb-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-4 dark:bg-slate-950">
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Origin</span>
                  <p className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                    {formatNaiveTimestamp(selectedRun.forecast_origin)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Horizons</span>
                  <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {selectedRun.horizon_count}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Inference</span>
                  <p className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-white">
                    {selectedRun.inference_time_ms.toFixed(1)} ms
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Created</span>
                  <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                    {formatUtcTimestamp(selectedRun.created_at)}
                  </p>
                </div>
              </div>

              <EnergyChart
                data={detailChartData}
                color="#10b981"
                seriesName="Predicted"
                height={270}
              />
            </Card>

            <Card title="24 Hourly Predictions">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="pb-2.5 font-medium">Horizon</th>
                      <th className="pb-2.5 font-medium">Target Hour</th>
                      <th className="pb-2.5 text-right font-medium">Predicted (kWh)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {selectedRun.points.map((pt) => (
                      <tr key={pt.horizon_hours}>
                        <td className="py-1.5">
                          <Badge variant="slate">{pt.horizon}</Badge>
                        </td>
                        <td className="py-1.5 font-mono text-slate-800 dark:text-slate-200">
                          {formatNaiveTimestamp(pt.target_hour)}
                        </td>
                        <td className="py-1.5 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                          {pt.predicted_energy_kwh.toFixed(4)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        ) : (
          <EmptyState message="Select a forecast run from the list to inspect its 24 predictions." />
        )}
      </div>
    </div>
  )
}
