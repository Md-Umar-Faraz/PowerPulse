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
        <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-pp-danger-border bg-pp-danger-bg text-pp-danger">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="text-base font-bold text-pp-text">
            Administrator Access Required
          </h2>
          <p className="max-w-sm text-xs text-pp-text-secondary">
            Your account does not have permission to view this page.
          </p>
        </div>
      </Card>
    )
  }

  return <>{children}</>
}
