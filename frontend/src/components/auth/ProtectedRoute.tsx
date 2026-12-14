import React from 'react'
import { Navigate, useLocation, useOutletContext } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { LoadingState } from '../ui/Feedback'
import { Card } from '../ui/Card'

export function ProtectedRoute({
  children,
  requireAdmin = false,
}: {
  children: React.ReactNode
  requireAdmin?: boolean
}) {
  const { isAuthenticated, isAdmin, isLoading } = useAuth()
  const location = useLocation()
  const outletContext = useOutletContext<{ isLoggingOut?: boolean } | null>()

  if (isLoading) {
    return <LoadingState message="Verifying authentication session..." />
  }

  if (!isAuthenticated) {
    if (outletContext?.isLoggingOut) {
      return <LoadingState message="Signing out..." />
    }
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  if (requireAdmin && !isAdmin) {
    return (
      <Card>
        <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
          <ShieldAlert className="h-8 w-8 text-rose-500" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Administrator Access Required
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Your account does not have permission to view this page.
          </p>
        </div>
      </Card>
    )
  }

  return <>{children}</>
}
