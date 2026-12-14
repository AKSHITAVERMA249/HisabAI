import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedAdminLayout } from './components/AdminLayout';
import { AdminAuthProvider } from './lib/auth';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const TenantsPage = lazy(() => import('./pages/TenantsPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const AiUsagePage = lazy(() => import('./pages/AiUsagePage'));
const WhatsAppLogsPage = lazy(() => import('./pages/WhatsAppLogsPage'));
const GrantsPage = lazy(() => import('./pages/GrantsPage'));
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage'));

function AdminLoadingFallback() {
  return (
    <div className="p-8 text-center text-sm font-medium text-slate-600" role="status">
      Loading admin console...
    </div>
  );
}

export function AdminAppRoutes() {
  return (
    <Suspense fallback={<AdminLoadingFallback />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<ProtectedAdminLayout />}>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/tenants" element={<TenantsPage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/ai" element={<AiUsagePage />} />
          <Route path="/whatsapp" element={<WhatsAppLogsPage />} />
          <Route path="/grants" element={<GrantsPage />} />
          <Route path="/audit-logs" element={<AuditLogsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <AdminAuthProvider>
      <BrowserRouter>
        <AdminAppRoutes />
      </BrowserRouter>
    </AdminAuthProvider>
  );
}

export default App;
