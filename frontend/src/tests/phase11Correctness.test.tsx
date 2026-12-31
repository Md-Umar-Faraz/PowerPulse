import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { ForecastHistoryPage } from '../pages/ForecastHistoryPage'
import { OverviewPage } from '../pages/OverviewPage'
import { EnergyForecastPage } from '../pages/EnergyForecastPage'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError, setAccessToken } from '../api/client'
import { addHoursNaive, formatKwh } from '../utils/format'
import type {
  ConsumptionRecord,
  ForecastPointResponse,
  ForecastRunListResponse,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelsInfoResponse,
  UserResponse,
} from '../types/api'

function SearchProbe() {
  const { search } = useLocation()
  return <div data-testid="router-search">{search}</div>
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

const SAMPLE_USER: UserResponse = {
  id: 'user-p11',
  email: 'p11@powerpulse.local',
  full_name: 'Audit Tester',
  role: 'user',
  is_active: true,
  created_at: '2026-12-10T00:00:00Z',
}

const OBS_1: ConsumptionRecord = {
  timestamp: '2010-11-26T19:00:00',
  energy_kwh: 1.25,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const OBS_2: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: 1.75,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const SAMPLE_MODELS_INFO: ModelsInfoResponse = {
  selected_model: 'GradientBoosting',
  supported_models: ['GradientBoosting', 'RandomForest'],
  supported_horizons: Array.from({ length: 24 }, (_, idx) => idx + 1),
  models: [
    {
      model_name: 'GradientBoosting',
      is_selected: true,
      supported_horizons: Array.from({ length: 24 }, (_, idx) => idx + 1),
      sample_horizon_metadata: {
        horizon_hours: 1,
        horizon: '1h',
        model_type: 'GradientBoostingRegressor',
        feature_names: ['lag_1h', 'lag_24h', 'lag_168h'],
        val_mae: 0.312,
        val_rmse: 0.451,
        test_mae: 0.301,
        test_rmse: 0.44,
        hyperparameters: { n_estimators: 200 },
      },
    },
  ],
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

function makeSummary(
  runId: string,
  modelName: 'GradientBoosting' | 'RandomForest',
  originIso: string
): ForecastRunSummary {
  return {
    run_id: runId,
    model_name: modelName,
    forecast_origin: originIso,
    horizon_count: 24,
    inference_time_ms: modelName === 'GradientBoosting' ? 14.2 : 27.8,
    source: 'api',
    created_at: '2026-12-10T10:00:00Z',
  }
}

function makeRunDetail(summary: ForecastRunSummary, baseValue = 1.0): ForecastRunResponse {
  return {
    ...summary,
    is_selected_default: summary.model_name === 'GradientBoosting',
    points: make24Points(summary.forecast_origin, baseValue),
  }
}

describe('Phase 11.2 — Frontend Correctness Fixes', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    localStorage.clear()
  })

  afterEach(() => {
    setAccessToken(null)
    cleanup()
  })

  describe('Fix 1 — ForecastHistoryPage stale detail & selection state', () => {
    const GB_RUN_1 = makeSummary('run-gb-1', 'GradientBoosting', '2010-11-26T20:00:00')
    const RF_RUN_2 = makeSummary('run-rf-2', 'RandomForest', '2010-11-25T18:00:00')
    const GB_PAGE2_RUN_11 = makeSummary('run-gb-11', 'GradientBoosting', '2010-11-20T10:00:00')
    const DEEP_RUN_99 = makeSummary('run-deep-99', 'GradientBoosting', '2010-10-01T12:00:00')

    it('clears stale run details when detail request fails and restores on retry', async () => {
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 2,
        limit: 10,
        offset: 0,
        items: [GB_RUN_1, RF_RUN_2],
      })
      const runSpy = vi
        .spyOn(powerpulseApi, 'getForecastRun')
        .mockResolvedValueOnce(makeRunDetail(GB_RUN_1, 1.0))
        .mockRejectedValueOnce(new NormalizedApiError('Detail fetch failed', 'server_error', 500))
        .mockResolvedValueOnce(makeRunDetail(RF_RUN_2, 2.0))

      const user = userEvent.setup()
      renderWithoutAuth(
        ['/history'],
        <Routes>
          <Route path="/history" element={<ForecastHistoryPage />} />
        </Routes>
      )

      expect(await screen.findByText('Run ID: run-gb-1')).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(25)

      await user.click(screen.getByText('2010-11-25 18:00').closest('button')!)

      // Stale detail (Run ID & previous table rows) must be cleared when detail request fails
      expect(await screen.findByText('Detail fetch failed')).toBeInTheDocument()
      expect(screen.queryByText('Run ID: run-gb-1')).not.toBeInTheDocument()
      expect(screen.queryAllByRole('row')).toHaveLength(0)

      // Retry restores the failed selection cleanly
      await user.click(screen.getByRole('button', { name: /retry/i }))
      expect(await screen.findByText('Run ID: run-rf-2')).toBeInTheDocument()
      expect(screen.queryByText('Detail fetch failed')).not.toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(25)
      expect(runSpy).toHaveBeenCalledTimes(3)
    })

    it('synchronizes selected run and ?run= on model filter, pagination, empty results, and rapid changes', async () => {
      let resolveSlowFilter!: (val: ForecastRunListResponse) => void
      const slowFilterPromise = new Promise<ForecastRunListResponse>((resolve) => {
        resolveSlowFilter = resolve
      })

      const historySpy = vi
        .spyOn(powerpulseApi, 'getForecastHistory')
        // 1. Initial load -> [GB_RUN_1, RF_RUN_2], total 15
        .mockResolvedValueOnce({
          total: 15,
          limit: 10,
          offset: 0,
          items: [GB_RUN_1, RF_RUN_2],
        })
        // 2. Slow RandomForest filter response (will resolve AFTER newer GradientBoosting filter!)
        .mockReturnValueOnce(slowFilterPromise)
        // 3. Newer GradientBoosting filter -> [GB_RUN_1], total 15
        .mockResolvedValueOnce({
          total: 15,
          limit: 10,
          offset: 0,
          items: [GB_RUN_1],
        })
        // 4. Pagination Next page (offset 10) -> [GB_PAGE2_RUN_11]
        .mockResolvedValueOnce({
          total: 15,
          limit: 10,
          offset: 10,
          items: [GB_PAGE2_RUN_11],
        })
        // 5. Filter to RandomForest returning empty -> []
        .mockResolvedValueOnce({
          total: 0,
          limit: 10,
          offset: 0,
          items: [],
        })

      const runSpy = vi
        .spyOn(powerpulseApi, 'getForecastRun')
        .mockImplementation(async (runId) => {
          if (runId === RF_RUN_2.run_id) return makeRunDetail(RF_RUN_2, 2.0)
          if (runId === GB_PAGE2_RUN_11.run_id) return makeRunDetail(GB_PAGE2_RUN_11, 3.0)
          return makeRunDetail(GB_RUN_1, 1.0)
        })

      const user = userEvent.setup()
      renderWithoutAuth(
        ['/history'],
        <Routes>
          <Route
            path="/history"
            element={
              <>
                <SearchProbe />
                <ForecastHistoryPage />
              </>
            }
          />
        </Routes>
      )

      expect(await screen.findByText('Run ID: run-gb-1')).toBeInTheDocument()

      // Explicitly select RF_RUN_2 so ?run=run-rf-2 is in URL
      await user.click(screen.getByText('2010-11-25 18:00').closest('button')!)
      expect(await screen.findByText('Run ID: run-rf-2')).toBeInTheDocument()
      expect(screen.getByTestId('router-search')).toHaveTextContent('?run=run-rf-2')

      // Rapid filter change: first pick RandomForest (slow), then immediately pick GradientBoosting (fast)
      const filterSelect = screen.getByLabelText('Filter forecast runs by model')
      await user.selectOptions(filterSelect, 'RandomForest')
      await user.selectOptions(filterSelect, 'GradientBoosting')

      // Newer GradientBoosting response omits RF_RUN_2, so selection + URL sync to GB_RUN_1
      expect(await screen.findByText('Run ID: run-gb-1')).toBeInTheDocument()
      expect(screen.getByTestId('router-search')).toHaveTextContent('?run=run-gb-1')

      // Resolving older slow RandomForest response must NOT overwrite newer GradientBoosting state
      resolveSlowFilter({
        total: 1,
        limit: 10,
        offset: 0,
        items: [RF_RUN_2],
      })
      await waitFor(() => {
        expect(screen.getByText('Run ID: run-gb-1')).toBeInTheDocument()
        expect(screen.queryByText('Run ID: run-rf-2')).not.toBeInTheDocument()
      })

      // Pagination Next page returns [GB_PAGE2_RUN_11]; stale GB_RUN_1 is replaced
      await user.click(screen.getByRole('button', { name: 'Next page' }))
      expect(await screen.findByText('Run ID: run-gb-11')).toBeInTheDocument()
      expect(screen.getByTestId('router-search')).toHaveTextContent('?run=run-gb-11')
      expect(runSpy).toHaveBeenCalledWith('run-gb-11')

      // Empty filtered result clears detail & ?run= and shows empty states
      await user.selectOptions(filterSelect, 'RandomForest')
      expect(await screen.findByText('No forecast runs found.')).toBeInTheDocument()
      expect(
        screen.getByText('Select a forecast run from the list to inspect its 24 predictions.')
      ).toBeInTheDocument()
      expect(screen.queryByText('Run ID: run-gb-11')).not.toBeInTheDocument()
      expect(screen.getByTestId('router-search')).toHaveTextContent('')
      expect(historySpy).toHaveBeenCalledTimes(5)
    })

    it('preserves a valid deep-linked ?run= even when absent from page 1 results', async () => {
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValueOnce({
        total: 25,
        limit: 10,
        offset: 0,
        items: [GB_RUN_1, RF_RUN_2],
      })
      const runSpy = vi
        .spyOn(powerpulseApi, 'getForecastRun')
        .mockResolvedValueOnce(makeRunDetail(DEEP_RUN_99, 1.5))

      renderWithoutAuth(
        ['/history?run=run-deep-99'],
        <Routes>
          <Route
            path="/history"
            element={
              <>
                <SearchProbe />
                <ForecastHistoryPage />
              </>
            }
          />
        </Routes>
      )

      expect(await screen.findByText('Run ID: run-deep-99')).toBeInTheDocument()
      expect(screen.getByTestId('router-search')).toHaveTextContent('?run=run-deep-99')
      expect(runSpy).toHaveBeenCalledTimes(1)
      expect(runSpy).toHaveBeenCalledWith('run-deep-99')
    })
  })

  describe('Fix 2 — OverviewPage public/authenticated isolation', () => {
    it('renders public analytics and non-blocking forecast warning with retry when authenticated forecast history fails', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: SAMPLE_USER,
      })
      const latestSpy = vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 2,
        limit: 168,
        offset: 0,
        start: '2010-11-19T21:00:00',
        end: '2010-11-26T20:00:00',
        items: [OBS_1, OBS_2],
      })

      const runSummary = makeSummary('ov-retry-1', 'GradientBoosting', '2010-11-26T20:00:00')
      const runDetail = makeRunDetail(runSummary, 1.0)

      const fcHistorySpy = vi
        .spyOn(powerpulseApi, 'getForecastHistory')
        .mockRejectedValueOnce(new NormalizedApiError('Forecast service busy', 'service_unavailable', 503))
        .mockResolvedValueOnce({
          total: 1,
          limit: 5,
          offset: 0,
          items: [runSummary],
        })
      const fcRunSpy = vi.spyOn(powerpulseApi, 'getForecastRun').mockResolvedValue(runDetail)

      const user = userEvent.setup()
      renderWithAuth(
        ['/'],
        <Routes>
          <Route path="/" element={<OverviewPage />} />
        </Routes>
      )

      // Public KPIs and chart still render cleanly
      expect(await screen.findByText('Latest Historical Observation')).toBeInTheDocument()
      expect(screen.getByText('1.750 kWh')).toBeInTheDocument()
      expect(screen.getByRole('figure', { name: 'Historical energy consumption chart' })).toBeInTheDocument()
      expect(screen.getByText('Forecast summary unavailable')).toBeInTheDocument()

      // Non-blocking warning shown inside forecast section + empty table clarifies failure
      expect(screen.getByText('Forecast Data Unavailable')).toBeInTheDocument()
      expect(screen.getByText('Forecast service busy')).toBeInTheDocument()
      expect(screen.getByText('Recent forecast runs are currently unavailable.')).toBeInTheDocument()

      // Clicking forecast retry fetches ONLY forecast endpoints without re-fetching public data
      await user.click(screen.getByRole('button', { name: /retry/i }))
      expect(await screen.findByText('Latest run: 24 horizons')).toBeInTheDocument()
      expect(screen.queryByText('Forecast Data Unavailable')).not.toBeInTheDocument()
      expect(fcHistorySpy).toHaveBeenCalledTimes(2)
      expect(fcRunSpy).toHaveBeenCalledWith('ov-retry-1')
      expect(latestSpy).toHaveBeenCalledTimes(1)
    })

    it('renders public analytics and recent runs list when getForecastRun detail fails', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: SAMPLE_USER,
      })
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 1,
        limit: 168,
        offset: 0,
        start: null,
        end: null,
        items: [OBS_2],
      })

      const runSummary = makeSummary('ov-detail-fail', 'GradientBoosting', '2010-11-26T20:00:00')
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 1,
        limit: 5,
        offset: 0,
        items: [runSummary],
      })
      vi.spyOn(powerpulseApi, 'getForecastRun').mockRejectedValueOnce(
        new NormalizedApiError('Detail record unavailable', 'not_found', 404)
      )

      renderWithAuth(
        ['/'],
        <Routes>
          <Route path="/" element={<OverviewPage />} />
        </Routes>
      )

      expect(await screen.findByText('Latest Historical Observation')).toBeInTheDocument()
      expect(screen.getByText('Detail record unavailable')).toBeInTheDocument()
      // Recent runs table remains intact because getForecastHistory succeeded
      expect(screen.getByRole('link', { name: 'Details' })).toHaveAttribute(
        'href',
        '/history?run=ov-detail-fail'
      )
    })

    it('renders page-level error when public consumption fails and avoids protected requests for guests', async () => {
      // Guest user: refresh fails (unauthenticated)
      vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(
        new NormalizedApiError('No active session', 'missing_refresh_token', 401)
      )
      const latestSpy = vi
        .spyOn(powerpulseApi, 'getConsumptionLatest')
        .mockRejectedValueOnce(new NormalizedApiError('Database offline', 'database_unavailable', 503))
        .mockResolvedValueOnce(OBS_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 1,
        limit: 168,
        offset: 0,
        start: null,
        end: null,
        items: [OBS_2],
      })
      const fcHistorySpy = vi.spyOn(powerpulseApi, 'getForecastHistory')
      const fcRunSpy = vi.spyOn(powerpulseApi, 'getForecastRun')

      const user = userEvent.setup()
      renderWithAuth(
        ['/'],
        <Routes>
          <Route path="/" element={<OverviewPage />} />
        </Routes>
      )

      expect(await screen.findByText('Database offline')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /retry/i }))

      expect(await screen.findByText('Latest Historical Observation')).toBeInTheDocument()
      expect(screen.getByText('Authentication required for 24h ML forecasting')).toBeInTheDocument()
      expect(latestSpy).toHaveBeenCalledTimes(2)
      expect(fcHistorySpy).not.toHaveBeenCalled()
      expect(fcRunSpy).not.toHaveBeenCalled()
    })
  })

  describe('Fix 3 — EnergyForecastPage preset validation state & submission guards', () => {
    it('clears stale validationError when clicking a preset, disables controls during generation, and prevents duplicate submissions', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      let resolveDeferred!: (val: ForecastRunResponse) => void
      const deferredRun = new Promise<ForecastRunResponse>((resolve) => {
        resolveDeferred = resolve
      })

      const runSummary = makeSummary('run-preset-1', 'GradientBoosting', '2010-08-15T12:00:00')
      const expectedRun = makeRunDetail(runSummary, 1.2)
      const generateSpy = vi
        .spyOn(powerpulseApi, 'generateForecast')
        .mockReturnValueOnce(deferredRun)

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

      const originInput = screen.getByLabelText(/forecast origin/i) as HTMLInputElement
      const modelSelect = screen.getByLabelText('ML Model Family') as HTMLSelectElement
      const submitBtn = screen.getByRole('button', { name: /generate forecast/i })
      const presetBtn = screen.getByRole('button', { name: /Test Split Mid \(2010-08-15 12:00\)/i })

      // Trigger validation error with empty input
      fireEvent.change(originInput, { target: { value: '' } })
      await user.click(submitBtn)
      expect(await screen.findByText('Please enter a forecast origin timestamp.')).toBeInTheDocument()
      expect(originInput).toHaveAttribute('aria-invalid', 'true')
      expect(generateSpy).not.toHaveBeenCalled()

      // Clicking a preset clears validationError and updates input value cleanly
      await user.click(presetBtn)
      expect(originInput.value).toBe('2010-08-15T12:00')
      expect(screen.queryByText('Please enter a forecast origin timestamp.')).not.toBeInTheDocument()
      expect(originInput).not.toHaveAttribute('aria-invalid')

      // Submitting starts generation, disables form controls, and ignores duplicate submit attempts
      await user.click(submitBtn)
      const generatingBtn = await screen.findByRole('button', { name: /generating 24h forecast/i })
      expect(originInput).toBeDisabled()
      expect(modelSelect).toBeDisabled()
      expect(presetBtn).toBeDisabled()
      expect(generatingBtn).toBeDisabled()

      const form = originInput.closest('form')!
      fireEvent.submit(form)
      fireEvent.submit(form)
      expect(generateSpy).toHaveBeenCalledTimes(1)
      expect(generateSpy).toHaveBeenCalledWith(
        {
          forecast_origin: '2010-08-15T12:00:00',
          model: 'auto',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )

      resolveDeferred(expectedRun)

      expect(await screen.findByText('run-preset-1')).toBeInTheDocument()
      expect(originInput).not.toBeDisabled()
      expect(modelSelect).not.toBeDisabled()
      expect(presetBtn).not.toBeDisabled()
      expect(formatKwh(expectedRun.points.reduce((a, b) => a + b.predicted_energy_kwh, 0), 2)).toBeTruthy()
    })
  })
})
