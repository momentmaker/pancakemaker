import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useParams } from 'react-router-dom'
import { Layout } from './components/Layout'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Dashboard } from './views/Dashboard'
import { RouteView } from './views/RouteView'
import { PanelDetail } from './views/PanelDetail'
import { CategoryDetail } from './views/CategoryDetail'
import { Settings } from './views/Settings'
import { Upcoming } from './views/Upcoming'
import { Lenses } from './views/Lenses'
import { Lens } from './views/Lens'
import { YearView } from './views/YearView'
import { MonthlyReview } from './views/MonthlyReview'
import { Login } from './views/Login'
import { AuthVerify } from './views/AuthVerify'
import { DemoLayout } from './demo/demo-layout'
import { isDemoSubdomain } from './demo/demo-context'

const ExpenseImport = lazy(() => import('./views/ExpenseImport'))

function PersonalPanelRedirect() {
  const { panelId } = useParams<{ panelId: string }>()
  return <Navigate to={`/personal/panel/${panelId}`} replace />
}

function BusinessPanelRedirect() {
  const { panelId } = useParams<{ panelId: string }>()
  return <Navigate to={`/business/panel/${panelId}`} replace />
}

const DEMO_CHILD_ROUTES = (
  <>
    <Route index element={<Dashboard />} />
    <Route path="personal" element={<RouteView type="personal" />} />
    <Route path="personal/category/:categoryId" element={<CategoryDetail />} />
    <Route path="personal/panel/:panelId" element={<PanelDetail />} />
    <Route path="business" element={<RouteView type="business" />} />
    <Route path="business/category/:categoryId" element={<CategoryDetail />} />
    <Route path="business/panel/:panelId" element={<PanelDetail />} />
    <Route path="upcoming" element={<Upcoming />} />
    <Route path="lenses" element={<Lenses />} />
    <Route path="lens/:name" element={<Lens />} />
    <Route path="year" element={<YearView />} />
    <Route path="year/:year" element={<YearView />} />
    <Route path="review" element={<MonthlyReview />} />
  </>
)

export function App() {
  if (isDemoSubdomain()) {
    return (
      <ErrorBoundary>
        <Routes>
          <Route path="/" element={<Navigate to="/chaos-goblin" replace />} />
          <Route path="/:persona" element={<DemoLayout />}>
            {DEMO_CHILD_ROUTES}
          </Route>
        </Routes>
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/personal" element={<RouteView type="personal" />} />
          <Route path="/personal/category/:categoryId" element={<CategoryDetail />} />
          <Route path="/personal/panel/:panelId" element={<PanelDetail />} />
          <Route path="/personal/:panelId" element={<PersonalPanelRedirect />} />
          <Route path="/business" element={<RouteView type="business" />} />
          <Route path="/business/category/:categoryId" element={<CategoryDetail />} />
          <Route path="/business/panel/:panelId" element={<PanelDetail />} />
          <Route path="/business/:panelId" element={<BusinessPanelRedirect />} />
          <Route path="/upcoming" element={<Upcoming />} />
          <Route path="/lenses" element={<Lenses />} />
          <Route path="/lens/:name" element={<Lens />} />
          <Route path="/year" element={<YearView />} />
          <Route path="/year/:year" element={<YearView />} />
          <Route path="/review" element={<MonthlyReview />} />
          <Route
            path="/import"
            element={
              <Suspense
                fallback={
                  <p role="status" className="text-sm text-text-muted">
                    Loading import…
                  </p>
                }
              >
                <ExpenseImport />
              </Suspense>
            }
          />
          <Route path="/settings" element={<Settings />} />
        </Route>
        <Route path="/auth/login" element={<Login />} />
        <Route path="/auth/verify" element={<AuthVerify />} />
        <Route path="/demo" element={<Navigate to="/demo/chaos-goblin" replace />} />
        <Route path="/demo/:persona" element={<DemoLayout />}>
          {DEMO_CHILD_ROUTES}
        </Route>
      </Routes>
    </ErrorBoundary>
  )
}
