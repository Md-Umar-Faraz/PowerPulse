import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { BarChart3, Eye, EyeOff, Loader2, LogIn, Moon, Sun } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { NormalizedApiError } from '../api/client'
import { ErrorBanner } from '../components/ui/Feedback'

interface LocationState {
  from?: {
    pathname: string
    search?: string
  }
}

type LoginField = 'email' | 'password'

export function LoginPage() {
  const { login } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => {
    document.title = 'PowerPulse — Sign In'
  }, [])

  const state = location.state as LocationState | null
  const redirectTo = state?.from ? `${state.from.pathname}${state.from.search ?? ''}` : '/'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [errorField, setErrorField] = useState<LoginField | null>(null)
  const [apiError, setApiError] = useState<NormalizedApiError | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setValidationError(null)
    setErrorField(null)
    setApiError(null)

    const trimmedEmail = email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setValidationError('Please enter a valid email address.')
      setErrorField('email')
      return
    }
    if (!password) {
      setValidationError('Please enter your password.')
      setErrorField('password')
      return
    }

    setSubmitting(true)
    try {
      await login({ email: trimmedEmail, password })
      navigate(redirectTo, { replace: true })
    } catch (err) {
      setApiError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Unable to sign in.', 'unexpected_error')
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 dark:bg-slate-950">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-emerald-600 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
      >
        Skip to main content
      </a>

      <header className="absolute right-4 top-4">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="Toggle color theme"
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-md focus:outline-none">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
            <BarChart3 className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Sign in to PowerPulse
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Access 24-hour ML electricity forecasting and forecast history
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {validationError && (
            <div id="login-validation-error" className="mb-4">
              <ErrorBanner title="Validation Error" message={validationError} />
            </div>
          )}
          {apiError && (
            <div className="mb-4">
              <ErrorBanner title="Sign In Failed" message={apiError.message} code={apiError.code} />
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="login-email"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                aria-invalid={errorField === 'email' || undefined}
                aria-describedby={
                  validationError && errorField === 'email' ? 'login-validation-error' : undefined
                }
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (errorField === 'email') {
                    setErrorField(null)
                    setValidationError(null)
                  }
                }}
                placeholder="you@example.com"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Password
              </label>
              <div className="relative mt-1">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  aria-invalid={errorField === 'password' || undefined}
                  aria-describedby={
                    validationError && errorField === 'password' ? 'login-validation-error' : undefined
                  }
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (errorField === 'password') {
                      setErrorField(null)
                      setValidationError(null)
                    }
                  }}
                  placeholder="Enter your password"
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-10 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide entered characters' : 'Show entered characters'}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing in...
                </>
              ) : (
                <>
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  Sign In
                </>
              )}
            </button>
          </form>

          <div className="mt-6 flex flex-col gap-2 border-t border-slate-100 pt-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <p>
              Don&apos;t have an account?{' '}
              <Link
                to="/register"
                state={{ from: state?.from }}
                className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Create an account
              </Link>
            </p>
            <Link to="/" className="text-slate-500 hover:underline dark:text-slate-400">
              Continue to public Overview
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
