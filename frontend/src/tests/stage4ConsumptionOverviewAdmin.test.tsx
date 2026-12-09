import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { ProtectedRoute } from '../components/auth/ProtectedRoute'
import { DashboardLayout } from '../layouts/DashboardLayout'
import { ConsumptionAnalyticsPage } from '../pages/ConsumptionAnalyticsPage'
import { OverviewPage } from '../pages/OverviewPage'
import { AdminUsersPage } from '../pages/AdminUsersPage'
import { LoginPage } from '../pages/LoginPage'
import { RegisterPage } from '../pages/RegisterPage'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError, setAccessToken } from '../api/client'
import { addHoursNaive, formatKwh } from '../utils/format'
import type {
  AuthTokenResponse,
  ConsumptionRecord,
  ForecastPointResponse,
  ForecastRunResponse,
  ForecastRunSummary,
  ModelsInfoResponse,
  UserResponse,
} from '../types/api'

function renderWithProviders(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

function LocationProbe() {
  const { pathname } = useLocation()
  return <div data-testid="current-path">{pathname}</div>
}

const ADMIN_USER: UserResponse = {
  id: 'admin-1',
  email: 'admin@powerpulse.local',
  full_name: 'Admin User',
  role: 'admin',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

const NORMAL_USER: UserResponse = {
  id: 'user-2',
  email: 'jane@powerpulse.local',
  full_name: 'Jane Doe',
  role: 'user',
  is_active: true,
  created_at: '2026-12-09T01:00:00Z',
}

const OBS_VALID_1: ConsumptionRecord = {
  timestamp: '2010-11-26T19:00:00',
  energy_kwh: 1.25,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const OBS_VALID_2: ConsumptionRecord = {
  timestamp: '2010-11-26T20:00:00',
  energy_kwh: 1.75,
  valid_minutes: 60,
  expected_minutes: 60,
  coverage_pct: 100,
  is_valid: true,
  data_split: 'test',
}

const OBS_INVALID: ConsumptionRecord = {
  timestamp: '2010-11-26T18:00:00',
  energy_kwh: null,
  valid_minutes: 20,
  expected_minutes: 60,
  coverage_pct: 33.3,
  is_valid: false,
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
        val_mae: 0.31,
        val_rmse: 0.44,
        test_mae: 0.3025,
        test_rmse: 0.43,
        hyperparameters: { n_estimators: 200 },
      },
    },
  ],
}

function make24Points(originIso: string): ForecastPointResponse[] {
  return Array.from({ length: 24 }, (_, idx) => {
    const h = idx + 1
    return {
      horizon_hours: h,
      horizon: `${h}h`,
      target_hour: addHoursNaive(originIso, h),
      predicted_energy_kwh: Number((1.0 + h * 0.05).toFixed(4)),
    }
  })
}

describe('Stage 4C: Consumption, Overview, Admin & Auth Edge-Case Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    localStorage.clear()
    sessionStorage.clear()
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(new Error('No session'))
  })

  afterEach(() => {
    cleanup()
  })

  describe('Phase 1 — ConsumptionAnalyticsPage', () => {
    it('supports include_invalid, page size, pagination, filter reset, and table updates', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_VALID_2)
      const historySpy = vi
        .spyOn(powerpulseApi, 'getConsumptionHistory')
        // 1. Initial load
        .mockResolvedValueOnce({
          total: 100,
          limit: 168,
          offset: 0,
          start: '2010-11-19T21:00:00',
          end: '2010-11-26T20:00:00',
          items: [OBS_VALID_2, OBS_VALID_1],
        })
        // 2. Apply with include_invalid=true and limit=48
        .mockResolvedValueOnce({
          total: 100,
          limit: 48,
          offset: 0,
          start: '2010-11-25T00:00:00',
          end: '2010-11-26T20:00:00',
          items: [OBS_INVALID, OBS_VALID_1],
        })
        // 3. Next page (offset=48)
        .mockResolvedValueOnce({
          total: 100,
          limit: 48,
          offset: 48,
          start: '2010-11-25T00:00:00',
          end: '2010-11-26T20:00:00',
          items: [OBS_VALID_2],
        })
        // 4. Previous page (offset=0)
        .mockResolvedValueOnce({
          total: 100,
          limit: 48,
          offset: 0,
          start: '2010-11-25T00:00:00',
          end: '2010-11-26T20:00:00',
          items: [OBS_INVALID, OBS_VALID_1],
        })
        // 5. Reset back to default 168h window
        .mockResolvedValueOnce({
          total: 2,
          limit: 168,
          offset: 0,
          start: '2010-11-19T21:00:00',
          end: '2010-11-26T20:00:00',
          items: [OBS_VALID_1, OBS_VALID_2],
        })

      const user = userEvent.setup()
      renderWithProviders(
        ['/consumption'],
        <Routes>
          <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
        </Routes>
      )

      expect(await screen.findByText('1.7500 kWh')).toBeInTheDocument()
      expect(historySpy).toHaveBeenNthCalledWith(1, {
        start: '2010-11-19T21:00:00',
        end: '2010-11-26T20:00:00',
        include_invalid: false,
        limit: 168,
        offset: 0,
      })

      // Update start, include_invalid, and Page Size -> Apply
      const startInput = screen.getByLabelText('Start Timestamp') as HTMLInputElement
      fireEvent.change(startInput, { target: { value: '2010-11-25T00:00' } })
      await user.click(screen.getByLabelText(/Include invalid/i))
      await user.selectOptions(screen.getByLabelText('Page Size'), '48')
      await user.click(screen.getByRole('button', { name: /apply/i }))

      expect(await screen.findByText('Invalid')).toBeInTheDocument()
      expect(screen.getByText('—')).toBeInTheDocument()
      expect(screen.getByText('33.3%')).toBeInTheDocument()
      expect(historySpy).toHaveBeenNthCalledWith(2, {
        start: '2010-11-25T00:00:00',
        end: '2010-11-26T20:00:00',
        include_invalid: true,
        limit: 48,
        offset: 0,
      })

      // Next & Previous pagination
      await user.click(screen.getByRole('button', { name: 'Next page' }))
      await waitFor(() =>
        expect(historySpy).toHaveBeenNthCalledWith(3, {
          start: '2010-11-25T00:00:00',
          end: '2010-11-26T20:00:00',
          include_invalid: true,
          limit: 48,
          offset: 48,
        })
      )
      expect(await screen.findByText('1.7500 kWh')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Previous page' }))
      await waitFor(() =>
        expect(historySpy).toHaveBeenNthCalledWith(4, {
          start: '2010-11-25T00:00:00',
          end: '2010-11-26T20:00:00',
          include_invalid: true,
          limit: 48,
          offset: 0,
        })
      )

      // Reset restores defaults
      await user.click(screen.getByRole('button', { name: /reset/i }))
      await waitFor(() =>
        expect(historySpy).toHaveBeenNthCalledWith(5, {
          start: '2010-11-19T21:00:00',
          end: '2010-11-26T20:00:00',
          include_invalid: false,
          limit: 168,
          offset: 0,
        })
      )
      expect(startInput.value).toBe('2010-11-19T21:00')
      expect(screen.queryByText('Invalid')).not.toBeInTheDocument()
    })

    it('renders empty consumption states and recovers from API error on retry', async () => {
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_VALID_2)
      const historySpy = vi
        .spyOn(powerpulseApi, 'getConsumptionHistory')
        .mockRejectedValueOnce(new NormalizedApiError('Database timeout', 'service_unavailable', 503))
        .mockResolvedValueOnce({
          total: 0,
          limit: 168,
          offset: 0,
          start: null,
          end: null,
          items: [],
        })

      const user = userEvent.setup()
      renderWithProviders(
        ['/consumption'],
        <Routes>
          <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
        </Routes>
      )

      expect(await screen.findByText('Database timeout')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /retry/i }))

      expect(
        await screen.findByText('No consumption records match the selected date range.')
      ).toBeInTheDocument()
      expect(screen.getByText('No rows to display.')).toBeInTheDocument()
      expect(historySpy).toHaveBeenCalledTimes(2)
    })
  })

  describe('Phase 2 — OverviewPage', () => {
    it('renders authenticated Overview with historical UCI context, 168h summary, 24h forecast summary, and recent runs', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: NORMAL_USER,
      })
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_VALID_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 2,
        limit: 168,
        offset: 0,
        start: '2010-11-19T21:00:00',
        end: '2010-11-26T20:00:00',
        items: [OBS_VALID_1, OBS_VALID_2],
      })

      const runSummary: ForecastRunSummary = {
        run_id: 'ov-run-1',
        model_name: 'GradientBoosting',
        forecast_origin: '2010-11-26T20:00:00',
        horizon_count: 24,
        inference_time_ms: 16.0,
        source: 'api',
        created_at: '2026-12-09T12:00:00Z',
      }
      const runDetail: ForecastRunResponse = {
        ...runSummary,
        is_selected_default: true,
        points: make24Points('2010-11-26T20:00:00'),
      }

      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 1,
        limit: 5,
        offset: 0,
        items: [runSummary],
      })
      vi.spyOn(powerpulseApi, 'getForecastRun').mockResolvedValue(runDetail)

      renderWithProviders(
        ['/'],
        <Routes>
          <Route path="/" element={<OverviewPage />} />
        </Routes>
      )

      // Historical UCI disclosure & KPIs (total = 1.25 + 1.75 = 3.0 kWh, avg = 1.500 kWh)
      expect(await screen.findByText('Latest Historical Observation')).toBeInTheDocument()
      expect(screen.getByText(/Historical UCI household dataset/i)).toBeInTheDocument()
      expect(screen.getByText(/not live electricity monitoring/i)).toBeInTheDocument()
      expect(screen.getByText('1.750 kWh')).toBeInTheDocument()
      expect(screen.getByText('3.0 kWh')).toBeInTheDocument()
      expect(screen.getByText('1.500 kWh')).toBeInTheDocument()
      expect(screen.getByText('Latest run: 24 horizons')).toBeInTheDocument()

      // Forecast summary & chart
      const fcTotal = runDetail.points.reduce((acc, p) => acc + p.predicted_energy_kwh, 0)
      expect(screen.getByText(formatKwh(fcTotal, 2))).toBeInTheDocument()
      expect(screen.getByText(/2\.200 kWh \(24h\)/i)).toBeInTheDocument()
      expect(
        screen.getByRole('figure', { name: 'Predicted energy consumption chart' })
      ).toBeInTheDocument()

      // Recent forecast activity table & link
      const detailsLink = screen.getByRole('link', { name: 'Details' })
      expect(detailsLink).toHaveAttribute('href', '/history?run=ov-run-1')
    })

    it('handles Overview API error with retry and empty data states cleanly', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: NORMAL_USER,
      })
      const latestSpy = vi
        .spyOn(powerpulseApi, 'getConsumptionLatest')
        .mockRejectedValueOnce(new NormalizedApiError('Overview load failed', 'service_unavailable', 503))
        .mockResolvedValue(OBS_VALID_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue({
        selected_model: 'GradientBoosting',
        supported_models: [],
        supported_horizons: [],
        models: [],
      })
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 0,
        limit: 168,
        offset: 0,
        start: null,
        end: null,
        items: [],
      })
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 5,
        offset: 0,
        items: [],
      })

      const user = userEvent.setup()
      renderWithProviders(
        ['/'],
        <Routes>
          <Route path="/" element={<OverviewPage />} />
        </Routes>
      )

      expect(await screen.findByText('Overview load failed')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /retry/i }))

      expect(await screen.findByText('No historical observations available.')).toBeInTheDocument()
      expect(screen.getByText('No forecast runs recorded.')).toBeInTheDocument()
      expect(screen.getByText('No forecast runs found.')).toBeInTheDocument()
      expect(latestSpy).toHaveBeenCalledTimes(2)
    })
  })

  describe('Phase 3 — AdminUsersPage', () => {
    it('displays users, prevents self-role changes, updates other user roles, and recovers from API failures', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })
      const listSpy = vi
        .spyOn(powerpulseApi, 'getAdminUsers')
        .mockRejectedValueOnce(new NormalizedApiError('Users query failed', 'service_unavailable', 503))
        .mockResolvedValue({
          total: 2,
          items: [ADMIN_USER, NORMAL_USER],
        })
      const updateSpy = vi
        .spyOn(powerpulseApi, 'updateAdminUserRole')
        .mockRejectedValueOnce(new NormalizedApiError('Role update rejected', 'forbidden', 403))
        .mockResolvedValueOnce({ ...NORMAL_USER, role: 'admin' })

      const user = userEvent.setup()
      renderWithProviders(
        ['/admin/users'],
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      )

      // Initial load error + Retry
      expect(await screen.findByText('Users query failed')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /retry/i }))

      expect(await screen.findByText('2 registered account(s)')).toBeInTheDocument()
      expect(listSpy).toHaveBeenCalledTimes(2)
      expect(screen.getByText('jane@powerpulse.local')).toBeInTheDocument()

      // Self row cannot be demoted
      const selfBtn = screen.getByRole('button', {
        name: /Set Admin User \(admin@powerpulse\.local\) role to user/i,
      })
      expect(selfBtn).toBeDisabled()

      // Promote normal user -> fails once, then succeeds on second attempt and updates badge/button
      const promoteBtn = screen.getByRole('button', {
        name: /Promote Jane Doe \(jane@powerpulse\.local\) to admin/i,
      })
      expect(promoteBtn).toBeEnabled()

      await user.click(promoteBtn)
      expect(await screen.findByText('Role update rejected')).toBeInTheDocument()

      await user.click(promoteBtn)
      await waitFor(() =>
        expect(updateSpy).toHaveBeenLastCalledWith('user-2', { role: 'admin' })
      )
      expect(
        await screen.findByRole('button', {
          name: /Set Jane Doe \(jane@powerpulse\.local\) role to user/i,
        })
      ).toBeInTheDocument()
    })
  })

  describe('Phase 4 — Authentication, ProtectedRoute & Header Sign Out', () => {
    it('validates registration password mismatch and displays 409 conflict and 401 login errors', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockRejectedValue(new Error('No session'))
      const regSpy = vi
        .spyOn(powerpulseApi, 'register')
        .mockRejectedValueOnce(new NormalizedApiError('Email already registered.', 'conflict', 409))
      const loginSpy = vi
        .spyOn(powerpulseApi, 'login')
        .mockRejectedValueOnce(new NormalizedApiError('Invalid email or password.', 'unauthorized', 401))

      const user = userEvent.setup()
      renderWithProviders(
        ['/register'],
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      )

      await user.type(await screen.findByLabelText(/full name/i), 'Jane Doe')
      await user.type(screen.getByLabelText(/email address/i), 'jane@powerpulse.local')
      await user.type(screen.getByLabelText(/^password$/i), 'StrongPass123')
      await user.type(screen.getByLabelText(/confirm password/i), 'DifferentPass123')
      await user.click(screen.getByRole('button', { name: /create account/i }))

      expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument()
      expect(regSpy).not.toHaveBeenCalled()

      // Fix confirm password -> hit 409 conflict
      await user.clear(screen.getByLabelText(/confirm password/i))
      await user.type(screen.getByLabelText(/confirm password/i), 'StrongPass123')
      await user.click(screen.getByRole('button', { name: /create account/i }))

      expect(await screen.findByText('Registration Failed')).toBeInTheDocument()
      expect(screen.getByText('Email already registered.')).toBeInTheDocument()
      cleanup()

      // Login failure UI
      renderWithProviders(
        ['/login'],
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      )

      await user.type(await screen.findByLabelText(/email address/i), 'jane@powerpulse.local')
      await user.type(screen.getByLabelText(/^password$/i), 'WrongPass123')
      await user.click(screen.getByRole('button', { name: /sign in/i }))

      expect(await screen.findByText('Sign In Failed')).toBeInTheDocument()
      expect(screen.getByText('Invalid email or password.')).toBeInTheDocument()
      expect(loginSpy).toHaveBeenCalledTimes(1)
    })

    it('shows ProtectedRoute loading state while auth resolves, then redirects or renders; header Sign Out clears state', async () => {
      let resolveRefresh!: (res: AuthTokenResponse) => void
      const pendingRefresh = new Promise<AuthTokenResponse>((resolve) => {
        resolveRefresh = resolve
      })

      vi.spyOn(powerpulseApi, 'refresh').mockReturnValueOnce(pendingRefresh)
      const logoutSpy = vi.spyOn(powerpulseApi, 'logout').mockResolvedValueOnce()
      vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue(OBS_VALID_2)
      vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
      vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
        total: 1,
        limit: 168,
        offset: 0,
        start: null,
        end: null,
        items: [OBS_VALID_2],
      })
      vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
        total: 0,
        limit: 5,
        offset: 0,
        items: [],
      })

      const user = userEvent.setup()
      renderWithProviders(
        ['/protected'],
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/" element={<><LocationProbe /><OverviewPage /></>} />
            <Route
              path="/protected"
              element={
                <ProtectedRoute>
                  <div data-testid="protected-ok">Authorized Protected View</div>
                </ProtectedRoute>
              }
            />
          </Route>
        </Routes>
      )

      // Loading state while auth refresh is in-flight
      expect(screen.getByText('Verifying authentication session...')).toBeInTheDocument()

      resolveRefresh({
        access_token: 'tok-live',
        token_type: 'bearer',
        expires_in: 900,
        user: NORMAL_USER,
      })

      expect(await screen.findByTestId('protected-ok')).toBeInTheDocument()
      const header = screen.getByRole('banner')
      expect(within(header).getByText('Jane Doe')).toBeInTheDocument()

      // Header Sign Out clears auth state and redirects to Overview
      await user.click(within(header).getByRole('button', { name: 'Sign out' }))
      await waitFor(() => expect(logoutSpy).toHaveBeenCalledTimes(1))
      expect(await screen.findByTestId('current-path')).toHaveTextContent('/')
      expect(within(screen.getByRole('banner')).getByRole('link', { name: /sign in/i })).toBeInTheDocument()
    })
  })
})
