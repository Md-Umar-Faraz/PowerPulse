import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { ForecastHistoryPage } from '../pages/ForecastHistoryPage'
import { EnergyForecastPage } from '../pages/EnergyForecastPage'
import { ConsumptionAnalyticsPage } from '../pages/ConsumptionAnalyticsPage'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import type {
  ConsumptionRecord,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelsInfoResponse,
} from '../types/api'

function renderPage(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </ThemeProvider>
  )
}

const SAMPLE_RUN_1: ForecastRunSummary = {
  run_id: 'run-1',
  model_name: 'GradientBoosting',
  forecast_origin: '2010-11-26T20:00:00',
  horizon_count: 24,
  inference_time_ms: 18.2,
  source: 'api',
  created_at: '2026-12-09T10:00:00Z',
}

const SAMPLE_RUN_2: ForecastRunSummary = {
  run_id: 'run-2',
  model_name: 'RandomForest',
  forecast_origin: '2010-11-25T20:00:00',
  horizon_count: 24,
  inference_time_ms: 24.5,
  source: 'api',
  created_at: '2026-12-09T09:00:00Z',
}

function makeRunDetail(summary: ForecastRunSummary): ForecastRunResponse {
  return {
    ...summary,
    is_selected_default: summary.model_name === 'GradientBoosting',
    points: [
      {
        horizon_hours: 1,
        horizon: '1h',
        target_hour: '2010-11-26T21:00:00',
        predicted_energy_kwh: 1.2345,
      },
    ],
  }
}

const SAMPLE_LATEST_OBS: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: 1.45,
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
  models: [],
}

describe('Stage 1: ForecastHistoryPage, EnergyForecastPage, ConsumptionAnalyticsPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('ForecastHistoryPage: loads list exactly once without ?run=, auto-selects first run, and supports ?run=, filtering, and pagination', async () => {
    const historySpy = vi
      .spyOn(powerpulseApi, 'getForecastHistory')
      .mockResolvedValue({
        total: 12,
        limit: 10,
        offset: 0,
        items: [SAMPLE_RUN_1, SAMPLE_RUN_2],
      })
    const runSpy = vi
      .spyOn(powerpulseApi, 'getForecastRun')
      .mockImplementation(async (runId) =>
        makeRunDetail(runId === 'run-2' ? SAMPLE_RUN_2 : SAMPLE_RUN_1)
      )

    const user = userEvent.setup()
    renderPage(
      ['/history'],
      <Routes>
        <Route path="/history" element={<ForecastHistoryPage />} />
      </Routes>
    )

    expect(await screen.findByText('Run ID: run-1')).toBeInTheDocument()
    // Regression check: auto-selecting run-1 must NOT trigger a second getForecastHistory call
    expect(historySpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledWith('run-1')

    // Model filter triggers one updated list request
    const filterSelect = screen.getByRole('combobox')
    await user.selectOptions(filterSelect, 'RandomForest')
    await waitFor(() => {
      expect(historySpy).toHaveBeenCalledWith({ model: 'RandomForest', limit: 10, offset: 0 })
    })

    // Pagination Next button triggers offset=10
    const buttons = screen.getAllByRole('button')
    const nextBtn = buttons[buttons.length - 1]
    await user.click(nextBtn)
    await waitFor(() => {
      expect(historySpy).toHaveBeenCalledWith({ model: 'RandomForest', limit: 10, offset: 10 })
    })
  })

  it('ForecastHistoryPage: preserves ?run= deep-link selection without double-fetching', async () => {
    const historySpy = vi
      .spyOn(powerpulseApi, 'getForecastHistory')
      .mockResolvedValue({
        total: 2,
        limit: 10,
        offset: 0,
        items: [SAMPLE_RUN_1, SAMPLE_RUN_2],
      })
    const runSpy = vi
      .spyOn(powerpulseApi, 'getForecastRun')
      .mockResolvedValue(makeRunDetail(SAMPLE_RUN_2))

    renderPage(
      ['/history?run=run-2'],
      <Routes>
        <Route path="/history" element={<ForecastHistoryPage />} />
      </Routes>
    )

    expect(await screen.findByText('Run ID: run-2')).toBeInTheDocument()
    expect(historySpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(runSpy).toHaveBeenCalledWith('run-2')
  })

  it('EnergyForecastPage: validates empty/invalid origin and surfaces non-blocking initial load errors with retry', async () => {
    const latestSpy = vi
      .spyOn(powerpulseApi, 'getConsumptionLatest')
      .mockRejectedValueOnce(new NormalizedApiError('Backend temporarily unavailable', 'service_unavailable', 503))
      .mockResolvedValueOnce(SAMPLE_LATEST_OBS)
    vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
    vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
      total: 0,
      limit: 1,
      offset: 0,
      items: [],
    })
    const generateSpy = vi.spyOn(powerpulseApi, 'generateForecast')

    const user = userEvent.setup()
    renderPage(
      ['/forecast'],
      <Routes>
        <Route path="/forecast" element={<EnergyForecastPage />} />
      </Routes>
    )

    // Initial load failure is surfaced non-blockingly with Retry
    expect(await screen.findByText('Initial Data Load Warning')).toBeInTheDocument()
    expect(screen.getByText('Backend temporarily unavailable')).toBeInTheDocument()

    // Empty origin validation blocks API call
    const originInput = screen.getByLabelText(/forecast origin/i)
    fireEvent.change(originInput, { target: { value: '' } })
    await user.click(screen.getByRole('button', { name: /generate forecast/i }))
    expect(await screen.findByText('Please enter a forecast origin timestamp.')).toBeInTheDocument()
    expect(generateSpy).not.toHaveBeenCalled()

    // Invalid calendar timestamp blocks API call (simulate text fallback where invalid string reaches React state)
    originInput.setAttribute('type', 'text')
    fireEvent.change(originInput, { target: { value: '2010-02-30T12:00' } })
    await user.click(screen.getByRole('button', { name: /generate forecast/i }))
    expect(
      await screen.findByText('Please enter a valid forecast origin timestamp (YYYY-MM-DDTHH:MM).')
    ).toBeInTheDocument()
    expect(generateSpy).not.toHaveBeenCalled()

    // Retry clears initial load error and succeeds
    await user.click(screen.getByRole('button', { name: /retry/i }))
    await waitFor(() => {
      expect(latestSpy).toHaveBeenCalledTimes(2)
      expect(screen.queryByText('Initial Data Load Warning')).not.toBeInTheDocument()
    })
  })

  it('ConsumptionAnalyticsPage: rejects start > end and invalid timestamps, and submits valid ranges', async () => {
    vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(SAMPLE_LATEST_OBS)
    const historySpy = vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
      total: 1,
      limit: 168,
      offset: 0,
      start: '2010-11-19T21:00:00',
      end: '2010-11-26T20:00:00',
      items: [SAMPLE_LATEST_OBS],
    })

    const user = userEvent.setup()
    renderPage(
      ['/consumption'],
      <Routes>
        <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
      </Routes>
    )

    await waitFor(() => expect(historySpy).toHaveBeenCalledTimes(1))

    const startInput = screen.getByLabelText(/start timestamp/i)
    const endInput = screen.getByLabelText(/end timestamp/i)

    // Start later than end
    fireEvent.change(startInput, { target: { value: '2010-11-26T22:00' } })
    fireEvent.change(endInput, { target: { value: '2010-11-26T20:00' } })
    await user.click(screen.getByRole('button', { name: /apply/i }))
    expect(
      await screen.findByText('Start timestamp cannot be later than end timestamp.')
    ).toBeInTheDocument()
    expect(historySpy).toHaveBeenCalledTimes(1)

    // Invalid timestamp (simulate text fallback so invalid string reaches React state)
    startInput.setAttribute('type', 'text')
    fireEvent.change(startInput, { target: { value: '2010-13-01T00:00' } })
    await user.click(screen.getByRole('button', { name: /apply/i }))
    expect(
      await screen.findByText('Start timestamp must be a valid date and time (YYYY-MM-DDTHH:MM).')
    ).toBeInTheDocument()
    expect(historySpy).toHaveBeenCalledTimes(1)

    // Valid range submits
    fireEvent.change(startInput, { target: { value: '2010-11-20T00:00' } })
    fireEvent.change(endInput, { target: { value: '2010-11-26T20:00' } })
    await user.click(screen.getByRole('button', { name: /apply/i }))
    await waitFor(() => {
      expect(historySpy).toHaveBeenCalledTimes(2)
      expect(historySpy).toHaveBeenLastCalledWith({
        start: '2010-11-20T00:00:00',
        end: '2010-11-26T20:00:00',
        include_invalid: false,
        limit: 168,
        offset: 0,
      })
    })
  })
})
