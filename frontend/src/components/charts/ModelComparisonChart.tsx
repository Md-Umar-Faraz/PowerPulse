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
  const isDark = theme === 'dark'
  const gridColor = isDark ? '#1e293b' : '#e2e8f0'
  const textColor = isDark ? '#94a3b8' : '#64748b'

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

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
          <XAxis
            dataKey="horizon"
            tick={{ fill: textColor, fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: gridColor }}
          />
          <YAxis
            tick={{ fill: textColor, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: isDark ? '#1e293b' : '#ffffff',
              borderColor: isDark ? '#334155' : '#e2e8f0',
              borderRadius: '0.5rem',
              fontSize: '12px',
            }}
          />
          <Legend wrapperStyle={{ fontSize: '12px' }} />
          <Line
            type="monotone"
            dataKey="gb_metric"
            name="GradientBoosting"
            stroke="#10b981"
            strokeWidth={2.5}
            dot={{ r: 2.5 }}
          />
          <Line
            type="monotone"
            dataKey="rf_metric"
            name="RandomForest"
            stroke="#0ea5e9"
            strokeWidth={2}
            dot={{ r: 2.5 }}
          />
          {(metric === 'test_mae' || metric === 'test_rmse') && (
            <Line
              type="monotone"
              dataKey="baseline_metric"
              name="SeasonalNaive Baseline"
              stroke="#94a3b8"
              strokeDasharray="4 4"
              strokeWidth={1.75}
              dot={false}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
