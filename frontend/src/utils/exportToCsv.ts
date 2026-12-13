export interface CsvColumn<T> {
  header: string
  accessor: (row: T) => unknown
}

const FORMULA_INJECTION_RE = /^[\s]*[=+\-@\t\r]/

/**
 * Escape a single CSV cell according to RFC 4180 while neutralizing spreadsheet
 * formula injection for string/non-numeric values without altering numeric values.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ''

  let str: string
  if (typeof value === 'boolean') {
    str = value ? 'true' : 'false'
  } else if (typeof value === 'number') {
    str = Number.isFinite(value) ? String(value) : ''
  } else if (typeof value === 'string') {
    str = FORMULA_INJECTION_RE.test(value) ? `'${value}` : value
  } else {
    const raw = String(value)
    str = FORMULA_INJECTION_RE.test(raw) ? `'${raw}` : raw
  }

  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

/**
 * Serialize rows and columns into a UTF-8 CSV string with CRLF line endings.
 */
export function buildCsvContent<T>(
  rows: readonly T[],
  columns: readonly CsvColumn<T>[]
): string {
  if (columns.length === 0) return ''
  const headerLine = columns.map((col) => escapeCsvCell(col.header)).join(',')
  if (rows.length === 0) return headerLine

  const dataLines = rows.map((row) =>
    columns.map((col) => escapeCsvCell(col.accessor(row))).join(',')
  )
  return [headerLine, ...dataLines].join('\r\n')
}

/**
 * Export rows as a downloadable UTF-8 CSV file using the browser Blob API.
 * Returns false without triggering a download when rows or columns are empty.
 */
export function exportToCsv<T>(
  filename: string,
  rows: readonly T[],
  columns: readonly CsvColumn<T>[]
): boolean {
  if (rows.length === 0 || columns.length === 0) return false

  const csvContent = buildCsvContent(rows, columns)
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'

  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  }
  return true
}
