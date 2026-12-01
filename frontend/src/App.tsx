import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth'
import { CentreProvider } from './lib/centres'
import { BrandProvider, useBrand } from './lib/brand'
import { ToastProvider } from './components/Toast'
import { LoadingPanel } from './components/ui'
import AppNavigation from './components/AppNavigation'
import Auth from './pages/Auth'
import type { BrandId, Role } from './types'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Register = lazy(() => import('./pages/Register'))
const Students = lazy(() => import('./pages/Students'))
const StudentProfile = lazy(() => import('./pages/StudentProfile'))
const Curriculum = lazy(() => import('./pages/Curriculum'))
const Reports = lazy(() => import('./pages/Reports'))
const InstructorAnalytics = lazy(() => import('./pages/InstructorAnalytics'))
const ManagementDashboard = lazy(() => import('./pages/ManagementDashboard'))
const CreativeWeek = lazy(() => import('./pages/CreativeWeek'))
const StaffManagement = lazy(() => import('./pages/StaffManagement'))
const Help = lazy(() => import('./pages/Help'))
const Requests = lazy(() => import('./pages/Requests'))
const ImportStudents = lazy(() => import('./pages/ImportStudents'))
const NotFound = lazy(() => import('./pages/NotFound'))

/** Warm a route's chunk on hover/focus so the first visit to a tab does not
 * pay the download then. Calling import() early only fills the module
 * cache; the lazy() route above reuses the loaded module. */
const ROUTE_LOADERS: Record<string, () => Promise<unknown>> = {
  '/': () => import('./pages/Dashboard'),
  '/register': () => import('./pages/Register'),
  '/students': () => import('./pages/Students'),
  '/requests': () => import('./pages/Requests'),
  '/import': () => import('./pages/ImportStudents'),
  '/curriculum': () => import('./pages/Curriculum'),
  '/reports': () => import('./pages/Reports'),
  '/analytics': () => import('./pages/InstructorAnalytics'),
  '/creative-week': () => import('./pages/CreativeWeek'),
  '/management': () => import('./pages/ManagementDashboard'),
  '/staff': () => import('./pages/StaffManagement'),
  '/help': () => import('./pages/Help'),
}

/** Each route lists which roles can see it. Management gets its own,
 *  separate, read-only area rather than the day-to-day operational pages —
 *  RLS enforces the read-only part server-side; this just keeps their UI
 *  clean and on-topic. */
const NAV: { to: string; label: string; end?: boolean; roles: Role[]; brands?: BrandId[] }[] = [
  { to: '/', label: 'Dashboard', end: true, roles: ['admin', 'instructor'] },
  { to: '/register', label: "Today's Register", roles: ['admin', 'instructor'] },
  { to: '/students', label: 'Students', roles: ['admin', 'instructor', 'management'] },
  { to: '/requests', label: 'Student requests', roles: ['admin', 'instructor', 'management'] },
  { to: '/import', label: 'Import from Pebble', roles: ['admin', 'management'] },
  { to: '/curriculum', label: 'Curriculum', roles: ['admin', 'instructor'] },
  { to: '/reports', label: 'Reports', roles: ['admin', 'instructor'] },
  { to: '/analytics', label: 'Analytics', roles: ['admin', 'instructor'] },
  { to: '/creative-week', label: 'Creative Week', roles: ['admin', 'instructor'], brands: ['robothink'] },
  { to: '/management', label: 'Management dashboard', roles: ['admin', 'management'] },
  { to: '/staff', label: 'Staff', roles: ['admin'] },
  { to: '/help', label: 'Help & guides', roles: ['admin', 'instructor', 'management'] },
]

function homeFor(role: Role | null): string {
  if (role === 'management') return '/management'
  return '/'
}

/** Redirects away from a route the current role isn't allowed on, straight
 *  to that role's home. A safety net alongside RLS, not a replacement for
 *  it — RLS is what actually stops management from writing data. */
function RoleRoute({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { role } = useAuth()
  if (role && !roles.includes(role)) return <Navigate to={homeFor(role)} replace />
  return <>{children}</>
}

function Layout() {
  const { role } = useAuth()
  const { activeBrand } = useBrand()
  const items = NAV.filter((item) => (!role || item.roles.includes(role)) && (!item.brands || item.brands.includes(activeBrand)))
  return (
    <div data-brand={activeBrand} className="min-h-screen bg-[color:var(--rt-paper)] text-[color:var(--rt-ink)]">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 btn-primary">
        Skip to content
      </a>
      <div className="brand-stripe" aria-hidden />
      <div className="max-w-7xl mx-auto px-3 sm:px-4 py-3 sm:py-4 lg:py-6 grid grid-cols-1 lg:grid-cols-5 gap-4 sm:gap-6">
        <AppNavigation items={items} onPrefetchRoute={(to) => { void ROUTE_LOADERS[to]?.() }} />

        <main id="main-content" className="lg:col-span-4 min-w-0">
          <div key={activeBrand} className="page-enter">
          <Suspense fallback={<LoadingPanel label="Loading page…" />}>
          <Routes>
            <Route path="/" element={<RoleRoute roles={['admin', 'instructor']}><Dashboard /></RoleRoute>} />
            <Route path="/register" element={<RoleRoute roles={['admin', 'instructor']}><Register /></RoleRoute>} />
            <Route path="/students" element={<RoleRoute roles={['admin', 'instructor', 'management']}><Students /></RoleRoute>} />
            <Route path="/students/:id" element={<RoleRoute roles={['admin', 'instructor', 'management']}><StudentProfile /></RoleRoute>} />
            <Route path="/requests" element={<RoleRoute roles={['admin', 'instructor', 'management']}><Requests /></RoleRoute>} />
            <Route path="/import" element={<RoleRoute roles={['admin', 'management']}><ImportStudents /></RoleRoute>} />
            <Route path="/curriculum" element={<RoleRoute roles={['admin', 'instructor']}><Curriculum /></RoleRoute>} />
            <Route path="/reports" element={<RoleRoute roles={['admin', 'instructor']}><Reports /></RoleRoute>} />
            <Route path="/analytics" element={<RoleRoute roles={['admin', 'instructor']}><InstructorAnalytics /></RoleRoute>} />
            <Route path="/creative-week" element={<RoleRoute roles={['admin', 'instructor']}><CreativeWeek /></RoleRoute>} />
            <Route path="/management" element={<RoleRoute roles={['admin', 'management']}><ManagementDashboard /></RoleRoute>} />
            <Route path="/staff" element={<RoleRoute roles={['admin']}><StaffManagement /></RoleRoute>} />
            <Route path="/dashboard" element={<Navigate to="/" replace />} />
            <Route path="/help" element={<Help />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
          </div>
        </main>
      </div>
    </div>
  )
}

function Protected() {
  const { user, profile, role, loading, sessionError, retrySession, profileError, retryProfile, signOut } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen bg-[color:var(--rt-paper)] flex items-center justify-center p-6">
        <LoadingPanel label="Checking your session…" />
      </div>
    )
  }
  if (!user && sessionError) {
    return (
      <div className="min-h-screen bg-[color:var(--rt-paper)] flex items-center justify-center p-6">
        <section className="card p-6 max-w-md w-full">
          <h1 className="text-xl mb-2">Reconnect to the register</h1>
          <p role="alert" className="text-sm text-slate-600 mb-4">{sessionError} You do not need to request another email link yet.</p>
          <button className="btn-primary" onClick={retrySession}>Try saved sign-in again</button>
        </section>
      </div>
    )
  }
  if (!user) return <Auth />
  if (!profile || !role || !['admin', 'instructor', 'management'].includes(role)) {
    return (
      <div className="min-h-screen bg-[color:var(--rt-paper)] flex items-center justify-center p-6">
        <section className="card p-6 max-w-md w-full" aria-labelledby="staff-access-title">
          <h1 id="staff-access-title" className="text-xl mb-2">{profileError ? 'Unable to load staff access' : 'Staff access not configured'}</h1>
          <p className="text-sm text-slate-600 mb-4" role={profileError ? 'alert' : undefined}>
            {profileError ?? 'You are signed in, but your account is not linked to an authorised staff profile. Please contact your administrator to enable access.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" onClick={retryProfile}>Try again</button>
            <button className="btn-ghost" onClick={() => void signOut()}>Sign out</button>
          </div>
        </section>
      </div>
    )
  }
  return <>
    {sessionError && <div role="alert" className="bg-amber-50 p-3 text-sm text-amber-900">
      {sessionError} <button className="underline" onClick={retrySession}>Retry connection</button>
    </div>}
    <Layout />
  </>
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <BrandProvider>
            <CentreProvider>
              <Protected />
            </CentreProvider>
          </BrandProvider>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  )
}
