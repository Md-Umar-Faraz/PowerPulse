import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Loader2, Play, Sparkles, X } from 'lucide-react'
import { createForecastRequestId, powerpulseApi } from '../api/powerpulse'
import { FORECAST_REQUEST_TIMEOUT_MS, NormalizedApiError } from '../api/client'
import type { ForecastModelOption, ForecastRunResponse } from '../types/api'
import {
  formatKwh,
  formatNaiveTimestamp,
  formatUtcTimestamp,
  isValidNaiveDateTimeInput,
} from '../utils/format'
import { exportToCsv } from '../utils/exportToCsv'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'
import { ForecastPointsTable } from '../components/forecast/ForecastPointsTable'

type ConcreteForecastModel = Exclude<ForecastModelOption, 'auto'>

const MODEL_FAMILIES: readonly ConcreteForecastModel[] = ['GradientBoosting', 'RandomForest']

const ORIGIN_PRESETS = [
  { label: 'Latest Valid (2010-11-26 20:00)', value: '2010-11-26T20:00' },
  { label: 'Test Split Mid (2010-08-15 12:00)', value: '2010-08-15T12:00' },
  { label: 'Val Split End (2010-04-24 16:00)', value: '2010-04-24T16:00' },
]

export function EnergyForecastPage() {
  const [origin, setOrigin] = useState('2010-11-26T20:00')
  const [model, setModel] = useState<ForecastModelOption>('auto')
  const [selectedDefault, setSelectedDefault] = useState<string>('GradientBoosting')
  const [supportedModels, setSupportedModels] = useState<ConcreteForecastModel[] | null>(null)

  const [generating, setGenerating] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [initError, setInitError] = useState<NormalizedApiError | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [error, setError] = useState<NormalizedApiError | null>(null)
  const [forecast, setForecast] = useState<ForecastRunResponse | null>(null)
  const submittingRef = useRef(false)
  const cancellingRef = useRef(false)
  const activeRequestIdRef = useRef<string | null>(null)
  const generatePromiseRef = useRef<Promise<ForecastRunResponse> | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      const pendingRequestId = activeRequestIdRef.current
      activeRequestIdRef.current = null
      abortControllerRef.current?.abort()
      if (pendingRequestId) {
        void powerpulseApi.cancelForecast(pendingRequestId).catch(() => undefined)
      }
    }
  }, [])

  const loadInitialData = useCallback(async () => {
    setInitError(null)
    try {
      const [latest, modelsInfo, runs] = await Promise.all([
        powerpulseApi.getConsumptionLatest(),
        powerpulseApi.getModelsInfo(),
        powerpulseApi.getForecastHistory({ limit: 1, offset: 0 }),
      ])
      const availableModels = modelsInfo.supported_models.filter(
        (family): family is ConcreteForecastModel =>
          family === 'GradientBoosting' || family === 'RandomForest'
      )
      setOrigin(latest.timestamp.slice(0, 16))
      setSelectedDefault(modelsInfo.selected_model)
      setSupportedModels(availableModels)
      setModel((prev) =>
        prev !== 'auto' && !availableModels.includes(prev) ? 'auto' : prev
      )
      if (runs.items.length > 0) {
        const run = await powerpulseApi.getForecastRun(runs.items[0].run_id)
        setForecast(run)
      }
    } catch (err) {
      setInitError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError(
              'Unable to load initial forecast defaults. You can still select an origin and generate a forecast.',
              'init_error'
            )
      )
    }
  }, [])

  useEffect(() => {
    void loadInitialData()
  }, [loadInitialData])

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (generating || cancelling || submittingRef.current || cancellingRef.current) return

    setValidationError(null)
    setError(null)

    const trimmedOrigin = origin.trim()
    if (!trimmedOrigin) {
      setValidationError('Please enter a forecast origin timestamp.')
      return
    }
    if (!isValidNaiveDateTimeInput(trimmedOrigin)) {
      setValidationError('Please enter a valid forecast origin timestamp (YYYY-MM-DDTHH:MM).')
      return
    }
    if (supportedModels !== null) {
      if (supportedModels.length === 0) {
        setValidationError('No forecast model family is enabled in this deployment.')
        return
      }
      if (model !== 'auto' && !supportedModels.includes(model)) {
        setValidationError(
          `${model} is unavailable in this deployment. Select Auto or an enabled model.`
        )
        return
      }
    }

    const requestId = createForecastRequestId()
    submittingRef.current = true
    cancellingRef.current = false
    activeRequestIdRef.current = requestId
    setGenerating(true)
    setCancelling(false)
    const controller = new AbortController()
    abortControllerRef.current = controller
    const effectiveModel = model === 'auto' ? resolvedAutoModel : model
    const normalizedOrigin = `${trimmedOrigin}:00`.slice(0, 19)
    const runPromise = powerpulseApi.generateForecast(
      {
        forecast_origin: normalizedOrigin,
        model,
      },
      {
        signal: controller.signal,
        requestId,
        idempotencyKey: requestId,
        ...(effectiveModel === 'RandomForest'
          ? { timeoutMs: FORECAST_REQUEST_TIMEOUT_MS }
          : {}),
      }
    )
    generatePromiseRef.current = runPromise

    try {
      const result = await runPromise
      setForecast(result)
    } catch (err) {
      const normalized =
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Forecast generation failed.', 'unexpected_error')
      if (normalized.code === 'request_timeout') {
        void powerpulseApi.cancelForecast(requestId).catch(() => undefined)
      }
      if (!cancellingRef.current) {
        setError(normalized)
      }
    } finally {
      if (generatePromiseRef.current === runPromise) {
        generatePromiseRef.current = null
      }
      if (!cancellingRef.current) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
        }
        if (activeRequestIdRef.current === requestId) {
          activeRequestIdRef.current = null
        }
        submittingRef.current = false
        setGenerating(false)
      }
    }
  }

  const handleCancelGenerate = async () => {
    const requestId = activeRequestIdRef.current
    if (!requestId || cancellingRef.current) return

    cancellingRef.current = true
    setCancelling(true)

    const pendingGenerate = generatePromiseRef.current
    abortControllerRef.current?.abort()

    const cancelPromise = powerpulseApi.cancelForecast(requestId)
    const [genOutcome, cancelOutcome] = await Promise.allSettled([
      pendingGenerate ?? Promise.resolve(null),
      cancelPromise,
    ])

    const generateSucceeded =
      pendingGenerate !== null &&
      genOutcome.status === 'fulfilled' &&
      genOutcome.value !== null

    if (!generateSucceeded) {
      if (cancelOutcome.status === 'fulfilled') {
        const { status } = cancelOutcome.value
        if (status === 'accepted' || status === 'already_cancelled') {
          setError(
            new NormalizedApiError(
              'Forecast generation was cancelled on the server.',
              'request_cancelled'
            )
          )
        } else if (status === 'already_completed') {
          setError(
            new NormalizedApiError(
              'Request was aborted locally after the server had already completed the forecast. Check Forecast History for the saved run.',
              'cancellation_already_completed'
            )
          )
        } else {
          setError(
            new NormalizedApiError(
              'Forecast request was aborted in the browser, but server-side cancellation could not be confirmed.',
              'client_abort_unconfirmed'
            )
          )
        }
      } else {
        setError(
          new NormalizedApiError(
            'Forecast request was aborted in the browser, but the server cancellation request failed.',
            'client_abort_unconfirmed'
          )
        )
      }
    }

    abortControllerRef.current = null
    activeRequestIdRef.current = null
    generatePromiseRef.current = null
    cancellingRef.current = false
    submittingRef.current = false
    setCancelling(false)
    setGenerating(false)
  }

  const unavailableModels = useMemo(
    () =>
      supportedModels === null
        ? []
        : MODEL_FAMILIES.filter((family) => !supportedModels.includes(family)),
    [supportedModels]
  )

  const hasAnySupportedModel = supportedModels === null || supportedModels.length > 0

  const resolvedAutoModel = useMemo(() => {
    if (supportedModels === null) return selectedDefault
    if (
      (selectedDefault === 'GradientBoosting' || selectedDefault === 'RandomForest') &&
      supportedModels.includes(selectedDefault)
    ) {
      return selectedDefault
    }
    return supportedModels[0] ?? null
  }, [supportedModels, selectedDefault])

  const autoOptionLabel =
    resolvedAutoModel === null
      ? 'Auto (No forecast models available)'
      : resolvedAutoModel === selectedDefault
        ? `Auto (Selected: ${selectedDefault})`
        : `Auto (Active: ${resolvedAutoModel})`

  const summary = useMemo(() => {
    if (!forecast || forecast.points.length === 0) return null
    const pts = forecast.points
    const total = pts.reduce((acc, p) => acc + p.predicted_energy_kwh, 0)
    const avg = total / pts.length
    const peak = pts.reduce((a, b) => (b.predicted_energy_kwh > a.predicted_energy_kwh ? b : a), pts[0])
    const trough = pts.reduce((a, b) => (b.predicted_energy_kwh < a.predicted_energy_kwh ? b : a), pts[0])
    return { total, avg, peak, trough }
  }, [forecast])

  const forecastChartData = useMemo(
    () =>
      (forecast?.points ?? []).map((p) => ({
        timestamp: p.target_hour,
        energy_kwh: p.predicted_energy_kwh,
        label: `Horizon ${p.horizon}`,
      })),
    [forecast]
  )

  const handleExportCsv = () => {
    if (generating || !forecast || forecast.points.length === 0) return
    const originSlug = forecast.forecast_origin.slice(0, 16).replace(/[:T]/g, '-')
    const filename = `powerpulse-forecast-${forecast.model_name.toLowerCase()}-${originSlug}-${forecast.run_id.slice(0, 8)}.csv`
    exportToCsv(filename, forecast.points, [
      { header: 'horizon', accessor: (pt) => pt.horizon },
      { header: 'target_hour', accessor: (pt) => pt.target_hour },
      { header: 'predicted_energy_kwh', accessor: (pt) => pt.predicted_energy_kwh },
    ])
  }

  return (
    <div className="space-y-6">
      <Card
        title="Generate 24-Hour Consumption Forecast"
        subtitle="Select a historical forecast origin T within the UCI dataset (2006-12-16 17:00 to 2010-11-26 21:00). Requires 168 contiguous hours of historical input data [T-167h .. T]; predictions reflect trained ML model evaluation, not live utility telemetry."
      >
        <form onSubmit={handleGenerate} noValidate className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label
                htmlFor="forecast-origin-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400"
              >
                Forecast Origin (Naive Dataset Timestamp)
              </label>
              <input
                id="forecast-origin-input"
                type="datetime-local"
                value={origin}
                disabled={generating}
                aria-invalid={Boolean(validationError) || undefined}
                aria-describedby={validationError ? 'forecast-origin-error' : undefined}
                onChange={(e) => {
                  setOrigin(e.target.value)
                  if (validationError) setValidationError(null)
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="forecast-model-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400"
              >
                ML Model Family
              </label>
              <select
                id="forecast-model-select"
                value={model}
                disabled={generating}
                aria-describedby={
                  unavailableModels.length > 0 ? 'forecast-model-availability-note' : undefined
                }
                onChange={(e) => setModel(e.target.value as ForecastModelOption)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto" disabled={!hasAnySupportedModel}>
                  {autoOptionLabel}
                </option>
                {MODEL_FAMILIES.map((family) => {
                  const isSupported =
                    supportedModels === null || supportedModels.includes(family)
                  return (
                    <option key={family} value={family} disabled={!isSupported}>
                      {isSupported
                        ? `${family} (24 horizons)`
                        : `${family} (Unavailable in this deployment)`}
                    </option>
                  )
                })}
              </select>
              {unavailableModels.length > 0 && (
                <p
                  id="forecast-model-availability-note"
                  className="mt-1 text-[11px] text-slate-500 dark:text-slate-400"
                >
                  {unavailableModels.join(', ')} unavailable for live inference in this deployment.
                  {resolvedAutoModel
                    ? ` Auto uses ${resolvedAutoModel}; historical comparisons remain on Model Performance.`
                    : ''}
                </p>
              )}
            </div>

            <div className="flex items-end gap-2">
              <button
                type="submit"
                disabled={generating || cancelling || !hasAnySupportedModel}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {cancelling ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Cancelling Forecast...
                  </>
                ) : generating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Generating 24h Forecast...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" aria-hidden="true" />
                    Generate Forecast
                  </>
                )}
              </button>
              {generating && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={handleCancelGenerate}
                  aria-label="Cancel forecast request"
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  {cancelling ? 'Cancelling...' : 'Cancel'}
                </button>
              )}
            </div>
          </div>
          {generating && (model === 'RandomForest' || (model === 'auto' && resolvedAutoModel === 'RandomForest')) && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              RandomForest loads 24 ensemble trees sequentially and may take 10–30 seconds on free-tier instances.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Presets:
            </span>
            {ORIGIN_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                disabled={generating}
                onClick={() => {
                  if (generating) return
                  setOrigin(preset.value)
                  if (validationError) setValidationError(null)
                }}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </form>
      </Card>

      {initError && (
        <ErrorBanner
          title="Initial Data Load Warning"
          message={initError.message}
          code={initError.code}
          onRetry={loadInitialData}
        />
      )}

      {validationError && (
        <div id="forecast-origin-error">
          <ErrorBanner
            title="Invalid Forecast Origin"
            message={validationError}
          />
        </div>
      )}

      {error && (
        <ErrorBanner
          title="Forecast Generation Error"
          message={error.message}
          code={error.code}
        />
      )}

      {forecast ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Run ID</p>
              <p className="mt-1 truncate font-mono text-xs font-semibold text-slate-900 dark:text-white">
                {forecast.run_id}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <Badge variant={forecast.model_name === 'GradientBoosting' ? 'emerald' : 'sky'}>
                  {forecast.model_name}
                </Badge>
                {forecast.is_selected_default && <Badge variant="amber">Selected Default</Badge>}
              </div>
            </Card>

            <Card>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                24h Total Predicted
              </p>
              <p className="mt-1 text-xl font-semibold text-slate-900 dark:text-white">
                {formatKwh(summary?.total, 2)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Avg {formatKwh(summary?.avg)} / hr
              </p>
            </Card>

            <Card>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Peak / Minimum Horizon
              </p>
              <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                Peak: {formatKwh(summary?.peak.predicted_energy_kwh)} ({summary?.peak.horizon})
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Min: {formatKwh(summary?.trough.predicted_energy_kwh)} ({summary?.trough.horizon})
              </p>
            </Card>

            <Card>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Execution Metadata
              </p>
              <p className="mt-1 font-mono text-xs font-semibold text-slate-900 dark:text-white">
                Origin: {formatNaiveTimestamp(forecast.forecast_origin)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {forecast.inference_time_ms.toFixed(1)} ms · {formatUtcTimestamp(forecast.created_at)}
              </p>
            </Card>
          </div>

          <Card
            title="24-Hour Predicted Consumption Curve"
            subtitle={`Direct multi-horizon predictions (T+1h through T+24h) using ${forecast.model_name}`}
            action={
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> {forecast.horizon_count} Horizons Persisted
              </span>
            }
          >
            <EnergyChart
              data={forecastChartData}
              color="#10b981"
              seriesName="Predicted"
              height={320}
            />
          </Card>

          <Card
            title="Hourly Forecast Breakdown (All 24 Horizons)"
            action={
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={generating || !forecast || forecast.points.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export CSV
              </button>
            }
          >
            <ForecastPointsTable points={forecast.points} valueHeader="Predicted Consumption (kWh)" />
          </Card>
        </>
      ) : (
        <EmptyState message="Select a forecast origin and click Generate Forecast to run 24-hour ML inference." />
      )}
    </div>
  )
}
