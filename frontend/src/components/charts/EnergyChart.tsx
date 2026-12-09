import { useMemo } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useTheme } from '../../context/ThemeContext'
import { formatNaiveShort, formatNaiveTimestamp } from '../../utils/format'

export interface EnergyPoint {
  timestamp: string
  energy_kwh: number | null
  label?: string
}

interface EnergyChartProps {
  data: EnergyPoint[]
  color?: string
  seriesName?: string
  height?: number
}

export function EnergyChart({
  data,
  color = '#10b981',
  seriesName = 'Energy (kWh)',
  height = 300,
}: EnergyChartProps) {
  const { theme } = useTheme()
  const isDark = theme === 'dark'

  const gridColor = isDark ? '#1e293b' : '#e2e8f0'
  const textColor = isDark ? '#94a3b8' : '#64748b'
  const gradientId = `energyGrad-${color.replace('#', '')}`
  const dotConfig = useMemo(
    () => (data.length <= 25 ? { r: 3, fill: color } : false),
    [data.length, color]
  )

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.28} />
              <stop offset="95%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={formatNaiveShort}
            tick={{ fill: textColor, fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: gridColor }}
            minTickGap={32}
          />
          <YAxis
            tick={{ fill: textColor, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={44}
            unit=" kWh"
          />
          <Tooltip
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null
              const pt = payload[0].payload as EnergyPoint
              return (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md dark:border-slate-700 dark:bg-slate-800">
                  <p className="font-medium text-slate-900 dark:text-white">
                    {formatNaiveTimestamp(pt.timestamp)}
                  </p>
                  {pt.label && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{pt.label}</p>
                  )}
                  <p className="mt-1 font-mono font-semibold" style={{ color }}>
                    {seriesName}: {pt.energy_kwh !== null ? `${pt.energy_kwh.toFixed(4)} kWh` : 'Invalid / Null'}
                  </p>
                </div>
              )
            }}
          />
          <Area
            type="monotone"
            dataKey="energy_kwh"
            stroke={color}
            strokeWidth={2}
            fill={`url(#${gradientId})`}
            connectNulls={false}
            dot={dotConfig}
            activeDot={{ r: 5 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
