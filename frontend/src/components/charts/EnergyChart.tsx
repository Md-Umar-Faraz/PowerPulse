import { useId, useMemo } from 'react'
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
  const rawId = useId()
  const gradientId = `energyGrad-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const dotConfig = useMemo(
    () => (data.length <= 25 ? { r: 3, fill: color } : false),
    [data.length, color]
  )

  const summaryDescription = useMemo(() => {
    const validValues = data
      .map((pt) => pt.energy_kwh)
      .filter((val): val is number => val !== null && !Number.isNaN(val))
    if (data.length === 0) {
      return `${seriesName} consumption line chart with no data points.`
    }
    const startTs = formatNaiveTimestamp(data[0].timestamp)
    const endTs = formatNaiveTimestamp(data[data.length - 1].timestamp)
    if (validValues.length === 0) {
      return `${seriesName} consumption chart covering ${startTs} to ${endTs} across ${data.length} intervals with no valid observations.`
    }
    const minVal = Math.min(...validValues).toFixed(3)
    const maxVal = Math.max(...validValues).toFixed(3)
    return `${seriesName} energy consumption in kWh from ${startTs} to ${endTs} across ${data.length} points (min ${minVal} kWh, max ${maxVal} kWh).`
  }, [data, seriesName])

  return (
    <figure aria-label={`${seriesName} energy consumption chart`}>
      <p className="sr-only">{summaryDescription}</p>
      <div role="img" aria-label={summaryDescription} style={{ width: '100%', height }}>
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
              width={58}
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
    </figure>
  )
}
