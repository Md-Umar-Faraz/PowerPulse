import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from './context/ThemeContext'
import { AuthProvider } from './context/AuthContext'
import { DashboardLayout } from './layouts/DashboardLayout'
import { ProtectedRoute } from './components/auth/ProtectedRoute'
import { LoadingState } from './components/ui/Feedback'
import { RouteErrorBoundary } from './components/ui/RouteErrorBoundary'

const OverviewPage = lazy(() =>
  import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage }))
)
const ConsumptionAnalyticsPage = lazy(() =>
  import('./pages/ConsumptionAnalyticsPage').then((m) => ({
    default: m.ConsumptionAnalyticsPage,
  }))
)
const EnergyForecastPage = lazy(() =>
  import('./pages/EnergyForecastPage').then((m) => ({ default: m.EnergyForecastPage }))
)
const ModelPerformancePage = lazy(() =>
  import('./pages/ModelPerformancePage').then((m) => ({ default: m.ModelPerformancePage }))
)
const ForecastHistoryPage = lazy(() =>
  import('./pages/ForecastHistoryPage').then((m) => ({ default: m.ForecastHistoryPage }))
)
const AdminUsersPage = lazy(() =>
  import('./pages/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage }))
)
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((m) => ({ default: m.LoginPage }))
)
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage }))
)

function RouteFallback() {
  return (
    <div role="status" aria-live="polite" className="min-h-[320px]">
      <LoadingState message="Loading page..." />
    </div>
  )
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <RouteErrorBoundary>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route element={<DashboardLayout />}>
                  <Route path="/" element={<OverviewPage />} />
                  <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
                  <Route path="/models" element={<ModelPerformancePage />} />
                  <Route
                    path="/forecast"
                    element={
                      <ProtectedRoute>
                        <EnergyForecastPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/history"
                    element={
                      <ProtectedRoute>
                        <ForecastHistoryPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/admin/users"
                    element={
                      <ProtectedRoute requireAdmin>
                        <AdminUsersPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </Suspense>
          </RouteErrorBoundary>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

export default App
