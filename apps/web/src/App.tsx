import { useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMe } from './auth.js';
import { clearCsrf } from './lib/api.js';
import { setSignOutAction } from './lib/session.js';
import { Layout } from './components/Layout.js';
import { LoginPage, RecoverPage, RegisterPage, ResetPage } from './pages/AuthPages.js';
import { CustomerDetailPage, CustomersPage } from './pages/CustomersPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { AuditPage, SettingsPage, SummaryPage } from './pages/ExtraPages.js';
import { InventoryPage } from './pages/InventoryPage.js';
import { MembersPage } from './pages/MembersPage.js';
import { PosPage } from './pages/PosPage.js';
import { ProductDetailPage, ProductFormPage, ProductsPage } from './pages/ProductsPage.js';
import { InvoicePage, SalesPage } from './pages/SalesPage.js';

const publicPaths = ['/login', '/register', '/recover', '/reset-password'];

function SessionWatcher() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => {
    setSignOutAction(() => {
      clearCsrf();
      void queryClient.cancelQueries();
      queryClient.removeQueries();
      if (!publicPaths.some((path) => window.location.pathname.startsWith(path))) {
        navigate('/login', { replace: true });
      }
    });
  }, [navigate, queryClient]);
  return null;
}

function Guard() {
  const { me, loading } = useMe();
  const { t } = useTranslation();
  if (loading) return <p className="p-6">{t('common.loading')}</p>;
  if (!me) return <Navigate to="/login" replace />;
  return <Layout />;
}

function Guest({ children }: { children: ReactNode }) {
  const { me, loading } = useMe();
  if (loading) return null;
  if (me) return <Navigate to="/" replace />;
  return children;
}

export function App() {
  return (
    <>
      <SessionWatcher />
      <Routes>
      <Route
        path="/login"
        element={
          <Guest>
            <LoginPage />
          </Guest>
        }
      />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/recover" element={<RecoverPage />} />
      <Route path="/reset-password" element={<ResetPage />} />
      <Route element={<Guard />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/pos" element={<PosPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/new" element={<ProductFormPage />} />
        <Route path="/products/:id" element={<ProductDetailPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/sales/:id" element={<InvoicePage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/customers/:id" element={<CustomerDetailPage />} />
        <Route path="/members" element={<MembersPage />} />
        <Route path="/summary" element={<SummaryPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  );
}
