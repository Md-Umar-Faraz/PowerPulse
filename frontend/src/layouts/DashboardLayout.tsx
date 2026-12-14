import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Activity,
  BarChart3,
  Cpu,
  History,
  LayoutDashboard,
  Lock,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Shield,
  Sun,
  User as UserIcon,
  X,
  Zap,
} from 'lucide-react'
import { useTheme } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import { Badge } from '../components/ui/Badge'

interface NavItem {
  to: string
  label: string
  icon: typeof LayoutDashboard
  title: string
  documentTitle: string
  protected?: boolean
  adminOnly?: boolean
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, title: 'Overview', documentTitle: 'Overview' },
  {
    to: '/consumption',
    label: 'Consumption Analytics',
    icon: Activity,
    title: 'Consumption Analytics',
    documentTitle: 'Consumption Analytics',
  },
  {
    to: '/forecast',
    label: 'Energy Forecast',
    icon: Zap,
    title: '24-Hour Energy Forecast',
    documentTitle: 'Energy Forecast',
    protected: true,
  },
  {
    to: '/models',
    label: 'Model Performance',
    icon: Cpu,
    title: 'Model Performance & Evaluation',
    documentTitle: 'Model Performance',
  },
  {
    to: '/history',
    label: 'Forecast History',
    icon: History,
    title: 'Forecast History',
    documentTitle: 'Forecast History',
    protected: true,
  },
  {
    to: '/admin/users',
    label: 'User Management',
    icon: Shield,
    title: 'User Management',
    documentTitle: 'Admin Users',
    protected: true,
    adminOnly: true,
  },
]

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function DashboardLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const { theme, toggleTheme } = useTheme()
  const { user, isAuthenticated, isAdmin, logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  const backgroundRef = useRef<HTMLDivElement | null>(null)
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const menuButtonRef = useRef<HTMLButtonElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const mainContentRef = useRef<HTMLElement | null>(null)
  const closeFocusTargetRef = useRef<'menu' | 'main'>('menu')
  const wasMobileOpenRef = useRef(false)

  const visibleNavItems = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin)

  const matchedNavItem = NAV_ITEMS.find((item) =>
    item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)
  )
  const isRestrictedAdminRoute = Boolean(matchedNavItem?.adminOnly && !isAdmin)

  const activeItem = isRestrictedAdminRoute
    ? {
        title: 'Administrator Access Required',
        documentTitle: 'Access Restricted',
      }
    : (matchedNavItem ?? visibleNavItems[0])

  useEffect(() => {
    document.title = `PowerPulse — ${activeItem.documentTitle}`
  }, [activeItem.documentTitle])

  useEffect(() => {
    if (loggingOut && !isAuthenticated && location.pathname === '/') {
      setLoggingOut(false)
    }
  }, [loggingOut, isAuthenticated, location.pathname])

  const closeDrawer = useCallback((focusTarget: 'menu' | 'main' = 'menu') => {
    closeFocusTargetRef.current = focusTarget
    setMobileOpen(false)
  }, [])

  useEffect(() => {
    const bgEl = backgroundRef.current
    if (mobileOpen) {
      wasMobileOpenRef.current = true
      closeFocusTargetRef.current = 'menu'
      closeButtonRef.current?.focus()
      if (bgEl) {
        bgEl.setAttribute('inert', '')
        bgEl.setAttribute('aria-hidden', 'true')
      }

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          if (e.defaultPrevented) return
          e.preventDefault()
          e.stopPropagation()
          closeDrawer('menu')
          return
        }
        if (e.key === 'Tab') {
          const drawerEl = drawerRef.current
          if (!drawerEl) return
          const focusables = Array.from(
            drawerEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
          ).filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true')
          if (focusables.length === 0) {
            e.preventDefault()
            return
          }
          const first = focusables[0]
          const last = focusables[focusables.length - 1]
          const active = document.activeElement as HTMLElement | null

          if (e.shiftKey) {
            if (!active || !drawerEl.contains(active) || active === first) {
              e.preventDefault()
              last.focus()
            }
          } else {
            if (!active || !drawerEl.contains(active) || active === last) {
              e.preventDefault()
              first.focus()
            }
          }
        }
      }

      document.addEventListener('keydown', handleKeyDown)
      return () => {
        document.removeEventListener('keydown', handleKeyDown)
      }
    }

    if (bgEl) {
      bgEl.removeAttribute('inert')
      bgEl.removeAttribute('aria-hidden')
    }
    if (wasMobileOpenRef.current) {
      wasMobileOpenRef.current = false
      if (closeFocusTargetRef.current === 'main') {
        mainContentRef.current?.focus()
      } else {
        menuButtonRef.current?.focus()
      }
    }
    return undefined
  }, [mobileOpen, closeDrawer])

  const handleLogout = async () => {
    if (loggingOut) return
    setLoggingOut(true)
    try {
      await logout()
    } catch {
      // AuthContext finally clears local session state even if network logout fails
    } finally {
      navigate('/', { replace: true })
    }
  }

  const renderSidebarContent = (inMobileDrawer: boolean) => (
    <div className="flex h-full flex-col justify-between bg-white px-4 py-6 dark:bg-slate-900">
      <div>
        <div className="mb-8 flex items-center gap-3 px-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white shadow-sm">
            <BarChart3 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <span className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">
              PowerPulse
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400">ML Energy Platform</p>
          </div>
        </div>

        <nav aria-label={inMobileDrawer ? 'Mobile navigation links' : 'Sidebar navigation'} className="space-y-1">
          {visibleNavItems.map(({ to, label, icon: Icon, protected: isProtected }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => {
                if (inMobileDrawer) closeDrawer('main')
              }}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`
              }
            >
              <span className="flex items-center gap-3">
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </span>
              {isProtected && !isAuthenticated && (
                <Lock className="h-3.5 w-3.5 text-slate-400" aria-label="Sign in required" />
              )}
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        <p className="font-medium text-slate-800 dark:text-slate-200">UCI Household Dataset</p>
        <p className="mt-0.5">2006-12-16 to 2010-11-26</p>
        <p className="mt-0.5 text-[11px] text-slate-500">Historical 24-Horizon Direct ML</p>
      </div>
    </div>
  )

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-slate-950">
      <div ref={backgroundRef} className="flex min-w-0 flex-1">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-emerald-600 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
        >
          Skip to main content
        </a>

        {/* Desktop Sidebar */}
        <aside className="hidden w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 lg:block">
          <div className="sticky top-0 h-screen">{renderSidebarContent(false)}</div>
        </aside>

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90 sm:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <button
                ref={menuButtonRef}
                type="button"
                aria-label="Open navigation"
                aria-expanded={mobileOpen}
                aria-controls="mobile-nav-dialog"
                onClick={() => setMobileOpen(true)}
                className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
              <h1 className="truncate text-lg font-semibold text-slate-900 dark:text-white">
                {activeItem.title}
              </h1>
            </div>

            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              {isAuthenticated && user ? (
                <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                  <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 sm:flex">
                    <UserIcon className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                    <span className="max-w-[140px] truncate font-medium text-slate-800 dark:text-slate-200">
                      {user.full_name}
                    </span>
                    <Badge variant={user.role === 'admin' ? 'amber' : 'emerald'}>{user.role}</Badge>
                  </div>
                  <button
                    type="button"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    aria-label="Sign out"
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Sign Out</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Link
                    to="/login"
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
                  >
                    <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                    Sign In
                  </Link>
                  <Link
                    to="/register"
                    className="hidden rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 sm:inline-flex"
                  >
                    Register
                  </Link>
                </div>
              )}

              <button
                type="button"
                onClick={toggleTheme}
                aria-label="Toggle color theme"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4 text-slate-600" aria-hidden="true" />
                )}
              </button>
            </div>
          </header>

          <main
            ref={mainContentRef}
            id="main-content"
            tabIndex={-1}
            className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 focus:outline-none sm:px-6"
          >
            {/* Compact Historical Context Strip (inside main landmark for screen readers) */}
            <div className="-mx-4 -mt-6 mb-6 border-b border-slate-200/80 bg-slate-100/70 px-4 py-1.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400 sm:-mx-6 sm:px-6 lg:hidden">
              Historical UCI Dataset: <span className="font-mono font-medium">2006-12-16</span> to{' '}
              <span className="font-mono font-medium">2010-11-26</span> (archived observations)
            </div>
            <Outlet context={{ isLoggingOut: loggingOut }} />
          </main>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={() => closeDrawer('menu')}
          />
          <div
            ref={drawerRef}
            id="mobile-nav-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Primary navigation"
            className="relative z-10 w-64 border-r border-slate-200 dark:border-slate-800"
          >
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Close navigation"
              onClick={() => closeDrawer('menu')}
              className="absolute right-3 top-5 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
            {renderSidebarContent(true)}
          </div>
        </div>
      )}
    </div>
  )
}
