import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from './context/ThemeContext'
import { AuthProvider } from './context/AuthContext'
import { DashboardLayout } from './layouts/DashboardLayout'
import { ProtectedRoute } from './components/auth/ProtectedRoute'
import { OverviewPage } from './pages/OverviewPage'
import { ConsumptionAnalyticsPage } from './pages/ConsumptionAnalyticsPage'
import { EnergyForecastPage } from './pages/EnergyForecastPage'
import { ModelPerformancePage } from './pages/ModelPerformancePage'
import { ForecastHistoryPage } from './pages/ForecastHistoryPage'
import { AdminUsersPage } from './pages/AdminUsersPage'
import { LoginPage } from './pages/LoginPage'
import { RegisterPage } from './pages/RegisterPage'

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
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
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

export default App
