import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import App from '../App'
import { RouteErrorBoundary } from '../components/ui/RouteErrorBoundary'
import { setAccessToken } from '../api/client'
import { powerpulseApi } from '../api/powerpulse'
import type {
  ConsumptionRecord,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelEvaluationsResponse,
  ModelsInfoResponse,
  UserResponse,
} from '../types/api'

const NORMAL_USER: UserResponse = {
  id: 'user-1',
  email: 'user@powerpulse.local',
  full_name: 'Normal User',
  role: 'user',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

const ADMIN_USER: UserResponse = {
  ...NORMAL_USER,
  id: 'admin-1',
  email: 'admin@powerpulse.local',
  full_name: 'Admin User',
  role: 'admin',
}

const SAMPLE_OBS: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: 1.45,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const SAMPLE_MODELS: ModelsInfoResponse = {
  selected_model: 'GradientBoosting',
  supported_models: ['GradientBoosting', 'RandomForest'],
  supported_horizons: [1, 2],
  models: [],
}

const SAMPLE_EVALS: ModelEvaluationsResponse = {
  selected_model: 'GradientBoosting',
  summaries: [],
  evaluations: [],
}

const SAMPLE_RUN_2: ForecastRunSummary = {
  run_id: 'run-2',
  model_name: 'RandomForest',
  forecast_origin: '2010-11-25T20:00:00',
  horizon_count: 24,
  inference_time_ms: 21.0,
  source: 'api',
  created_at: '2026-12-09T09:00:00Z',
}

const SAMPLE_RUN_DETAIL: ForecastRunResponse = {
  ...SAMPLE_RUN_2,
  is_selected_default: false,
  points: [
    {
      horizon_hours: 1,
      horizon: '1h',
      target_hour: '2010-11-25T21:00:00',
      predicted_energy_kwh: 1.11,
    },
  ],
}

describe('Stage 2: Route-Level Code Splitting & Lazy Loading', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(SAMPLE_OBS)
    vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
      total: 1,
      limit: 168,
      offset: 0,
      start: null,
      end: null,
      items: [SAMPLE_OBS],
    })
    vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS)
    vi.spyOn(powerpulseApi, 'getModelEvaluations').mockResolvedValue(SAMPLE_EVALS)
    vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
      total: 1,
      limit: 10,
      offset: 0,
      items: [SAMPLE_RUN_2],
    })
    vi.spyOn(powerpulseApi, 'getForecastRun').mockResolvedValue(SAMPLE_RUN_DETAIL)
    vi.spyOn(powerpulseApi, 'getAdminUsers').mockResolvedValue({
      total: 1,
      items: [ADMIN_USER],
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('lazy-loads public Overview, Consumption Analytics, and Model Performance routes', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(new Error('No session'))

    window.history.pushState({}, '', '/')
    render(<App />)
    expect(
      await screen.findByText(/Recent Historical Consumption/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
    cleanup()

    window.history.pushState({}, '', '/consumption')
    render(<App />)
    expect(
      await screen.findByText(/Filter Historical Observations/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
    cleanup()

    window.history.pushState({}, '', '/models')
    render(<App />)
    expect(
      await screen.findByText(/Horizon-by-Horizon Error Comparison/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
  })

  it('redirects unauthenticated /forecast to lazy LoginPage and restricts /admin/users by role', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    window.history.pushState({}, '', '/forecast')
    render(<App />)
    expect(
      await screen.findByText(/Sign in to PowerPulse/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
    cleanup()

    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValueOnce({
      access_token: 'tok-user',
      token_type: 'bearer',
      expires_in: 900,
      user: NORMAL_USER,
    })
    window.history.pushState({}, '', '/admin/users')
    render(<App />)
    expect(
      await screen.findByText(/Administrator Access Required/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
    cleanup()

    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValueOnce({
      access_token: 'tok-admin',
      token_type: 'bearer',
      expires_in: 900,
      user: ADMIN_USER,
    })
    window.history.pushState({}, '', '/admin/users')
    render(<App />)
    expect(
      await screen.findByText(/User & Role Management/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
  })

  it('lazy-loads protected Energy Forecast and deep-linked Forecast History routes', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
      access_token: 'tok-user',
      token_type: 'bearer',
      expires_in: 900,
      user: NORMAL_USER,
    })

    window.history.pushState({}, '', '/forecast')
    render(<App />)
    expect(
      await screen.findByText(/Generate 24-Hour Consumption Forecast/i, {}, { timeout: 5000 })
    ).toBeInTheDocument()
    cleanup()

    window.history.pushState({}, '', '/history?run=run-2')
    render(<App />)
    expect(await screen.findByText('Run ID: run-2', {}, { timeout: 5000 })).toBeInTheDocument()
  })

  it('RouteErrorBoundary catches lazy/render errors and renders fallback UI', () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Boom(): JSX.Element {
      throw new Error('Chunk load failed')
    }
    render(
      <RouteErrorBoundary>
        <Boom />
      </RouteErrorBoundary>
    )
    expect(screen.getByText('Unable to render page')).toBeInTheDocument()
    expect(screen.getByText('Chunk load failed')).toBeInTheDocument()
    consoleErr.mockRestore()
  })
})
