import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import {
  COLD_START_REQUEST_TIMEOUT_MS,
  completeAuthenticatedSession,
  getAuthChannelName,
  getAuthEpoch,
  invalidateAuthSession,
  setAccessToken,
  setSessionExpiredHandler,
} from '../api/client'
import { powerpulseApi } from '../api/powerpulse'
import type { LoginRequest, RegisterRequest, UserResponse } from '../types/api'

interface AuthContextValue {
  user: UserResponse | null
  isAuthenticated: boolean
  isAdmin: boolean
  isLoading: boolean
  login: (payload: LoginRequest) => Promise<UserResponse>
  register: (payload: RegisterRequest) => Promise<UserResponse>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserResponse | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    setSessionExpiredHandler(() => {
      setAccessToken(null)
      setUser(null)
    })

    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(getAuthChannelName())
      channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === 'logout') {
          invalidateAuthSession()
          setUser(null)
        }
      }
    }

    return () => {
      setSessionExpiredHandler(null)
      channel?.close()
    }
  }, [])

  useEffect(() => {
    let active = true
    const restoreEpoch = getAuthEpoch()

    async function restoreSession() {
      try {
        const res = await powerpulseApi.refresh({
          requestTimeoutMs: COLD_START_REQUEST_TIMEOUT_MS,
        })
        if (!active || getAuthEpoch() !== restoreEpoch) return
        setAccessToken(res.access_token)
        setUser(res.user)
      } catch {
        if (!active || getAuthEpoch() !== restoreEpoch) return
        setAccessToken(null)
        setUser(null)
      } finally {
        if (active) setIsLoading(false)
      }
    }
    void restoreSession()
    return () => {
      active = false
    }
  }, [])

  const login = useCallback(async (payload: LoginRequest): Promise<UserResponse> => {
    const res = await powerpulseApi.login(payload)
    completeAuthenticatedSession(res.access_token)
    setUser(res.user)
    return res.user
  }, [])

  const register = useCallback(async (payload: RegisterRequest): Promise<UserResponse> => {
    const res = await powerpulseApi.register(payload)
    completeAuthenticatedSession(res.access_token)
    setUser(res.user)
    return res.user
  }, [])

  const logout = useCallback(async (): Promise<void> => {
    // Immediately bump epoch & clear in-memory token + broadcast before network logout
    // so pending refresh responses cannot resurrect authenticated state.
    invalidateAuthSession({ broadcast: true })
    try {
      await powerpulseApi.logout()
    } finally {
      setAccessToken(null)
      setUser(null)
    }
  }, [])

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: user !== null,
        isAdmin: user?.role === 'admin',
        isLoading,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
