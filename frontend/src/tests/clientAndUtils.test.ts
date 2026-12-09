import React from 'react'
import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { AuthProvider, useAuth } from '../context/AuthContext'
import {
  apiClient,
  extractApiError,
  getAccessToken,
  NormalizedApiError,
  setAccessToken,
  setSessionExpiredHandler,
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
import type { UserResponse } from '../types/api'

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

describe('Stage 4A: API Client & Refresh Concurrency', () => {
  const defaultAdapter = apiClient.defaults.adapter

  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    setSessionExpiredHandler(null)
  })

  afterEach(() => {
    apiClient.defaults.adapter = defaultAdapter
    setAccessToken(null)
    setSessionExpiredHandler(null)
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
