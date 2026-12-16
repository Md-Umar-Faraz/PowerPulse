import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider, useAuth } from '../context/AuthContext'
import { ProtectedRoute } from '../components/auth/ProtectedRoute'
import { LoginPage } from '../pages/LoginPage'
import { RegisterPage } from '../pages/RegisterPage'
import { OverviewPage } from '../pages/OverviewPage'
import { apiClient, extractApiError, getAccessToken, setAccessToken } from '../api/client'
import { powerpulseApi } from '../api/powerpulse'
import type { UserResponse } from '../types/api'

const MOCK_USER: UserResponse = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'jane@powerpulse.local',
  full_name: 'Jane Doe',
  role: 'user',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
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

function LocationDisplay() {
  const loc = useLocation()
  return <div data-testid="location-display">{loc.pathname}</div>
}

describe('PowerPulse Frontend Authentication', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setAccessToken(null)
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders login page with password visibility toggle and validates inputs', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    const user = userEvent.setup()

    renderWithProviders(
      ['/login'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    )

    const emailInput = await screen.findByLabelText(/email address/i)
    const passwordInput = screen.getByLabelText(/^password$/i) as HTMLInputElement
    expect(passwordInput.type).toBe('password')

    await user.click(screen.getByRole('button', { name: /show entered characters/i }))
    expect(passwordInput.type).toBe('text')

    await user.type(emailInput, 'invalid-email')
    await user.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByText(/please enter a valid email address/i)).toBeInTheDocument()
  })

  it('validates registration form fields and calls register API without storing refresh token in storage', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    const regSpy = vi.spyOn(powerpulseApi, 'register').mockResolvedValueOnce({
      access_token: 'jwt-access-1',
      token_type: 'bearer',
      expires_in: 900,
      user: MOCK_USER,
    })

    const user = userEvent.setup()
    renderWithProviders(
      ['/register'],
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/" element={<LocationDisplay />} />
      </Routes>
    )

    await user.type(await screen.findByLabelText(/full name/i), 'Jane Doe')
    await user.type(screen.getByLabelText(/email address/i), 'jane@powerpulse.local')
    await user.type(screen.getByLabelText(/^password$/i), 'short')
    await user.type(screen.getByLabelText(/confirm password/i), 'short')
    await user.click(screen.getByRole('button', { name: /create account/i }))

    expect(await screen.findByText(/at least 8 characters/i)).toBeInTheDocument()
    expect(regSpy).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText(/^password$/i))
    await user.clear(screen.getByLabelText(/confirm password/i))
    await user.type(screen.getByLabelText(/^password$/i), 'StrongPass123')
    await user.type(screen.getByLabelText(/confirm password/i), 'StrongPass123')
    await user.click(screen.getByRole('button', { name: /create account/i }))

    await waitFor(() => {
      expect(regSpy).toHaveBeenCalledWith({
        email: 'jane@powerpulse.local',
        full_name: 'Jane Doe',
        password: 'StrongPass123',
      })
    })
    expect(await screen.findByTestId('location-display')).toHaveTextContent('/')
    expect(getAccessToken()).toBe('jwt-access-1')
    expect(localStorage.getItem('powerpulse_refresh_token')).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })

  it('redirects unauthenticated users from ProtectedRoute to /login and returns after login', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    vi.spyOn(powerpulseApi, 'login').mockResolvedValueOnce({
      access_token: 'jwt-access-login',
      token_type: 'bearer',
      expires_in: 900,
      user: MOCK_USER,
    })

    const user = userEvent.setup()
    renderWithProviders(
      ['/forecast'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/forecast"
          element={
            <ProtectedRoute>
              <div>Protected Forecast View</div>
            </ProtectedRoute>
          }
        />
      </Routes>
    )

    expect(await screen.findByRole('heading', { name: /sign in to powerpulse/i })).toBeInTheDocument()

    await user.type(screen.getByLabelText(/email address/i), 'jane@powerpulse.local')
    await user.type(screen.getByLabelText(/^password$/i), 'StrongPass123')
    await user.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await screen.findByText('Protected Forecast View')).toBeInTheDocument()
  })

  it('allows public Overview route without authentication and handles logout', async () => {
    vi.spyOn(powerpulseApi, 'refresh').mockResolvedValueOnce({
      access_token: 'jwt-restored',
      token_type: 'bearer',
      expires_in: 900,
      user: MOCK_USER,
    })
    vi.spyOn(powerpulseApi, 'logout').mockResolvedValueOnce()
    vi.spyOn(powerpulseApi, 'getConsumptionLatest').mockResolvedValue({
      timestamp: '2010-11-26T20:00:00',
      energy_kwh: 1.1637,
      valid_minutes: 60,
      expected_minutes: 60,
      coverage_pct: 100,
      is_valid: true,
      data_split: 'test',
    })
    vi.spyOn(powerpulseApi, 'getModelsInfo').mockResolvedValue({
      selected_model: 'GradientBoosting',
      supported_models: ['GradientBoosting', 'RandomForest'],
      supported_horizons: [1, 2, 3],
      models: [],
    })
    vi.spyOn(powerpulseApi, 'getConsumptionHistory').mockResolvedValue({
      total: 1,
      limit: 168,
      offset: 0,
      start: null,
      end: null,
      items: [
        {
          timestamp: '2010-11-26T20:00:00',
          energy_kwh: 1.1637,
          valid_minutes: 60,
          expected_minutes: 60,
          coverage_pct: 100,
          is_valid: true,
          data_split: 'test',
        },
      ],
    })
    vi.spyOn(powerpulseApi, 'getForecastHistory').mockResolvedValue({
      total: 0,
      limit: 5,
      offset: 0,
      items: [],
    })

    function LogoutTester() {
      const { user, isAuthenticated, logout } = useAuth()
      return (
        <div>
          <span data-testid="auth-state">{isAuthenticated ? user?.email : 'anonymous'}</span>
          <button type="button" onClick={() => void logout()}>
            Do Logout
          </button>
          <OverviewPage />
        </div>
      )
    }

    const user = userEvent.setup()
    renderWithProviders(
      ['/'],
      <Routes>
        <Route path="/" element={<LogoutTester />} />
      </Routes>
    )

    expect(await screen.findByTestId('auth-state')).toHaveTextContent('jane@powerpulse.local')
    expect(await screen.findByText(/latest historical observation/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Do Logout' }))
    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('anonymous')
      expect(getAccessToken()).toBeNull()
    })
    expect(await screen.findByText(/authentication required for 24h ml forecasting/i)).toBeInTheDocument()
  })

  it('automatically refreshes access token on 401 and retries original API request', async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (
          _name: string,
          optionsOrCb: unknown,
          maybeCb?: () => Promise<unknown>
        ) => {
          const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!
          return cb()
        },
      },
    })

    try {
      setAccessToken('expired-access-token')
      let callCount = 0

      apiClient.defaults.adapter = async (config) => {
        if (config.url === '/api/v1/auth/refresh') {
          return {
            data: {
              access_token: 'fresh-access-token',
              token_type: 'bearer',
              expires_in: 900,
              user: MOCK_USER,
            },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }
        }

        callCount += 1
        if (callCount === 1) {
          const err = new Error('Unauthorized') as Error & {
            isAxiosError: boolean
            config: typeof config
            response: { status: number; data: unknown; statusText: string; headers: object; config: typeof config }
          }
          err.isAxiosError = true
          err.config = config
          err.response = {
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            config,
            data: { error: { code: 'token_expired', message: 'Expired' } },
          }
          throw err
        }

        return {
          data: MOCK_USER,
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }

      const me = await powerpulseApi.getMe()
      expect(me.email).toBe('jane@powerpulse.local')
      expect(callCount).toBe(2)
      expect(getAccessToken()).toBe('fresh-access-token')
    } finally {
      if (originalLocks) {
        Object.defineProperty(navigator, 'locks', originalLocks)
      } else {
        delete (navigator as unknown as Record<string, unknown>).locks
      }
    }
  })

  it('formats 429 rate-limit responses with Retry-After cleanly in UI and error normalizer', async () => {
    const err429 = {
      isAxiosError: true,
      response: {
        status: 429,
        headers: { 'retry-after': '45' },
        data: {
          error: {
            code: 'rate_limit_exceeded',
            message: 'Rate limit exceeded.',
            details: { retry_after_seconds: 45 },
          },
        },
      },
    }
    const normalized = extractApiError(err429)
    expect(normalized.status).toBe(429)
    expect(normalized.code).toBe('rate_limit_exceeded')
    expect(normalized.retryAfterSeconds).toBe(45)
    expect(normalized.message).toContain('45 second(s)')

    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    vi.spyOn(powerpulseApi, 'login').mockRejectedValueOnce(normalized)

    const user = userEvent.setup()
    renderWithProviders(
      ['/login'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    )

    await user.type(await screen.findByLabelText(/email address/i), 'jane@powerpulse.local')
    await user.type(screen.getByLabelText(/^password$/i), 'StrongPass123')
    await user.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await screen.findByText(/please wait 45 second\(s\)/i)).toBeInTheDocument()
  })

  it('gives password input and visibility toggle distinct accessible names with aria-pressed and keyboard support on LoginPage and RegisterPage', async () => {
    const user = userEvent.setup()

    // LoginPage check
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    renderWithProviders(
      ['/login'],
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    )

    const loginPwdNodes = await screen.findAllByLabelText(/password/i)
    expect(loginPwdNodes).toHaveLength(1)
    const loginPwd = loginPwdNodes[0] as HTMLInputElement
    expect(loginPwd.tagName).toBe('INPUT')
    expect(loginPwd.type).toBe('password')

    const loginToggle = screen.getByRole('button', { name: 'Show entered characters' })
    expect(loginToggle).toHaveAttribute('aria-pressed', 'false')
    loginToggle.focus()
    await user.keyboard('{Enter}')
    expect(loginPwd.type).toBe('text')
    expect(screen.getByRole('button', { name: 'Hide entered characters' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.keyboard(' ')
    expect(loginPwd.type).toBe('password')

    cleanup()
    vi.restoreAllMocks()
    setAccessToken(null)

    // RegisterPage check (Password + Confirm password inputs only; toggle button never collides)
    vi.spyOn(powerpulseApi, 'refresh').mockRejectedValueOnce(new Error('No session'))
    renderWithProviders(
      ['/register'],
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>
    )

    const regPwdNodes = await screen.findAllByLabelText(/password/i)
    expect(regPwdNodes).toHaveLength(2)
    expect(regPwdNodes.every((el) => el.tagName === 'INPUT')).toBe(true)

    const regToggle = screen.getByRole('button', { name: 'Show entered characters' })
    expect(regToggle).toHaveAttribute('aria-pressed', 'false')
    regToggle.focus()
    await user.keyboard('{Enter}')
    expect((screen.getByLabelText(/^password$/i) as HTMLInputElement).type).toBe('text')
    expect((screen.getByLabelText(/confirm password/i) as HTMLInputElement).type).toBe('text')
    expect(screen.getByRole('button', { name: 'Hide entered characters' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })
})
