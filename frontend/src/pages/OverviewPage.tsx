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
      {/* Intro & Historical Dataset Context */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-pp-text sm:text-2xl">
            Energy Intelligence Overview
          </h2>
          <p className="mt-1 text-xs text-pp-text-secondary sm:text-sm">
            Monitor historical household consumption trends, direct 24-horizon ML forecasts, and model readiness.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            to="/forecast"
            className="inline-flex items-center gap-1.5 rounded-lg bg-pp-primary px-3.5 py-2 text-xs font-semibold text-pp-primary-fg shadow-pp-card transition-colors hover:bg-pp-primary-hover"
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            {isAuthenticated ? 'Generate Forecast' : 'Sign In to Forecast'}
          </Link>
        </div>
      </div>

      {/* Historical Context Banner */}
      <div className="flex items-start gap-3 rounded-xl border border-pp-border bg-pp-subtle px-4 py-3 text-xs text-pp-text-secondary">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-pp-accent" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-pp-text">Historical UCI household dataset</strong> —
          December 2006 to November 2010 (
          <span className="font-mono tabular-nums">2006-12-16 17:00 to 2010-11-26 21:00</span>).
          Values reflect archived household measurements, not live electricity monitoring.
        </p>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Latest Historical Observation"
          value={formatKwh(latestObs?.energy_kwh)}
          helper={
            latestObs ? `Dataset end: ${formatNaiveTimestamp(latestObs.timestamp)}` : undefined
          }
          icon={Zap}
          accent="primary"
        />
        <StatCard
          label="168h Window Total"
          value={formatKwh(windowStats.total, 1)}
          helper={`Sum across ${windowStats.count} valid hours`}
          icon={Activity}
          accent="accent"
        />
        <StatCard
          label="Average Hourly (168h)"
          value={formatKwh(windowStats.avg)}
          helper={`Mean over ${windowStats.count} valid observations`}
          icon={Gauge}
          accent="subtle"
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
          accent="warning"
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
              className="inline-flex items-center gap-1 text-xs font-semibold text-pp-accent hover:text-pp-accent-hover"
            >
              Explore history <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {windowRecords.length > 0 ? (
            <EnergyChart
              data={historyChartData}
              variant="historical"
              seriesName="Historical"
              height={290}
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
                ? `Origin ${formatNaiveTimestamp(latestForecast.forecast_origin)} · ${latestForecast.model_name}`
                : 'Generate a forecast to view predictions'
              : 'Sign in required to run and inspect forecasts'
          }
          action={
            <Link
              to="/forecast"
              className="inline-flex items-center gap-1 text-xs font-semibold text-pp-accent hover:text-pp-accent-hover"
            >
              {isAuthenticated ? 'Run forecast' : 'Sign in to forecast'}{' '}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {!isAuthenticated ? (
            <div className="flex flex-col items-center justify-center gap-3 py-11 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-pp-border bg-pp-subtle text-pp-accent-soft-fg">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="text-sm font-semibold text-pp-text">
                Authentication required for 24h ML forecasting
              </p>
              <p className="max-w-xs text-xs leading-relaxed text-pp-text-secondary">
                Sign in or create a free account to generate 24-hour predictions and view your forecast history.
              </p>
              <div className="mt-1 flex gap-2">
                <Link
                  to="/login"
                  className="rounded-lg bg-pp-primary px-3.5 py-1.5 text-xs font-semibold text-pp-primary-fg hover:bg-pp-primary-hover"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="rounded-lg border border-pp-border bg-pp-surface px-3.5 py-1.5 text-xs font-medium text-pp-text hover:bg-pp-muted"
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
                variant="forecast"
                modelName={latestForecast.model_name}
                seriesName="Predicted"
                showForecastBoundary
                height={250}
              />
              {forecastStats && (
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-pp-border-subtle bg-pp-muted p-3 text-xs">
                  <div>
                    <span className="text-pp-text-secondary">24h Predicted Total</span>
                    <p className="mt-0.5 font-mono text-sm font-bold text-pp-text tabular-nums">
                      {formatKwh(forecastStats.total, 2)}
                    </p>
                  </div>
                  <div>
                    <span className="text-pp-text-secondary">Peak Forecast Hour</span>
                    <p className="mt-0.5 font-mono text-sm font-bold text-pp-text tabular-nums">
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
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card
          title="Recent Forecast Activity"
          className="xl:col-span-2"
          action={
            isAuthenticated ? (
              <Link
                to="/history"
                className="inline-flex items-center gap-1 text-xs font-semibold text-pp-accent hover:text-pp-accent-hover"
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
              <table className="pp-table">
                <thead>
                  <tr>
                    <th scope="col" className="!pl-0">Origin</th>
                    <th scope="col">Model</th>
                    <th scope="col">Source</th>
                    <th scope="col">Generated</th>
                    <th scope="col" className="!pr-0 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.map((run) => (
                    <tr key={run.run_id}>
                      <td className="!pl-0 font-mono text-pp-text tabular-nums">
                        {formatNaiveTimestamp(run.forecast_origin)}
                      </td>
                      <td>
                        <Badge variant={run.model_name === 'GradientBoosting' ? 'navy' : 'steel'}>
                          {run.model_name}
                        </Badge>
                      </td>
                      <td className="text-pp-text-secondary">{run.source}</td>
                      <td className="text-pp-text-secondary tabular-nums">
                        {formatUtcTimestamp(run.created_at)}
                      </td>
                      <td className="!pr-0 text-right">
                        <Link
                          to={`/history?run=${run.run_id}`}
                          className="font-semibold text-pp-accent hover:underline"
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
              className="inline-flex items-center gap-1 text-xs font-semibold text-pp-accent hover:text-pp-accent-hover"
            >
              Metrics <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        >
          {selectedModelMeta ? (
            <div className="divide-y divide-pp-border-subtle text-xs">
              <div className="flex items-center justify-between py-2.5 first:pt-0">
                <span className="text-pp-text-secondary">Active Family</span>
                <Badge variant="brand">{selectedModelMeta.model_name}</Badge>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <span className="shrink-0 text-pp-text-secondary">Estimator</span>
                <span className="truncate text-right font-mono text-[11px] font-medium text-pp-text">
                  {selectedModelMeta.sample_horizon_metadata.model_type}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-pp-text-secondary">Horizons</span>
                <span className="font-semibold text-pp-text tabular-nums">
                  {selectedModelMeta.supported_horizons.length} (1h–24h)
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-pp-text-secondary">1h Test MAE</span>
                <span className="font-mono font-semibold text-pp-text tabular-nums">
                  {selectedModelMeta.sample_horizon_metadata.test_mae.toFixed(4)} kWh
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <span className="text-pp-text-secondary">Features / Horizon</span>
                <span className="font-semibold text-pp-text tabular-nums">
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
