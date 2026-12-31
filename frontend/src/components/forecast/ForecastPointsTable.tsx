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
  const cellPad = compact ? '!py-1.5' : '!py-2'

  return (
    <div className="overflow-x-auto">
      <table className="pp-table">
        <thead>
          <tr>
            <th scope="col" className="!pl-0">
              Horizon
            </th>
            <th scope="col">Target Hour</th>
            <th scope="col" className="!pr-0 text-right">
              {valueHeader}
            </th>
          </tr>
        </thead>
        <tbody>
          {points.map((pt) => (
            <tr key={pt.horizon_hours}>
              <td className={`${cellPad} !pl-0`}>
                <Badge variant="neutral">{pt.horizon}</Badge>
              </td>
              <td className={`${cellPad} font-mono text-pp-text tabular-nums`}>
                {formatNaiveTimestamp(pt.target_hour)}
              </td>
              <td
                className={`${cellPad} !pr-0 text-right font-mono font-semibold text-pp-text tabular-nums`}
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
