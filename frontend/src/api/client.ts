import axios, { AxiosError } from 'axios'
import type { ApiErrorEnvelope } from '../types/api'

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL
const baseURL = rawBaseUrl !== undefined ? rawBaseUrl : ''

export const apiClient = axios.create({
  baseURL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
})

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
