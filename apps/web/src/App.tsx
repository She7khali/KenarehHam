import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { isAdmin, useAuth } from './auth';
import { AdminLayout } from './pages/admin/AdminLayout';
import { AuditPage, SettingsPage } from './pages/admin/AuditAndSettings';
import { OverviewPage } from './pages/admin/Overview';
import { ReferralsPage } from './pages/admin/Referrals';
import { UsersPage } from './pages/admin/Users';
import { AccountPage } from './pages/Account';
import { LoginPage, RegisterPage, ResetPasswordPage, SetupPage } from './pages/AuthPages';
import { HomePage, Shell } from './pages/Shell';

export function App() {
  const { t } = useTranslation();
  const { user, loading, config } = useAuth();
  const loc = useLocation();

  if (loading) return <div className="center-page muted">{t('common.loading')}</div>;

  // Fresh install: everything leads to the one-time owner setup.
  if (config?.needsSetup && loc.pathname !== '/setup') return <Navigate to="/setup" replace />;

  const guest = (el: ReactElement) => (user ? <Navigate to="/" replace /> : el);

  return (
    <Routes>
      <Route path="/setup" element={config?.needsSetup ? <SetupPage /> : <Navigate to="/" replace />} />
      <Route path="/login" element={guest(<LoginPage />)} />
      <Route path="/register" element={guest(<RegisterPage />)} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      <Route element={user ? <Shell /> : <Navigate to="/login" replace state={{ from: loc.pathname }} />}>
        <Route index element={<HomePage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="admin" element={isAdmin(user) ? <AdminLayout /> : <Navigate to="/" replace />}>
          <Route index element={<OverviewPage />} />
          <Route path="referrals" element={<ReferralsPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
