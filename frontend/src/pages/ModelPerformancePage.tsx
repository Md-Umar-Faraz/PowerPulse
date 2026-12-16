import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type { ModelEvaluationsResponse, ModelsInfoResponse } from '../types/api'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { ErrorBanner, LoadingState } from '../components/ui/Feedback'
import { ModelComparisonChart } from '../components/charts/ModelComparisonChart'

type MetricKey = 'test_mae' | 'test_rmse' | 'val_mae' | 'peak_mae'

export function ModelPerformancePage() {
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
          return (
            <Card
              key={sum.model_name}
              title={sum.model_name}
              subtitle={sum.is_selected ? sum.selection_criteria : 'Baseline ML comparison model'}
              action={
                sum.is_selected ? (
                  <Badge variant="emerald">
                    <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" /> Selected Model
                  </Badge>
                ) : (
                  <Badge variant="slate">Baseline ML Alternative</Badge>
                )
              }
            >
              <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Overall Val MAE</span>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 dark:text-white">
                    {sum.overall_val_mae.toFixed(4)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Overall Test MAE</span>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 dark:text-white">
                    {sum.overall_test_mae.toFixed(4)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Overall Test RMSE</span>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 dark:text-white">
                    {sum.overall_test_rmse.toFixed(4)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Peak Hours MAE</span>
                  <p className="mt-1 font-mono text-sm font-semibold text-slate-800 dark:text-slate-200">
                    {sum.peak_test_mae.toFixed(4)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">MAE vs Baseline</span>
                  <p className="mt-1 font-mono text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                    +{sum.avg_improvement_mae_pct.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">RMSE vs Baseline</span>
                  <p className="mt-1 font-mono text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                    +{sum.avg_improvement_rmse_pct.toFixed(1)}%
                  </p>
                </div>
              </div>

              {familyInfo && (
                <div className="mt-4 border-t border-slate-100 pt-3 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {familyInfo.sample_horizon_metadata.model_type}
                      </span>{' '}
                      · {familyInfo.supported_horizons.length} horizons · Hyperparameters:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(familyInfo.sample_horizon_metadata.hyperparameters).map(
                        ([key, val]) => (
                          <span
                            key={key}
                            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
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

      {/* Horizon Comparison Chart */}
      <Card
        title="Horizon-by-Horizon Error Comparison (1h–24h)"
        subtitle="Metrics loaded directly from PostgreSQL model_evaluations"
        action={
          <select
            aria-label="Select comparison metric"
            value={metric}
            onChange={(e) => setMetric(e.target.value as MetricKey)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="test_mae">Test MAE (with Baseline)</option>
            <option value="test_rmse">Test RMSE (with Baseline)</option>
            <option value="val_mae">Validation MAE</option>
            <option value="peak_mae">Peak Hours Test MAE</option>
          </select>
        }
      >
        {evalData && <ModelComparisonChart evaluations={evalData.evaluations} metric={metric} height={330} />}
      </Card>

      {/* Full Evaluation Table */}
      <Card
        title="Per-Horizon Evaluation Metrics"
        subtitle={`${filteredEvaluations.length} evaluation rows`}
        action={
          <select
            aria-label="Filter evaluations by model"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value as 'ALL' | 'GradientBoosting' | 'RandomForest')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="ALL">All Models (48 rows)</option>
            <option value="GradientBoosting">GradientBoosting (24 rows)</option>
            <option value="RandomForest">RandomForest (24 rows)</option>
          </select>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 pl-0 font-medium">Model</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 font-medium">Horizon</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 text-right font-medium">Val MAE</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 text-right font-medium">Test MAE</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 text-right font-medium">Test RMSE</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 text-right font-medium">Peak MAE</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 text-right font-medium">Baseline MAE</th>
                <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 pr-0 text-right font-medium">Gain (%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {filteredEvaluations.map((row) => (
                <tr key={`${row.model_name}-${row.horizon_hours}`}>
                  <td className="whitespace-nowrap px-2.5 py-2 pl-0">
                    <Badge variant={row.model_name === 'GradientBoosting' ? 'emerald' : 'sky'}>
                      {row.model_name}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 font-mono text-slate-700 dark:text-slate-300">
                    {row.horizon_hours}h
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono">{row.val_mae.toFixed(4)}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono font-semibold text-slate-900 dark:text-white">
                    {row.test_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono">{row.test_rmse.toFixed(4)}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono">{row.peak_mae.toFixed(4)}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-500">
                    {row.baseline_test_mae.toFixed(4)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 pr-0 text-right font-mono text-emerald-600 dark:text-emerald-400">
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
