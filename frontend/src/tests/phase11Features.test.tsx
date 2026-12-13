import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { EnergyForecastPage } from '../pages/EnergyForecastPage'
import { ForecastHistoryPage } from '../pages/ForecastHistoryPage'
import { ConsumptionAnalyticsPage } from '../pages/ConsumptionAnalyticsPage'
import { AdminUsersPage } from '../pages/AdminUsersPage'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError, setAccessToken } from '../api/client'
import { addHoursNaive } from '../utils/format'
import { buildCsvContent, type CsvColumn, escapeCsvCell, exportToCsv } from '../utils/exportToCsv'
import type {
  ConsumptionRecord,
  ForecastPointResponse,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelsInfoResponse,
  ReadyHealthResponse,
  UserResponse,
} from '../types/api'

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
    reader.readAsText(blob, 'utf-8')
  })
}

function renderWithAuth(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

function renderWithoutAuth(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </ThemeProvider>
  )
}

function make24Points(originIso: string, baseValue = 1.0): ForecastPointResponse[] {
  return Array.from({ length: 24 }, (_, idx) => {
    const h = idx + 1
    return {
      horizon_hours: h,
      horizon: `${h}h`,
      target_hour: addHoursNaive(originIso, h),
      predicted_energy_kwh: Number((baseValue + h * 0.1).toFixed(4)),
    }
  })
}

const SAMPLE_OBS_1: ConsumptionRecord = {
  timestamp: '2010-11-26T19:00:00',
  energy_kwh: 1.2345,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const SAMPLE_OBS_INVALID: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: null,
  valid_minutes: 15,
  expected_minutes: 60,
  coverage_pct: 25,
  is_valid: false,
  data_split: 'test',
}

const SAMPLE_MODELS_INFO: ModelsInfoResponse = {
  selected_model: 'GradientBoosting',
  supported_models: ['GradientBoosting', 'RandomForest'],
  supported_horizons: Array.from({ length: 24 }, (_, idx) => idx + 1),
  models: [],
}

const ADMIN_USER: UserResponse = {
  id: 'admin-1',
  email: 'admin@powerpulse.local',
  full_name: 'Admin User',
  role: 'admin',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

describe('Phase 11.4 — CSV Export & System Readiness UI', () => {
  let createdBlobs: Blob[] = []
  let lastDownloadName: string | null = null
  let createObjectUrlMock: ReturnType<typeof vi.fn>
  let revokeObjectUrlMock: ReturnType<typeof vi.fn>
  let anchorClickSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    localStorage.clear()
    createdBlobs = []
    lastDownloadName = null

    createObjectUrlMock = vi.fn((blob: Blob) => {
      createdBlobs.push(blob)
      return 'blob:mock-csv-url'
    })
    revokeObjectUrlMock = vi.fn()

    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrlMock,
      writable: true,
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrlMock,
      writable: true,
      configurable: true,
    })

    anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        lastDownloadName = this.download
      })
  })

  afterEach(() => {
    setAccessToken(null)
    cleanup()
  })

  describe('Feature 1A — exportToCsv utility', () => {
    it('escapes commas, quotes, newlines, booleans, null, and undefined cleanly', () => {
      expect(escapeCsvCell('plain')).toBe('plain')
      expect(escapeCsvCell('a,b')).toBe('"a,b"')
      expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""')
      expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"')
      expect(escapeCsvCell('line1\r\nline2')).toBe('"line1\r\nline2"')
      expect(escapeCsvCell(null)).toBe('')
      expect(escapeCsvCell(undefined)).toBe('')
      expect(escapeCsvCell(true)).toBe('true')
      expect(escapeCsvCell(false)).toBe('false')
      expect(escapeCsvCell(1.25)).toBe('1.25')
    })

    it('neutralizes spreadsheet formula injection in strings while preserving negative numbers and ordinary text', () => {
      expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
      expect(escapeCsvCell('+cmd|"/C calc"!A0')).toBe(`"'+cmd|""/C calc""!A0"`)
      expect(escapeCsvCell('-1+1')).toBe("'-1+1")
      expect(escapeCsvCell('@SUM(1,2)')).toBe(`"'@SUM(1,2)"`)
      expect(escapeCsvCell('  =1+1')).toBe("'  =1+1")
      expect(escapeCsvCell(' -cmd')).toBe("' -cmd")
      expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1")
      expect(escapeCsvCell('\r=1+1')).toBe(`"'\r=1+1"`)
      expect(escapeCsvCell(-12.5)).toBe('-12.5')
      expect(escapeCsvCell(0)).toBe('0')
      expect(escapeCsvCell('ordinary text')).toBe('ordinary text')
    })

    it('handles empty datasets gracefully without triggering downloads', () => {
      const cols: CsvColumn<{ id: string; note: string | null }>[] = [
        { header: 'id', accessor: (r) => r.id },
        { header: 'note', accessor: (r) => r.note },
      ]

      expect(buildCsvContent([], cols)).toBe('id,note')
      expect(exportToCsv('empty.csv', [], cols)).toBe(false)
      expect(createObjectUrlMock).not.toHaveBeenCalled()
      expect(anchorClickSpy).not.toHaveBeenCalled()
    })

    it('creates a UTF-8 CSV Blob, triggers download, and cleans up anchor and URL', async () => {
      const rows = [
        { name: 'Alpha, Inc.', note: 'He said "OK"\nDone', active: true, val: null as number | null },
        { name: 'Beta', note: undefined as string | undefined, active: false, val: 42.5 },
      ]
      const ok = exportToCsv('sample.csv', rows, [
        { header: 'name', accessor: (r) => r.name },
        { header: 'note', accessor: (r) => r.note },
        { header: 'active', accessor: (r) => r.active },
        { header: 'val', accessor: (r) => r.val },
      ])

      expect(ok).toBe(true)
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1)
      expect(anchorClickSpy).toHaveBeenCalledTimes(1)
      expect(lastDownloadName).toBe('sample.csv')
      expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:mock-csv-url')
      expect(document.querySelectorAll('a')).toHaveLength(0)

      const blob = createdBlobs[0]
      expect(blob.type).toBe('text/csv;charset=utf-8;')
      const text = await readBlobText(blob)
      expect(text).toBe(
        'name,note,active,val\r\n"Alpha, Inc.","He said ""OK""\nDone",true,\r\nBeta,,false,42.5'
      )
    })
  })

  describe('Feature 1B/C/D — Page Export CSV Actions', () => {
    it('EnergyForecastPage exports 24 predicted points with metadata filename and disables during generation', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(SAMPLE_OBS_1)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      let resolveGen!: (val: ForecastRunResponse) => void
      const deferredGen = new Promise<ForecastRunResponse>((resolve) => {
        resolveGen = resolve
      })
      vi.spyOn(powerpulseApi, 'generateForecast').mockReturnValueOnce(deferredGen)

      const generatedRun: ForecastRunResponse = {
        run_id: 'abcd1234-5678-90ef-1234-567890abcdef',
        model_name: 'GradientBoosting',
        is_selected_default: true,
        forecast_origin: '2010-11-26T20:00:00',
        horizon_count: 24,
        inference_time_ms: 14.5,
        source: 'api',
        created_at: '2026-12-10T10:00:00Z',
        points: make24Points('2010-11-26T20:00:00', 1.0),
      }

      const user = userEvent.setup()
      renderWithoutAuth(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      expect(
        await screen.findByText(/Select a forecast origin and click Generate Forecast/i)
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /export csv/i })).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      resolveGen(generatedRun)

      const exportBtn = await screen.findByRole('button', { name: /export csv/i })
      expect(exportBtn).toBeEnabled()
      await user.click(exportBtn)

      expect(lastDownloadName).toBe('powerpulse-forecast-gradientboosting-2010-11-26-20-00-abcd1234.csv')
      const csvText = await readBlobText(createdBlobs[0])
      const lines = csvText.split('\r\n')
      expect(lines).toHaveLength(25)
      expect(lines[0]).toBe('horizon,target_hour,predicted_energy_kwh')
      expect(lines[1]).toBe('1h,2010-11-26T21:00:00,1.1')
      expect(lines[24]).toBe('24h,2010-11-27T20:00:00,3.4')
    })

    it('ForecastHistoryPage hides Export CSV on detail failure and exports only the selected run', async () => {
      const summary1: ForecastRunSummary = {
        run_id: 'run11111-0000-0000-0000-000000000001',
        model_name: 'GradientBoosting',
        forecast_origin: '2010-11-26T20:00:00',
        horizon_count: 24,
        inference_time_ms: 12.1,
        source: 'api',
        created_at: '2026-12-10T10:00:00Z',
      }
      const summary2: ForecastRunSummary = {
        run_id: 'run22222-0000-0000-0000-000000000002',
        model_name: 'RandomForest',
        forecast_origin: '2010-11-25T18:00:00',
        horizon_count: 24,
        inference_time_ms: 25.0,
        source: 'api',
        created_at: '2026-12-10T09:00:00Z',
      }
      const detail1: ForecastRunResponse = {
        ...summary1,
        is_selected_default: true,
        points: make24Points('2010-11-26T20:00:00', 1.0),
      }
      const detail2: ForecastRunResponse = {
        ...summary2,
        is_selected_default: false,
        points: make24Points('2010-11-25T18:00:00', 5.0),
      }

      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 2,
        limit: 10,
        offset: 0,
        items: [summary1, summary2],
      })
      vi.spyOn(powerpulseApi, 'getForecastRun')
        .mockResolvedValueOnce(detail1)
        .mockRejectedValueOnce(new NormalizedApiError('Detail unavailable', 'not_found', 404))
        .mockResolvedValueOnce(detail2)

      const user = userEvent.setup()
      renderWithoutAuth(
        ['/history'],
        <Routes>
          <Route path="/history" element={<ForecastHistoryPage />} />
        </Routes>
      )

      expect(await screen.findByText(`Run ID: ${summary1.run_id}`)).toBeInTheDocument()

      // Switch to run 2 -> fails -> Export CSV must not be available
      await user.click(screen.getByText('2010-11-25 18:00').closest('button')!)
      expect(await screen.findByText('Detail unavailable')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /export csv/i })).not.toBeInTheDocument()

      // Retry loads run 2 -> Export CSV exports only run 2's points
      await user.click(screen.getByRole('button', { name: /retry/i }))
      expect(await screen.findByText(`Run ID: ${summary2.run_id}`)).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /export csv/i }))
      expect(lastDownloadName).toBe('powerpulse-forecast-randomforest-2010-11-25-18-00-run22222.csv')
      const csvText = await readBlobText(createdBlobs[0])
      const lines = csvText.split('\r\n')
      expect(lines).toHaveLength(25)
      expect(lines[0]).toBe('horizon,target_hour,predicted_energy_kwh')
      expect(lines[1]).toBe('1h,2010-11-25T19:00:00,5.1')
    })

    it('ConsumptionAnalyticsPage exports only currently loaded rows and disables on empty results', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(SAMPLE_OBS_1)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory')
        .mockResolvedValueOnce({
          total: 500,
          limit: 168,
          offset: 0,
          start: '2010-11-19T20:00:00',
          end: '2010-11-26T19:00:00',
          items: [SAMPLE_OBS_1, SAMPLE_OBS_INVALID],
        })
        .mockResolvedValueOnce({
          total: 0,
          limit: 168,
          offset: 0,
          start: '2010-11-19T20:00:00',
          end: '2010-11-26T19:00:00',
          items: [],
        })

      const user = userEvent.setup()
      renderWithoutAuth(
        ['/consumption'],
        <Routes>
          <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
        </Routes>
      )

      const exportBtn = await screen.findByRole('button', { name: /export csv/i })
      expect(exportBtn).toBeEnabled()

      // Edit Start Timestamp without clicking Apply; filename must still reflect applied query
      fireEvent.change(screen.getByLabelText('Start Timestamp'), {
        target: { value: '2010-01-01T00:00' },
      })

      await user.click(exportBtn)

      expect(lastDownloadName).toBe(
        'powerpulse-consumption-2010-11-19-20-00_to_2010-11-26-19-00-offset-0.csv'
      )
      const csvText = await readBlobText(createdBlobs[0])
      const lines = csvText.split('\r\n')
      expect(lines).toHaveLength(3)
      expect(lines[0]).toBe(
        'timestamp,energy_kwh,valid_minutes,expected_minutes,coverage_pct,is_valid,data_split'
      )
      expect(lines[1]).toBe('2010-11-26T19:00:00,1.2345,60,60,100,true,test')
      expect(lines[2]).toBe('2010-11-26T20:00:00,,15,60,25,false,test')

      // When active filter yields 0 records, Export CSV is disabled
      await user.click(screen.getByRole('button', { name: /apply/i }))
      expect(
        await screen.findByText('No consumption records match the selected date range.')
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /export csv/i })).toBeDisabled()
    })
  })

  describe('Feature 2 — AdminUsersPage System Readiness UI', () => {
    it('renders loading, ready state, manual refresh, duplicate-refresh guard, unavailable states, and unexpected fields safely', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })
      vi.spyOn(powerpulseApi, 'getAdminUsers').mockResolvedValue({
        total: 1,
        items: [ADMIN_USER],
      })

      let resolveInitialHealth!: (val: ReadyHealthResponse) => void
      const initialHealthPromise = new Promise<ReadyHealthResponse>((resolve) => {
        resolveInitialHealth = resolve
      })

      let resolveRefreshHealth!: (val: ReadyHealthResponse) => void
      const refreshHealthPromise = new Promise<ReadyHealthResponse>((resolve) => {
        resolveRefreshHealth = resolve
      })

      const healthSpy = vi
        .spyOn(powerpulseApi, 'getHealthReady')
        // 1. Initial load (deferred to verify loading state)
        .mockReturnValueOnce(initialHealthPromise)
        // 2. Manual refresh (deferred to verify duplicate-refresh guard)
        .mockReturnValueOnce(refreshHealthPromise)
        // 3. Request failure (HTTP 503 / network)
        .mockRejectedValueOnce(new NormalizedApiError('Health check timed out', 'http_error', 503))
        // 4. Unexpected / missing fields
        .mockResolvedValueOnce({ status: 'degraded' } as unknown as ReadyHealthResponse)

      const user = userEvent.setup()
      renderWithAuth(
        ['/admin/users'],
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      )

      // Initial loading state
      expect(await screen.findByText('Checking system readiness...')).toBeInTheDocument()
      const refreshBtn = screen.getByRole('button', { name: 'Refresh system readiness' })
      expect(refreshBtn).toBeDisabled()

      // Resolve ready response
      resolveInitialHealth({
        status: 'ready',
        database_connected: true,
        models_ready: true,
        gb_loaded_count: 24,
        rf_cached_count: 2,
        rf_cache_max_size: 3,
        supported_models: ['GradientBoosting', 'RandomForest'],
      })

      expect(await screen.findByText('Ready')).toBeInTheDocument()
      expect(screen.getByText('Connected')).toBeInTheDocument()
      expect(screen.getByText('24 loaded')).toBeInTheDocument()
      expect(screen.getByText('2 / 3 cached')).toBeInTheDocument()
      expect(refreshBtn).toBeEnabled()

      // Manual refresh + duplicate-click prevention while in-flight
      await user.click(refreshBtn)
      expect(refreshBtn).toBeDisabled()
      await user.click(refreshBtn)
      expect(healthSpy).toHaveBeenCalledTimes(2)

      // Resolve with PostgreSQL unavailable
      resolveRefreshHealth({
        status: 'unavailable',
        database_connected: false,
        models_ready: true,
        gb_loaded_count: 24,
        rf_cached_count: 0,
        rf_cache_max_size: 3,
        supported_models: ['GradientBoosting', 'RandomForest'],
      })

      const unavailBadges = await screen.findAllByText('Unavailable')
      expect(unavailBadges).toHaveLength(2) // API Readiness + PostgreSQL
      expect(screen.getByText('0 / 3 cached')).toBeInTheDocument()

      // Request failure clears stale metrics and shows System Readiness Unavailable banner
      await user.click(screen.getByRole('button', { name: 'Refresh system readiness' }))
      expect(await screen.findByText('System Readiness Unavailable')).toBeInTheDocument()
      expect(screen.getByText('Health check timed out')).toBeInTheDocument()
      expect(screen.queryByText('24 loaded')).not.toBeInTheDocument()

      // Missing/unexpected fields render safe fallbacks
      await user.click(screen.getByRole('button', { name: 'Refresh system readiness' }))
      expect(await screen.findByText('Unknown')).toBeInTheDocument()
      expect(screen.getByText('Unavailable')).toBeInTheDocument()
      expect(screen.getAllByText('—')).toHaveLength(2)
      expect(healthSpy).toHaveBeenCalledTimes(4)
    })
  })
})
