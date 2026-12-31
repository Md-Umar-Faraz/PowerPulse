import { useMemo } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useTheme } from '../../context/ThemeContext'
import type { EvaluationSummaryItem } from '../../types/api'
import { getChartPalette } from './chartPalette'

interface SummaryBarDatum {
  metric: string
  GradientBoosting?: number
  RandomForest?: number
}

export function ModelSummaryBarChart({
  summaries,
  height = 280,
}: {
  summaries: EvaluationSummaryItem[]
  height?: number
}) {
  const { theme } = useTheme()
  const palette = getChartPalette(theme)

  const data = useMemo<SummaryBarDatum[]>(() => {
    const gb = summaries.find((s) => s.model_name === 'GradientBoosting')
    const rf = summaries.find((s) => s.model_name === 'RandomForest')
    return [
      {
        metric: 'Val MAE',
        GradientBoosting: gb?.overall_val_mae,
        RandomForest: rf?.overall_val_mae,
      },
      {
        metric: 'Test MAE',
        GradientBoosting: gb?.overall_test_mae,
        RandomForest: rf?.overall_test_mae,
      },
      {
        metric: 'Test RMSE',
        GradientBoosting: gb?.overall_test_rmse,
        RandomForest: rf?.overall_test_rmse,
      },
      {
        metric: 'Peak MAE',
        GradientBoosting: gb?.peak_test_mae,
        RandomForest: rf?.peak_test_mae,
      },
    ]
  }, [summaries])

  const hasGb = summaries.some((s) => s.model_name === 'GradientBoosting')
  const hasRf = summaries.some((s) => s.model_name === 'RandomForest')
  const summaryDescription =
    'Grouped bar chart comparing overall Validation MAE, Test MAE, Test RMSE, and Peak Hours Test MAE between GradientBoosting and RandomForest in kWh.'

  if (summaries.length === 0) return null

  return (
    <figure aria-label="Overall MAE and RMSE model comparison bar chart">
      <p className="sr-only">{summaryDescription}</p>
      <div role="img" aria-label={summaryDescription} style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 14, right: 20, left: 2, bottom: 6 }}
            barGap={8}
            barCategoryGap="26%"
          >
            <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} vertical={false} />
            <XAxis
              dataKey="metric"
              tick={{ fill: palette.axis, fontSize: 11, fontWeight: 500 }}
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
              cursor={{
                fill: theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(23,36,61,0.04)',
              }}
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
                    <p className="mb-1.5 font-semibold">{String(label)} (lower is better)</p>
                    <div className="space-y-1">
                      {payload.map((entry) => (
                        <div
                          key={String(entry.dataKey)}
                          className="flex items-center justify-between gap-4 font-mono tabular-nums"
                        >
                          <span className="flex items-center gap-1.5 font-sans text-[11px]">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-sm"
                              style={{ backgroundColor: String(entry.color) }}
                              aria-hidden="true"
                            />
                            <span style={{ color: palette.tooltipMuted }}>
                              {String(entry.name)}
                            </span>
                          </span>
                          <span className="font-semibold">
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
              wrapperStyle={{ fontSize: '12px', paddingTop: '8px', color: palette.axis }}
              iconType="square"
            />
            {hasGb && (
              <Bar
                dataKey="GradientBoosting"
                name="GradientBoosting"
                fill={palette.gradientBoosting}
                radius={[6, 6, 0, 0]}
                maxBarSize={42}
              />
            )}
            {hasRf && (
              <Bar
                dataKey="RandomForest"
                name="RandomForest"
                fill={palette.randomForest}
                radius={[6, 6, 0, 0]}
                maxBarSize={42}
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  )
}
