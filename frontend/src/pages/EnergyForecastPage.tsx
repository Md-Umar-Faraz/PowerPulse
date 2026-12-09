import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, Play, Sparkles } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ForecastModelOption, ForecastRunResponse } from '../types/api'
import {
  formatKwh,
  formatNaiveTimestamp,
  formatUtcTimestamp,
  isValidNaiveDateTimeInput,
} from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'

const ORIGIN_PRESETS = [
  { label: 'Latest Valid (2010-11-26 20:00)', value: '2010-11-26T20:00' },
  { label: 'Test Split Mid (2010-08-15 12:00)', value: '2010-08-15T12:00' },
  { label: 'Val Split End (2010-04-24 16:00)', value: '2010-04-24T16:00' },
]

export function EnergyForecastPage() {
  const [origin, setOrigin] = useState('2010-11-26T20:00')
  const [model, setModel] = useState<ForecastModelOption>('auto')
  const [selectedDefault, setSelectedDefault] = useState<string>('GradientBoosting')

  const [generating, setGenerating] = useState(false)
  const [initError, setInitError] = useState<NormalizedApiError | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [error, setError] = useState<NormalizedApiError | null>(null)
  const [forecast, setForecast] = useState<ForecastRunResponse | null>(null)

  const loadInitialData = useCallback(async () => {
    setInitError(null)
    try {
      const [latest, modelsInfo, runs] = await Promise.all([
        powerpulseApi.getConsumptionLatest(),
        powerpulseApi.getModelsInfo(),
        powerpulseApi.getForecastHistory({ limit: 1, offset: 0 }),
      ])
      setOrigin(latest.timestamp.slice(0, 16))
      setSelectedDefault(modelsInfo.selected_model)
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

    setGenerating(true)
    try {
      const normalizedOrigin = `${trimmedOrigin}:00`.slice(0, 19)
      const result = await powerpulseApi.generateForecast({
        forecast_origin: normalizedOrigin,
        model,
      })
      setForecast(result)
    } catch (err) {
      setError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Forecast generation failed.', 'unexpected_error')
      )
    } finally {
      setGenerating(false)
    }
  }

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

  return (
    <div className="space-y-6">
      <Card
        title="Generate 24-Hour Consumption Forecast"
        subtitle="Select a historical forecast origin T (requires 168 contiguous valid hours [T-167h .. T]) and ML model family"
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
                onChange={(e) => {
                  setOrigin(e.target.value)
                  if (validationError) setValidationError(null)
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                ML Model Family
              </label>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value as ForecastModelOption)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto">Auto (Selected: {selectedDefault})</option>
                <option value="GradientBoosting">GradientBoosting (24 horizons)</option>
                <option value="RandomForest">RandomForest (24 horizons)</option>
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={generating}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {generating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Generating 24h Forecast...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    Generate Forecast
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Presets:
            </span>
            {ORIGIN_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                onClick={() => setOrigin(preset.value)}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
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
        <ErrorBanner
          title="Invalid Forecast Origin"
          message={validationError}
        />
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
            <Card className="p-0">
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
                <Sparkles className="h-3.5 w-3.5" /> {forecast.horizon_count} Horizons Persisted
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

          <Card title="Hourly Forecast Breakdown (All 24 Horizons)">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="pb-2.5 font-medium">Horizon</th>
                    <th className="pb-2.5 font-medium">Target Hour</th>
                    <th className="pb-2.5 text-right font-medium">Predicted Consumption (kWh)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {forecast.points.map((pt) => (
                    <tr key={pt.horizon_hours}>
                      <td className="py-2">
                        <Badge variant="slate">{pt.horizon}</Badge>
                      </td>
                      <td className="py-2 font-mono text-slate-800 dark:text-slate-200">
                        {formatNaiveTimestamp(pt.target_hour)}
                      </td>
                      <td className="py-2 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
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
        <EmptyState message="Select a forecast origin and click Generate Forecast to run 24-hour ML inference." />
      )}
    </div>
  )
}
