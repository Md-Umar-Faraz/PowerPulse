import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Activity,
  Cpu,
  History,
  LayoutDashboard,
  Lock,
  LogIn,
  LogOut,
  Menu,
  Shield,
  User as UserIcon,
  X,
  Zap,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { PowerPulseLogo } from '../components/brand/PowerPulseLogo'
import { Badge } from '../components/ui/Badge'
import { ThemeToggle } from '../components/ui/ThemeToggle'

interface NavItem {
  to: string
  label: string
  section: 'analytics' | 'forecasting' | 'admin'
  icon: typeof LayoutDashboard
  title: string
  documentTitle: string
  protected?: boolean
  adminOnly?: boolean
}

const NAV_ITEMS: NavItem[] = [
  {
    to: '/',
    label: 'Overview',
    section: 'analytics',
    icon: LayoutDashboard,
    title: 'Overview',
    documentTitle: 'Overview',
  },
  {
    to: '/consumption',
    label: 'Consumption Analytics',
    section: 'analytics',
    icon: Activity,
    title: 'Consumption Analytics',
    documentTitle: 'Consumption Analytics',
  },
  {
    to: '/models',
    label: 'Model Performance',
    section: 'analytics',
    icon: Cpu,
    title: 'Model Performance & Evaluation',
    documentTitle: 'Model Performance',
  },
  {
    to: '/forecast',
    label: 'Energy Forecast',
    section: 'forecasting',
    icon: Zap,
    title: '24-Hour Energy Forecast',
    documentTitle: 'Energy Forecast',
    protected: true,
  },
  {
    to: '/history',
    label: 'Forecast History',
    section: 'forecasting',
    icon: History,
    title: 'Forecast History',
    documentTitle: 'Forecast History',
    protected: true,
  },
  {
    to: '/admin/users',
    label: 'User Management',
    section: 'admin',
    icon: Shield,
    title: 'User Management',
    documentTitle: 'Admin Users',
    protected: true,
    adminOnly: true,
  },
]

const NAV_SECTIONS: Array<{ key: NavItem['section']; label: string }> = [
  { key: 'analytics', label: 'Analytics' },
  { key: 'forecasting', label: 'Forecasting' },
  { key: 'admin', label: 'Administration' },
]

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function DashboardLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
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
    <div className="flex h-full flex-col justify-between bg-pp-sidebar px-3.5 py-5">
      <div>
        <div className="mb-7 flex items-center justify-between px-2 pr-8 lg:pr-2">
          <Link
            to="/"
            onClick={() => {
              if (inMobileDrawer) closeDrawer('main')
            }}
            className="rounded-lg focus-visible:outline-offset-4"
            aria-label="PowerPulse home"
          >
            <PowerPulseLogo variant="compact" size={34} showTagline={false} />
          </Link>
        </div>

        <nav
          aria-label={inMobileDrawer ? 'Mobile navigation links' : 'Sidebar navigation'}
          className="space-y-5"
        >
          {NAV_SECTIONS.map((section) => {
            const items = visibleNavItems.filter((item) => item.section === section.key)
            if (items.length === 0) return null
            return (
              <div key={section.key}>
                <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-pp-text-muted">
                  {section.label}
                </p>
                <div className="space-y-0.5">
                  {items.map(({ to, label, icon: Icon, protected: isProtected }) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={to === '/'}
                      onClick={() => {
                        if (inMobileDrawer) closeDrawer('main')
                      }}
                      className={({ isActive }) =>
                        `group relative flex items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                          isActive
                            ? 'bg-pp-accent-soft text-pp-accent-soft-fg font-semibold'
                            : 'text-pp-text-secondary hover:bg-pp-muted hover:text-pp-text'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-pp-primary"
                            />
                          )}
                          <span className="flex items-center gap-2.5 pl-0.5">
                            <Icon
                              className={`h-4 w-4 shrink-0 transition-colors ${
                                isActive
                                  ? 'text-pp-accent-soft-fg'
                                  : 'text-pp-text-muted group-hover:text-pp-text'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate">{label}</span>
                          </span>
                          {isProtected && !isAuthenticated && (
                            <Lock
                              className="h-3.5 w-3.5 shrink-0 text-pp-text-muted"
                              aria-label="Sign in required"
                            />
                          )}
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            )
          })}
        </nav>
      </div>

      <div className="space-y-3">
        <div className="rounded-xl border border-pp-border bg-pp-subtle px-3.5 py-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-pp-text">UCI Household Data</span>
            <span className="rounded bg-pp-surface px-1.5 py-0.5 font-mono text-[10px] font-medium text-pp-text-secondary border border-pp-border-subtle">
              Archive
            </span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-pp-text-secondary tabular-nums">
            2006-12-16 — 2010-11-26
          </p>
          <p className="mt-0.5 text-[11px] text-pp-text-muted">
            24-Horizon Direct ML Forecasting
          </p>
        </div>

        {isAuthenticated && user && (
          <div className="flex items-center gap-2.5 rounded-xl border border-pp-border bg-pp-surface px-3 py-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-pp-accent-soft text-pp-accent-soft-fg">
              <UserIcon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-pp-text">{user.full_name}</p>
              <p className="truncate font-mono text-[10px] text-pp-text-secondary">{user.email}</p>
            </div>
            <Badge variant={user.role === 'admin' ? 'warning' : 'navy'}>{user.role}</Badge>
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex min-h-screen bg-pp-bg text-pp-text">
      <div ref={backgroundRef} className="flex min-w-0 flex-1">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-pp-primary focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-pp-primary-fg focus:shadow-pp-elevated"
        >
          Skip to main content
        </a>

        {/* Desktop Sidebar */}
        <aside className="hidden w-[252px] shrink-0 border-r border-pp-border lg:block">
          <div className="sticky top-0 h-screen">{renderSidebarContent(false)}</div>
        </aside>

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header
            className="sticky top-0 z-30 border-b border-pp-border px-4 backdrop-blur-md sm:px-6"
            style={{ backgroundColor: 'var(--pp-header-bg)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 py-2.5 sm:h-16 sm:flex-nowrap sm:gap-3 sm:py-0">
              <div className="order-1 flex shrink-0 items-center gap-2.5 lg:hidden">
                <button
                  ref={menuButtonRef}
                  type="button"
                  aria-label="Open navigation"
                  aria-expanded={mobileOpen}
                  aria-controls="mobile-nav-dialog"
                  onClick={() => setMobileOpen(true)}
                  className="shrink-0 rounded-lg border border-pp-border bg-pp-surface p-2 text-pp-text-secondary hover:bg-pp-muted hover:text-pp-text lg:hidden"
                >
                  <Menu className="h-4 w-4" aria-hidden="true" />
                </button>
                <PowerPulseLogo variant="icon" size={26} />
              </div>

              <h1 className="order-3 w-full pb-0.5 text-[15px] font-bold leading-snug tracking-[-0.02em] text-pp-text sm:order-2 sm:w-auto sm:min-w-0 sm:flex-1 sm:truncate sm:pb-0 sm:text-[17px]">
                {activeItem.title}
              </h1>

              <div className="order-2 flex shrink-0 items-center gap-2 sm:order-3 sm:gap-2.5">
                {isAuthenticated && user ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <div className="hidden items-center gap-2 rounded-lg border border-pp-border bg-pp-muted px-2.5 py-1 text-xs md:flex">
                      <UserIcon className="h-3.5 w-3.5 text-pp-text-muted" aria-hidden="true" />
                      <span className="max-w-[140px] truncate font-medium text-pp-text">
                        {user.full_name}
                      </span>
                      <Badge variant={user.role === 'admin' ? 'warning' : 'navy'}>
                        {user.role}
                      </Badge>
                    </div>
                    <button
                      type="button"
                      onClick={handleLogout}
                      disabled={loggingOut}
                      aria-label="Sign out"
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-pp-border bg-pp-surface px-3 py-1.5 text-xs font-medium text-pp-text shadow-pp-card transition-colors hover:bg-pp-muted disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">Sign Out</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Link
                      to="/login"
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-pp-primary px-3 py-1.5 text-xs font-semibold text-pp-primary-fg shadow-pp-card transition-colors hover:bg-pp-primary-hover"
                    >
                      <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                      Sign In
                    </Link>
                    <Link
                      to="/register"
                      className="hidden rounded-lg border border-pp-border bg-pp-surface px-3 py-1.5 text-xs font-medium text-pp-text transition-colors hover:bg-pp-muted sm:inline-flex"
                    >
                      Register
                    </Link>
                  </div>
                )}

                <ThemeToggle />
              </div>
            </div>
          </header>

          <main
            ref={mainContentRef}
            id="main-content"
            tabIndex={-1}
            className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 focus:outline-none sm:px-6"
          >
            {/* Compact Historical Context Strip (mobile/tablet only) */}
            <div className="-mx-4 -mt-6 mb-6 border-b border-pp-border bg-pp-subtle px-4 py-1.5 text-[11px] text-pp-text-secondary sm:-mx-6 sm:px-6 lg:hidden">
              Historical UCI Dataset:{' '}
              <span className="font-mono font-medium text-pp-text tabular-nums">2006-12-16</span> to{' '}
              <span className="font-mono font-medium text-pp-text tabular-nums">2010-11-26</span>{' '}
              (archived observations)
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
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => closeDrawer('menu')}
          />
          <div
            ref={drawerRef}
            id="mobile-nav-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Primary navigation"
            className="relative z-10 w-[264px] border-r border-pp-border bg-pp-sidebar shadow-pp-elevated"
          >
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Close navigation"
              onClick={() => closeDrawer('menu')}
              className="absolute right-3 top-4 rounded-lg border border-pp-border bg-pp-surface p-1.5 text-pp-text-secondary hover:bg-pp-muted hover:text-pp-text"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            {renderSidebarContent(true)}
          </div>
        </div>
      )}
    </div>
  )
}
