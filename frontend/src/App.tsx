import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ThemeProvider } from './context/ThemeContext'
import { DashboardLayout } from './layouts/DashboardLayout'
import { OverviewPage } from './pages/OverviewPage'
import { ConsumptionAnalyticsPage } from './pages/ConsumptionAnalyticsPage'
import { EnergyForecastPage } from './pages/EnergyForecastPage'
import { ModelPerformancePage } from './pages/ModelPerformancePage'
import { ForecastHistoryPage } from './pages/ForecastHistoryPage'

export function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/consumption" element={<ConsumptionAnalyticsPage />} />
            <Route path="/forecast" element={<EnergyForecastPage />} />
            <Route path="/models" element={<ModelPerformancePage />} />
            <Route path="/history" element={<ForecastHistoryPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  )
}

export default App
