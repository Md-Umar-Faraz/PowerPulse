import { useMemo } from 'react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useTheme } from '../../context/ThemeContext'
import type { ModelEvaluationItem } from '../../types/api'
import { getChartPalette } from './chartPalette'

interface HorizonComparisonPoint {
  horizon: string
  horizon_hours: number
  gb_metric?: number
  rf_metric?: number
  baseline_metric?: number
}

export function ModelComparisonChart({
  evaluations,
  metric = 'test_mae',
  height = 320,
}: {
  evaluations: ModelEvaluationItem[]
  metric?: 'test_mae' | 'test_rmse' | 'val_mae' | 'peak_mae'
  height?: number
}) {
  const { theme } = useTheme()
  const palette = getChartPalette(theme)
  const isDark = theme === 'dark'

  const data = useMemo(() => {
    const byHorizon = new Map<number, HorizonComparisonPoint>()
    for (const row of evaluations) {
      const existing = byHorizon.get(row.horizon_hours) ?? {
        horizon: `${row.horizon_hours}h`,
        horizon_hours: row.horizon_hours,
      }
      if (row.model_name === 'GradientBoosting') {
        existing.gb_metric = row[metric]
      } else if (row.model_name === 'RandomForest') {
        existing.rf_metric = row[metric]
      }
      if (metric === 'test_mae') {
        existing.baseline_metric = row.baseline_test_mae
      } else if (metric === 'test_rmse') {
        existing.baseline_metric = row.baseline_test_rmse
      }
      byHorizon.set(row.horizon_hours, existing)
    }

    return Array.from(byHorizon.values()).sort((a, b) => a.horizon_hours - b.horizon_hours)
  }, [evaluations, metric])

  const metricLabels: Record<'test_mae' | 'test_rmse' | 'val_mae' | 'peak_mae', string> = {
    test_mae: 'Test MAE',
    test_rmse: 'Test RMSE',
    val_mae: 'Validation MAE',
    peak_mae: 'Peak Hours Test MAE',
  }

  const summaryDescription = useMemo(() => {
    const label = metricLabels[metric]
    const includeBaseline = metric === 'test_mae' || metric === 'test_rmse'
    return `Horizon-by-horizon ${label} comparison across ${data.length} forecast horizons comparing GradientBoosting (solid line) and RandomForest (dashed line)${
      includeBaseline ? ' alongside SeasonalNaive Baseline (dotted line)' : ''
    }. Full numeric metrics are available in the evaluation table below.`
  }, [data.length, metric])

  return (
    <figure aria-label={`Model comparison chart for ${metricLabels[metric]}`}>
      <p className="sr-only">{summaryDescription}</p>
      <div role="img" aria-label={summaryDescription} style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 14, right: 20, left: 2, bottom: 6 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} vertical={false} />
            <XAxis
              dataKey="horizon"
              tick={{ fill: palette.axis, fontSize: 11 }}
              tickLine={false}
              axisLine={{ stroke: palette.grid }}
            />
            <YAxis
              tick={{ fill: palette.axis, fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={52}
              tickFormatter={(v: number) => v.toFixed(2)}
            />
            <Tooltip
              cursor={{ stroke: palette.cursor, strokeDasharray: '4 3', strokeWidth: 1.25 }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null
                return (
                  <div
                    className="rounded-lg border px-3 py-2.5 text-xs shadow-pp-elevated"
                    style={{
                      backgroundColor: palette.tooltipBg,
                      borderColor: palette.tooltipBorder,
                      color: palette.tooltipText,
                    }}
                  >
                    <p className="mb-1.5 font-semibold">
                      Horizon {label} · {metricLabels[metric]}
                    </p>
                    <div className="space-y-1">
                      {payload.map((entry) => (
                        <div
                          key={String(entry.dataKey)}
                          className="flex items-center justify-between gap-4 font-mono tabular-nums"
                        >
                          <span className="flex items-center gap-1.5 font-sans text-[11px]">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: String(entry.color) }}
                              aria-hidden="true"
                            />
                            <span style={{ color: palette.tooltipMuted }}>
                              {String(entry.name)}
                            </span>
                          </span>
                          <span className="font-semibold" style={{ color: isDark ? palette.tooltipText : String(entry.color) }}>
                            {typeof entry.value === 'number'
                              ? `${entry.value.toFixed(4)} kWh`
                              : '—'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              }}
            />
            <Legend
              wrapperStyle={{ fontSize: '12px', paddingTop: '10px', color: palette.axis }}
              iconType="circle"
            />
            <Line
              type="monotone"
              dataKey="gb_metric"
              name="GradientBoosting (Solid)"
              stroke={palette.gradientBoosting}
              strokeWidth={2.5}
              dot={{ r: 3, fill: palette.gradientBoosting, stroke: palette.dotStroke, strokeWidth: 1.25 }}
              activeDot={{ r: 5.5, stroke: palette.dotStroke, strokeWidth: 2 }}
            />
            <Line
              type="monotone"
              dataKey="rf_metric"
              name="RandomForest (Dashed)"
              stroke={palette.randomForest}
              strokeWidth={2.25}
              strokeDasharray="6 3"
              dot={{ r: 3, fill: palette.randomForest, stroke: palette.dotStroke, strokeWidth: 1.25 }}
              activeDot={{ r: 5.5, stroke: palette.dotStroke, strokeWidth: 2 }}
            />
            {(metric === 'test_mae' || metric === 'test_rmse') && (
              <Line
                type="monotone"
                dataKey="baseline_metric"
                name="SeasonalNaive Baseline (Dotted)"
                stroke={palette.baseline}
                strokeDasharray="3 3"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4.5, stroke: palette.dotStroke, strokeWidth: 1.5 }}
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  )
}
