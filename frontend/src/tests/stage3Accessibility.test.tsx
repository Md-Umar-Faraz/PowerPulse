import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { DashboardLayout } from '../layouts/DashboardLayout'
import { OverviewPage } from '../pages/OverviewPage'
import { ConsumptionAnalyticsPage } from '../pages/ConsumptionAnalyticsPage'
import { EnergyForecastPage } from '../pages/EnergyForecastPage'
import { ModelPerformancePage } from '../pages/ModelPerformancePage'
import { ForecastHistoryPage } from '../pages/ForecastHistoryPage'
import { AdminUsersPage } from '../pages/AdminUsersPage'
import { LoginPage } from '../pages/LoginPage'
import { RegisterPage } from '../pages/RegisterPage'
import { EnergyChart } from '../components/charts/EnergyChart'
import { ModelComparisonChart } from '../components/charts/ModelComparisonChart'
import { powerpulseApi } from '../api/powerpulse'
import { setAccessToken } from '../api/client'
import type {
  ConsumptionRecord,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelEvaluationsResponse,
  ModelsInfoResponse,
  UserResponse,
} from '../types/api'

const ADMIN_USER: UserResponse = {
  id: 'admin-1',
  email: 'admin@powerpulse.local',
  full_name: 'Admin User',
  role: 'admin',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

const OTHER_USER: UserResponse = {
  id: 'user-2',
  email: 'jane@powerpulse.local',
  full_name: 'Jane Doe',
  role: 'user',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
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
  evaluations: [
    {
      model_name: 'GradientBoosting',
      horizon_hours: 1,
      val_mae: 0.31,
      val_rmse: 0.45,
      val_samples: 100,
      test_mae: 0.32,
      test_rmse: 0.46,
      test_samples: 100,
      peak_mae: 0.5,
      peak_rmse: 0.6,
      peak_samples: 30,
      baseline_test_mae: 0.61,
      baseline_test_rmse: 0.88,
      improvement_mae_pct: 47.5,
      improvement_rmse_pct: 47.7,
    },
    {
      model_name: 'RandomForest',
      horizon_hours: 1,
      val_mae: 0.34,
      val_rmse: 0.48,
      val_samples: 100,
      test_mae: 0.35,
      test_rmse: 0.49,
      test_samples: 100,
      peak_mae: 0.54,
      peak_rmse: 0.64,
      peak_samples: 30,
      baseline_test_mae: 0.61,
      baseline_test_rmse: 0.88,
      improvement_mae_pct: 42.6,
      improvement_rmse_pct: 44.3,
    },
  ],
}

const SAMPLE_RUN_SUMMARY: ForecastRunSummary = {
  run_id: 'run-1',
  model_name: 'GradientBoosting',
  forecast_origin: '2010-11-26T20:00:00',
  horizon_count: 24,
  inference_time_ms: 14.2,
  source: 'api',
  created_at: '2026-12-09T10:00:00Z',
}

const SAMPLE_RUN_DETAIL: ForecastRunResponse = {
  ...SAMPLE_RUN_SUMMARY,
  is_selected_default: true,
  points: [
    {
      horizon_hours: 1,
      horizon: '1h',
      target_hour: '2010-11-26T21:00:00',
      predicted_energy_kwh: 1.23,
    },
  ],
}

function renderWithProviders(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

describe('Stage 3: Accessibility & Historical Context', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
      access_token: 'tok-admin',
      token_type: 'bearer',
      expires_in: 900,
      user: ADMIN_USER,
    })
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
      items: [SAMPLE_RUN_SUMMARY],
    })
    vi.spyOn(powerpulseApi, 'getForecastRun').mockResolvedValue(SAMPLE_RUN_DETAIL)
    vi.spyOn(powerpulseApi, 'getAdminUsers').mockResolvedValue({
      total: 2,
      items: [ADMIN_USER, OTHER_USER],
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('mobile navigation drawer enforces dialog semantics, focus trap, Escape restore, and background restoration on route selection', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      ['/'],
      <Routes>
        <Route element={<DashboardLayout />}>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/models" element={<ModelPerformancePage />} />
        </Route>
      </Routes>
    )

    // Skip link & main landmark
    const skipLink = await screen.findByRole('link', { name: 'Skip to main content' })
    expect(skipLink).toHaveAttribute('href', '#main-content')
    const mainEl = document.getElementById('main-content')
    expect(mainEl).not.toBeNull()
    expect(mainEl).toHaveAttribute('tabindex', '-1')
    expect(document.title).toBe('PowerPulse — Overview')

    const openBtn = screen.getByRole('button', { name: 'Open navigation' })
    expect(openBtn).toHaveAttribute('aria-expanded', 'false')

    // Open mobile drawer
    await user.click(openBtn)
    expect(openBtn).toHaveAttribute('aria-expanded', 'true')
    const dialog = await screen.findByRole('dialog', { name: 'Primary navigation' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')

    // Close button inside dialog receives initial focus
    const closeBtn = within(dialog).getByRole('button', { name: 'Close navigation' })
    expect(closeBtn).toHaveFocus()

    // Background wrapper is inert and aria-hidden while modal is open
    const bgWrapper = openBtn.closest('[inert]')
    expect(bgWrapper).not.toBeNull()
    expect(bgWrapper).toHaveAttribute('aria-hidden', 'true')

    // Shift+Tab from first focusable element wraps to last link inside dialog
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    const dialogLinks = within(dialog).getAllByRole('link')
    expect(dialogLinks[dialogLinks.length - 1]).toHaveFocus()

    // Tab from last focusable element wraps back to close button
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(closeBtn).toHaveFocus()

    // Escape closes drawer and restores focus to menu toggle
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Primary navigation' })).not.toBeInTheDocument()
    })
    expect(openBtn).toHaveAttribute('aria-expanded', 'false')
    expect(openBtn).toHaveFocus()
    expect(document.querySelector('[inert]')).toBeNull()

    // Re-open and navigate to Model Performance -> drawer closes, background restored, title updated
    await user.click(openBtn)
    const reopenedDialog = await screen.findByRole('dialog', { name: 'Primary navigation' })
    await user.click(within(reopenedDialog).getByRole('link', { name: 'Model Performance' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Primary navigation' })).not.toBeInTheDocument()
    })
    expect(document.querySelector('[inert]')).toBeNull()
    expect(document.title).toBe('PowerPulse — Model Performance')
    expect(await screen.findByText(/Horizon-by-Horizon Error Comparison/i)).toBeInTheDocument()
  })

  it('exposes accessible names on selects, pagination buttons, and admin role actions', async () => {
    renderWithProviders(
      ['/consumption'],
      <Routes>
        <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
      </Routes>
    )
    expect(await screen.findByLabelText('Page Size')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next page' })).toBeInTheDocument()
    cleanup()

    renderWithProviders(
      ['/forecast'],
      <Routes>
        <Route path="/forecast" element={<EnergyForecastPage />} />
      </Routes>
    )
    expect(await screen.findByLabelText('ML Model Family')).toBeInTheDocument()
    cleanup()

    renderWithProviders(
      ['/models'],
      <Routes>
        <Route path="/models" element={<ModelPerformancePage />} />
      </Routes>
    )
    expect(await screen.findByLabelText('Select comparison metric')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter evaluations by model')).toBeInTheDocument()
    cleanup()

    renderWithProviders(
      ['/history'],
      <Routes>
        <Route path="/history" element={<ForecastHistoryPage />} />
      </Routes>
    )
    expect(await screen.findByLabelText('Filter forecast runs by model')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next page' })).toBeInTheDocument()
    cleanup()

    renderWithProviders(
      ['/admin/users'],
      <Routes>
        <Route path="/admin/users" element={<AdminUsersPage />} />
      </Routes>
    )
    expect(
      await screen.findByRole('button', { name: /Promote Jane Doe \(jane@powerpulse\.local\) to admin/i })
    ).toBeInTheDocument()
  })

  it('communicates historical UCI dataset scope clearly on Overview and Energy Forecast', async () => {
    renderWithProviders(
      ['/'],
      <Routes>
        <Route path="/" element={<OverviewPage />} />
      </Routes>
    )
    expect(await screen.findByText('Latest Historical Observation')).toBeInTheDocument()
    expect(screen.queryByText('Latest Recorded Load')).not.toBeInTheDocument()
    expect(screen.getByText(/Historical UCI household dataset/i)).toBeInTheDocument()
    expect(screen.getByText(/2006-12-16 17:00 to 2010-11-26 21:00/i)).toBeInTheDocument()
    cleanup()

    renderWithProviders(
      ['/forecast'],
      <Routes>
        <Route path="/forecast" element={<EnergyForecastPage />} />
      </Routes>
    )
    expect(
      await screen.findByText(/2006-12-16 17:00 to 2010-11-26 21:00/i)
    ).toBeInTheDocument()
    expect(screen.getByText(/168 contiguous hours of historical input data/i)).toBeInTheDocument()
  })

  it('exposes accessible descriptions on EnergyChart and non-color distinction on ModelComparisonChart', () => {
    render(
      <ThemeProvider>
        <>
          <EnergyChart
            data={[
              { timestamp: '2010-11-26T19:00:00', energy_kwh: 1.2 },
              { timestamp: '2010-11-26T20:00:00', energy_kwh: 1.8 },
            ]}
            seriesName="Historical"
          />
          <ModelComparisonChart evaluations={SAMPLE_EVALS.evaluations} metric="test_mae" />
        </>
      </ThemeProvider>
    )

    expect(
      screen.getByRole('figure', { name: 'Historical energy consumption chart' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', {
        name: /Historical energy consumption in kWh from 2010-11-26 19:00 to 2010-11-26 20:00 across 2 points \(min 1\.200 kWh, max 1\.800 kWh\)/i,
      })
    ).toBeInTheDocument()

    expect(
      screen.getByRole('figure', { name: 'Model comparison chart for Test MAE' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', {
        name: /GradientBoosting \(solid line\) and RandomForest \(dashed line\)/i,
      })
    ).toBeInTheDocument()
  })

  it('keeps registration password hint visible while typing and marks invalid fields with aria-invalid', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(new Error('No session'))
    const user = userEvent.setup()

    renderWithProviders(
      ['/login'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    )
    expect(document.title).toBe('PowerPulse — Sign In')
    const loginEmail = await screen.findByLabelText(/email address/i)
    await user.type(loginEmail, 'bad-email')
    await user.click(screen.getByRole('button', { name: /sign in/i }))
    expect(loginEmail).toHaveAttribute('aria-invalid', 'true')
    expect(loginEmail).toHaveAttribute('aria-describedby', 'login-validation-error')
    cleanup()

    renderWithProviders(
      ['/register'],
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>
    )
    expect(document.title).toBe('PowerPulse — Create Account')
    const regPassword = await screen.findByLabelText(/^password$/i)
    await user.type(regPassword, 'short')
    expect(
      screen.getByText('Minimum 8 characters, including at least one letter and one number.')
    ).toBeVisible()

    await user.type(screen.getByLabelText(/full name/i), 'Jane Doe')
    await user.type(screen.getByLabelText(/email address/i), 'jane@example.com')
    await user.click(screen.getByRole('button', { name: /create account/i }))
    expect(regPassword).toHaveAttribute('aria-invalid', 'true')
    expect(regPassword.getAttribute('aria-describedby')).toContain('reg-password-hint')
    expect(regPassword.getAttribute('aria-describedby')).toContain('reg-validation-error')
  })

  it('fixes Phase 4 model copy, wrapping, table scope, auth landmarks, and consumption aria-invalid', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(new Error('No session'))
    const user = userEvent.setup()

    // 1. Login & Register landmarks + skip link
    renderWithProviders(
      ['/login'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    )
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute('href', '#main-content')
    cleanup()

    renderWithProviders(
      ['/register'],
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>
    )
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute('href', '#main-content')
    cleanup()

    // 2. ModelPerformancePage non-selected subtitle, break-all, and th scope="col"
    vi.spyOn(powerpulseApi, 'getModelEvaluations').mockResolvedValueOnce({
      ...SAMPLE_EVALS,
      summaries: [
        {
          model_name: 'GradientBoosting',
          overall_test_mae: 0.43,
          overall_test_rmse: 0.62,
          overall_val_mae: 0.4866,
          overall_val_rmse: 0.69,
          peak_test_mae: 0.72,
          peak_test_rmse: 0.91,
          avg_improvement_mae_pct: 25.0,
          avg_improvement_rmse_pct: 22.0,
          is_selected: true,
          selection_criteria: 'Lowest overall validation MAE',
        },
        {
          model_name: 'RandomForest',
          overall_test_mae: 0.451,
          overall_test_rmse: 0.64,
          overall_val_mae: 0.492,
          overall_val_rmse: 0.71,
          peak_test_mae: 0.75,
          peak_test_rmse: 0.94,
          avg_improvement_mae_pct: 21.0,
          avg_improvement_rmse_pct: 19.0,
          is_selected: false,
          selection_criteria: 'Lowest overall validation MAE',
        },
      ],
    })
    renderWithProviders(
      ['/models'],
      <Routes>
        <Route path="/models" element={<ModelPerformancePage />} />
      </Routes>
    )
    expect(await screen.findByText('Baseline ML comparison model')).toBeInTheDocument()
    expect(screen.getByText('Lowest overall validation MAE')).toBeInTheDocument()
    const colHeaders = screen.getAllByRole('columnheader')
    expect(colHeaders.length).toBe(8)
    colHeaders.forEach((th) => expect(th).toHaveAttribute('scope', 'col'))
    cleanup()

    // 3. ConsumptionAnalyticsPage date validation aria-invalid + aria-describedby + th scope="col"
    renderWithProviders(
      ['/consumption'],
      <Routes>
        <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
      </Routes>
    )
    const startInput = await screen.findByLabelText('Start Timestamp')
    const endInput = screen.getByLabelText('End Timestamp')
    await user.clear(startInput)
    await user.type(startInput, '2010-11-26T20:00')
    await user.clear(endInput)
    await user.type(endInput, '2010-11-19T21:00')
    await user.click(screen.getByRole('button', { name: /apply/i }))
    expect(startInput).toHaveAttribute('aria-invalid', 'true')
    expect(startInput).toHaveAttribute('aria-describedby', 'consumption-date-error')
    expect(endInput).toHaveAttribute('aria-invalid', 'true')
    expect(endInput).toHaveAttribute('aria-describedby', 'consumption-date-error')
    const consumptionHeaders = screen.getAllByRole('columnheader')
    consumptionHeaders.forEach((th) => expect(th).toHaveAttribute('scope', 'col'))
  })
})
