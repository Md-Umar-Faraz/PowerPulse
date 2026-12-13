import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Activity } from 'lucide-react'

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) => (
      <div style={{ width: 640, height: 300 }}>
        {React.cloneElement(children, { width: 640, height: 300 })}
      </div>
    ),
  }
})

import { ThemeProvider } from '../context/ThemeContext'
import { AuthProvider } from '../context/AuthContext'
import { AdminUsersPage } from '../pages/AdminUsersPage'
import { EnergyChart } from '../components/charts/EnergyChart'
import { StatCard } from '../components/ui/StatCard'
import { ErrorBanner } from '../components/ui/Feedback'
import { ProtectedRoute } from '../components/auth/ProtectedRoute'
import { powerpulseApi } from '../api/powerpulse'
import { NormalizedApiError, setAccessToken } from '../api/client'
import type { UserResponse } from '../types/api'

function renderWithAuth(initialEntries: string[], ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  )
}

const ADMIN_USER: UserResponse = {
  id: 'admin-1',
  email: 'admin@powerpulse.local',
  full_name: 'Admin One',
  role: 'admin',
  is_active: true,
  created_at: '2026-12-09T00:00:00Z',
}

function makeUser(index: number, overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: `user-${index}`,
    email: `user${index}@powerpulse.local`,
    full_name: `User ${index}`,
    role: 'user',
    is_active: true,
    created_at: '2026-12-09T01:00:00Z',
    ...overrides,
  }
}

describe('Phase 11.3 — Admin Dashboard, EnergyChart & Accessibility', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setAccessToken(null)
    localStorage.clear()
  })

  afterEach(() => {
    setAccessToken(null)
    cleanup()
  })

  describe('AdminUsersPage pagination, status management, and error isolation', () => {
    it('supports pagination across user pages and renders scope="col" on all headers', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })

      const page1Items = [
        ADMIN_USER,
        ...Array.from({ length: 19 }, (_, idx) => makeUser(idx + 2)),
      ]
      const page2Items = Array.from({ length: 5 }, (_, idx) => makeUser(idx + 21))

      const listSpy = vi
        .spyOn(powerpulseApi, 'getAdminUsers')
        .mockResolvedValueOnce({ total: 25, items: page1Items })
        .mockResolvedValueOnce({ total: 25, items: page2Items })
        .mockResolvedValueOnce({ total: 25, items: page1Items })

      const user = userEvent.setup()
      renderWithAuth(
        ['/admin/users'],
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      )

      expect(await screen.findByText('Showing 1–20 of 25 accounts')).toBeInTheDocument()
      expect(listSpy).toHaveBeenNthCalledWith(1, 20, 0)

      // All 6 table headers must have scope="col"
      const headers = screen.getAllByRole('columnheader')
      expect(headers).toHaveLength(6)
      for (const th of headers) {
        expect(th).toHaveAttribute('scope', 'col')
      }

      const prevBtn = screen.getByRole('button', { name: 'Previous page' })
      const nextBtn = screen.getByRole('button', { name: 'Next page' })
      expect(prevBtn).toBeDisabled()
      expect(nextBtn).toBeEnabled()

      // Navigate to page 2
      await user.click(nextBtn)
      expect(await screen.findByText('Showing 21–25 of 25 accounts')).toBeInTheDocument()
      expect(listSpy).toHaveBeenNthCalledWith(2, 20, 20)
      expect(screen.getByText('user25@powerpulse.local')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled()

      // Navigate back to page 1
      await user.click(screen.getByRole('button', { name: 'Previous page' }))
      expect(await screen.findByText('Showing 1–20 of 25 accounts')).toBeInTheDocument()
      expect(listSpy).toHaveBeenNthCalledWith(3, 20, 0)
    })

    it('requires confirmation before deactivating a user, supports reactivation, and prevents self-deactivation', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })

      const targetUser = makeUser(2, { full_name: 'Jane Doe', email: 'jane@powerpulse.local' })
      vi.spyOn(powerpulseApi, 'getAdminUsers').mockResolvedValue({
        total: 2,
        items: [ADMIN_USER, targetUser],
      })
      const updateSpy = vi
        .spyOn(powerpulseApi, 'updateAdminUserRole')
        .mockResolvedValueOnce({ ...targetUser, is_active: false })
        .mockResolvedValueOnce({ ...targetUser, is_active: true })

      const user = userEvent.setup()
      renderWithAuth(
        ['/admin/users'],
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      )

      expect(await screen.findByText('jane@powerpulse.local')).toBeInTheDocument()

      // Self account cannot be deactivated
      expect(
        screen.getByRole('button', { name: /Deactivate Admin One \(admin@powerpulse\.local\)/i })
      ).toBeDisabled()

      // Clicking Deactivate opens inline confirmation without sending request yet
      await user.click(
        screen.getByRole('button', { name: 'Deactivate Jane Doe (jane@powerpulse.local)' })
      )
      expect(updateSpy).not.toHaveBeenCalled()

      // Cancel aborts cleanly
      await user.click(
        screen.getByRole('button', { name: 'Cancel deactivation of Jane Doe (jane@powerpulse.local)' })
      )
      expect(
        screen.getByRole('button', { name: 'Deactivate Jane Doe (jane@powerpulse.local)' })
      ).toBeInTheDocument()

      // Confirm Deactivate sends PATCH with is_active: false
      await user.click(
        screen.getByRole('button', { name: 'Deactivate Jane Doe (jane@powerpulse.local)' })
      )
      await user.click(
        screen.getByRole('button', { name: 'Confirm deactivation of Jane Doe (jane@powerpulse.local)' })
      )

      await waitFor(() =>
        expect(updateSpy).toHaveBeenNthCalledWith(1, 'user-2', {
          role: 'user',
          is_active: false,
        })
      )
      expect(await screen.findByText('Inactive')).toBeInTheDocument()

      // Activate restores active status directly
      await user.click(
        screen.getByRole('button', { name: 'Activate Jane Doe (jane@powerpulse.local)' })
      )
      await waitFor(() =>
        expect(updateSpy).toHaveBeenNthCalledWith(2, 'user-2', {
          role: 'user',
          is_active: true,
        })
      )
      expect(screen.queryByText('Inactive')).not.toBeInTheDocument()
    })

    it('isolates mutation errors from list loading and prevents duplicate submissions while updating', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-admin',
        token_type: 'bearer',
        expires_in: 900,
        user: ADMIN_USER,
      })

      const targetUser = makeUser(3, { full_name: 'Bob Smith', email: 'bob@powerpulse.local' })
      const listSpy = vi.spyOn(powerpulseApi, 'getAdminUsers').mockResolvedValue({
        total: 2,
        items: [ADMIN_USER, targetUser],
      })

      let resolveDeferred!: (val: UserResponse) => void
      const deferredUpdate = new Promise<UserResponse>((resolve) => {
        resolveDeferred = resolve
      })

      const updateSpy = vi
        .spyOn(powerpulseApi, 'updateAdminUserRole')
        .mockReturnValueOnce(deferredUpdate)
        .mockRejectedValueOnce(new NormalizedApiError('Cannot demote last admin', 'conflict', 409))

      const user = userEvent.setup()
      renderWithAuth(
        ['/admin/users'],
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      )

      expect(await screen.findByText('bob@powerpulse.local')).toBeInTheDocument()

      const promoteBtn = screen.getByRole('button', {
        name: 'Promote Bob Smith (bob@powerpulse.local) to admin',
      })
      const deactivateBtn = screen.getByRole('button', {
        name: 'Deactivate Bob Smith (bob@powerpulse.local)',
      })

      // In-flight update disables row controls and prevents duplicate clicks
      await user.click(promoteBtn)
      expect(promoteBtn).toBeDisabled()
      expect(deactivateBtn).toBeDisabled()
      await user.click(promoteBtn)
      expect(updateSpy).toHaveBeenCalledTimes(1)

      resolveDeferred({ ...targetUser, role: 'admin' })
      expect(
        await screen.findByRole('button', {
          name: 'Set Bob Smith (bob@powerpulse.local) role to user',
        })
      ).toBeEnabled()

      // Subsequent mutation error displays mutation-specific banner without reloading user list
      await user.click(
        screen.getByRole('button', {
          name: 'Set Bob Smith (bob@powerpulse.local) role to user',
        })
      )
      expect(await screen.findByText('Account Update Failed')).toBeInTheDocument()
      expect(screen.getByText('Cannot demote last admin')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument()
      expect(listSpy).toHaveBeenCalledTimes(1)
    })
  })

  describe('EnergyChart per-instance gradient IDs', () => {
    it('generates distinct SVG gradient IDs and matching fill references across simultaneous charts with the same color', () => {
      const sampleData = [
        { timestamp: '2010-11-26T19:00:00', energy_kwh: 1.2 },
        { timestamp: '2010-11-26T20:00:00', energy_kwh: 1.5 },
      ]

      const { container } = render(
        <ThemeProvider>
          <div>
            <EnergyChart data={sampleData} color="#10b981" seriesName="Series A" />
            <EnergyChart data={sampleData} color="#10b981" seriesName="Series B" />
          </div>
        </ThemeProvider>
      )

      const gradients = Array.from(container.querySelectorAll('linearGradient'))
      expect(gradients).toHaveLength(2)

      const ids = gradients.map((el) => el.getAttribute('id'))
      expect(ids[0]).toBeTruthy()
      expect(ids[1]).toBeTruthy()
      expect(ids[0]).not.toBe(ids[1])

      // Verify each chart's area fill references its own gradient ID
      expect(container.querySelector(`[fill="url(#${ids[0]})"]`)).toBeInTheDocument()
      expect(container.querySelector(`[fill="url(#${ids[1]})"]`)).toBeInTheDocument()
    })
  })

  describe('Decorative icon accessibility semantics', () => {
    it('marks decorative icons aria-hidden="true" across StatCard, ErrorBanner, and ProtectedRoute', async () => {
      vi.spyOn(powerpulseApi, 'refresh').mockResolvedValue({
        access_token: 'tok-user',
        token_type: 'bearer',
        expires_in: 900,
        user: makeUser(99),
      })

      const { container } = renderWithAuth(
        ['/admin/users'],
        <div>
          <StatCard label="Test KPI" value="1.23 kWh" icon={Activity} />
          <ErrorBanner message="Failure example" onRetry={() => {}} />
          <Routes>
            <Route
              path="/admin/users"
              element={
                <ProtectedRoute requireAdmin>
                  <div>Admin Only</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </div>
      )

      expect(await screen.findByText('Administrator Access Required')).toBeInTheDocument()

      const svgs = Array.from(container.querySelectorAll('svg'))
      expect(svgs.length).toBeGreaterThanOrEqual(4)
      for (const svg of svgs) {
        expect(svg).toHaveAttribute('aria-hidden', 'true')
      }
    })
  })
})
