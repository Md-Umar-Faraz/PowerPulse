import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import type { ApiErrorEnvelope, AuthTokenResponse } from '../types/api'

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL
const baseURL = rawBaseUrl !== undefined ? rawBaseUrl : ''

export const DEFAULT_REQUEST_TIMEOUT_MS = 30000
export const COLD_START_REQUEST_TIMEOUT_MS = 65000
export const COLD_START_MAX_RETRIES = 2
export const COLD_START_RETRY_DELAYS_MS = [1000, 2500] as const
const MAX_COLD_START_RETRY_DELAY_MS = 3000

const COLD_START_RETRY_ALLOWED_PATHS = new Set<string>([
  '/health/live',
  '/api/v1/consumption/latest',
  '/api/v1/models',
])

export interface ColdStartGetOptions {
  signal?: AbortSignal
  timeoutMs?: number
  retryDelaysMs?: readonly number[]
}

const rawForecastTimeoutMs = Number(import.meta.env.VITE_FORECAST_TIMEOUT_MS)
export const FORECAST_REQUEST_TIMEOUT_MS =
  Number.isFinite(rawForecastTimeoutMs) && rawForecastTimeoutMs >= DEFAULT_REQUEST_TIMEOUT_MS
    ? Math.floor(rawForecastTimeoutMs)
    : 90000

const REFRESH_LOCK_NAME = 'powerpulse_auth_refresh'
const DEFAULT_LOCK_TIMEOUT_MS = 10000
const AUTH_CHANNEL_NAME = 'powerpulse_auth_events'

// Access token lives strictly in memory (never localStorage or sessionStorage)
let inMemoryAccessToken: string | null = null
let onSessionExpired: (() => void) | null = null
let inflightRefresh: Promise<AuthTokenResponse> | null = null
let inTabAuthQueue: Promise<unknown> = Promise.resolve()
let authEpoch = 0

export class NormalizedApiError extends Error {
  status?: number
  code: string
  details?: Record<string, unknown>
  retryAfterSeconds?: number

  constructor(
    message: string,
    code: string,
    status?: number,
    details?: Record<string, unknown>,
    retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'NormalizedApiError'
    this.code = code
    this.status = status
    this.details = details
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export class AuthCoordinationError extends NormalizedApiError {
  constructor(
    message: string,
    code: 'auth_lock_timeout' | 'auth_lock_unsupported' | 'session_invalidated'
  ) {
    super(message, code)
    this.name = 'AuthCoordinationError'
  }
}

export function postAuthEvent(type: 'logout' | 'refresh_completed', epoch: number): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(AUTH_CHANNEL_NAME)
    // Broadcast non-secret coordination metadata only (never tokens or credentials)
    channel.postMessage({ type, epoch })
    channel.close()
  } catch {
    // Ignore BroadcastChannel unavailability in restricted contexts
  }
}

export function getAuthChannelName(): string {
  return AUTH_CHANNEL_NAME
}

export function getAuthEpoch(): number {
  return authEpoch
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken
}

export function completeAuthenticatedSession(token: string): number {
  authEpoch += 1
  inMemoryAccessToken = token
  inflightRefresh = null
  return authEpoch
}

export function invalidateAuthSession(options?: { broadcast?: boolean }): number {
  authEpoch += 1
  inMemoryAccessToken = null
  inflightRefresh = null
  if (options?.broadcast) {
    postAuthEvent('logout', authEpoch)
  }
  return authEpoch
}

export function setSessionExpiredHandler(handler: (() => void) | null): void {
  onSessionExpired = handler
}

/** Serialize auth transitions within the current tab only (not cross-tab protection). */
function enqueueInTabAuthOperation<T>(task: () => Promise<T>): Promise<T> {
  const run = inTabAuthQueue.then(task, task)
  inTabAuthQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/**
 * Acquire an exclusive cross-tab Web Lock before executing a refresh or logout task.
 * Fails closed if the browser lacks Web Locks API support or if acquisition times out;
 * never falls back to an unlocked operation or stores tokens in browser storage.
 */
export async function withCrossTabRefreshLock<T>(
  task: () => Promise<T>,
  options?: { timeoutMs?: number }
): Promise<T> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.locks ||
    typeof navigator.locks.request !== 'function'
  ) {
    throw new AuthCoordinationError(
      'Cross-tab authentication coordination requires the browser Web Locks API.',
      'auth_lock_unsupported'
    )
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let lockEntered = false
  let timer: ReturnType<typeof setTimeout> | undefined

  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      if (!lockEntered) {
        controller.abort(
          new AuthCoordinationError(
            'Timed out waiting for cross-tab authentication lock.',
            'auth_lock_timeout'
          )
        )
      }
    }, timeoutMs)
  }

  try {
    const lockOptions = controller ? { signal: controller.signal } : {}
    return await navigator.locks.request(REFRESH_LOCK_NAME, lockOptions, async () => {
      lockEntered = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (controller?.signal.aborted) {
        throw new AuthCoordinationError(
          'Timed out waiting for cross-tab authentication lock.',
          'auth_lock_timeout'
        )
      }
      return await task()
    })
  } catch (err) {
    if (err instanceof AuthCoordinationError) {
      throw err
    }
    if (controller?.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new AuthCoordinationError(
        'Timed out waiting for cross-tab authentication lock.',
        'auth_lock_timeout'
      )
    }
    throw err
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export const apiClient = axios.create({
  baseURL,
  timeout: DEFAULT_REQUEST_TIMEOUT_MS,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

function isAbortOrCancelError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return (
    axios.isCancel(err) ||
    (axios.isAxiosError(err) && err.code === 'ERR_CANCELED') ||
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError')
  )
}

function isTransientColdStartStatus(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false
  const status = err.response?.status
  return status === 502 || status === 503
}

function waitForColdStartBackoff(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new axios.CanceledError('Request was cancelled.'))
  }
  if (delayMs <= 0) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new axios.CanceledError('Request was cancelled.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Execute a cold-start GET on strictly allowlisted startup endpoints with bounded retries
 * exclusively for transient 502/503 gateway responses within a single total timeout budget.
 */
export async function getWithColdStartRetry<T>(
  path: string,
  options?: ColdStartGetOptions
): Promise<T> {
  if (!COLD_START_RETRY_ALLOWED_PATHS.has(path)) {
    throw new Error(`Cold-start retries are not permitted for endpoint: ${path}`)
  }
  if (options?.signal?.aborted) {
    throw new axios.CanceledError('Request was cancelled.')
  }

  const totalBudgetMs =
    options?.timeoutMs !== undefined && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : COLD_START_REQUEST_TIMEOUT_MS
  const deadline = Date.now() + totalBudgetMs
  const retryDelays = (options?.retryDelaysMs ?? COLD_START_RETRY_DELAYS_MS)
    .slice(0, COLD_START_MAX_RETRIES)
    .map((ms) => Math.max(0, Math.min(Math.floor(ms), MAX_COLD_START_RETRY_DELAY_MS)))

  let attempt = 0
  while (true) {
    const attemptTimeoutMs = attempt === 0 ? totalBudgetMs : deadline - Date.now()
    if (attempt > 0 && attemptTimeoutMs <= 0) {
      throw new axios.AxiosError('Cold-start retry timeout budget exhausted.', 'ECONNABORTED')
    }

    try {
      const { data } = await apiClient.get<T>(path, {
        timeout: attemptTimeoutMs,
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      })
      return data
    } catch (err) {
      if (isAbortOrCancelError(err, options?.signal)) {
        throw err
      }
      if (!isTransientColdStartStatus(err) || attempt >= retryDelays.length) {
        throw err
      }

      const remainingBeforeWait = deadline - Date.now()
      const delayMs = retryDelays[attempt]
      if (remainingBeforeWait <= delayMs || remainingBeforeWait <= 0) {
        throw err
      }

      await waitForColdStartBackoff(delayMs, options?.signal)
      if (deadline - Date.now() <= 0) {
        throw err
      }
      attempt += 1
    }
  }
}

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

export async function refreshSessionWithLock(options?: {
  timeoutMs?: number
  requestTimeoutMs?: number
}): Promise<AuthTokenResponse> {
  if (!inflightRefresh) {
    const capturedEpoch = authEpoch
    const promise = enqueueInTabAuthOperation(() =>
      withCrossTabRefreshLock(
        async () => {
          if (authEpoch !== capturedEpoch) {
            throw new AuthCoordinationError(
              'Session invalidated before refresh could execute.',
              'session_invalidated'
            )
          }

          const { data } =
            options?.requestTimeoutMs !== undefined
              ? await apiClient.post<AuthTokenResponse>('/api/v1/auth/refresh', undefined, {
                  timeout: options.requestTimeoutMs,
                })
              : await apiClient.post<AuthTokenResponse>('/api/v1/auth/refresh')

          if (authEpoch !== capturedEpoch) {
            throw new AuthCoordinationError(
              'Session invalidated while refresh was in flight.',
              'session_invalidated'
            )
          }

          inMemoryAccessToken = data.access_token
          postAuthEvent('refresh_completed', authEpoch)
          return data
        },
        { timeoutMs: options?.timeoutMs }
      )
    ).finally(() => {
      if (inflightRefresh === promise) {
        inflightRefresh = null
      }
    })
    inflightRefresh = promise
  }
  return inflightRefresh
}

export async function logoutSessionWithLock(options?: { timeoutMs?: number }): Promise<void> {
  invalidateAuthSession({ broadcast: true })
  await enqueueInTabAuthOperation(() =>
    withCrossTabRefreshLock(
      async () => {
        await apiClient.post('/api/v1/auth/logout')
      },
      { timeoutMs: options?.timeoutMs }
    )
  )
}

async function runSingleFlightRefresh(rejectedToken?: string): Promise<{
  token: string | null
  epochAtStart: number
}> {
  const capturedEpoch = authEpoch

  // If another in-tab operation already refreshed or logged in with a usable token, reuse it.
  if (inMemoryAccessToken && rejectedToken !== undefined && inMemoryAccessToken !== rejectedToken) {
    return { token: inMemoryAccessToken, epochAtStart: capturedEpoch }
  }

  try {
    const data = await refreshSessionWithLock()
    if (authEpoch !== capturedEpoch) {
      return { token: null, epochAtStart: capturedEpoch }
    }
    return { token: data.access_token, epochAtStart: capturedEpoch }
  } catch (err) {
    // Only clear session state if authEpoch was NOT already superseded by a logout or newer login.
    if (authEpoch === capturedEpoch) {
      if (!(err instanceof AuthCoordinationError && err.code === 'session_invalidated')) {
        setAccessToken(null)
        onSessionExpired?.()
      }
    }
    return { token: null, epochAtStart: capturedEpoch }
  }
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
      const rawAuth = String(originalRequest.headers?.Authorization ?? '')
      const rejectedToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7) : undefined
      const { token: newToken, epochAtStart } = await runSingleFlightRefresh(rejectedToken)
      if (newToken && authEpoch === epochAtStart) {
        originalRequest.headers.Authorization = `Bearer ${newToken}`
        return apiClient(originalRequest)
      }
    }

    return Promise.reject(error)
  }
)

export function extractApiError(err: unknown): NormalizedApiError {
  if (err instanceof NormalizedApiError) return err

  if (
    axios.isCancel(err) ||
    (axios.isAxiosError(err) && err.code === 'ERR_CANCELED') ||
    (err instanceof DOMException && err.name === 'AbortError')
  ) {
    return new NormalizedApiError('Forecast request was cancelled.', 'request_cancelled')
  }

  if (axios.isAxiosError(err)) {
    const axiosErr = err as AxiosError<ApiErrorEnvelope | { detail?: unknown }>
    if (!axiosErr.response) {
      if (
        axiosErr.code === 'ECONNABORTED' ||
        axiosErr.code === 'ETIMEDOUT' ||
        /\btimeout\b/i.test(axiosErr.message)
      ) {
        return new NormalizedApiError(
          'The PowerPulse server took too long to respond (it may be waking up from idle sleep). Please retry in a moment.',
          'request_timeout'
        )
      }
      return new NormalizedApiError(
        'Unable to reach the PowerPulse API server. Please verify the backend service is running.',
        'network_error'
      )
    }

    const { status, data, headers } = axiosErr.response
    const rawRetryAfter = headers?.['retry-after']
    const parsedRetryAfter = rawRetryAfter ? Number(rawRetryAfter) : undefined

    if (data && typeof data === 'object' && 'error' in data && data.error) {
      const retrySecs =
        Number.isFinite(parsedRetryAfter)
          ? parsedRetryAfter
          : typeof data.error.details?.retry_after_seconds === 'number'
            ? data.error.details.retry_after_seconds
            : undefined
      const msg =
        status === 429 && retrySecs
          ? `Too many requests. Please wait ${retrySecs} second(s) before trying again.`
          : data.error.message || `Request failed with status ${status}`

      return new NormalizedApiError(
        msg,
        data.error.code || 'api_error',
        status,
        data.error.details,
        retrySecs
      )
    }

    if (status === 429) {
      const retryMsg = Number.isFinite(parsedRetryAfter)
        ? `Too many requests. Please wait ${parsedRetryAfter} second(s) before trying again.`
        : 'Too many requests. Please wait a moment before trying again.'
      return new NormalizedApiError(
        retryMsg,
        'rate_limit_exceeded',
        status,
        undefined,
        Number.isFinite(parsedRetryAfter) ? parsedRetryAfter : undefined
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
