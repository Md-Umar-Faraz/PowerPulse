import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Eye, EyeOff, Loader2, UserPlus } from 'lucide-react'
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

type RegisterField = 'fullName' | 'email' | 'password' | 'confirmPassword'

export function RegisterPage() {
  const { register } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => {
    document.title = 'PowerPulse — Create Account'
  }, [])

  const state = location.state as LocationState | null
  const redirectTo = state?.from ? `${state.from.pathname}${state.from.search ?? ''}` : '/'

  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [errorField, setErrorField] = useState<RegisterField | null>(null)
  const [apiError, setApiError] = useState<NormalizedApiError | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setValidationError(null)
    setErrorField(null)
    setApiError(null)

    const cleanedName = fullName.trim()
    const trimmedEmail = email.trim().toLowerCase()

    if (cleanedName.length < 2) {
      setValidationError('Full name must be at least 2 characters.')
      setErrorField('fullName')
      return
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setValidationError('Please enter a valid email address.')
      setErrorField('email')
      return
    }
    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
      setValidationError('Password must be at least 8 characters and include a letter and a number.')
      setErrorField('password')
      return
    }
    if (password !== confirmPassword) {
      setValidationError('Passwords do not match.')
      setErrorField('confirmPassword')
      return
    }

    setSubmitting(true)
    try {
      await register({ email: trimmedEmail, full_name: cleanedName, password })
      navigate(redirectTo, { replace: true })
    } catch (err) {
      setApiError(
        err instanceof NormalizedApiError
          ? err
          : new NormalizedApiError('Unable to create account.', 'unexpected_error')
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
            Create your PowerPulse account
          </h1>
          <p className="mt-1 text-xs text-pp-text-secondary">
            Generate and manage 24-hour energy consumption forecasts
          </p>
        </div>

        <div className="rounded-xl border border-pp-border bg-pp-surface p-6 shadow-pp-card sm:p-7">
          {validationError && (
            <div id="reg-validation-error" className="mb-4">
              <ErrorBanner title="Validation Error" message={validationError} />
            </div>
          )}
          {apiError && (
            <div className="mb-4">
              <ErrorBanner title="Registration Failed" message={apiError.message} code={apiError.code} />
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="reg-full-name" className="pp-label">
                Full name
              </label>
              <input
                id="reg-full-name"
                type="text"
                autoComplete="name"
                required
                aria-invalid={errorField === 'fullName' || undefined}
                aria-describedby={
                  validationError && errorField === 'fullName' ? 'reg-validation-error' : undefined
                }
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value)
                  if (errorField === 'fullName') {
                    setErrorField(null)
                    setValidationError(null)
                  }
                }}
                placeholder="Jane Doe"
                className="pp-input mt-1"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="pp-label">
                Email address
              </label>
              <input
                id="reg-email"
                type="email"
                autoComplete="email"
                required
                aria-invalid={errorField === 'email' || undefined}
                aria-describedby={
                  validationError && errorField === 'email' ? 'reg-validation-error' : undefined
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
              <label htmlFor="reg-password" className="pp-label">
                Password
              </label>
              <div className="relative mt-1">
                <input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  aria-invalid={errorField === 'password' || undefined}
                  aria-describedby={
                    validationError && errorField === 'password'
                      ? 'reg-password-hint reg-validation-error'
                      : 'reg-password-hint'
                  }
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (errorField === 'password') {
                      setErrorField(null)
                      setValidationError(null)
                    }
                  }}
                  placeholder="Min 8 chars, letters + numbers"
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
              <p id="reg-password-hint" className="mt-1 text-[11px] text-pp-text-secondary">
                Minimum 8 characters, including at least one letter and one number.
              </p>
            </div>

            <div>
              <label htmlFor="reg-confirm-password" className="pp-label">
                Confirm password
              </label>
              <input
                id="reg-confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                aria-invalid={errorField === 'confirmPassword' || undefined}
                aria-describedby={
                  validationError && errorField === 'confirmPassword'
                    ? 'reg-validation-error'
                    : undefined
                }
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value)
                  if (errorField === 'confirmPassword') {
                    setErrorField(null)
                    setValidationError(null)
                  }
                }}
                placeholder="Repeat your password"
                className="pp-input mt-1"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-pp-primary px-4 py-2.5 text-sm font-semibold text-pp-primary-fg shadow-pp-card transition-colors hover:bg-pp-primary-hover disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Creating account...
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  Create Account
                </>
              )}
            </button>
          </form>

          <div className="mt-6 flex flex-col gap-2 border-t border-pp-border-subtle pt-4 text-center text-xs text-pp-text-secondary">
            <p>
              Already have an account?{' '}
              <Link
                to="/login"
                state={{ from: state?.from }}
                className="font-semibold text-pp-accent hover:underline"
              >
                Sign in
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
