import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import type { ReadyHealthResponse, UserResponse, UserRole } from '../types/api'
import { formatUtcTimestamp } from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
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
          <Button
            variant="outline"
            size="sm"
            onClick={loadHealth}
            disabled={healthLoading}
            aria-label="Refresh system readiness"
            icon={
              <RefreshCw
                className={`h-3.5 w-3.5 ${healthLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            }
          >
            {healthLoading ? 'Refreshing...' : 'Refresh'}
          </Button>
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
            <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3.5">
              <span className="text-[11px] font-medium text-pp-text-secondary">API Readiness</span>
              <div className="mt-2">
                <Badge variant={isApiReady ? 'positive' : 'danger'}>
                  {isApiReady ? 'Ready' : 'Unavailable'}
                </Badge>
              </div>
            </div>
            <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3.5">
              <span className="text-[11px] font-medium text-pp-text-secondary">PostgreSQL</span>
              <div className="mt-2">
                <Badge
                  variant={
                    dbConnected === true ? 'positive' : dbConnected === false ? 'danger' : 'neutral'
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
            <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3.5">
              <span className="text-[11px] font-medium text-pp-text-secondary">
                GradientBoosting Cache
              </span>
              <p className="mt-1.5 font-mono text-sm font-bold text-pp-text tabular-nums">
                {gbLoadedCount !== null ? `${gbLoadedCount} loaded` : '—'}
              </p>
            </div>
            <div className="rounded-lg border border-pp-border-subtle bg-pp-muted p-3.5">
              <span className="text-[11px] font-medium text-pp-text-secondary">
                RandomForest Cache
              </span>
              <p className="mt-1.5 font-mono text-sm font-bold text-pp-text tabular-nums">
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
              <table className="pp-table">
                <thead>
                  <tr>
                    <th scope="col" className="!pl-0">Name</th>
                    <th scope="col">Email</th>
                    <th scope="col">Role</th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                    <th scope="col" className="!pr-0 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isSelf = u.id === currentUser?.id
                    const isBusy = updatingId === u.id
                    const isConfirmingDeactivate = pendingDeactivateId === u.id
                    return (
                      <tr key={u.id}>
                        <td className="whitespace-nowrap !pl-0 font-semibold text-pp-text">
                          {u.full_name}
                        </td>
                        <td className="whitespace-nowrap font-mono text-pp-text-secondary">
                          {u.email}
                        </td>
                        <td className="whitespace-nowrap">
                          <Badge variant={u.role === 'admin' ? 'warning' : 'neutral'}>
                            {u.role}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap">
                          <Badge variant={u.is_active ? 'positive' : 'danger'}>
                            {u.is_active ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap text-pp-text-secondary tabular-nums">
                          {formatUtcTimestamp(u.created_at)}
                        </td>
                        <td className="whitespace-nowrap !pr-0 text-right">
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
                              className="rounded-md border border-pp-border bg-pp-surface px-2.5 py-1 text-[11px] font-medium text-pp-text transition-colors hover:bg-pp-muted disabled:opacity-40"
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
                                    className="rounded-md border border-pp-danger-border bg-pp-danger-bg px-2.5 py-1 text-[11px] font-semibold text-pp-danger hover:opacity-90 disabled:opacity-40"
                                  >
                                    Confirm Deactivate
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Cancel deactivation of ${u.full_name} (${u.email})`}
                                    disabled={isBusy}
                                    onClick={() => setPendingDeactivateId(null)}
                                    className="rounded-md border border-pp-border bg-pp-surface px-2.5 py-1 text-[11px] font-medium text-pp-text-secondary hover:bg-pp-muted disabled:opacity-40"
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
                                  className="rounded-md border border-pp-danger-border bg-pp-surface px-2.5 py-1 text-[11px] font-medium text-pp-danger hover:bg-pp-danger-bg disabled:opacity-40"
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
                                className="rounded-md border border-pp-success-border bg-pp-success-bg px-2.5 py-1 text-[11px] font-medium text-pp-success hover:opacity-90 disabled:opacity-40"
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

            <div className="mt-4 flex items-center justify-between border-t border-pp-border-subtle pt-3 text-xs text-pp-text-secondary">
              <span className="tabular-nums">
                Showing {offset + 1}–{Math.min(offset + users.length, total)} of {total} accounts
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="rounded-md border border-pp-border bg-pp-surface p-1.5 text-pp-text hover:bg-pp-muted disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="rounded-md border border-pp-border bg-pp-surface p-1.5 text-pp-text hover:bg-pp-muted disabled:opacity-40"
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
