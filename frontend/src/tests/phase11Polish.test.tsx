import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { Cpu } from 'lucide-react'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { DashboardLayout } from '../layouts/DashboardLayout'
import { ProtectedRoute } from '../components/auth/ProtectedRoute'
import { StatCard } from '../components/ui/StatCard'
import { ModelPerformancePage } from '../pages/ModelPerformancePage'
import { powerpulseApi } from '../api/powerpulse'
import { setAccessToken } from '../api/client'
import type { ModelEvaluationsResponse, ModelsInfoResponse, UserResponse } from '../types/api'

function LocationProbe() {
  const { pathname } = useLocation()
  return <div data-testid="current-path">{pathname}</div>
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

const STANDARD_USER: UserResponse = {
  id: 'user-p116',
  email: 'user116@powerpulse.local',
  full_name: 'Standard User',
  role: 'user',
  is_active: true,
  created_at: '2026-12-10T00:00:00Z',
}

const ADMIN_USER: UserResponse = {
  id: 'admin-p116',
  email: 'admin116@powerpulse.local',
  full_name: 'Admin User',
  role: 'admin',
  is_active: true,
  created_at: '2026-12-10T00:00:00Z',
}

const SAMPLE_MODELS_INFO: ModelsInfoResponse = {
  selected_model: 'GradientBoosting',
  supported_models: ['GradientBoosting'],
  supported_horizons: [1, 2],
  models: [
    {
      model_name: 'GradientBoosting',
      is_selected: true,
      supported_horizons: [1, 2],
      sample_horizon_metadata: {
        horizon_hours: 1,
        horizon: '1h',
        model_type: 'GradientBoostingRegressor',
        feature_names: ['lag_1h'],
        val_mae: 0.31,
        val_rmse: 0.44,
        test_mae: 0.3,
        test_rmse: 0.43,
        hyperparameters: { n_estimators: 200, max_depth: 4, min_samples_split: 10 },
      },
    },
  ],
}

const SAMPLE_EVALUATIONS: ModelEvaluationsResponse = {
  selected_model: 'GradientBoosting',
  summaries: [
    {
      model_name: 'GradientBoosting',
      overall_test_mae: 0.3,
      overall_test_rmse: 0.43,
      overall_val_mae: 0.31,
      overall_val_rmse: 0.44,
      peak_test_mae: 0.45,
      peak_test_rmse: 0.61,
      avg_improvement_mae_pct: 48.0,
      avg_improvement_rmse_pct: 47.0,
      is_selected: true,
      selection_criteria: 'Lowest overall test MAE across 24 horizons',
    },
  ],
  evaluations: [],
}

describe('Phase 11.6 — UI Polish, Title Semantics & Logout Redirect', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    localStorage.clear()
  })

  afterEach(() => {
    setAccessToken(null)
    cleanup()
  })

  it('StatCard avoids mid-word break-words on model identifier KPI values', () => {
    render(
      <StatCard
        label="Selected ML Model"
        value="GradientBoosting"
        helper="Latest run: 24 horizons"
        icon={Cpu}
      />
    )

    const valueEl = screen.getByText('GradientBoosting')
    expect(valueEl).not.toHaveClass('break-words')
    expect(valueEl).not.toHaveClass('break-all')
    expect(valueEl).toHaveClass('text-lg', 'sm:text-xl')
  })

  it('ModelPerformancePage renders hyperparameters as discrete non-mid-word-breaking items', async () => {
    vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue(SAMPLE_MODELS_INFO)
    vi.spyOn(powerpulseApi, 'getModelEvaluations').mockResolvedValue(SAMPLE_EVALUATIONS)

    const { container } = renderWithProviders(
      ['/models'],
      <Routes>
        <Route path="/models" element={<ModelPerformancePage />} />
      </Routes>
    )

    expect(await screen.findByText('n_estimators=200')).toBeInTheDocument()
    expect(screen.getByText('max_depth=4')).toBeInTheDocument()
    expect(screen.getByText('min_samples_split=10')).toBeInTheDocument()
    expect(container.querySelector('.break-all')).toBeNull()
  })

  it('DashboardLayout displays restricted-access header and document title for non-admins on /admin/users', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
      access_token: 'tok-user',
      token_type: 'bearer',
      expires_in: 900,
      user: STANDARD_USER,
    })

    renderWithProviders(
      ['/admin/users'],
      <Routes>
        <Route element={<DashboardLayout />}>
          <Route path="/" element={<div>Overview Content</div>} />
          <Route
            path="/admin/users"
            element={
              <ProtectedRoute requireAdmin>
                <div>Admin Users Content</div>
              </ProtectedRoute>
            }
          />
        </Route>
      </Routes>
    )

    const heading = await screen.findByRole('heading', { level: 1 })
    await waitFor(() => expect(heading).toHaveTextContent('Administrator Access Required'))
    await waitFor(() => expect(document.title).toBe('PowerPulse — Access Restricted'))
    expect(screen.getByRole('heading', { level: 2, name: 'Administrator Access Required' })).toBeInTheDocument()
    cleanup()

    // Admin user still sees User Management title
    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
      access_token: 'tok-admin',
      token_type: 'bearer',
      expires_in: 900,
      user: ADMIN_USER,
    })

    renderWithProviders(
      ['/admin/users'],
      <Routes>
        <Route element={<DashboardLayout />}>
          <Route path="/" element={<div>Overview Content</div>} />
          <Route
            path="/admin/users"
            element={
              <ProtectedRoute requireAdmin>
                <div>Admin Users Content</div>
              </ProtectedRoute>
            }
          />
        </Route>
      </Routes>
    )

    const adminHeading = await screen.findByRole('heading', { level: 1 })
    await waitFor(() => expect(adminHeading).toHaveTextContent('User Management'))
    await waitFor(() => expect(document.title).toBe('PowerPulse — Admin Users'))
  })

  it('signing out from /history and /forecast lands cleanly on / rather than /login without redirect race', async () => {
    const user = userEvent.setup()

    for (const startPath of ['/history', '/forecast']) {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValueOnce({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: STANDARD_USER,
      })

      let resolveLogout!: () => void
      const deferredLogout = new Promise<void>((resolve) => {
        resolveLogout = resolve
      })
      const logoutSpy = vi.spyOn(powerpulseApi, 'logout').mockReturnValueOnce(deferredLogout)

      renderWithProviders(
        [startPath],
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route
              path="/"
              element={
                <>
                  <LocationProbe />
                  <div data-testid="overview-landing">Overview Landing</div>
                </>
              }
            />
            <Route
              path="/history"
              element={
                <ProtectedRoute>
                  <>
                    <LocationProbe />
                    <div data-testid="protected-history">History Content</div>
                  </>
                </ProtectedRoute>
              }
            />
            <Route
              path="/forecast"
              element={
                <ProtectedRoute>
                  <>
                    <LocationProbe />
                    <div data-testid="protected-forecast">Forecast Content</div>
                  </>
                </ProtectedRoute>
              }
            />
          </Route>
          <Route
            path="/login"
            element={
              <>
                <LocationProbe />
                <div data-testid="login-screen">Login Screen</div>
              </>
            }
          />
        </Routes>
      )

      expect(
        await screen.findByTestId(startPath === '/history' ? 'protected-history' : 'protected-forecast')
      ).toBeInTheDocument()

      const signOutBtn = within(screen.getByRole('banner')).getByRole('button', { name: 'Sign out' })
      await user.click(signOutBtn)
      expect(signOutBtn).toBeDisabled()
      expect(logoutSpy).toHaveBeenCalledTimes(1)

      resolveLogout()

      await waitFor(() => expect(screen.getByTestId('overview-landing')).toBeInTheDocument())
      expect(screen.getByTestId('current-path')).toHaveTextContent('/')
      expect(screen.queryByTestId('login-screen')).not.toBeInTheDocument()

      cleanup()
      vi.restoreAllMocks()
      setAccessToken(null)
    }
  })

  it('consistently redirects to / on Sign Out across all DashboardLayout routes including /admin/users and on logout API failure', async () => {
    const user = userEvent.setup()

    const cases: Array<{ path: string; failLogout: boolean }> = [
      { path: '/', failLogout: false },
      { path: '/consumption', failLogout: false },
      { path: '/models', failLogout: false },
      { path: '/forecast', failLogout: false },
      { path: '/history', failLogout: false },
      { path: '/admin/users', failLogout: false },
      { path: '/forecast', failLogout: true },
    ]

    for (const { path, failLogout } of cases) {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValueOnce({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })

      if (failLogout) {
        vi.spyOn(powerpulseApi, 'logout').mockRejectedValueOnce(new Error('Network offline'))
      } else {
        vi.spyOn(powerpulseApi, 'logout').mockResolvedValueOnce(undefined)
      }

      renderWithProviders(
        [path],
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route
              path="/"
              element={
                <>
                  <LocationProbe />
                  <div data-testid="overview-landing">Overview Landing</div>
                </>
              }
            />
            <Route path="/consumption" element={<div data-testid="page-consumption">Consumption</div>} />
            <Route path="/models" element={<div data-testid="page-models">Models</div>} />
            <Route
              path="/forecast"
              element={
                <ProtectedRoute>
                  <div data-testid="page-forecast">Forecast</div>
                </ProtectedRoute>
              }
            />
            <Route
              path="/history"
              element={
                <ProtectedRoute>
                  <div data-testid="page-history">History</div>
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/users"
              element={
                <ProtectedRoute requireAdmin>
                  <div data-testid="page-admin">Admin Users</div>
                </ProtectedRoute>
              }
            />
          </Route>
          <Route path="/login" element={<div data-testid="login-screen">Login Screen</div>} />
        </Routes>
      )

      const signOutBtn = await within(screen.getByRole('banner')).findByRole('button', {
        name: 'Sign out',
      })
      await user.click(signOutBtn)

      await waitFor(() => expect(screen.getByTestId('overview-landing')).toBeInTheDocument())
      expect(screen.getByTestId('current-path')).toHaveTextContent('/')
      expect(screen.queryByTestId('login-screen')).not.toBeInTheDocument()
      await waitFor(() =>
        expect(within(screen.getByRole('banner')).getByRole('link', { name: /sign in/i })).toBeInTheDocument()
      )

      cleanup()
      vi.restoreAllMocks()
      setAccessToken(null)
    }
  })
})
