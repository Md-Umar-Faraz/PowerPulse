import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import type { ReadyHealthResponse, UserResponse, UserRole } from '../types/api'
import { formatUtcTimestamp } from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { EmptyState, ErrorBanner, LoadingState } from '../components/ui/Feedback'

const PAGE_SIZE = 20

export function AdminUsersPage() {
  const { user: currentUser } = useAuth()
  const [users, setUsers] = useState<UserResponse[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<NormalizedApiError | null>(null)
  const [mutationError, setMutationError] = useState<NormalizedApiError | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [pendingDeactivateId, setPendingDeactivateId] = useState<string | null>(null)

  const [health, setHealth] = useState<ReadyHealthResponse | null>(null)
  const [healthLoading, setHealthLoading] = useState(true)
  const [healthError, setHealthError] = useState<NormalizedApiError | null>(null)

  const loadSeqRef = useRef(0)
  const updatingIdRef = useRef<string | null>(null)
  const healthSeqRef = useRef(0)
  const healthLoadingRef = useRef(false)

  const loadUsers = useCallback(async (qOffset: number) => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const resp = await powerpulseApi.getAdminUsers(PAGE_SIZE, qOffset)
      if (seq !== loadSeqRef.current) return
      setUsers(resp.items)
      setTotal(resp.total)
      setPendingDeactivateId(null)
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setLoadError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to load users.', 'unexpected_error')
      )
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadUsers(offset)
  }, [loadUsers, offset])

  const loadHealth = useCallback(async () => {
    if (healthLoadingRef.current) return
    healthLoadingRef.current = true
    const seq = ++healthSeqRef.current
    setHealthLoading(true)
    setHealthError(null)
    try {
      const resp = await powerpulseApi.getHealthReady()
      if (seq !== healthSeqRef.current) return
      setHealth(resp)
    } catch (err) {
      if (seq !== healthSeqRef.current) return
      setHealth(null)
      setHealthError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Unable to check system readiness.', 'unexpected_error')
      )
    } finally {
      if (seq === healthSeqRef.current) {
        healthLoadingRef.current = false
        setHealthLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadHealth()
  }, [loadHealth])

  const handleToggleRole = async (u: UserResponse) => {
    if (u.id === currentUser?.id || updatingIdRef.current) return
    const nextRole: UserRole = u.role === 'admin' ? 'user' : 'admin'
    updatingIdRef.current = u.id
    setUpdatingId(u.id)
    setMutationError(null)
    setPendingDeactivateId(null)
    try {
      const updated = await powerpulseApi.updateAdminUserRole(u.id, { role: nextRole })
      setUsers((prev) => prev.map((item) => (item.id === u.id ? updated : item)))
    } catch (err) {
      setMutationError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to update role.', 'unexpected_error')
      )
    } finally {
      updatingIdRef.current = null
      setUpdatingId(null)
    }
  }

  const handleSetActiveStatus = async (u: UserResponse, nextActive: boolean) => {
    if (u.id === currentUser?.id || updatingIdRef.current) return
    updatingIdRef.current = u.id
    setUpdatingId(u.id)
    setMutationError(null)
    setPendingDeactivateId(null)
    try {
      const updated = await powerpulseApi.updateAdminUserRole(u.id, {
        role: u.role,
        is_active: nextActive,
      })
      setUsers((prev) => prev.map((item) => (item.id === u.id ? updated : item)))
    } catch (err) {
      setMutationError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to update account status.', 'unexpected_error')
      )
    } finally {
      updatingIdRef.current = null
      setUpdatingId(null)
    }
  }

  if (loading) return <LoadingState message="Loading user accounts..." />

  const isApiReady = health?.status === 'ready'
  const dbConnected =
    typeof health?.database_connected === 'boolean' ? health.database_connected : null
  const gbLoadedCount =
    typeof health?.gb_loaded_count === 'number' && Number.isFinite(health.gb_loaded_count)
      ? health.gb_loaded_count
      : null
  const rfCachedCount =
    typeof health?.rf_cached_count === 'number' && Number.isFinite(health.rf_cached_count)
      ? health.rf_cached_count
      : null
  const rfCacheMaxSize =
    typeof health?.rf_cache_max_size === 'number' && Number.isFinite(health.rf_cache_max_size)
      ? health.rf_cache_max_size
      : null

  return (
    <div className="space-y-6">
      <Card
        title="System Readiness"
        subtitle="Backend database connectivity and ML model cache status"
        action={
          <button
            type="button"
            onClick={loadHealth}
            disabled={healthLoading}
            aria-label="Refresh system readiness"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${healthLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {healthLoading ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      >
        {healthLoading && !health ? (
          <LoadingState message="Checking system readiness..." />
        ) : healthError ? (
          <ErrorBanner
            title="System Readiness Unavailable"
            message={healthError.message}
            code={healthError.code}
          />
        ) : health ? (
          <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <span className="text-slate-500 dark:text-slate-400">API Readiness</span>
              <div className="mt-1.5">
                <Badge variant={isApiReady ? 'emerald' : 'rose'}>
                  {isApiReady ? 'Ready' : 'Unavailable'}
                </Badge>
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <span className="text-slate-500 dark:text-slate-400">PostgreSQL</span>
              <div className="mt-1.5">
                <Badge
                  variant={
                    dbConnected === true ? 'emerald' : dbConnected === false ? 'rose' : 'slate'
                  }
                >
                  {dbConnected === true
                    ? 'Connected'
                    : dbConnected === false
                      ? 'Unavailable'
                      : 'Unknown'}
                </Badge>
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <span className="text-slate-500 dark:text-slate-400">GradientBoosting Cache</span>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 dark:text-white">
                {gbLoadedCount !== null ? `${gbLoadedCount} loaded` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <span className="text-slate-500 dark:text-slate-400">RandomForest Cache</span>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 dark:text-white">
                {rfCachedCount !== null || rfCacheMaxSize !== null
                  ? `${rfCachedCount ?? '—'} / ${rfCacheMaxSize ?? '—'} cached`
                  : '—'}
              </p>
            </div>
          </div>
        ) : null}
      </Card>

      {loadError && (
        <ErrorBanner
          title="Failed to Load Users"
          message={loadError.message}
          code={loadError.code}
          onRetry={() => loadUsers(offset)}
        />
      )}

      {mutationError && (
        <ErrorBanner
          title="Account Update Failed"
          message={mutationError.message}
          code={mutationError.code}
        />
      )}

      <Card title="User & Role Management" subtitle={`${total} registered account(s)`}>
        {users.length > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 pl-0 font-medium">Name</th>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 font-medium">Email</th>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 font-medium">Role</th>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 font-medium">Status</th>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 font-medium">Created</th>
                    <th scope="col" className="whitespace-nowrap px-2.5 pb-2.5 pr-0 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {users.map((u) => {
                    const isSelf = u.id === currentUser?.id
                    const isBusy = updatingId === u.id
                    const isConfirmingDeactivate = pendingDeactivateId === u.id
                    return (
                      <tr key={u.id}>
                        <td className="whitespace-nowrap px-2.5 py-2.5 pl-0 font-medium text-slate-900 dark:text-white">
                          {u.full_name}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 font-mono text-slate-600 dark:text-slate-300">{u.email}</td>
                        <td className="whitespace-nowrap px-2.5 py-2.5">
                          <Badge variant={u.role === 'admin' ? 'amber' : 'slate'}>{u.role}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5">
                          <Badge variant={u.is_active ? 'emerald' : 'rose'}>
                            {u.is_active ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-slate-500 dark:text-slate-400">
                          {formatUtcTimestamp(u.created_at)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 pr-0 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              aria-label={
                                u.role === 'admin'
                                  ? `Set ${u.full_name} (${u.email}) role to user`
                                  : `Promote ${u.full_name} (${u.email}) to admin`
                              }
                              disabled={isSelf || isBusy}
                              onClick={() => handleToggleRole(u)}
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              {u.role === 'admin' ? 'Set User' : 'Promote Admin'}
                            </button>

                            {u.is_active ? (
                              isConfirmingDeactivate ? (
                                <>
                                  <button
                                    type="button"
                                    aria-label={`Confirm deactivation of ${u.full_name} (${u.email})`}
                                    disabled={isSelf || isBusy}
                                    onClick={() => handleSetActiveStatus(u, false)}
                                    className="rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-40"
                                  >
                                    Confirm Deactivate
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Cancel deactivation of ${u.full_name} (${u.email})`}
                                    disabled={isBusy}
                                    onClick={() => setPendingDeactivateId(null)}
                                    className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`Deactivate ${u.full_name} (${u.email})`}
                                  disabled={isSelf || isBusy}
                                  onClick={() => setPendingDeactivateId(u.id)}
                                  className="rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                                >
                                  Deactivate
                                </button>
                              )
                            ) : (
                              <button
                                type="button"
                                aria-label={`Activate ${u.full_name} (${u.email})`}
                                disabled={isSelf || isBusy}
                                onClick={() => handleSetActiveStatus(u, true)}
                                className="rounded-md border border-emerald-200 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 dark:border-emerald-900/60 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                              >
                                Activate
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
              <span>
                Showing {offset + 1}–{Math.min(offset + users.length, total)} of {total} accounts
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="rounded-md border border-slate-200 p-1.5 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="rounded-md border border-slate-200 p-1.5 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </>
        ) : (
          <EmptyState message="No user accounts found." />
        )}
      </Card>
    </div>
  )
}
