import {
  apiClient,
  type ColdStartGetOptions,
  completeAuthenticatedSession,
  extractApiError,
  FORECAST_REQUEST_TIMEOUT_MS,
  getWithColdStartRetry,
  logoutSessionWithLock,
  refreshSessionWithLock,
} from './client'
import type {
  AuthTokenResponse,
  ConsumptionListResponse,
  ConsumptionRecord,
  ForecastCancelResponse,
  ForecastGenerateRequest,
  ForecastRunListResponse,
  ForecastRunResponse,
  LiveHealthResponse,
  LoginRequest,
  ModelEvaluationsResponse,
  ModelsInfoResponse,
  ReadyHealthResponse,
  RegisterRequest,
  UserListResponse,
  UserResponse,
  UserRoleUpdateRequest,
} from '../types/api'

export function createForecastRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const suffix = Math.random().toString(16).slice(2, 10)
  return `req-${Date.now().toString(36)}-${suffix}`
}

export interface ConsumptionQueryParams {
  start?: string
  end?: string
  include_invalid?: boolean
  limit?: number
  offset?: number
}

export interface ForecastHistoryParams {
  model?: string
  limit?: number
  offset?: number
}

export const powerpulseApi = {
  // Authentication
  async register(payload: RegisterRequest): Promise<AuthTokenResponse> {
    try {
      const { data } = await apiClient.post<AuthTokenResponse>('/api/v1/auth/register', payload)
      completeAuthenticatedSession(data.access_token)
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async login(payload: LoginRequest): Promise<AuthTokenResponse> {
    try {
      const { data } = await apiClient.post<AuthTokenResponse>('/api/v1/auth/login', payload)
      completeAuthenticatedSession(data.access_token)
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async refresh(options?: { requestTimeoutMs?: number }): Promise<AuthTokenResponse> {
    try {
      return await refreshSessionWithLock(options)
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async logout(): Promise<void> {
    try {
      await logoutSessionWithLock()
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getMe(): Promise<UserResponse> {
    try {
      const { data } = await apiClient.get<UserResponse>('/api/v1/auth/me')
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  // Administration
  async getAdminUsers(limit = 50, offset = 0): Promise<UserListResponse> {
    try {
      const { data } = await apiClient.get<UserListResponse>('/api/v1/admin/users', {
        params: { limit, offset },
      })
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async updateAdminUserRole(userId: string, payload: UserRoleUpdateRequest): Promise<UserResponse> {
    try {
      const { data } = await apiClient.patch<UserResponse>(`/api/v1/admin/users/${userId}`, payload)
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  // Health
  async getHealthLive(options?: ColdStartGetOptions): Promise<LiveHealthResponse> {
    try {
      return await getWithColdStartRetry<LiveHealthResponse>('/health/live', options)
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getHealthReady(): Promise<ReadyHealthResponse> {
    try {
      const { data } = await apiClient.get<ReadyHealthResponse>('/health/ready')
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  // Consumption
  async getConsumptionLatest(options?: ColdStartGetOptions): Promise<ConsumptionRecord> {
    try {
      return await getWithColdStartRetry<ConsumptionRecord>('/api/v1/consumption/latest', options)
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getConsumptionHistory(params: ConsumptionQueryParams): Promise<ConsumptionListResponse> {
    try {
      const { data } = await apiClient.get<ConsumptionListResponse>('/api/v1/consumption', { params })
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  // Forecasts
  async generateForecast(
    payload: ForecastGenerateRequest,
    options?: {
      signal?: AbortSignal
      timeoutMs?: number
      requestId?: string
      idempotencyKey?: string
    }
  ): Promise<ForecastRunResponse> {
    try {
      const resolvedTimeout =
        options?.timeoutMs ??
        (payload.model === 'RandomForest' ? FORECAST_REQUEST_TIMEOUT_MS : undefined)
      const headers: Record<string, string> = {}
      if (options?.requestId) {
        headers['X-Request-ID'] = options.requestId
      }
      if (options?.idempotencyKey) {
        headers['Idempotency-Key'] = options.idempotencyKey
      }
      const hasHeaders = Object.keys(headers).length > 0
      const requestConfig =
        resolvedTimeout !== undefined || options?.signal !== undefined || hasHeaders
          ? {
              ...(resolvedTimeout !== undefined ? { timeout: resolvedTimeout } : {}),
              ...(options?.signal !== undefined ? { signal: options.signal } : {}),
              ...(hasHeaders ? { headers } : {}),
            }
          : undefined
      const { data } = await apiClient.post<ForecastRunResponse>(
        '/api/v1/forecast/generate',
        payload,
        requestConfig
      )
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async cancelForecast(requestId: string): Promise<ForecastCancelResponse> {
    try {
      const { data } = await apiClient.post<ForecastCancelResponse>(
        `/api/v1/forecast/${encodeURIComponent(requestId)}/cancel`
      )
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getForecastHistory(params: ForecastHistoryParams): Promise<ForecastRunListResponse> {
    try {
      const { data } = await apiClient.get<ForecastRunListResponse>('/api/v1/forecast', { params })
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getForecastRun(runId: string): Promise<ForecastRunResponse> {
    try {
      const { data } = await apiClient.get<ForecastRunResponse>(`/api/v1/forecast/${runId}`)
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },

  // Models
  async getModelsInfo(options?: ColdStartGetOptions): Promise<ModelsInfoResponse> {
    try {
      return await getWithColdStartRetry<ModelsInfoResponse>('/api/v1/models', options)
    } catch (err) {
      throw extractApiError(err)
    }
  },

  async getModelEvaluations(model?: string): Promise<ModelEvaluationsResponse> {
    try {
      const { data } = await apiClient.get<ModelEvaluationsResponse>('/api/v1/models/evaluations', {
        params: model ? { model } : undefined,
      })
      return data
    } catch (err) {
      throw extractApiError(err)
    }
  },
}
