import React from 'react'
import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { AuthProvider, useAuth } from '../context/AuthContext'
import {
  apiClient,
  AuthCoordinationError,
  COLD_START_REQUEST_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  extractApiError,
  FORECAST_REQUEST_TIMEOUT_MS,
  getAccessToken,
  getAuthChannelName,
  invalidateAuthSession,
  NormalizedApiError,
  refreshSessionWithLock,
  setAccessToken,
  setSessionExpiredHandler,
  withCrossTabRefreshLock,
} from '../api/client'
import { powerpulseApi } from '../api/powerpulse'
import {
  addHoursNaive,
  formatKwh,
  formatNaiveHourOnly,
  formatNaiveShort,
  formatNaiveTimestamp,
  formatUtcTimestamp,
  isValidNaiveDateTimeInput,
} from '../utils/format'
import type { AuthTokenResponse, UserResponse } from '../types/api'

const SAMPLE_USER: UserResponse = {
  id: 'u-1',
  email: 'tester@powerpulse.local',
  full_name: 'Test User',
  role: 'user',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

function makeAxiosHttpError(
  status: number,
  data: unknown,
  config: InternalAxiosRequestConfig,
  headers: Record<string, string> = {}
) {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    config,
    response: {
      status,
      statusText: 'Error',
      headers,
      config,
      data,
    },
  })
}

function installMockWebLocks() {
  let queue: Promise<void> = Promise.resolve()

  const mockLocks = {
    request: vi.fn(
      (
        _name: string,
        optionsOrCb: { signal?: AbortSignal } | (() => Promise<unknown>),
        maybeCb?: () => Promise<unknown>
      ) => {
        const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!

        if (options.signal?.aborted) {
          return Promise.reject(
            options.signal.reason ?? new DOMException('Aborted', 'AbortError')
          )
        }

        let rejectPendingWait: ((reason?: unknown) => void) | null = null
        let settled = false

        const run = queue.then(async () => {
          if (options.signal?.aborted) {
            throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
          }
          settled = true
          return await cb()
        })

        const nextQueue = run.then(
          () => undefined,
          () => undefined
        )
        queue = nextQueue

        if (!options.signal) {
          return run
        }

        const abortPromise = new Promise<never>((_resolve, reject) => {
          rejectPendingWait = reject
          options.signal!.addEventListener(
            'abort',
            () => {
              if (!settled) {
                reject(options.signal!.reason ?? new DOMException('Aborted', 'AbortError'))
              }
            },
            { once: true }
          )
        })
        void rejectPendingWait
        return Promise.race([run, abortPromise])
      }
    ),
  }

  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: mockLocks,
  })
  return mockLocks
}

describe('Stage 4A: API Client & Refresh Concurrency', () => {
  const defaultAdapter = apiClient.defaults.adapter
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')

  beforeEach(() => {
    vi.restoreAllMocks()
    invalidateAuthSession()
    setSessionExpiredHandler(null)
    installMockWebLocks()
  })

  afterEach(() => {
    apiClient.defaults.adapter = defaultAdapter
    invalidateAuthSession()
    setSessionExpiredHandler(null)
    if (originalLocksDescriptor) {
      Object.defineProperty(navigator, 'locks', originalLocksDescriptor)
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks
    }
    cleanup()
  })

  it('deduplicates concurrent 401 responses into a single refresh request and retries all callers', async () => {
    setAccessToken('expired-tok')
    let refreshCalls = 0
    const seenAuthHeaders: Record<string, string[]> = {}

    let resolveRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      resolveRefresh = resolve
    })

    apiClient.defaults.adapter = async (config) => {
      const url = config.url ?? ''
      if (url === '/api/v1/auth/refresh') {
        refreshCalls += 1
        await refreshGate
        return {
          data: {
            access_token: 'fresh-singleflight-tok',
            token_type: 'bearer',
            expires_in: 900,
            user: SAMPLE_USER,
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }

      const authHeader = String(config.headers?.Authorization ?? '')
      seenAuthHeaders[url] = seenAuthHeaders[url] ?? []
      seenAuthHeaders[url].push(authHeader)

      if (authHeader === 'Bearer expired-tok') {
        throw makeAxiosHttpError(401, { error: { code: 'token_expired', message: 'Expired' } }, config)
      }

      return {
        data: { ok: true, url },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }

    const req1 = apiClient.get('/api/v1/forecast')
    const req2 = apiClient.get('/api/v1/auth/me')

    // Unblock single-flight refresh once both 401s have entered runSingleFlightRefresh
    await waitFor(() => expect(refreshCalls).toBe(1))
    resolveRefresh()

    const [res1, res2] = await Promise.all([req1, req2])
    expect(res1.data).toEqual({ ok: true, url: '/api/v1/forecast' })
    expect(res2.data).toEqual({ ok: true, url: '/api/v1/auth/me' })
    expect(refreshCalls).toBe(1)
    expect(getAccessToken()).toBe('fresh-singleflight-tok')
    expect(seenAuthHeaders['/api/v1/forecast']).toEqual([
      'Bearer expired-tok',
      'Bearer fresh-singleflight-tok',
    ])
    expect(seenAuthHeaders['/api/v1/auth/me']).toEqual([
      'Bearer expired-tok',
      'Bearer fresh-singleflight-tok',
    ])
  })

  it('invokes session-expired handler and clears AuthContext state when refresh fails', async () => {
    let phase: 'boot' | 'authenticated' = 'boot'
    apiClient.defaults.adapter = async (config) => {
      const url = config.url ?? ''
      if (url === '/api/v1/auth/refresh') {
        if (phase === 'boot') {
          return {
            data: {
              access_token: 'initial-tok',
              token_type: 'bearer',
              expires_in: 900,
              user: SAMPLE_USER,
            },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }
        }
        throw makeAxiosHttpError(
          401,
          { error: { code: 'refresh_revoked', message: 'Session revoked' } },
          config
        )
      }
      throw makeAxiosHttpError(401, { error: { code: 'token_expired', message: 'Expired' } }, config)
    }

    function AuthProbe() {
      const { user, isAuthenticated, isLoading } = useAuth()
      if (isLoading) return React.createElement('span', null, 'loading')
      return React.createElement(
        'div',
        null,
        React.createElement('span', { 'data-testid': 'auth-flag' }, isAuthenticated ? 'yes' : 'no'),
        React.createElement('span', { 'data-testid': 'auth-email' }, user?.email ?? 'none')
      )
    }

    render(React.createElement(AuthProvider, null, React.createElement(AuthProbe)))

    expect(await screen.findByTestId('auth-flag')).toHaveTextContent('yes')
    expect(screen.getByTestId('auth-email')).toHaveTextContent('tester@powerpulse.local')
    expect(getAccessToken()).toBe('initial-tok')

    phase = 'authenticated'
    await act(async () => {
      await expect(powerpulseApi.getMe()).rejects.toBeInstanceOf(NormalizedApiError)
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-flag')).toHaveTextContent('no')
      expect(screen.getByTestId('auth-email')).toHaveTextContent('none')
      expect(getAccessToken()).toBeNull()
    })
  })

  it('normalizes network failures, FastAPI { detail } responses, and 429 Retry-After headers', () => {
    const netErr = extractApiError({
      isAxiosError: true,
      message: 'Network Error',
    })
    expect(netErr).toBeInstanceOf(NormalizedApiError)
    expect(netErr.code).toBe('network_error')
    expect(netErr.status).toBeUndefined()
    expect(netErr.message).toMatch(/Unable to reach the PowerPulse API server/i)

    const strDetailErr = extractApiError({
      isAxiosError: true,
      response: {
        status: 422,
        headers: {},
        data: { detail: 'Origin timestamp is outside dataset range.' },
      },
    })
    expect(strDetailErr.code).toBe('validation_error')
    expect(strDetailErr.status).toBe(422)
    expect(strDetailErr.message).toBe('Origin timestamp is outside dataset range.')

    const objDetailErr = extractApiError({
      isAxiosError: true,
      response: {
        status: 422,
        headers: {},
        data: { detail: [{ loc: ['body', 'forecast_origin'], msg: 'Invalid format' }] },
      },
    })
    expect(objDetailErr.code).toBe('validation_error')
    expect(objDetailErr.status).toBe(422)
    expect(objDetailErr.message).toContain('forecast_origin')

    const rateHeaderOnly = extractApiError({
      isAxiosError: true,
      response: {
        status: 429,
        headers: { 'retry-after': '17' },
        data: {},
      },
    })
    expect(rateHeaderOnly.status).toBe(429)
    expect(rateHeaderOnly.code).toBe('rate_limit_exceeded')
    expect(rateHeaderOnly.retryAfterSeconds).toBe(17)
    expect(rateHeaderOnly.message).toContain('17 second(s)')

    const rateEnvelope = extractApiError({
      isAxiosError: true,
      response: {
        status: 429,
        headers: {},
        data: {
          error: {
            code: 'rate_limit_exceeded',
            message: 'Too fast',
            details: { retry_after_seconds: 30 },
          },
        },
      },
    })
    expect(rateEnvelope.status).toBe(429)
    expect(rateEnvelope.retryAfterSeconds).toBe(30)
    expect(rateEnvelope.message).toBe('Too many requests. Please wait 30 second(s) before trying again.')
  })
})

describe('Stage 4A: Formatting & Naive Timestamp Utilities', () => {
  it('formats naive dataset timestamps without timezone conversion', () => {
    expect(formatNaiveTimestamp('')).toBe('—')
    expect(formatNaiveTimestamp('2010-11-26T20:00:00')).toBe('2010-11-26 20:00')
    expect(formatNaiveShort('')).toBe('')
    expect(formatNaiveShort('2010-11-26T20:00:00')).toBe('11-26 20:00')
    expect(formatNaiveHourOnly('')).toBe('')
    expect(formatNaiveHourOnly('2010-11-26T20:45:00')).toBe('20:45')
  })

  it('adds and subtracts hours across midnight, month-end, year-end, and leap-year boundaries', () => {
    // Midnight forward & backward
    expect(addHoursNaive('2010-05-10T23:00:00', 2)).toBe('2010-05-11T01:00:00')
    expect(addHoursNaive('2010-05-10T01:00:00', -2)).toBe('2010-05-09T23:00:00')

    // Month-end forward & backward (non-leap Feb)
    expect(addHoursNaive('2010-01-31T22:00:00', 3)).toBe('2010-02-01T01:00:00')
    expect(addHoursNaive('2010-03-01T00:00:00', -1)).toBe('2010-02-28T23:00:00')

    // Leap year Feb 29 (2008 is in UCI dataset)
    expect(addHoursNaive('2008-02-28T23:00:00', 2)).toBe('2008-02-29T01:00:00')
    expect(addHoursNaive('2008-02-29T23:00:00', 1)).toBe('2008-03-01T00:00:00')

    // Year-end rollover & 167h lookback window
    expect(addHoursNaive('2009-12-31T23:00:00', 2)).toBe('2010-01-01T01:00:00')
    expect(addHoursNaive('2010-01-01T00:00:00', -167)).toBe('2009-12-25T01:00:00')

    // Preserves naive arithmetic across typical DST dates without skipping/repeating hours
    expect(addHoursNaive('2010-03-28T00:00:00', 4)).toBe('2010-03-28T04:00:00')
  })

  it('validates naive datetime input strings including leap years and rejects invalid values', () => {
    expect(isValidNaiveDateTimeInput('2010-11-26T20:00')).toBe(true)
    expect(isValidNaiveDateTimeInput(' 2010-11-26T20:00:00 ')).toBe(true)
    expect(isValidNaiveDateTimeInput('2008-02-29T12:00')).toBe(true)

    expect(isValidNaiveDateTimeInput('')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-02-29T12:00')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-02-30T12:00')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-13-01T12:00')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-04-31T12:00')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-11-26T24:00')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-11-26T12:60')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-11-26T20:00:00Z')).toBe(false)
    expect(isValidNaiveDateTimeInput('2010-11-26 20:00')).toBe(false)
  })

  it('formats UTC timestamps and kWh values safely on valid and invalid inputs', () => {
    expect(formatUtcTimestamp('')).toBe('—')
    expect(formatUtcTimestamp('invalid-iso')).toBe('invalid-iso')
    expect(formatUtcTimestamp('2026-12-09T10:30:00Z')).toContain('2026')

    expect(formatKwh(1.23456)).toBe('1.235 kWh')
    expect(formatKwh(1.23456, 4)).toBe('1.2346 kWh')
    expect(formatKwh(0)).toBe('0.000 kWh')
    expect(formatKwh(null)).toBe('—')
    expect(formatKwh(undefined)).toBe('—')
    expect(formatKwh(Number.NaN)).toBe('—')
  })
})

describe('Phase 13.4.1: Cross-Tab Web Locks, Epoch Guards & Logout Races', () => {
  const defaultAdapter = apiClient.defaults.adapter
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
  const originalBroadcastChannel = globalThis.BroadcastChannel

  beforeEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
    window.sessionStorage.clear()
    invalidateAuthSession()
    setSessionExpiredHandler(null)
  })

  afterEach(() => {
    apiClient.defaults.adapter = defaultAdapter
    invalidateAuthSession()
    setSessionExpiredHandler(null)
    window.localStorage.clear()
    window.sessionStorage.clear()
    globalThis.BroadcastChannel = originalBroadcastChannel
    if (originalLocksDescriptor) {
      Object.defineProperty(navigator, 'locks', originalLocksDescriptor)
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks
    }
    cleanup()
  })

  it('prevents same-tab logout from being resurrected by a late refresh response (even if logout API fails)', async () => {
    installMockWebLocks()
    let resolveRefresh!: (val: unknown) => void
    const deferredRefresh = new Promise((resolve) => {
      resolveRefresh = resolve
    })

    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        const res = await deferredRefresh
        return { data: res, status: 200, statusText: 'OK', headers: {}, config }
      }
      if (config.url === '/api/v1/auth/logout') {
        throw makeAxiosHttpError(503, { error: { code: 'network', message: 'Offline' } }, config)
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }

    let authCtx!: ReturnType<typeof useAuth>
    function Harness() {
      authCtx = useAuth()
      return React.createElement(
        'div',
        null,
        React.createElement('span', { 'data-testid': 'is-auth' }, String(authCtx.isAuthenticated)),
        React.createElement('span', { 'data-testid': 'is-load' }, String(authCtx.isLoading))
      )
    }

    render(React.createElement(AuthProvider, null, React.createElement(Harness)))
    await waitFor(() => expect(screen.getByTestId('is-load')).toHaveTextContent('true'))

    // User initiates logout while initial restoreSession() refresh is still in flight;
    // epoch & in-memory token must invalidate immediately before network logout completes.
    let logoutPromise!: Promise<void>
    act(() => {
      logoutPromise = authCtx.logout()
    })
    expect(getAccessToken()).toBeNull()

    // Late refresh resolves -> epoch mismatch prevents restoring token or user,
    // and queued logout executes afterward (failing with 503) without restoring auth state.
    await act(async () => {
      resolveRefresh({
        access_token: 'late-stale-tok',
        token_type: 'bearer',
        expires_in: 900,
        user: SAMPLE_USER,
      })
      await expect(logoutPromise).rejects.toBeInstanceOf(NormalizedApiError)
    })

    expect(getAccessToken()).toBeNull()
    expect(screen.getByTestId('is-auth')).toHaveTextContent('false')
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('prevents cross-tab BroadcastChannel logout from being overwritten by an in-flight refresh', async () => {
    installMockWebLocks()
    const listeners = new Set<(event: MessageEvent) => void>()

    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      constructor(name: string) {
        this.name = name
      }
      postMessage(data: unknown) {
        for (const fn of listeners) {
          fn(new MessageEvent('message', { data }))
        }
      }
      set onmessageHandler(fn: ((event: MessageEvent) => void) | null) {
        this.onmessage = fn
      }
      close() {
        if (this.onmessage) listeners.delete(this.onmessage)
      }
    }

    globalThis.BroadcastChannel = class extends MockBroadcastChannel {
      constructor(name: string) {
        super(name)
        const proxy = (ev: MessageEvent) => this.onmessage?.(ev)
        listeners.add(proxy)
        this.close = () => listeners.delete(proxy)
      }
    } as unknown as typeof BroadcastChannel

    let resolveRefresh!: (val: unknown) => void
    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        const res = await new Promise((resolve) => {
          resolveRefresh = resolve
        })
        return { data: res, status: 200, statusText: 'OK', headers: {}, config }
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }

    function Harness() {
      const { isAuthenticated, isLoading } = useAuth()
      return React.createElement(
        'div',
        null,
        React.createElement('span', { 'data-testid': 'xt-load' }, String(isLoading)),
        React.createElement('span', { 'data-testid': 'xt-auth' }, String(isAuthenticated))
      )
    }

    render(React.createElement(AuthProvider, null, React.createElement(Harness)))
    await waitFor(() => expect(resolveRefresh).toBeTypeOf('function'))

    // Simulate another tab broadcasting logout before our refresh resolves
    act(() => {
      const otherTab = new BroadcastChannel(getAuthChannelName())
      otherTab.postMessage({ type: 'logout', epoch: 99 })
      otherTab.close()
    })

    await act(async () => {
      resolveRefresh({
        access_token: 'resurrected-jwt',
        token_type: 'bearer',
        expires_in: 900,
        user: SAMPLE_USER,
      })
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(getAccessToken()).toBeNull()
    expect(screen.getByTestId('xt-auth')).toHaveTextContent('false')
  })

  it('serializes overlapping logout and refresh through the cross-tab lock and releases lock on failure', async () => {
    installMockWebLocks()
    const events: string[] = []
    let releaseFirst!: () => void

    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        events.push('refresh-start')
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        events.push('refresh-end')
        return {
          data: {
            access_token: 'tok-1',
            token_type: 'bearer',
            expires_in: 900,
            user: SAMPLE_USER,
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      if (config.url === '/api/v1/auth/logout') {
        events.push('logout-http')
        return { data: { status: 'logged_out' }, status: 200, statusText: 'OK', headers: {}, config }
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }

    const refreshPromise = powerpulseApi.refresh().catch((e) => e)
    await waitFor(() => expect(events).toEqual(['refresh-start']))

    // Calling logout immediately bumps epoch and queues behind the active Web Lock before sending POST /logout
    const logoutPromise = powerpulseApi.logout()
    expect(events).toEqual(['refresh-start'])

    releaseFirst()
    const [refreshOutcome] = await Promise.all([refreshPromise, logoutPromise])
    expect(refreshOutcome).toBeInstanceOf(AuthCoordinationError)
    expect((refreshOutcome as AuthCoordinationError).code).toBe('session_invalidated')
    expect(events).toEqual(['refresh-start', 'refresh-end', 'logout-http'])
    expect(getAccessToken()).toBeNull()

    // Failing refresh releases the lock for subsequent callers
    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        throw makeAxiosHttpError(500, { error: { code: 'server_err', message: 'Boom' } }, config)
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }
    await expect(refreshSessionWithLock()).rejects.toThrow()
    let acquiredAfterFailure = false
    await withCrossTabRefreshLock(async () => {
      acquiredAfterFailure = true
    })
    expect(acquiredAfterFailure).toBe(true)
  })

  it('fails closed on lock acquisition timeout and in unsupported Web Locks environments without running task', async () => {
    // 1. Unsupported Web Locks environment -> fails closed, zero API calls, zero storage
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: undefined,
    })
    const adapterSpy = vi.fn()
    apiClient.defaults.adapter = adapterSpy

    await expect(refreshSessionWithLock()).rejects.toMatchObject({
      name: 'AuthCoordinationError',
      code: 'auth_lock_unsupported',
    })
    expect(adapterSpy).not.toHaveBeenCalled()
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)

    // 2. Lock timeout -> aborts wait cleanly and never executes task unlocked
    installMockWebLocks()
    let releaseHolder!: () => void
    const holder = withCrossTabRefreshLock(
      () =>
        new Promise<void>((resolve) => {
          releaseHolder = resolve
        })
    )
    let waiterExecuted = false
    await expect(
      withCrossTabRefreshLock(
        async () => {
          waiterExecuted = true
        },
        { timeoutMs: 25 }
      )
    ).rejects.toMatchObject({
      name: 'AuthCoordinationError',
      code: 'auth_lock_timeout',
    })
    expect(waiterExecuted).toBe(false)
    releaseHolder()
    await holder
  })

  it('coordinates concurrent tabs so waiting tab uses newly rotated cookie without submitting stale cookie or sharing bearer tokens', async () => {
    installMockWebLocks()
    const postedBroadcasts: Array<{ type: string; epoch: number }> = []
    globalThis.BroadcastChannel = class {
      postMessage(msg: { type: string; epoch: number }) {
        postedBroadcasts.push(msg)
      }
      close() {}
    } as unknown as typeof BroadcastChannel

    // Simulated shared browser HttpOnly cookie jar updated before response resolves
    let sharedHttpCookie = 'refresh-cookie-1'
    const submittedCookies: string[] = []
    let releaseTab1!: () => void

    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        const sent = sharedHttpCookie
        submittedCookies.push(sent)
        if (submittedCookies.length === 1) {
          await new Promise<void>((resolve) => {
            releaseTab1 = resolve
          })
          sharedHttpCookie = 'refresh-cookie-2'
          return {
            data: { access_token: 'jwt-tab-1', token_type: 'bearer', expires_in: 900, user: SAMPLE_USER },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }
        }
        sharedHttpCookie = 'refresh-cookie-3'
        return {
          data: { access_token: 'jwt-tab-2', token_type: 'bearer', expires_in: 900, user: SAMPLE_USER },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }

    // Tab 1 enters Web Lock first and sends refresh-cookie-1
    const tab1Promise = refreshSessionWithLock()
    await waitFor(() => expect(submittedCookies).toEqual(['refresh-cookie-1']))

    // Tab 2 waits behind Web Lock (directly invoking cross-tab lock as a separate tab would)
    let tab2Token: string | null = null
    const tab2Promise = withCrossTabRefreshLock(async () => {
      const { data } = await apiClient.post<AuthTokenResponse>('/api/v1/auth/refresh')
      tab2Token = data.access_token
      return data
    })

    // Tab 2 must NOT have submitted the stale refresh-cookie-1 while Tab 1 is mid-rotation
    expect(submittedCookies).toEqual(['refresh-cookie-1'])

    releaseTab1()
    const [tab1Data, tab2Data] = await Promise.all([tab1Promise, tab2Promise])

    expect(tab1Data.access_token).toBe('jwt-tab-1')
    expect(tab2Token).toBe('jwt-tab-2')
    expect(tab2Data.access_token).toBe('jwt-tab-2')
    // Crucially: Tab 2 submitted the newly rotated refresh-cookie-2, never stale refresh-cookie-1
    expect(submittedCookies).toEqual(['refresh-cookie-1', 'refresh-cookie-2'])
    // Non-secret broadcast never includes bearer tokens or cookies
    expect(JSON.stringify(postedBroadcasts)).not.toContain('jwt-tab-1')
    expect(JSON.stringify(postedBroadcasts)).not.toContain('refresh-cookie')
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('prevents a stale refresh response from overwriting a newer login session', async () => {
    installMockWebLocks()
    let resolveStaleRefresh!: (val: unknown) => void

    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/api/v1/auth/refresh') {
        const res = await new Promise((resolve) => {
          resolveStaleRefresh = resolve
        })
        return { data: res, status: 200, statusText: 'OK', headers: {}, config }
      }
      if (config.url === '/api/v1/auth/login') {
        return {
          data: {
            access_token: 'newer-login-jwt',
            token_type: 'bearer',
            expires_in: 900,
            user: { ...SAMPLE_USER, email: 'newer@powerpulse.local' },
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      throw new Error(`Unexpected URL: ${config.url}`)
    }

    let authCtx!: ReturnType<typeof useAuth>
    function Harness() {
      authCtx = useAuth()
      return React.createElement('span', { 'data-testid': 'cur-email' }, authCtx.user?.email ?? 'none')
    }

    render(React.createElement(AuthProvider, null, React.createElement(Harness)))
    await waitFor(() => expect(resolveStaleRefresh).toBeTypeOf('function'))

    // User completes login while stale boot refresh is still pending
    await act(async () => {
      await authCtx.login({ email: 'newer@powerpulse.local', password: 'Password123' })
    })
    expect(getAccessToken()).toBe('newer-login-jwt')
    expect(screen.getByTestId('cur-email')).toHaveTextContent('newer@powerpulse.local')

    // Stale refresh finally resolves -> must NOT overwrite newer login token or user
    await act(async () => {
      resolveStaleRefresh({
        access_token: 'stale-boot-jwt',
        token_type: 'bearer',
        expires_in: 900,
        user: { ...SAMPLE_USER, email: 'stale@powerpulse.local' },
      })
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(getAccessToken()).toBe('newer-login-jwt')
    expect(screen.getByTestId('cur-email')).toHaveTextContent('newer@powerpulse.local')
  })

  it('scopes 65s cold-start timeout strictly to wake-up GETs and boot restore while keeping 30s default', async () => {
    installMockWebLocks()
    const recordedCalls: Array<{ method: string; url: string; timeout?: number }> = []

    apiClient.defaults.adapter = async (config) => {
      const method = String(config.method ?? 'get').toUpperCase()
      const url = config.url ?? ''
      recordedCalls.push({ method, url, timeout: config.timeout })

      if (url === '/api/v1/auth/login' || url === '/api/v1/auth/register' || url === '/api/v1/auth/refresh') {
        return {
          data: { access_token: 'tok-1', token_type: 'bearer', expires_in: 900, user: SAMPLE_USER },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      if (url === '/api/v1/consumption') {
        return {
          data: { total: 0, limit: 10, offset: 0, start: null, end: null, items: [] },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      }
      if (url === '/api/v1/forecast') {
        return { data: { total: 0, limit: 10, offset: 0, items: [] }, status: 200, statusText: 'OK', headers: {}, config }
      }
      if (url === '/api/v1/models/evaluations') {
        return { data: { selected_model: 'GradientBoosting', summaries: [], evaluations: [] }, status: 200, statusText: 'OK', headers: {}, config }
      }
      if (url === '/api/v1/admin/users') {
        return { data: { total: 0, items: [] }, status: 200, statusText: 'OK', headers: {}, config }
      }
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }

    expect(apiClient.defaults.timeout).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30000)
    expect(COLD_START_REQUEST_TIMEOUT_MS).toBe(65000)

    // Cold-start candidate GETs -> 65s
    await powerpulseApi.getHealthLive()
    await powerpulseApi.getConsumptionLatest()
    await powerpulseApi.getModelsInfo()

    // Ordinary GETs -> 30s default
    await powerpulseApi.getHealthReady()
    await powerpulseApi.getConsumptionHistory({})
    await powerpulseApi.getForecastHistory({})
    await powerpulseApi.getForecastRun('run-1')
    await powerpulseApi.getModelEvaluations()
    await powerpulseApi.getMe()
    await powerpulseApi.getAdminUsers()

    // Mutating requests & standard refresh -> 30s default
    await powerpulseApi.login({ email: 'a@b.com', password: 'Password123' })
    await powerpulseApi.register({ email: 'a@b.com', full_name: 'A', password: 'Password123' })
    await powerpulseApi.refresh()
    await powerpulseApi.generateForecast({ forecast_origin: '2010-11-26T20:00:00', model: 'auto' })
    await powerpulseApi.updateAdminUserRole('u-1', { role: 'admin', is_active: true })
    await powerpulseApi.logout()

    const byUrl = new Map(recordedCalls.map((c) => [`${c.method} ${c.url}`, c.timeout]))
    expect(byUrl.get('GET /health/live')).toBe(COLD_START_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/consumption/latest')).toBe(COLD_START_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/models')).toBe(COLD_START_REQUEST_TIMEOUT_MS)

    expect(byUrl.get('GET /health/ready')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/consumption')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/forecast')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/forecast/run-1')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/models/evaluations')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/auth/me')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('GET /api/v1/admin/users')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)

    expect(byUrl.get('POST /api/v1/auth/login')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('POST /api/v1/auth/register')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('POST /api/v1/auth/refresh')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('POST /api/v1/forecast/generate')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('PATCH /api/v1/admin/users/u-1')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    expect(byUrl.get('POST /api/v1/auth/logout')).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
  })

  it('classifies ECONNABORTED as request_timeout while preserving network_error, HTTP errors, and zero mutation retries', async () => {
    installMockWebLocks()
    const adapterCalls: Array<{ url: string; timeout?: number }> = []
    apiClient.defaults.adapter = async (config) => {
      adapterCalls.push({ url: config.url ?? '', timeout: config.timeout })
      throw Object.assign(new Error('timeout of 30000ms exceeded'), {
        isAxiosError: true,
        code: 'ECONNABORTED',
        config,
      })
    }

    // Mutating operations and refresh must never auto-retry on timeout
    for (const op of [
      () => powerpulseApi.login({ email: 'a@b.com', password: 'Password123' }),
      () => powerpulseApi.register({ email: 'a@b.com', full_name: 'A', password: 'Password123' }),
      () => powerpulseApi.refresh(),
      () => powerpulseApi.generateForecast({ forecast_origin: '2010-11-26T20:00:00', model: 'auto' }),
      () => powerpulseApi.logout(),
    ]) {
      let caught: unknown = null
      try {
        await op()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(NormalizedApiError)
      const norm = caught as NormalizedApiError
      expect(norm.code).toBe('request_timeout')
      expect(norm.message).toMatch(/waking up|retry/i)
    }
    expect(adapterCalls).toHaveLength(5)

    // Ordinary network failures remain network_error
    const netErr = extractApiError(
      Object.assign(new Error('Network Error'), {
        isAxiosError: true,
        code: 'ERR_NETWORK',
        config: {},
      })
    )
    expect(netErr.code).toBe('network_error')

    // HTTP errors preserve status-based classification
    const httpErr = extractApiError(
      makeAxiosHttpError(
        429,
        { error: { code: 'rate_limit_exceeded', message: 'Slow down' } },
        {} as InternalAxiosRequestConfig,
        { 'retry-after': '12' }
      )
    )
    expect(httpErr.code).toBe('rate_limit_exceeded')
    expect(httpErr.status).toBe(429)
    expect(httpErr.retryAfterSeconds).toBe(12)

    // Initial AuthProvider boot restore uses 65s cold-start timeout, executes once, and recovers cleanly on timeout
    adapterCalls.length = 0
    function BootProbe() {
      const { isAuthenticated, isLoading } = useAuth()
      if (isLoading) return React.createElement('span', null, 'booting')
      return React.createElement('span', { 'data-testid': 'boot-auth' }, isAuthenticated ? 'yes' : 'no')
    }

    render(React.createElement(AuthProvider, null, React.createElement(BootProbe)))
    expect(await screen.findByTestId('boot-auth')).toHaveTextContent('no')
    expect(adapterCalls).toEqual([
      { url: '/api/v1/auth/refresh', timeout: COLD_START_REQUEST_TIMEOUT_MS },
    ])
    expect(getAccessToken()).toBeNull()
  })

  it('uses extended FORECAST_REQUEST_TIMEOUT_MS for RandomForest and classifies aborted requests as request_cancelled', async () => {
    installMockWebLocks()
    const recorded: Array<{ model?: string; timeout?: number; hasSignal: boolean }> = []
    apiClient.defaults.adapter = async (config) => {
      const parsed = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
      recorded.push({
        model: parsed?.model,
        timeout: config.timeout,
        hasSignal: Boolean(config.signal),
      })
      return {
        data: {
          run_id: 'r-1',
          model_name: parsed?.model ?? 'GradientBoosting',
          is_selected_default: true,
          forecast_origin: '2010-11-26T20:00:00',
          horizon_count: 24,
          inference_time_ms: 50,
          source: 'api',
          created_at: '2026-12-31T00:00:00Z',
          points: [],
        },
        status: 201,
        statusText: 'Created',
        headers: {},
        config,
      }
    }

    expect(FORECAST_REQUEST_TIMEOUT_MS).toBe(90000)

    await powerpulseApi.generateForecast({
      forecast_origin: '2010-11-26T20:00:00',
      model: 'GradientBoosting',
    })
    await powerpulseApi.generateForecast({
      forecast_origin: '2010-11-26T20:00:00',
      model: 'RandomForest',
    })

    const controller = new AbortController()
    await powerpulseApi.generateForecast(
      { forecast_origin: '2010-11-26T20:00:00', model: 'auto' },
      { signal: controller.signal, timeoutMs: FORECAST_REQUEST_TIMEOUT_MS }
    )

    expect(recorded).toEqual([
      { model: 'GradientBoosting', timeout: DEFAULT_REQUEST_TIMEOUT_MS, hasSignal: false },
      { model: 'RandomForest', timeout: FORECAST_REQUEST_TIMEOUT_MS, hasSignal: false },
      { model: 'auto', timeout: FORECAST_REQUEST_TIMEOUT_MS, hasSignal: true },
    ])

    const cancelErr = extractApiError(
      Object.assign(new Error('canceled'), {
        isAxiosError: true,
        code: 'ERR_CANCELED',
        config: {},
      })
    )
    expect(cancelErr.code).toBe('request_cancelled')
  })

  it('retries strictly allowlisted cold-start GET endpoints on transient 502/503 with bounded attempts', async () => {
    installMockWebLocks()
    const { getWithColdStartRetry } = await import('../api/client')

    const seenPaths: string[] = []
    let attempt = 0
    apiClient.defaults.adapter = async (config) => {
      seenPaths.push(`${(config.method ?? 'get').toUpperCase()} ${config.url}`)
      attempt += 1
      if (attempt === 1) {
        throw makeAxiosHttpError(502, { message: 'Bad Gateway' }, config)
      }
      if (attempt === 2) {
        throw makeAxiosHttpError(503, { message: 'Service Unavailable' }, config)
      }
      return {
        data: { status: 'ok', app_name: 'PowerPulse', version: '1.0.0' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }

    const live = await powerpulseApi.getHealthLive({ retryDelaysMs: [1, 1] })
    expect(live.status).toBe('ok')
    expect(seenPaths).toEqual(['GET /health/live', 'GET /health/live', 'GET /health/live'])

    // Persistent 502 stops strictly after 2 additional attempts (3 total) and preserves error status
    attempt = 0
    seenPaths.length = 0
    apiClient.defaults.adapter = async (config) => {
      seenPaths.push(`${(config.method ?? 'get').toUpperCase()} ${config.url}`)
      throw makeAxiosHttpError(502, { message: 'Still starting' }, config)
    }
    await expect(powerpulseApi.getModelsInfo({ retryDelaysMs: [1, 1] })).rejects.toMatchObject({
      name: 'NormalizedApiError',
      status: 502,
      code: 'http_error',
    })
    expect(seenPaths).toHaveLength(3)

    // Non-allowlisted path rejects directly
    await expect(getWithColdStartRetry('/api/v1/forecast')).rejects.toThrow(/not permitted/i)
  })

  it('never retries POST requests or non-502/503 errors, and respects AbortSignal and timeout budget', async () => {
    installMockWebLocks()
    let callCount = 0
    apiClient.defaults.adapter = async (config) => {
      callCount += 1
      const status = config.headers?.['X-Test-Status'] ? Number(config.headers['X-Test-Status']) : 502
      if (status === 408) {
        throw Object.assign(new Error('timeout of 1000ms exceeded'), {
          isAxiosError: true,
          code: 'ECONNABORTED',
          config,
        })
      }
      throw makeAxiosHttpError(status, { detail: `err-${status}` }, config)
    }

    // POST forecast receiving 503 must NOT retry
    await expect(
      powerpulseApi.generateForecast({ forecast_origin: '2010-11-26T20:00:00', model: 'GradientBoosting' })
    ).rejects.toMatchObject({ code: 'validation_error' })
    expect(callCount).toBe(1)

    // POST login receiving 502 must NOT retry
    callCount = 0
    await expect(
      powerpulseApi.login({ email: 'a@b.com', password: 'secret' })
    ).rejects.toMatchObject({ code: 'validation_error' })
    expect(callCount).toBe(1)

    // Allowlisted GET receiving 500 or 404 must NOT retry
    callCount = 0
    apiClient.defaults.adapter = async (config) => {
      callCount += 1
      throw makeAxiosHttpError(500, { detail: 'Internal error' }, config)
    }
    await expect(powerpulseApi.getConsumptionLatest({ retryDelaysMs: [1, 1] })).rejects.toMatchObject({
      status: 500,
    })
    expect(callCount).toBe(1)

    // AbortSignal stops backoff immediately without issuing retry request
    callCount = 0
    const controller = new AbortController()
    apiClient.defaults.adapter = async (config) => {
      callCount += 1
      throw makeAxiosHttpError(502, { message: 'Bad Gateway' }, config)
    }
    const abortedPromise = powerpulseApi.getConsumptionLatest({
      signal: controller.signal,
      retryDelaysMs: [200, 200],
    })
    setTimeout(() => controller.abort(), 15)
    await expect(abortedPromise).rejects.toMatchObject({ code: 'request_cancelled' })
    expect(callCount).toBe(1)

    // Timeout budget shorter than retry backoff stops immediately
    callCount = 0
    await expect(
      powerpulseApi.getHealthLive({ timeoutMs: 20, retryDelaysMs: [500, 500] })
    ).rejects.toMatchObject({ status: 502 })
    expect(callCount).toBe(1)
  })
})
