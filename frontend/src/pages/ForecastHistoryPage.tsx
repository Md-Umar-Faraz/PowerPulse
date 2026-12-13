import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ForecastRunResponse, ForecastRunSummary } from '../types/api'
import { formatNaiveTimestamp, formatUtcTimestamp } from '../utils/format'
import { exportToCsv } from '../utils/exportToCsv'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'
import { ForecastPointsTable } from '../components/forecast/ForecastPointsTable'

export function ForecastHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const initialRunId = searchParams.get('run')
  const urlRunId = searchParams.get('run')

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
  const [detailRetryCount, setDetailRetryCount] = useState(0)

  const selectedRunIdRef = useRef<string | null>(initialRunId)
  const searchParamsRef = useRef(searchParams)
  searchParamsRef.current = searchParams
  const setSearchParamsRef = useRef(setSearchParams)
  setSearchParamsRef.current = setSearchParams
  const hasDeepLinkRef = useRef<boolean>(Boolean(initialRunId))
  const listModeRef = useRef<'initial' | 'filter' | 'page'>('initial')
  const listRequestSeqRef = useRef(0)
  const detailRequestSeqRef = useRef(0)

  useEffect(() => {
    if (urlRunId && urlRunId !== selectedRunIdRef.current) {
      hasDeepLinkRef.current = true
      selectedRunIdRef.current = urlRunId
      setSelectedRunId(urlRunId)
    }
  }, [urlRunId])

  const loadRuns = useCallback(async (qModel: string, qOffset: number) => {
    const seq = ++listRequestSeqRef.current
    const mode = listModeRef.current
    setLoadingList(true)
    setListError(null)
    try {
      const resp = await powerpulseApi.getForecastHistory({
        model: qModel || undefined,
        limit,
        offset: qOffset,
      })
      if (seq !== listRequestSeqRef.current) return

      setRuns(resp.items)
      setTotal(resp.total)

      const currentSelected = selectedRunIdRef.current
      let nextSelected: string | null = currentSelected

      if (mode === 'initial' && hasDeepLinkRef.current && currentSelected) {
        nextSelected = currentSelected
      } else if (resp.items.length === 0) {
        nextSelected = null
      } else if (!currentSelected || !resp.items.some((r) => r.run_id === currentSelected)) {
        nextSelected = resp.items[0].run_id
      }

      selectedRunIdRef.current = nextSelected
      setSelectedRunId(nextSelected)

      if (nextSelected === null) {
        setSelectedRun(null)
        setDetailError(null)
      }

      if (
        searchParamsRef.current.has('run') &&
        nextSelected !== searchParamsRef.current.get('run')
      ) {
        const nextParams = new URLSearchParams(searchParamsRef.current)
        if (nextSelected) {
          nextParams.set('run', nextSelected)
        } else {
          nextParams.delete('run')
        }
        setSearchParamsRef.current(nextParams, { replace: true })
      }
    } catch (err) {
      if (seq !== listRequestSeqRef.current) return
      setListError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to fetch forecast history.', 'unexpected_error')
      )
    } finally {
      if (seq === listRequestSeqRef.current) {
        setLoadingList(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadRuns(modelFilter, offset)
  }, [loadRuns, modelFilter, offset])

  useEffect(() => {
    if (!selectedRunId) {
      detailRequestSeqRef.current += 1
      setLoadingDetail(false)
      setDetailError(null)
      setSelectedRun(null)
      return
    }
    let active = true
    const seq = ++detailRequestSeqRef.current
    async function fetchDetail() {
      setLoadingDetail(true)
      setDetailError(null)
      setSelectedRun(null)
      try {
        const detail = await powerpulseApi.getForecastRun(selectedRunId!)
        if (active && seq === detailRequestSeqRef.current) {
          setSelectedRun(detail)
        }
      } catch (err) {
        if (active && seq === detailRequestSeqRef.current) {
          setSelectedRun(null)
          setDetailError(
            err instanceof NormalizedApiError
              ? err
              : new NormalizedApiError('Failed to load forecast run details.', 'unexpected_error')
          )
        }
      } finally {
        if (active && seq === detailRequestSeqRef.current) {
          setLoadingDetail(false)
        }
      }
    }
    void fetchDetail()
    return () => {
      active = false
    }
  }, [selectedRunId, detailRetryCount])

  const handleSelectRun = (runId: string) => {
    hasDeepLinkRef.current = false
    selectedRunIdRef.current = runId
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

  const handleExportCsv = () => {
    if (loadingDetail || !selectedRun || selectedRun.points.length === 0) return
    const originSlug = selectedRun.forecast_origin.slice(0, 16).replace(/[:T]/g, '-')
    const filename = `powerpulse-forecast-${selectedRun.model_name.toLowerCase()}-${originSlug}-${selectedRun.run_id.slice(0, 8)}.csv`
    exportToCsv(filename, selectedRun.points, [
      { header: 'horizon', accessor: (pt) => pt.horizon },
      { header: 'target_hour', accessor: (pt) => pt.target_hour },
      { header: 'predicted_energy_kwh', accessor: (pt) => pt.predicted_energy_kwh },
    ])
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left: Run List */}
      <div className="xl:col-span-5">
        <Card
          title="Persisted Forecast Runs"
          subtitle={`${total} total run(s)`}
          action={
            <select
              aria-label="Filter forecast runs by model"
              value={modelFilter}
              onChange={(e) => {
                listModeRef.current = 'filter'
                hasDeepLinkRef.current = false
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
                    aria-label="Previous page"
                    disabled={offset === 0}
                    onClick={() => {
                      listModeRef.current = 'page'
                      hasDeepLinkRef.current = false
                      setOffset(Math.max(0, offset - limit))
                    }}
                    className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next page"
                    disabled={offset + limit >= total}
                    onClick={() => {
                      listModeRef.current = 'page'
                      hasDeepLinkRef.current = false
                      setOffset(offset + limit)
                    }}
                    className="rounded-md border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Right: Run Detail */}
      <div className="space-y-6 xl:col-span-7">
        {detailError && (
          <ErrorBanner
            message={detailError.message}
            code={detailError.code}
            onRetry={() => setDetailRetryCount((c) => c + 1)}
          />
        )}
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

            <Card
              title="24 Hourly Predictions"
              action={
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={loadingDetail || !selectedRun || selectedRun.points.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export CSV
                </button>
              }
            >
              <ForecastPointsTable points={selectedRun.points} valueHeader="Predicted (kWh)" compact />
            </Card>
          </>
        ) : (
          <EmptyState message="Select a forecast run from the list to inspect its 24 predictions." />
        )}
      </div>
    </div>
  )
}
