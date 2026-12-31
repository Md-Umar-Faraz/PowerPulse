export type ForecastModelOption = 'auto' | 'GradientBoosting' | 'RandomForest'
export type UserRole = 'user' | 'admin'

export interface UserResponse {
  id: string
  email: string
  full_name: string
  role: UserRole
  is_active: boolean
  created_at: string
}

export interface AuthTokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  user: UserResponse
}

export interface LoginRequest {
  email: string
  password: string
}

export interface RegisterRequest {
  email: string
  full_name: string
  password: string
}

export interface UserListResponse {
  total: number
  items: UserResponse[]
}

export interface UserRoleUpdateRequest {
  role: UserRole
  is_active?: boolean
}

export interface ApiErrorDetail {
  code: string
  message: string
  details?: Record<string, unknown>
}

export interface ApiErrorEnvelope {
  error: ApiErrorDetail
}

export interface LiveHealthResponse {
  status: string
  app_name: string
  version: string
}

export interface ReadyHealthResponse {
  status: string
  database_connected: boolean
  models_ready: boolean
  gb_loaded_count: number
  rf_cached_count: number
  rf_cache_max_size: number
  supported_models: string[]
}

export interface ConsumptionRecord {
  timestamp: string
  energy_kwh: number | null
  valid_minutes: number
  expected_minutes: number
  coverage_pct: number
  is_valid: boolean
  data_split: string
}

export interface ConsumptionListResponse {
  total: number
  limit: number
  offset: number
  start: string | null
  end: string | null
  items: ConsumptionRecord[]
}

export interface ForecastGenerateRequest {
  forecast_origin?: string | null
  model: ForecastModelOption
  request_id?: string
}

export type ForecastCancelStatus =
  | 'accepted'
  | 'already_completed'
  | 'already_cancelled'
  | 'not_found'

export interface ForecastCancelResponse {
  request_id: string
  status: ForecastCancelStatus
  cancelled: boolean
  message: string
}

export interface ForecastPointResponse {
  horizon_hours: number
  horizon: string
  target_hour: string
  predicted_energy_kwh: number
}

export interface ForecastRunResponse {
  run_id: string
  user_id?: string | null
  model_name: string
  is_selected_default: boolean
  forecast_origin: string
  horizon_count: number
  inference_time_ms: number
  source: string
  created_at: string
  points: ForecastPointResponse[]
}

export interface ForecastRunSummary {
  run_id: string
  user_id?: string | null
  model_name: string
  forecast_origin: string
  horizon_count: number
  inference_time_ms: number
  source: string
  created_at: string
}

export interface ForecastRunListResponse {
  total: number
  limit: number
  offset: number
  items: ForecastRunSummary[]
}

export interface HorizonMetadata {
  horizon_hours: number
  horizon: string
  model_type: string
  feature_names: string[]
  val_mae: number
  val_rmse: number
  test_mae: number
  test_rmse: number
  hyperparameters: Record<string, unknown>
}

export interface ModelFamilyInfo {
  model_name: string
  is_selected: boolean
  supported_horizons: number[]
  sample_horizon_metadata: HorizonMetadata
}

export interface ModelsInfoResponse {
  selected_model: string
  supported_models: string[]
  supported_horizons: number[]
  models: ModelFamilyInfo[]
}

export interface ModelEvaluationItem {
  model_name: string
  horizon_hours: number
  val_mae: number
  val_rmse: number
  val_samples: number
  test_mae: number
  test_rmse: number
  test_samples: number
  peak_mae: number
  peak_rmse: number
  peak_samples: number
  baseline_test_mae: number
  baseline_test_rmse: number
  improvement_mae_pct: number
  improvement_rmse_pct: number
}

export interface EvaluationSummaryItem {
  model_name: string
  overall_test_mae: number
  overall_test_rmse: number
  overall_val_mae: number
  overall_val_rmse: number
  peak_test_mae: number
  peak_test_rmse: number
  avg_improvement_mae_pct: number
  avg_improvement_rmse_pct: number
  is_selected: boolean
  selection_criteria: string
}

export interface ModelEvaluationsResponse {
  selected_model: string
  summaries: EvaluationSummaryItem[]
  evaluations: ModelEvaluationItem[]
}
