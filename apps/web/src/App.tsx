import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom'
import { Layout } from './components/Layout'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Dashboard } from './views/Dashboard'
import { RouteView } from './views/RouteView'
import { PanelDetail } from './views/PanelDetail'
import { CategoryDetail } from './views/CategoryDetail'
import { CloseYear } from './views/CloseYear'
import { Settings } from './views/Settings'
import { AiActivity } from './views/AiActivity'
import { Upcoming } from './views/Upcoming'
import { Lenses } from './views/Lenses'
import { Lens } from './views/Lens'
import { YearInPancakes } from './views/YearInPancakes'
import { YearView } from './views/YearView'
import { MonthlyReview } from './views/MonthlyReview'
import { Receipts } from './views/Receipts'
import { ExpectedReceipts } from './views/ExpectedReceipts'
import { Login } from './views/Login'
import { AuthVerify } from './views/AuthVerify'
import { DemoLayout } from './demo/demo-layout'
import { isDemoSubdomain } from './demo/demo-context'
import { BrowsingMonthProvider } from './hooks/useBrowsingMonth'
import { useAppState } from './hooks/useAppState'

const ExpenseImport = lazy(() => import('./views/ExpenseImport'))

function PanelRedirect({ route }: { route: 'personal' | 'business' }) {
  const { panelId } = useParams<{ panelId: string }>()
  const { search, state } = useLocation()
  return <Navigate to={{ pathname: `/${route}/panel/${panelId}`, search }} state={state} replace />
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
    <Route path="year/:year/pancakes" element={<YearInPancakes />} />
    <Route path="review" element={<MonthlyReview />} />
  </>
)

export function App() {
  const { userId } = useAppState()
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
        <Route
          element={
            <BrowsingMonthProvider
              key={userId}
              storageKey={`pancakemaker-browsing-month:${userId}`}
            >
              <Layout />
            </BrowsingMonthProvider>
          }
        >
          <Route path="/" element={<Dashboard />} />
          <Route path="/personal" element={<RouteView type="personal" />} />
          <Route path="/personal/category/:categoryId" element={<CategoryDetail />} />
          <Route path="/personal/panel/:panelId" element={<PanelDetail />} />
          <Route path="/personal/:panelId" element={<PanelRedirect route="personal" />} />
          <Route path="/business" element={<RouteView type="business" />} />
          <Route path="/business/category/:categoryId" element={<CategoryDetail />} />
          <Route path="/business/panel/:panelId" element={<PanelDetail />} />
          <Route path="/business/:panelId" element={<PanelRedirect route="business" />} />
          <Route path="/upcoming" element={<Upcoming />} />
          <Route path="/lenses" element={<Lenses />} />
          <Route path="/lens/:name" element={<Lens />} />
          <Route path="/year" element={<YearView />} />
          <Route path="/year/:year" element={<YearView />} />
          <Route path="/year/:year/close" element={<CloseYear />} />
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
          <Route path="/receipts" element={<Receipts />} />
          <Route path="/receipts/from-ai/:batch" element={<ExpectedReceipts />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/settings/ai-activity" element={<AiActivity />} />
        </Route>
        <Route path="/year/:year/pancakes" element={<YearInPancakes />} />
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
