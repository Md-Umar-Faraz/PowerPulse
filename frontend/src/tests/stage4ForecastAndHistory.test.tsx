import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { EnergyForecastPage } from '../pages/EnergyForecastPage'
import { ModelPerformancePage } from '../pages/ModelPerformancePage'
import { ForecastHistoryPage } from '../pages/ForecastHistoryPage'
import { powerpulseApi } from '../api/powerpulse'
import { FORECAST_REQUEST_TIMEOUT_MS, NormalizedApiError } from '../api/client'
import { addHoursNaive, formatKwh, formatUtcTimestamp } from '../utils/format'
import type {
  ConsumptionRecord,
  ForecastPointResponse,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelEvaluationItem,
  ModelEvaluationsResponse,
  ModelsInfoResponse,
} from '../types/api'

function renderWithRouter(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </ThemeProvider>
  )
}

function SearchProbe() {
  const { search } = useLocation()
  return <div data-testid="router-search">{search}</div>
}

const LATEST_OBS: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: 1.45,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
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

function makeForecastRun(
  runId: string,
  modelName: 'GradientBoosting' | 'RandomForest',
  originIso: string,
  baseValue = 1.0
): ForecastRunResponse {
  return {
    run_id: runId,
    model_name: modelName,
    is_selected_default: modelName === 'GradientBoosting',
    forecast_origin: originIso,
    horizon_count: 24,
    inference_time_ms: modelName === 'GradientBoosting' ? 15.4 : 28.9,
    source: 'api',
    created_at: '2026-12-09T12:00:00Z',
    points: make24Points(originIso, baseValue),
  }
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
        val_mae: 0.3123,
        val_rmse: 0.4512,
        test_mae: 0.3011,
        test_rmse: 0.4402,
        hyperparameters: { n_estimators: 200, max_depth: 4 },
      },
    },
    {
      model_name: 'RandomForest',
      is_selected: false,
      supported_horizons: Array.from({ length: 24 }, (_, idx) => idx + 1),
      sample_horizon_metadata: {
        horizon_hours: 1,
        horizon: '1h',
        model_type: 'RandomForestRegressor',
        feature_names: ['lag_1h', 'lag_24h', 'lag_168h'],
        val_mae: 0.3489,
        val_rmse: 0.489,
        test_mae: 0.3395,
        test_rmse: 0.4781,
        hyperparameters: { n_estimators: 150, max_depth: 12 },
      },
    },
  ],
}

function makeEvalRow(modelName: 'GradientBoosting' | 'RandomForest', h: number): ModelEvaluationItem {
  const offset = modelName === 'GradientBoosting' ? 0 : 0.04
  return {
    model_name: modelName,
    horizon_hours: h,
    val_mae: Number((0.31 + offset + h * 0.002).toFixed(4)),
    val_rmse: Number((0.45 + offset + h * 0.002).toFixed(4)),
    val_samples: 5000,
    test_mae: Number((0.3 + offset + h * 0.002).toFixed(4)),
    test_rmse: Number((0.44 + offset + h * 0.002).toFixed(4)),
    test_samples: 5000,
    peak_mae: Number((0.48 + offset + h * 0.003).toFixed(4)),
    peak_rmse: Number((0.62 + offset + h * 0.003).toFixed(4)),
    peak_samples: 1500,
    baseline_test_mae: 0.61,
    baseline_test_rmse: 0.88,
    improvement_mae_pct: modelName === 'GradientBoosting' ? 47.5 : 41.2,
    improvement_rmse_pct: modelName === 'GradientBoosting' ? 46.8 : 40.5,
  }
}

const SAMPLE_EVALUATIONS: ModelEvaluationsResponse = {
  selected_model: 'GradientBoosting',
  summaries: [
    {
      model_name: 'GradientBoosting',
      overall_test_mae: 0.325,
      overall_test_rmse: 0.465,
      overall_val_mae: 0.335,
      overall_val_rmse: 0.475,
      peak_test_mae: 0.515,
      peak_test_rmse: 0.655,
      avg_improvement_mae_pct: 47.5,
      avg_improvement_rmse_pct: 46.8,
      is_selected: true,
      selection_criteria: 'Lowest overall test MAE across 24 horizons',
    },
    {
      model_name: 'RandomForest',
      overall_test_mae: 0.365,
      overall_test_rmse: 0.505,
      overall_val_mae: 0.375,
      overall_val_rmse: 0.515,
      peak_test_mae: 0.555,
      peak_test_rmse: 0.695,
      avg_improvement_mae_pct: 41.2,
      avg_improvement_rmse_pct: 40.5,
      is_selected: false,
      selection_criteria: 'Ensemble baseline comparison model',
    },
  ],
  evaluations: [
    makeEvalRow('GradientBoosting', 1),
    makeEvalRow('GradientBoosting', 2),
    makeEvalRow('RandomForest', 1),
    makeEvalRow('RandomForest', 2),
  ],
}

describe('Stage 4B: Forecasting, Model Evaluations & History Regression', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  describe('Phase 1 — EnergyForecastPage', () => {
    it('generates 24-hour forecasts with Auto, GradientBoosting, and RandomForest, presets, loading state, and 24-horizon summary', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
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

      const gbAutoRun = makeForecastRun('run-auto-1', 'GradientBoosting', '2010-11-26T20:00:00', 1.0)
      const gbExplicitRun = makeForecastRun('run-gb-2', 'GradientBoosting', '2010-08-15T12:00:00', 1.5)
      const rfRun = makeForecastRun('run-rf-3', 'RandomForest', '2010-04-24T16:00:00', 2.0)

      const generateSpy = vi
        .spyOn(powerpulseApi, 'generateForecast')
        .mockReturnValueOnce(deferredRun)
        .mockResolvedValueOnce(gbExplicitRun)
        .mockResolvedValueOnce(rfRun)

      const user = userEvent.setup()
      renderWithRouter(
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

      // 1. Auto selection + loading disabled state
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      expect(generateSpy).toHaveBeenLastCalledWith(
        {
          forecast_origin: '2010-11-26T20:00:00',
          model: 'auto',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      const loadingBtn = await screen.findByRole('button', { name: /generating 24h forecast/i })
      expect(loadingBtn).toBeDisabled()

      resolveDeferred(gbAutoRun)

      // Verify all 24 points & summary stats for Auto run
      expect(await screen.findByText('run-auto-1')).toBeInTheDocument()
      expect(screen.getByText('Selected Default')).toBeInTheDocument()
      expect(screen.getByText('24 Horizons Persisted')).toBeInTheDocument()
      const totalAuto = gbAutoRun.points.reduce((acc, p) => acc + p.predicted_energy_kwh, 0)
      expect(screen.getByText(formatKwh(totalAuto, 2))).toBeInTheDocument()
      expect(screen.getByText(/Peak: 3\.400 kWh \(24h\)/i)).toBeInTheDocument()
      expect(screen.getByText(/Min: 1\.100 kWh \(1h\)/i)).toBeInTheDocument()

      const rows = screen.getAllByRole('row')
      // 1 header row + 24 horizon rows = 25
      expect(rows).toHaveLength(25)
      expect(screen.getByText('24h')).toBeInTheDocument()
      expect(screen.getByText('2010-11-27 20:00')).toBeInTheDocument()

      // 2. Preset button populates Test Split Mid + explicit GradientBoosting selection
      await user.click(screen.getByRole('button', { name: /Test Split Mid \(2010-08-15 12:00\)/i }))
      expect(originInput.value).toBe('2010-08-15T12:00')
      await user.selectOptions(modelSelect, 'GradientBoosting')
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))

      expect(await screen.findByText('run-gb-2')).toBeInTheDocument()
      expect(generateSpy).toHaveBeenLastCalledWith(
        {
          forecast_origin: '2010-08-15T12:00:00',
          model: 'GradientBoosting',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )

      // 3. Val Split End preset + RandomForest selection
      await user.click(screen.getByRole('button', { name: /Val Split End \(2010-04-24 16:00\)/i }))
      expect(originInput.value).toBe('2010-04-24T16:00')
      await user.selectOptions(modelSelect, 'RandomForest')
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))

      expect(await screen.findByText('run-rf-3')).toBeInTheDocument()
      expect(generateSpy).toHaveBeenLastCalledWith(
        {
          forecast_origin: '2010-04-24T16:00:00',
          model: 'RandomForest',
        },
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          timeoutMs: FORECAST_REQUEST_TIMEOUT_MS,
          requestId: expect.any(String),
          idempotencyKey: expect.any(String),
        })
      )
      expect(screen.getAllByRole('row')).toHaveLength(25)
    })

    it('displays HTTP 422 insufficient history errors cleanly and recovers when submitting a valid origin', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      const validRun = makeForecastRun('run-recovered', 'GradientBoosting', '2010-11-26T20:00:00', 1.2)
      const generateSpy = vi
        .spyOn(powerpulseApi, 'generateForecast')
        .mockRejectedValueOnce(
          new NormalizedApiError(
            'Insufficient contiguous history: need 168 valid hours prior to origin.',
            'insufficient_history',
            422
          )
        )
        .mockResolvedValueOnce(validRun)

      const user = userEvent.setup()
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      await user.click(await screen.findByRole('button', { name: /generate forecast/i }))
      expect(await screen.findByText('Forecast Generation Error')).toBeInTheDocument()
      expect(
        screen.getByText(/Insufficient contiguous history: need 168 valid hours prior to origin/i)
      ).toBeInTheDocument()
      expect(screen.getByText('Code: insufficient_history')).toBeInTheDocument()

      // User can resubmit and recover cleanly
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      expect(await screen.findByText('run-recovered')).toBeInTheDocument()
      expect(screen.queryByText('Forecast Generation Error')).not.toBeInTheDocument()
      expect(generateSpy).toHaveBeenCalledTimes(2)
    })

    it('supports cancelling an in-flight RandomForest forecast and surfaces 503 model_busy errors cleanly', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      vi.spyOn(powerpulseApi, 'generateForecast')
        .mockImplementationOnce(
          (_payload, opts) =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener('abort', () => {
                reject(new NormalizedApiError('Forecast request was cancelled.', 'request_cancelled'))
              })
            })
        )
        .mockRejectedValueOnce(
          new NormalizedApiError(
            'RandomForest forecasting is currently at capacity. Please retry shortly or select GradientBoosting.',
            'model_busy',
            503,
            { retry_after_seconds: 15 },
            15
          )
        )
      const cancelSpy = vi.spyOn(powerpulseApi, 'cancelForecast').mockResolvedValue({
        request_id: 'req-1',
        status: 'accepted',
        cancelled: true,
        message: 'Forecast cancellation requested.',
      })

      const user = userEvent.setup()
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const modelSelect = await screen.findByLabelText('ML Model Family')
      await user.selectOptions(modelSelect, 'RandomForest')
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))

      expect(await screen.findByText(/loads 24 ensemble trees sequentially/i)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /cancel forecast request/i }))
      expect(await screen.findByText('Code: request_cancelled')).toBeInTheDocument()
      expect(cancelSpy).toHaveBeenCalledTimes(1)

      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      expect(await screen.findByText('Code: model_busy')).toBeInTheDocument()
    })

    it('prevents duplicate submissions while generating or cancelling, distinguishes cancel outcomes, and recovers', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      const rfRun = makeForecastRun('run-after-cancel', 'RandomForest', '2010-11-26T20:00:00', 1.5)
      let resolveSecondCancel!: (val: {
        request_id: string
        status: 'already_completed'
        cancelled: boolean
        message: string
      }) => void

      const generateSpy = vi
        .spyOn(powerpulseApi, 'generateForecast')
        .mockImplementationOnce(
          (_payload, opts) =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener('abort', () => {
                reject(new NormalizedApiError('Forecast request was cancelled.', 'request_cancelled'))
              })
            })
        )
        .mockImplementationOnce(
          (_payload, opts) =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener('abort', () => {
                reject(new NormalizedApiError('Forecast request was cancelled.', 'request_cancelled'))
              })
            })
        )
        .mockResolvedValueOnce(rfRun)

      const cancelSpy = vi
        .spyOn(powerpulseApi, 'cancelForecast')
        .mockImplementationOnce(
          (requestId) =>
            new Promise((resolve) => {
              resolveSecondCancel = resolve
              expect(requestId).toBeTruthy()
            })
        )
        .mockRejectedValueOnce(new NormalizedApiError('Cancel failed', 'network_error'))

      const user = userEvent.setup()
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const modelSelect = await screen.findByLabelText('ML Model Family')
      await user.selectOptions(modelSelect, 'RandomForest')

      const submitBtn = screen.getByRole('button', { name: /generate forecast/i })
      // Double-click generates only a single request
      await user.dblClick(submitBtn)
      expect(generateSpy).toHaveBeenCalledTimes(1)
      const firstRequestId = generateSpy.mock.calls[0][1]?.requestId
      expect(firstRequestId).toBeTruthy()
      expect(generateSpy.mock.calls[0][1]?.idempotencyKey).toBe(firstRequestId)

      // Start cancellation; while cancel endpoint is pending, submit remains disabled & blocked
      const cancelBtn = await screen.findByRole('button', { name: /cancel forecast request/i })
      await user.click(cancelBtn)
      expect(cancelSpy).toHaveBeenCalledWith(firstRequestId)
      expect(screen.getByText(/cancelling forecast/i)).toBeInTheDocument()
      expect(cancelBtn).toBeDisabled()
      await user.click(cancelBtn)
      expect(generateSpy).toHaveBeenCalledTimes(1)

      // When server reports already_completed, UI distinguishes it instead of claiming cancelled
      resolveSecondCancel({
        request_id: firstRequestId!,
        status: 'already_completed',
        cancelled: false,
        message: 'Forecast request already completed and was persisted.',
      })
      expect(await screen.findByText('Code: cancellation_already_completed')).toBeInTheDocument()

      // Subsequent submission works once settled, and failed server cancel reports client_abort_unconfirmed
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      expect(generateSpy).toHaveBeenCalledTimes(2)
      const secondRequestId = generateSpy.mock.calls[1][1]?.requestId
      expect(secondRequestId).not.toBe(firstRequestId)

      await user.click(await screen.findByRole('button', { name: /cancel forecast request/i }))
      expect(await screen.findByText('Code: client_abort_unconfirmed')).toBeInTheDocument()

      // Final submission recovers completely
      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      expect(await screen.findByText('run-after-cancel')).toBeInTheDocument()
      expect(generateSpy).toHaveBeenCalledTimes(3)
    })

    it('A. keeps GradientBoosting, RandomForest, and Auto enabled when both families are supported', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const modelSelect = (await screen.findByLabelText('ML Model Family')) as HTMLSelectElement
      const autoOption = modelSelect.querySelector('option[value="auto"]') as HTMLOptionElement
      const gbOption = modelSelect.querySelector('option[value="GradientBoosting"]') as HTMLOptionElement
      const rfOption = modelSelect.querySelector('option[value="RandomForest"]') as HTMLOptionElement

      await waitFor(() => {
        expect(gbOption.disabled).toBe(false)
        expect(rfOption.disabled).toBe(false)
      })
      expect(autoOption.disabled).toBe(false)
      expect(autoOption.textContent).toBe('Auto (Selected: GradientBoosting)')
      expect(gbOption.textContent).toBe('GradientBoosting (24 horizons)')
      expect(rfOption.textContent).toBe('RandomForest (24 horizons)')
      expect(screen.queryByText(/unavailable for live inference/i)).not.toBeInTheDocument()
    })

    it('B. disables and labels RandomForest as unavailable in GradientBoosting-only mode', async () => {
      let resolveModels!: (val: ModelsInfoResponse) => void
      const deferredModels = new Promise<ModelsInfoResponse>((resolve) => {
        resolveModels = resolve
      })

      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockReturnValue(deferredModels)
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      const user = userEvent.setup()
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const modelSelect = (await screen.findByLabelText('ML Model Family')) as HTMLSelectElement
      // User picks RandomForest before modelsInfo arrives; resolving GB-only resets cleanly to 'auto'.
      await user.selectOptions(modelSelect, 'RandomForest')
      expect(modelSelect.value).toBe('RandomForest')

      resolveModels({
        ...SAMPLE_MODELS_INFO,
        supported_models: ['GradientBoosting'],
      })

      const autoOption = modelSelect.querySelector('option[value="auto"]') as HTMLOptionElement
      const gbOption = modelSelect.querySelector('option[value="GradientBoosting"]') as HTMLOptionElement
      const rfOption = modelSelect.querySelector('option[value="RandomForest"]') as HTMLOptionElement

      await waitFor(() => {
        expect(rfOption.disabled).toBe(true)
        expect(modelSelect.value).toBe('auto')
      })
      expect(gbOption.disabled).toBe(false)
      expect(autoOption.disabled).toBe(false)
      expect(autoOption.textContent).toBe('Auto (Selected: GradientBoosting)')
      expect(rfOption.textContent).toBe('RandomForest (Unavailable in this deployment)')
      expect(
        screen.getByText(/RandomForest unavailable for live inference in this deployment/i)
      ).toBeInTheDocument()
    })

    it('C. disables GradientBoosting and resolves Auto label to RandomForest in RandomForest-only mode', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue({
        ...SAMPLE_MODELS_INFO,
        selected_model: 'GradientBoosting',
        supported_models: ['RandomForest'],
      })
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      const rfAutoRun = makeForecastRun('run-rf-auto', 'RandomForest', '2010-11-26T20:00:00', 1.4)
      const generateSpy = vi.spyOn(powerpulseApi, 'generateForecast').mockResolvedValue(rfAutoRun)

      const user = userEvent.setup()
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const modelSelect = (await screen.findByLabelText('ML Model Family')) as HTMLSelectElement
      const autoOption = modelSelect.querySelector('option[value="auto"]') as HTMLOptionElement
      const gbOption = modelSelect.querySelector('option[value="GradientBoosting"]') as HTMLOptionElement
      const rfOption = modelSelect.querySelector('option[value="RandomForest"]') as HTMLOptionElement

      await waitFor(() => {
        expect(gbOption.disabled).toBe(true)
      })
      expect(rfOption.disabled).toBe(false)
      expect(autoOption.disabled).toBe(false)
      expect(autoOption.textContent).toBe('Auto (Active: RandomForest)')
      expect(gbOption.textContent).toBe('GradientBoosting (Unavailable in this deployment)')
      expect(
        screen.getByText(/GradientBoosting unavailable for live inference in this deployment.*Auto uses RandomForest/i)
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /generate forecast/i }))
      await waitFor(() => {
        expect(generateSpy).toHaveBeenCalledWith(
          {
            forecast_origin: '2010-11-26T20:00:00',
            model: 'auto',
          },
          {
            signal: expect.any(AbortSignal),
            requestId: expect.any(String),
            idempotencyKey: expect.any(String),
            timeoutMs: FORECAST_REQUEST_TIMEOUT_MS,
          }
        )
      })
      expect(await screen.findByText('run-rf-auto')).toBeInTheDocument()
    })

    it('D. keeps options enabled while loading and does not claim models unavailable on API failure', async () => {
      let resolveModels!: (val: ModelsInfoResponse) => void
      const deferredModels = new Promise<ModelsInfoResponse>((resolve) => {
        resolveModels = resolve
      })

      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(LATEST_OBS)
      const modelsSpy = vi
        .spyOn(powerpulseApi, 'getModelsInfo')
        .mockReturnValueOnce(deferredModels)
        .mockRejectedValueOnce(new NormalizedApiError('Backend unreachable', 'network_error'))
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 1,
        offset: 0,
        items: [],
      })

      const view = renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      const loadingSelect = (await screen.findByLabelText('ML Model Family')) as HTMLSelectElement
      const loadingAuto = loadingSelect.querySelector('option[value="auto"]') as HTMLOptionElement
      const loadingGb = loadingSelect.querySelector('option[value="GradientBoosting"]') as HTMLOptionElement
      const loadingRf = loadingSelect.querySelector('option[value="RandomForest"]') as HTMLOptionElement

      expect(loadingAuto.disabled).toBe(false)
      expect(loadingGb.disabled).toBe(false)
      expect(loadingRf.disabled).toBe(false)
      expect(screen.queryByText(/Unavailable in this deployment/i)).not.toBeInTheDocument()

      resolveModels(SAMPLE_MODELS_INFO)
      await waitFor(() => expect(modelsSpy).toHaveBeenCalledTimes(1))
      view.unmount()

      // API failure case
      renderWithRouter(
        ['/forecast'],
        <Routes>
          <Route path="/forecast" element={<EnergyForecastPage />} />
        </Routes>
      )

      expect(await screen.findByText('Initial Data Load Warning')).toBeInTheDocument()
      const errSelect = screen.getByLabelText('ML Model Family') as HTMLSelectElement
      const errGb = errSelect.querySelector('option[value="GradientBoosting"]') as HTMLOptionElement
      const errRf = errSelect.querySelector('option[value="RandomForest"]') as HTMLOptionElement
      expect(errGb.disabled).toBe(false)
      expect(errRf.disabled).toBe(false)
      expect(errGb.textContent).toBe('GradientBoosting (24 horizons)')
      expect(errRf.textContent).toBe('RandomForest (24 horizons)')
      expect(screen.queryByText(/Unavailable in this deployment/i)).not.toBeInTheDocument()
    })
  })

  describe('Phase 2 — ModelPerformancePage', () => {
    it('loads summaries, switches metrics, filters evaluations by model, and handles error/retry', async () => {
      const modelsSpy = vi
        .spyOn(powerpulseApi, 'getModelsInfo')
        .mockRejectedValueOnce(
          new NormalizedApiError('Database evaluations query failed', 'service_unavailable', 503)
        )
        .mockResolvedValue(SAMPLE_MODELS_INFO)
      const evalsSpy = vi
        .spyOn(powerpulseApi, 'getModelEvaluations')
        .mockResolvedValue(SAMPLE_EVALUATIONS)

      const user = userEvent.setup()
      renderWithRouter(
        ['/models'],
        <Routes>
          <Route path="/models" element={<ModelPerformancePage />} />
        </Routes>
      )

      // Initial API error + retry recovery
      expect(await screen.findByText('Database evaluations query failed')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /retry/i }))

      expect(await screen.findByText('Selected Model')).toBeInTheDocument()
      expect(modelsSpy).toHaveBeenCalledTimes(2)
      expect(evalsSpy).toHaveBeenCalledTimes(2)

      expect(screen.getByText('Baseline ML Alternative')).toBeInTheDocument()
      expect(screen.getByText('Lowest overall test MAE across 24 horizons')).toBeInTheDocument()
      expect(screen.getByText('0.3250')).toBeInTheDocument()
      expect(screen.getByText('GradientBoostingRegressor')).toBeInTheDocument()
      expect(screen.getByText('4 evaluation rows')).toBeInTheDocument()

      // Switching evaluation metric updates the comparison chart figure accessible label
      const metricSelect = screen.getByLabelText('Select comparison metric')
      expect(
        screen.getByRole('figure', { name: 'Model comparison chart for Test MAE' })
      ).toBeInTheDocument()

      await user.selectOptions(metricSelect, 'test_rmse')
      expect(
        screen.getByRole('figure', { name: 'Model comparison chart for Test RMSE' })
      ).toBeInTheDocument()

      await user.selectOptions(metricSelect, 'val_mae')
      expect(
        screen.getByRole('figure', { name: 'Model comparison chart for Validation MAE' })
      ).toBeInTheDocument()

      await user.selectOptions(metricSelect, 'peak_mae')
      expect(
        screen.getByRole('figure', { name: 'Model comparison chart for Peak Hours Test MAE' })
      ).toBeInTheDocument()

      // Filtering evaluations table updates row count & contents
      const modelFilter = screen.getByLabelText('Filter evaluations by model')
      await user.selectOptions(modelFilter, 'GradientBoosting')
      expect(screen.getByText('2 evaluation rows')).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(3)

      await user.selectOptions(modelFilter, 'RandomForest')
      expect(screen.getByText('2 evaluation rows')).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(3)
    })

    it('renders empty evaluation state gracefully when zero summaries or rows are returned', async () => {
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue({
        selected_model: 'GradientBoosting',
        supported_models: [],
        supported_horizons: [],
        models: [],
      })
      vi.spyOn(powerpulseApi, 'getModelEvaluations').mockResolvedValue({
        selected_model: 'GradientBoosting',
        summaries: [],
        evaluations: [],
      })

      renderWithRouter(
        ['/models'],
        <Routes>
          <Route path="/models" element={<ModelPerformancePage />} />
        </Routes>
      )

      expect(await screen.findByText('0 evaluation rows')).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(1)
    })
  })

  describe('Phase 3 — ForecastHistoryPage', () => {
    const RUN_SUMMARY_1: ForecastRunSummary = {
      run_id: 'run-hist-1',
      model_name: 'GradientBoosting',
      forecast_origin: '2010-11-26T20:00:00',
      horizon_count: 24,
      inference_time_ms: 15.4,
      source: 'api',
      created_at: '2026-12-09T12:00:00Z',
    }
    const RUN_SUMMARY_2: ForecastRunSummary = {
      run_id: 'run-hist-2',
      model_name: 'RandomForest',
      forecast_origin: '2010-11-25T18:00:00',
      horizon_count: 24,
      inference_time_ms: 28.9,
      source: 'api',
      created_at: '2026-12-09T11:00:00Z',
    }
    const RUN_DETAIL_1 = makeForecastRun('run-hist-1', 'GradientBoosting', '2010-11-26T20:00:00', 1.0)
    const RUN_DETAIL_2 = makeForecastRun('run-hist-2', 'RandomForest', '2010-11-25T18:00:00', 2.0)

    it('renders 24 forecast points, switches runs with URL ?run= sync, handles detail error/retry, and paginates backward/forward', async () => {
      const historySpy = vi
        .spyOn(powerpulseApi, 'getForecastHistory')
        .mockResolvedValue({
          total: 15,
          limit: 10,
          offset: 0,
          items: [RUN_SUMMARY_1, RUN_SUMMARY_2],
        })

      const runSpy = vi
        .spyOn(powerpulseApi, 'getForecastRun')
        .mockResolvedValueOnce(RUN_DETAIL_1)
        .mockRejectedValueOnce(new NormalizedApiError('Temporary detail timeout', 'network_error'))
        .mockResolvedValueOnce(RUN_DETAIL_2)

      const user = userEvent.setup()
      renderWithRouter(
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

      // Single initial list fetch + 24 points rendered for auto-selected run-hist-1
      expect(await screen.findByText('Run ID: run-hist-1')).toBeInTheDocument()
      expect(historySpy).toHaveBeenCalledTimes(1)
      expect(screen.getAllByRole('row')).toHaveLength(25)
      expect(screen.getByText('15.4 ms')).toBeInTheDocument()
      const detailCard = screen.getByText('Run ID: run-hist-1').closest('section')!
      expect(
        within(detailCard).getByText(formatUtcTimestamp('2026-12-09T12:00:00Z'))
      ).toBeInTheDocument()

      // Clicking second run updates URL query param & requests its detail (simulated failure then retry)
      const secondRunBtn = screen
        .getByText('2010-11-25 18:00')
        .closest('button') as HTMLButtonElement
      await user.click(secondRunBtn)

      expect(screen.getByTestId('router-search')).toHaveTextContent('?run=run-hist-2')
      expect(await screen.findByText('Temporary detail timeout')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /retry/i }))
      expect(await screen.findByText('Run ID: run-hist-2')).toBeInTheDocument()
      expect(runSpy).toHaveBeenCalledTimes(3)
      expect(screen.getByText('28.9 ms')).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(25)
      expect(screen.getByText('2010-11-26 18:00')).toBeInTheDocument()

      // Filtering + Next & Previous pagination keep list fetch clean
      await user.selectOptions(screen.getByLabelText('Filter forecast runs by model'), 'RandomForest')
      await waitFor(() =>
        expect(historySpy).toHaveBeenCalledWith({ model: 'RandomForest', limit: 10, offset: 0 })
      )

      const nextBtn = screen.getByRole('button', { name: 'Next page' })
      await user.click(nextBtn)
      await waitFor(() =>
        expect(historySpy).toHaveBeenCalledWith({ model: 'RandomForest', limit: 10, offset: 10 })
      )

      const prevBtn = screen.getByRole('button', { name: 'Previous page' })
      await user.click(prevBtn)
      await waitFor(() =>
        expect(historySpy).toHaveBeenLastCalledWith({ model: 'RandomForest', limit: 10, offset: 0 })
      )
    })

    it('loads a forecast run from ?run= deep link and handles empty history and list error/retry states', async () => {
      const historySpy = vi
        .spyOn(powerpulseApi, 'getForecastHistory')
        .mockResolvedValueOnce({
          total: 2,
          limit: 10,
          offset: 0,
          items: [RUN_SUMMARY_1, RUN_SUMMARY_2],
        })
      const runSpy = vi
        .spyOn(powerpulseApi, 'getForecastRun')
        .mockResolvedValueOnce(RUN_DETAIL_2)

      renderWithRouter(
        ['/history?run=run-hist-2'],
        <Routes>
          <Route path="/history" element={<ForecastHistoryPage />} />
        </Routes>
      )

      expect(await screen.findByText('Run ID: run-hist-2')).toBeInTheDocument()
      expect(historySpy).toHaveBeenCalledTimes(1)
      expect(runSpy).toHaveBeenCalledWith('run-hist-2')
      expect(screen.getAllByRole('row')).toHaveLength(25)
      cleanup()

      const errHistorySpy = vi
        .spyOn(powerpulseApi, 'getForecastHistory')
        .mockRejectedValueOnce(new NormalizedApiError('History unavailable', 'service_unavailable', 503))
        .mockResolvedValueOnce({
          total: 0,
          limit: 10,
          offset: 0,
          items: [],
        })

      renderWithRouter(
        ['/history'],
        <Routes>
          <Route path="/history" element={<ForecastHistoryPage />} />
        </Routes>
      )

      const listCard = (await screen.findByText('Persisted Forecast Runs')).closest('section')!
      expect(await within(listCard).findByText('History unavailable')).toBeInTheDocument()

      const user = userEvent.setup()
      await user.click(within(listCard).getByRole('button', { name: /retry/i }))
      expect(await screen.findByText('No forecast runs found.')).toBeInTheDocument()
      expect(
        screen.getByText('Select a forecast run from the list to inspect its 24 predictions.')
      ).toBeInTheDocument()
      expect(errHistorySpy).toHaveBeenCalledTimes(2)
    })
  })
})
