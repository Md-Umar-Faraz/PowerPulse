import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ArrowRight, Cpu, Gauge, Info, Lock, Zap } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import type {
  ConsumptionRecord,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelsInfoResponse,
} from '../types/api'
import { addHoursNaive, formatKwh, formatNaiveTimestamp, formatUtcTimestamp } from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { StatCard } from '../components/ui/StatCard'
import { EmptyState, ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { EnergyChart } from '../components/charts/EnergyChart'

export function OverviewPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<NormalizedApiError | null>(null)

  const [latestObs, setLatestObs] = useState<ConsumptionRecord | null>(null)
  const [windowRecords, setWindowRecords] = useState<ConsumptionRecord[]>([])
  const [modelsInfo, setModelsInfo] = useState<ModelsInfoResponse | null>(null)
  const [recentRuns, setRecentRuns] = useState<ForecastRunSummary[]>([])
  const [latestForecast, setLatestForecast] = useState<ForecastRunResponse | null>(null)
  const [forecastLoading, setForecastLoading] = useState(false)
  const [forecastError, setForecastError] = useState<NormalizedApiError | null>(null)

  const publicSeqRef = useRef(0)
  const forecastSeqRef = useRef(0)

  const loadAuthenticatedForecasts = useCallback(async () => {
    const seq = ++forecastSeqRef.current
    setForecastLoading(true)
    setForecastError(null)
    let historyLoaded = false
    try {
      const runsResp = await powerpulseApi.getForecastHistory({ limit: 5, offset: 0 })
      if (seq !== forecastSeqRef.current) return
      historyLoaded = true
      setRecentRuns(runsResp.items)

      if (runsResp.items.length > 0) {
        const detail = await powerpulseApi.getForecastRun(runsResp.items[0].run_id)
        if (seq !== forecastSeqRef.current) return
        setLatestForecast(detail)
      } else {
        setLatestForecast(null)
      }
    } catch (err) {
      if (seq !== forecastSeqRef.current) return
      if (!historyLoaded) {
        setRecentRuns([])
      }
      setLatestForecast(null)
      setForecastError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to load forecast data.', 'unexpected_error')
      )
    } finally {
      if (seq === forecastSeqRef.current) {
        setForecastLoading(false)
      }
    }
  }, [])

  const loadOverview = useCallback(async () => {
    if (authLoading) return
    const publicSeq = ++publicSeqRef.current
    setLoading(true)
    setError(null)

    const runPublicLoad = async () => {
      try {
        const [latest, models] = await Promise.all([
          powerpulseApi.getConsumptionLatest(),
          powerpulseApi.getModelsInfo(),
        ])

        const windowStart = addHoursNaive(latest.timestamp, -167)
        const historyResp = await powerpulseApi.getConsumptionHistory({
          start: windowStart,
          end: latest.timestamp,
          include_invalid: false,
          limit: 168,
          offset: 0,
        })

        if (publicSeq !== publicSeqRef.current) return
        setLatestObs(latest)
        setWindowRecords(historyResp.items)
        setModelsInfo(models)
      } catch (err) {
        if (publicSeq !== publicSeqRef.current) return
        setError(
          err instanceof NormalizedApiError
            ? err
            : new NormalizedApiError('Failed to load overview.', 'unexpected_error')
        )
      }
    }

    let authPromise: Promise<void>
    if (isAuthenticated) {
      authPromise = loadAuthenticatedForecasts()
    } else {
      forecastSeqRef.current += 1
      setForecastLoading(false)
      setForecastError(null)
      setRecentRuns([])
      setLatestForecast(null)
      authPromise = Promise.resolve()
    }

    await Promise.all([runPublicLoad(), authPromise])
    if (publicSeq === publicSeqRef.current) {
      setLoading(false)
    }
  }, [authLoading, isAuthenticated, loadAuthenticatedForecasts])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const windowStats = useMemo(() => {
    const validValues = windowRecords
      .map((r) => r.energy_kwh)
      .filter((v): v is number => v !== null)
    if (validValues.length === 0) return { total: null, avg: null, count: 0 }
    const total = validValues.reduce((acc, v) => acc + v, 0)
    return { total, avg: total / validValues.length, count: validValues.length }
  }, [windowRecords])

  const forecastStats = useMemo(() => {
    if (!latestForecast || latestForecast.points.length === 0) return null
    const pts = latestForecast.points
    const total = pts.reduce((acc, p) => acc + p.predicted_energy_kwh, 0)
    const peak = pts.reduce((best, p) => (p.predicted_energy_kwh > best.predicted_energy_kwh ? p : best), pts[0])
    return { total, peak }
  }, [latestForecast])

  const historyChartData = useMemo(
    () => windowRecords.map((r) => ({ timestamp: r.timestamp, energy_kwh: r.energy_kwh })),
    [windowRecords]
  )

  const forecastChartData = useMemo(
    () =>
      (latestForecast?.points ?? []).map((p) => ({
        timestamp: p.target_hour,
        energy_kwh: p.predicted_energy_kwh,
        label: `Horizon ${p.horizon}`,
      })),
    [latestForecast]
  )

  if (loading || authLoading) return <LoadingState message="Loading PowerPulse overview..." />
  if (error) return <ErrorBanner message={error.message} code={error.code} onRetry={loadOverview} />

  const selectedModelMeta = modelsInfo?.models.find((m) => m.is_selected)

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600 shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
        <Info className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <span>
          <strong className="font-semibold text-slate-900 dark:text-white">
            Historical UCI household dataset
          </strong>{' '}
          — December 2006 to November 2010 (2006-12-16 17:00 to 2010-11-26 21:00). Values reflect archived household measurements, not live electricity monitoring.
        </span>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Latest Historical Observation"
          value={formatKwh(latestObs?.energy_kwh)}
          helper={
            latestObs
              ? `Dataset end: ${formatNaiveTimestamp(latestObs.timestamp)}`
              : undefined
          }
          icon={Zap}
          accent="emerald"
        />
        <StatCard
          label="168h Window Total"
          value={formatKwh(windowStats.total, 1)}
          helper={`Sum across ${windowStats.count} valid hours`}
          icon={Activity}
          accent="sky"
        />
        <StatCard
          label="Average Hourly (168h)"
          value={formatKwh(windowStats.avg)}
          helper={`Mean over ${windowStats.count} valid observations`}
          icon={Gauge}
          accent="amber"
        />
        <StatCard
          label="Selected ML Model"
          value={modelsInfo?.selected_model ?? '—'}
          helper={
            isAuthenticated
              ? forecastError
                ? 'Forecast summary unavailable'
                : latestForecast
                  ? `Latest run: ${latestForecast.horizon_count} horizons`
                  : 'No forecast runs yet'
              : 'Sign in for forecasting'
          }
          icon={Cpu}
          accent="slate"
        />
      </div>

      {/* Main Charts Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card
          title="Recent Historical Consumption (168 Hours)"
          subtitle={
            windowRecords.length > 0
              ? `${formatNaiveTimestamp(windowRecords[0].timestamp)} to ${formatNaiveTimestamp(
                  windowRecords[windowRecords.length - 1].timestamp
                )}`
              : undefined
          }
          action={
            <Link
              to="/consumption"
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400"
            >
              Explore history <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {windowRecords.length > 0 ? (
            <EnergyChart
              data={historyChartData}
              color="#0ea5e9"
              seriesName="Historical"
              height={280}
            />
          ) : (
            <EmptyState message="No historical observations available." />
          )}
        </Card>

        <Card
          title="Latest 24-Hour Forecast"
          subtitle={
            isAuthenticated
              ? latestForecast
                ? `Origin ${formatNaiveTimestamp(latestForecast.forecast_origin)} · ${
                    latestForecast.model_name
                  }`
                : 'Generate a forecast to view predictions'
              : 'Sign in required to run and inspect forecasts'
          }
          action={
            <Link
              to="/forecast"
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400"
            >
              {isAuthenticated ? 'Run forecast' : 'Sign in to forecast'} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {!isAuthenticated ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <div className="rounded-full bg-slate-100 p-3 dark:bg-slate-800">
                <Lock className="h-5 w-5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Authentication required for 24h ML forecasting
              </p>
              <p className="max-w-xs text-xs text-slate-500 dark:text-slate-400">
                Sign in or create a free account to generate 24-hour predictions and view your forecast history.
              </p>
              <div className="mt-1 flex gap-2">
                <Link
                  to="/login"
                  className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                >
                  Register
                </Link>
              </div>
            </div>
          ) : forecastLoading ? (
            <LoadingState message="Loading latest 24-hour forecast..." />
          ) : forecastError ? (
            <ErrorBanner
              title="Forecast Data Unavailable"
              message={forecastError.message}
              code={forecastError.code}
              onRetry={loadAuthenticatedForecasts}
            />
          ) : latestForecast && latestForecast.points.length > 0 ? (
            <div className="space-y-4">
              <EnergyChart
                data={forecastChartData}
                color="#10b981"
                seriesName="Predicted"
                height={240}
              />
              {forecastStats && (
                <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">24h Predicted Total</span>
                    <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                      {formatKwh(forecastStats.total, 2)}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Peak Forecast Hour</span>
                    <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                      {formatKwh(forecastStats.peak.predicted_energy_kwh)} ({forecastStats.peak.horizon})
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <EmptyState message="No forecast runs recorded." />
          )}
        </Card>
      </div>

      {/* Bottom Summary Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card
          title="Recent Forecast Activity"
          className="lg:col-span-2"
          action={
            isAuthenticated ? (
              <Link
                to="/history"
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400"
              >
                View all runs <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            ) : undefined
          }
        >
          {!isAuthenticated ? (
            <EmptyState message="Sign in to view your recent forecast runs." />
          ) : recentRuns.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th scope="col" className="pb-2.5 font-medium">Origin</th>
                    <th scope="col" className="pb-2.5 font-medium">Model</th>
                    <th scope="col" className="pb-2.5 font-medium">Source</th>
                    <th scope="col" className="pb-2.5 font-medium">Generated</th>
                    <th scope="col" className="pb-2.5 text-right font-medium">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {recentRuns.map((run) => (
                    <tr key={run.run_id}>
                      <td className="py-2.5 font-mono text-slate-800 dark:text-slate-200">
                        {formatNaiveTimestamp(run.forecast_origin)}
                      </td>
                      <td className="py-2.5">
                        <Badge variant={run.model_name === 'GradientBoosting' ? 'emerald' : 'sky'}>
                          {run.model_name}
                        </Badge>
                      </td>
                      <td className="py-2.5 text-slate-600 dark:text-slate-400">{run.source}</td>
                      <td className="py-2.5 text-slate-500 dark:text-slate-400">
                        {formatUtcTimestamp(run.created_at)}
                      </td>
                      <td className="py-2.5 text-right">
                        <Link
                          to={`/history?run=${run.run_id}`}
                          className="font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                        >
                          Details
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : forecastError && recentRuns.length === 0 ? (
            <EmptyState message="Recent forecast runs are currently unavailable." />
          ) : (
            <EmptyState message="No forecast runs found." />
          )}
        </Card>

        <Card
          title="Model Configuration"
          action={
            <Link
              to="/models"
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400"
            >
              Metrics <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {selectedModelMeta ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Active Family</span>
                <Badge variant="emerald">{selectedModelMeta.model_name}</Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Estimator</span>
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {selectedModelMeta.sample_horizon_metadata.model_type}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Horizons</span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {selectedModelMeta.supported_horizons.length} (1h–24h)
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">1h Test MAE</span>
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                  {selectedModelMeta.sample_horizon_metadata.test_mae.toFixed(4)} kWh
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Features / Horizon</span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {selectedModelMeta.sample_horizon_metadata.feature_names.length}
                </span>
              </div>
            </div>
          ) : (
            <EmptyState message="Model metadata unavailable." />
          )}
        </Card>
      </div>
    </div>
  )
}
