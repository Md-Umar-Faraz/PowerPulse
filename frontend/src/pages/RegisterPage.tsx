import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { BarChart3, Eye, EyeOff, Loader2, Moon, Sun, UserPlus } from 'lucide-react'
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

type RegisterField = 'fullName' | 'email' | 'password' | 'confirmPassword'

export function RegisterPage() {
  const { register } = useAuth()
  const { theme, toggleTheme } = useTheme()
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
            Create your PowerPulse account
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Generate and manage 24-hour energy consumption forecasts
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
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
              <label
                htmlFor="reg-full-name"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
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
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="reg-email"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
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
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="reg-password"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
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
              <p
                id="reg-password-hint"
                className="mt-1 text-[11px] text-slate-500 dark:text-slate-400"
              >
                Minimum 8 characters, including at least one letter and one number.
              </p>
            </div>

            <div>
              <label
                htmlFor="reg-confirm-password"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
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
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:opacity-60"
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

          <div className="mt-6 flex flex-col gap-2 border-t border-slate-100 pt-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <p>
              Already have an account?{' '}
              <Link
                to="/login"
                state={{ from: state?.from }}
                className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Sign in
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
