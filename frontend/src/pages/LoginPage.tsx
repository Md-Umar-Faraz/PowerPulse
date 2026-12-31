import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Eye, EyeOff, Loader2, LogIn } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { NormalizedApiError } from '../api/client'
import { PowerPulseLogo } from '../components/brand/PowerPulseLogo'
import { ThemeToggle } from '../components/ui/ThemeToggle'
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
    <div className="relative flex min-h-screen flex-col justify-center bg-pp-bg px-4 py-12 text-pp-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-pp-primary focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-pp-primary-fg focus:shadow-pp-elevated"
      >
        Skip to main content
      </a>

      <header className="absolute right-4 top-4 sm:right-6 sm:top-6">
        <ThemeToggle />
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-md focus:outline-none">
        <div className="mb-8 flex flex-col items-center text-center">
          <Link to="/" aria-label="PowerPulse home" className="mb-4 rounded-xl">
            <PowerPulseLogo
              variant="full"
              size={52}
              cutoutColor="var(--pp-bg)"
            />
          </Link>
          <h1 className="mt-1 text-2xl font-bold tracking-[-0.02em] text-pp-text">
            Sign in to PowerPulse
          </h1>
          <p className="mt-1 text-xs text-pp-text-secondary">
            Access 24-hour ML electricity forecasting and forecast history
          </p>
        </div>

        <div className="rounded-xl border border-pp-border bg-pp-surface p-6 shadow-pp-card sm:p-7">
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
              <label htmlFor="login-email" className="pp-label">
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
                className="pp-input mt-1"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="pp-label">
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
                  className="pp-input pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide entered characters' : 'Show entered characters'}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-pp-text-muted hover:text-pp-text"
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
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-pp-primary px-4 py-2.5 text-sm font-semibold text-pp-primary-fg shadow-pp-card transition-colors hover:bg-pp-primary-hover disabled:opacity-60"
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

          <div className="mt-6 flex flex-col gap-2 border-t border-pp-border-subtle pt-4 text-center text-xs text-pp-text-secondary">
            <p>
              Don&apos;t have an account?{' '}
              <Link
                to="/register"
                state={{ from: state?.from }}
                className="font-semibold text-pp-accent hover:underline"
              >
                Create an account
              </Link>
            </p>
            <Link to="/" className="text-pp-text-secondary hover:text-pp-text hover:underline">
              Continue to public Overview
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
