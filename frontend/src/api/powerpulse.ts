import {
  apiClient,
  COLD_START_REQUEST_TIMEOUT_MS,
  completeAuthenticatedSession,
  extractApiError,
  FORECAST_REQUEST_TIMEOUT_MS,
  logoutSessionWithLock,
  refreshSessionWithLock,
} from './client'
import type {
  AuthTokenResponse,
  ConsumptionListResponse,
  ConsumptionRecord,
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
  async getHealthLive(): Promise<LiveHealthResponse> {
    try {
      const { data } = await apiClient.get<LiveHealthResponse>('/health/live', {
        timeout: COLD_START_REQUEST_TIMEOUT_MS,
      })
      return data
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
  async getConsumptionLatest(): Promise<ConsumptionRecord> {
    try {
      const { data } = await apiClient.get<ConsumptionRecord>('/api/v1/consumption/latest', {
        timeout: COLD_START_REQUEST_TIMEOUT_MS,
      })
      return data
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
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<ForecastRunResponse> {
    try {
      const resolvedTimeout =
        options?.timeoutMs ??
        (payload.model === 'RandomForest' ? FORECAST_REQUEST_TIMEOUT_MS : undefined)
      const requestConfig =
        resolvedTimeout !== undefined || options?.signal !== undefined
          ? {
              ...(resolvedTimeout !== undefined ? { timeout: resolvedTimeout } : {}),
              ...(options?.signal !== undefined ? { signal: options.signal } : {}),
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
  async getModelsInfo(): Promise<ModelsInfoResponse> {
    try {
      const { data } = await apiClient.get<ModelsInfoResponse>('/api/v1/models', {
        timeout: COLD_START_REQUEST_TIMEOUT_MS,
      })
      return data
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
