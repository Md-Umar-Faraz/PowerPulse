import { useCallback, useEffect, useState } from 'react'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import type { UserResponse, UserRole } from '../types/api'
import { formatUtcTimestamp } from '../utils/format'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { ErrorBanner, LoadingState } from '../components/ui/Feedback'

export function AdminUsersPage() {
  const { user: currentUser } = useAuth()
  const [users, setUsers] = useState<UserResponse[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<NormalizedApiError | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)

  const loadUsers = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const resp = await powerpulseApi.getAdminUsers()
      setUsers(resp.items)
      setTotal(resp.total)
    } catch (err) {
      setError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to load users.', 'unexpected_error')
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  const handleToggleRole = async (u: UserResponse) => {
    const nextRole: UserRole = u.role === 'admin' ? 'user' : 'admin'
    setUpdatingId(u.id)
    setError(null)
    try {
      const updated = await powerpulseApi.updateAdminUserRole(u.id, { role: nextRole })
      setUsers((prev) => prev.map((item) => (item.id === u.id ? updated : item)))
    } catch (err) {
      setError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Failed to update role.', 'unexpected_error')
      )
    } finally {
      setUpdatingId(null)
    }
  }

  if (loading) return <LoadingState message="Loading user accounts..." />

  return (
    <div className="space-y-6">
      {error && <ErrorBanner message={error.message} code={error.code} onRetry={loadUsers} />}

      <Card title="User & Role Management" subtitle={`${total} registered account(s)`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="pb-2.5 font-medium">Name</th>
                <th className="pb-2.5 font-medium">Email</th>
                <th className="pb-2.5 font-medium">Role</th>
                <th className="pb-2.5 font-medium">Status</th>
                <th className="pb-2.5 font-medium">Created</th>
                <th className="pb-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {users.map((u) => {
                const isSelf = u.id === currentUser?.id
                return (
                  <tr key={u.id}>
                    <td className="py-2.5 font-medium text-slate-900 dark:text-white">
                      {u.full_name}
                    </td>
                    <td className="py-2.5 font-mono text-slate-600 dark:text-slate-300">{u.email}</td>
                    <td className="py-2.5">
                      <Badge variant={u.role === 'admin' ? 'amber' : 'slate'}>{u.role}</Badge>
                    </td>
                    <td className="py-2.5">
                      <Badge variant={u.is_active ? 'emerald' : 'rose'}>
                        {u.is_active ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    <td className="py-2.5 text-slate-500 dark:text-slate-400">
                      {formatUtcTimestamp(u.created_at)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        aria-label={
                          u.role === 'admin'
                            ? `Set ${u.full_name} (${u.email}) role to user`
                            : `Promote ${u.full_name} (${u.email}) to admin`
                        }
                        disabled={isSelf || updatingId === u.id}
                        onClick={() => handleToggleRole(u)}
                        className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {u.role === 'admin' ? 'Set User' : 'Promote Admin'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
