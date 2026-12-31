import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ModelEvaluationsResponse, ModelsInfoResponse } from '../types/api'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { ModelComparisonChart } from '../components/charts/ModelComparisonChart'
import { ModelSummaryBarChart } from '../components/charts/ModelSummaryBarChart'
import { getChartPalette, getModelSeriesColor } from '../components/charts/chartPalette'
import { useTheme } from '../context/ThemeContext'

type MetricKey = 'test_mae' | 'test_rmse' | 'val_mae' | 'peak_mae'

export function ModelPerformancePage() {
  const { theme } = useTheme()
  const palette = getChartPalette(theme)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<NormalizedApiError | null>(null)
  const [modelsInfo, setModelsInfo] = useState<ModelsInfoResponse | null>(null)
  const [evalData, setEvalData] = useState<ModelEvaluationsResponse | null>(null)

  const [metric, setMetric] = useState<MetricKey>('test_mae')
  const [modelFilter, setModelFilter] = useState<'ALL' | 'GradientBoosting' | 'RandomForest'>('ALL')

  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [mInfo, eData] = await Promise.all([
        powerpulseApi.getModelsInfo(),
        powerpulseApi.getModelEvaluations(),
      ])
      setModelsInfo(mInfo)
      setEvalData(eData)
    } catch (err) {
      setError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to load model evaluations.', 'unexpected_error')
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  if (loading) return <LoadingState message="Loading model performance metrics..." />
  if (error) return <ErrorBanner message={error.message} code={error.code} onRetry={loadData} />

  const filteredEvaluations =
    evalData?.evaluations.filter((row) =>
      modelFilter === 'ALL' ? true : row.model_name === modelFilter
    ) ?? []

  return (
    <div className="space-y-6">
      {/* Model Summary Cards */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {evalData?.summaries.map((sum) => {
          const familyInfo = modelsInfo?.models.find((m) => m.model_name === sum.model_name)
          const modelColor = getModelSeriesColor(sum.model_name, palette)
          return (
            <Card
              key={sum.model_name}
              title={sum.model_name}
              subtitle={sum.is_selected ? sum.selection_criteria : 'Baseline ML comparison model'}
              className="overflow-hidden"
              action={
                <div className="flex items-center gap-2">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: modelColor }}
                    aria-hidden="true"
                  />
                  {sum.is_selected ? (
                    <Badge variant="brand">
                      <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" /> Selected Model
                    </Badge>
                  ) : (
                    <Badge variant="neutral">Baseline ML Alternative</Badge>
                  )}
                </div>
              }
            >
              <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
                <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3">
                  <span className="text-[11px] font-medium text-pp-text-secondary">Overall Val MAE</span>
                  <p className="mt-1 font-mono text-base font-bold text-pp-text tabular-nums">
                    {sum.overall_val_mae.toFixed(4)}
                  </p>
                </div>
                <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3">
                  <span className="text-[11px] font-medium text-pp-text-secondary">Overall Test MAE</span>
                  <p className="mt-1 font-mono text-base font-bold text-pp-text tabular-nums">
                    {sum.overall_test_mae.toFixed(4)}
                  </p>
                </div>
                <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3">
                  <span className="text-[11px] font-medium text-pp-text-secondary">Overall Test RMSE</span>
                  <p className="mt-1 font-mono text-base font-bold text-pp-text tabular-nums">
                    {sum.overall_test_rmse.toFixed(4)}
                  </p>
                </div>
                <div className="px-1">
                  <span className="text-[11px] text-pp-text-secondary">Peak Hours MAE</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-pp-text tabular-nums">
                    {sum.peak_test_mae.toFixed(4)}
                  </p>
                </div>
                <div className="px-1">
                  <span className="text-[11px] text-pp-text-secondary">MAE vs Baseline</span>
                  <p className="mt-0.5 font-mono text-sm font-bold text-pp-success tabular-nums">
                    +{sum.avg_improvement_mae_pct.toFixed(1)}%
                  </p>
                </div>
                <div className="px-1">
                  <span className="text-[11px] text-pp-text-secondary">RMSE vs Baseline</span>
                  <p className="mt-0.5 font-mono text-sm font-bold text-pp-success tabular-nums">
                    +{sum.avg_improvement_rmse_pct.toFixed(1)}%
                  </p>
                </div>
              </div>

              {familyInfo && (
                <div className="mt-4 border-t border-pp-border-subtle pt-3 text-[11px] text-pp-text-secondary">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
                    <span>
                      <span className="font-semibold text-pp-text">
                        {familyInfo.sample_horizon_metadata.model_type}
                      </span>{' '}
                      · {familyInfo.supported_horizons.length} horizons · Hyperparameters:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(familyInfo.sample_horizon_metadata.hyperparameters).map(
                        ([key, val]) => (
                          <span
                            key={key}
                            className="rounded-md border border-pp-border-subtle bg-pp-subtle px-1.5 py-0.5 font-mono text-[10px] text-pp-text"
                          >
                            {key}={String(val)}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </div>
              )}
            </Card>
          )
        })}
      </div>

      {/* Grouped Bar Chart: Overall MAE & RMSE Summary */}
      {evalData && evalData.summaries.length > 0 && (
        <Card
          title="Overall Error Metric Comparison (MAE & RMSE)"
          subtitle="Side-by-side validation, test, and peak-hour error comparison (lower is better)"
        >
          <ModelSummaryBarChart summaries={evalData.summaries} height={270} />
        </Card>
      )}

      {/* Horizon Comparison Chart */}
      <Card
        title="Horizon-by-Horizon Error Comparison (1h–24h)"
        subtitle="Metrics loaded directly from PostgreSQL model_evaluations"
        action={
          <select
            aria-label="Select comparison metric"
            value={metric}
            onChange={(e) => setMetric(e.target.value as MetricKey)}
            className="pp-select"
          >
            <option value="test_mae">Test MAE (with Baseline)</option>
            <option value="test_rmse">Test RMSE (with Baseline)</option>
            <option value="val_mae">Validation MAE</option>
            <option value="peak_mae">Peak Hours Test MAE</option>
          </select>
        }
      >
        {evalData && (
          <ModelComparisonChart evaluations={evalData.evaluations} metric={metric} height={330} />
        )}
      </Card>

      {/* Full Evaluation Table */}
      <Card
        title="Per-Horizon Evaluation Metrics"
        subtitle={`${filteredEvaluations.length} evaluation rows`}
        action={
          <select
            aria-label="Filter evaluations by model"
            value={modelFilter}
            onChange={(e) =>
              setModelFilter(e.target.value as 'ALL' | 'GradientBoosting' | 'RandomForest')
            }
            className="pp-select"
          >
            <option value="ALL">All Models (48 rows)</option>
            <option value="GradientBoosting">GradientBoosting (24 rows)</option>
            <option value="RandomForest">RandomForest (24 rows)</option>
          </select>
        }
      >
        <div className="overflow-x-auto">
          <table className="pp-table">
            <thead>
              <tr>
                <th scope="col" className="!pl-0">Model</th>
                <th scope="col">Horizon</th>
                <th scope="col" className="text-right">Val MAE</th>
                <th scope="col" className="text-right">Test MAE</th>
                <th scope="col" className="text-right">Test RMSE</th>
                <th scope="col" className="text-right">Peak MAE</th>
                <th scope="col" className="text-right">Baseline MAE</th>
                <th scope="col" className="!pr-0 text-right">Gain (%)</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvaluations.map((row) => (
                <tr key={`${row.model_name}-${row.horizon_hours}`}>
                  <td className="whitespace-nowrap !pl-0">
                    <Badge variant={row.model_name === 'GradientBoosting' ? 'navy' : 'steel'}>
                      {row.model_name}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap font-mono text-pp-text-secondary tabular-nums">
                    {row.horizon_hours}h
                  </td>
                  <td className="whitespace-nowrap text-right font-mono tabular-nums">
                    {row.val_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap text-right font-mono font-semibold text-pp-text tabular-nums">
                    {row.test_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap text-right font-mono tabular-nums">
                    {row.test_rmse.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap text-right font-mono tabular-nums">
                    {row.peak_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap text-right font-mono text-pp-text-secondary tabular-nums">
                    {row.baseline_test_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap !pr-0 text-right font-mono font-semibold text-pp-success tabular-nums">
                    +{row.improvement_mae_pct.toFixed(1)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
