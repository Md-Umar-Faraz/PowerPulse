import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import type { ApiErrorEnvelope, AuthTokenResponse } from '../types/api'

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL
const baseURL = rawBaseUrl !== undefined ? rawBaseUrl : ''

// Access token lives strictly in memory (never localStorage or sessionStorage)
let inMemoryAccessToken: string | null = null
let onSessionExpired: (() => void) | null = null
let inflightRefresh: Promise<string | null> | null = null

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken
}

export function setSessionExpiredHandler(handler: (() => void) | null): void {
  onSessionExpired = handler
}

export const apiClient = axios.create({
  baseURL,
  timeout: 30000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

const AUTH_NO_REFRESH_PATHS = [
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/refresh',
  '/api/v1/auth/logout',
]

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  if (inMemoryAccessToken && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${inMemoryAccessToken}`
  }
  return config
})

async function runSingleFlightRefresh(): Promise<string | null> {
  if (!inflightRefresh) {
    inflightRefresh = apiClient
      .post<AuthTokenResponse>('/api/v1/auth/refresh')
      .then(({ data }) => {
        setAccessToken(data.access_token)
        return data.access_token
      })
      .catch(() => {
        setAccessToken(null)
        onSessionExpired?.()
        return null
      })
      .finally(() => {
        inflightRefresh = null
      })
  }
  return inflightRefresh
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined
    const status = error.response?.status
    const reqUrl = originalRequest?.url ?? ''

    if (
      status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !AUTH_NO_REFRESH_PATHS.some((p) => reqUrl.includes(p))
    ) {
      originalRequest._retry = true
      const newToken = await runSingleFlightRefresh()
      if (newToken) {
        originalRequest.headers.Authorization = `Bearer ${newToken}`
        return apiClient(originalRequest)
      }
    }

    return Promise.reject(error)
  }
)

export class NormalizedApiError extends Error {
  status?: number
  code: string
  details?: Record<string, unknown>

  constructor(message: string, code: string, status?: number, details?: Record<string, unknown>) {
    super(message)
    this.name = 'NormalizedApiError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function extractApiError(err: unknown): NormalizedApiError {
  if (err instanceof NormalizedApiError) return err

  if (axios.isAxiosError(err)) {
    const axiosErr = err as AxiosError<ApiErrorEnvelope | { detail?: unknown }>
    if (!axiosErr.response) {
      return new NormalizedApiError(
        'Unable to reach the PowerPulse API server. Please verify the backend service is running.',
        'network_error'
      )
    }

    const { status, data } = axiosErr.response
    if (data && typeof data === 'object' && 'error' in data && data.error) {
      return new NormalizedApiError(
        data.error.message || `Request failed with status ${status}`,
        data.error.code || 'api_error',
        status,
        data.error.details
      )
    }

    if (data && typeof data === 'object' && 'detail' in data) {
      const detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)
      return new NormalizedApiError(detail, 'validation_error', status)
    }

    return new NormalizedApiError(`Request failed with HTTP ${status}`, 'http_error', status)
  }

  if (err instanceof Error) {
    return new NormalizedApiError(err.message, 'unexpected_error')
  }

  return new NormalizedApiError('An unexpected error occurred.', 'unexpected_error')
}
