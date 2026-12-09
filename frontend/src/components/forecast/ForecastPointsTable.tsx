import type { ForecastPointResponse } from '../../types/api'
import { formatNaiveTimestamp } from '../../utils/format'
import { Badge } from '../ui/Badge'

interface ForecastPointsTableProps {
  points: ForecastPointResponse[]
  valueHeader?: string
  compact?: boolean
}

export function ForecastPointsTable({
  points,
  valueHeader = 'Predicted Consumption (kWh)',
  compact = false,
}: ForecastPointsTableProps) {
  const cellPad = compact ? 'py-1.5' : 'py-2'

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <tr>
            <th scope="col" className="pb-2.5 font-medium">
              Horizon
            </th>
            <th scope="col" className="pb-2.5 font-medium">
              Target Hour
            </th>
            <th scope="col" className="pb-2.5 text-right font-medium">
              {valueHeader}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
          {points.map((pt) => (
            <tr key={pt.horizon_hours}>
              <td className={cellPad}>
                <Badge variant="slate">{pt.horizon}</Badge>
              </td>
              <td className={`${cellPad} font-mono text-slate-800 dark:text-slate-200`}>
                {formatNaiveTimestamp(pt.target_hour)}
              </td>
              <td
                className={`${cellPad} text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400`}
              >
                {pt.predicted_energy_kwh.toFixed(4)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
