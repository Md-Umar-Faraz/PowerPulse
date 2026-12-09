import { apiClient, extractApiError } from './client'
import type {
  ConsumptionListResponse,
  ConsumptionRecord,
  ForecastGenerateRequest,
  ForecastRunListResponse,
  ForecastRunResponse,
  LiveHealthResponse,
  ModelEvaluationsResponse,
  ModelsInfoResponse,
  ReadyHealthResponse,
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
  async getHealthLive(): Promise<LiveHealthResponse> {
    try {
      const { data } = await apiClient.get<LiveHealthResponse>('/health/live')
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

  async getConsumptionLatest(): Promise<ConsumptionRecord> {
    try {
      const { data } = await apiClient.get<ConsumptionRecord>('/api/v1/consumption/latest')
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

  async generateForecast(payload: ForecastGenerateRequest): Promise<ForecastRunResponse> {
    try {
      const { data } = await apiClient.post<ForecastRunResponse>('/api/v1/forecast/generate', payload)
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

  async getModelsInfo(): Promise<ModelsInfoResponse> {
    try {
      const { data } = await apiClient.get<ModelsInfoResponse>('/api/v1/models')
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
