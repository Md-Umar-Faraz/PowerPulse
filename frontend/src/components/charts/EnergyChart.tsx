import { useId, useMemo } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useTheme } from '../../context/ThemeContext'
import { formatNaiveShort, formatNaiveTimestamp } from '../../utils/format'
import { getChartPalette, getModelSeriesColor } from './chartPalette'

export interface EnergyPoint {
  timestamp: string
  energy_kwh: number | null
  label?: string
}

export type EnergyChartVariant = 'historical' | 'forecast' | 'primary' | 'secondary' | 'gb' | 'rf'

interface EnergyChartProps {
  data: EnergyPoint[]
  /** Optional explicit color override; prefer `variant` or `modelName` for automatic theme adaptation. */
  color?: string
  variant?: EnergyChartVariant
  /** Optional ML model name ('GradientBoosting' | 'RandomForest') to keep forecast color consistent across views. */
  modelName?: string
  seriesName?: string
  height?: number
  highlightPeak?: boolean
  showForecastBoundary?: boolean
  showLegend?: boolean
}

export function EnergyChart({
  data,
  color,
  variant = 'historical',
  modelName,
  seriesName = 'Energy (kWh)',
  height = 300,
  highlightPeak = true,
  showForecastBoundary = false,
  showLegend = true,
}: EnergyChartProps) {
  const { theme } = useTheme()
  const palette = getChartPalette(theme)
  const isDark = theme === 'dark'

  const resolvedColor = useMemo(() => {
    if (color) return color
    if (modelName) return getModelSeriesColor(modelName, palette)
    switch (variant) {
      case 'forecast':
        return palette.forecast
      case 'gb':
        return palette.gradientBoosting
      case 'rf':
        return palette.randomForest
      case 'primary':
        return palette.primary
      case 'secondary':
      case 'historical':
      default:
        return palette.historical
    }
  }, [color, modelName, palette, variant])

  const rawId = useId()
  const gradientId = `energyGrad-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`

  const peakPoint = useMemo(() => {
    if (!highlightPeak) return null
    let best: { timestamp: string; energy_kwh: number; label?: string } | null = null
    for (const pt of data) {
      if (pt.energy_kwh === null || !Number.isFinite(pt.energy_kwh)) continue
      if (best === null || pt.energy_kwh > best.energy_kwh) {
        best = { timestamp: pt.timestamp, energy_kwh: pt.energy_kwh, label: pt.label }
      }
    }
    return best
  }, [data, highlightPeak])

  const showRegularDots = data.length <= 28

  const renderDot = (props: {
    cx?: number
    cy?: number
    index?: number
    payload?: EnergyPoint
  }) => {
    const { cx, cy, index, payload } = props
    if (
      typeof cx !== 'number' ||
      typeof cy !== 'number' ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !payload ||
      payload.energy_kwh === null
    ) {
      return <g key={`empty-${index ?? 'x'}`} />
    }
    const isPeak =
      peakPoint !== null &&
      payload.timestamp === peakPoint.timestamp &&
      payload.energy_kwh === peakPoint.energy_kwh
    if (isPeak) {
      return (
        <circle
          key={`peak-${payload.timestamp}`}
          cx={cx}
          cy={cy}
          r={5}
          fill={palette.peak}
          stroke={palette.dotStroke}
          strokeWidth={2}
        />
      )
    }
    if (showRegularDots) {
      return (
        <circle
          key={`dot-${payload.timestamp}`}
          cx={cx}
          cy={cy}
          r={3.25}
          fill={resolvedColor}
          stroke={palette.dotStroke}
          strokeWidth={1.5}
        />
      )
    }
    return <g key={`skip-${index ?? 'x'}`} />
  }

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

  const legendHeight = showLegend && data.length > 0 ? 28 : 0

  return (
    <figure aria-label={`${seriesName} energy consumption chart`}>
      <p className="sr-only">{summaryDescription}</p>
      {showLegend && data.length > 0 && (
        <div
          className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium"
          style={{ color: palette.axis }}
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: resolvedColor }}
              aria-hidden="true"
            />
            <span>{seriesName}</span>
            {modelName && (
              <span className="opacity-80">({modelName})</span>
            )}
          </span>
          {peakPoint && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: palette.peak }}
                aria-hidden="true"
              />
              <span>
                Peak: {peakPoint.energy_kwh.toFixed(3)} kWh ({formatNaiveShort(peakPoint.timestamp)})
              </span>
            </span>
          )}
          {showForecastBoundary && data.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-0.5 w-3.5 rounded-full"
                style={{ borderTop: `2px dashed ${palette.peak}` }}
                aria-hidden="true"
              />
              <span>Forecast Start (T+1h)</span>
            </span>
          )}
        </div>
      )}
      <div
        role="img"
        aria-label={summaryDescription}
        style={{ width: '100%', height: Math.max(180, height - legendHeight) }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 14, right: 16, left: 2, bottom: 4 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={resolvedColor} stopOpacity={isDark ? 0.28 : 0.22} />
                <stop offset="92%" stopColor={resolvedColor} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} vertical={false} />
            <XAxis
              dataKey="timestamp"
              tickFormatter={formatNaiveShort}
              tick={{ fill: palette.axis, fontSize: 11 }}
              tickLine={false}
              axisLine={{ stroke: palette.grid }}
              minTickGap={34}
            />
            <YAxis
              tick={{ fill: palette.axis, fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={62}
              unit=" kWh"
            />
            <Tooltip
              cursor={{ stroke: palette.cursor, strokeDasharray: '4 3', strokeWidth: 1.25 }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null
                const pt = payload[0].payload as EnergyPoint
                const isPeak =
                  peakPoint !== null &&
                  pt.timestamp === peakPoint.timestamp &&
                  pt.energy_kwh === peakPoint.energy_kwh
                return (
                  <div
                    className="rounded-lg border px-3 py-2.5 text-xs shadow-pp-elevated"
                    style={{
                      backgroundColor: palette.tooltipBg,
                      borderColor: palette.tooltipBorder,
                      color: palette.tooltipText,
                    }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-semibold tabular-nums">
                        {formatNaiveTimestamp(pt.timestamp)}
                      </p>
                      {isPeak && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: isDark
                              ? 'rgba(230,154,82,0.18)'
                              : 'rgba(212,154,53,0.16)',
                            color: palette.peak,
                          }}
                        >
                          Peak
                        </span>
                      )}
                    </div>
                    {pt.label && (
                      <p className="mt-0.5 text-[11px]" style={{ color: palette.tooltipMuted }}>
                        {pt.label}
                      </p>
                    )}
                    <p
                      className="mt-1.5 flex items-center gap-1.5 font-mono font-semibold tabular-nums"
                      style={{ color: isPeak ? palette.peak : resolvedColor }}
                    >
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: isPeak ? palette.peak : resolvedColor }}
                        aria-hidden="true"
                      />
                      <span>
                        {seriesName}:{' '}
                        {pt.energy_kwh !== null
                          ? `${pt.energy_kwh.toFixed(4)} kWh`
                          : 'Invalid / Null'}
                      </span>
                    </p>
                  </div>
                )
              }}
            />
            {showForecastBoundary && data.length > 0 && (
              <ReferenceLine
                x={data[0].timestamp}
                stroke={palette.peak}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                label={{
                  value: 'T+1h',
                  position: 'insideTopRight',
                  fill: palette.peak,
                  fontSize: 10,
                  fontWeight: 600,
                }}
              />
            )}
            <Area
              type="monotone"
              dataKey="energy_kwh"
              stroke={resolvedColor}
              strokeWidth={2.25}
              fill={`url(#${gradientId})`}
              connectNulls={false}
              isAnimationActive={false}
              dot={renderDot}
              activeDot={{
                r: 5.5,
                fill: resolvedColor,
                stroke: palette.dotStroke,
                strokeWidth: 2,
              }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </figure>
  )
}
