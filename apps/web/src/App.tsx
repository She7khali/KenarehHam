import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { isAdmin, useAuth } from './auth';
import { useEffect } from 'react';
import { lazyRoute } from './components/lazyRoute';
import { LoginPage, RegisterPage, ResetPasswordPage, SetupPage } from './pages/AuthPages';
import { AppShell, PageFrame } from './chat/AppShell';
import { DmView } from './chat/DmView';
import { ServerView } from './chat/ServerView';
import { HomePage, JoinPage } from './pages/Home';

// The admin area and the account page are loaded when first opened.
const AdminLayout = lazyRoute(() => import('./pages/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const OverviewPage = lazyRoute(() => import('./pages/admin/Overview').then((m) => ({ default: m.OverviewPage })));
const ReferralsPage = lazyRoute(() => import('./pages/admin/Referrals').then((m) => ({ default: m.ReferralsPage })));
const UsersPage = lazyRoute(() => import('./pages/admin/Users').then((m) => ({ default: m.UsersPage })));
const ReportsPage = lazyRoute(() => import('./pages/admin/Reports').then((m) => ({ default: m.ReportsPage })));
const ServersPage = lazyRoute(() => import('./pages/admin/Servers').then((m) => ({ default: m.ServersPage })));
const AuditPage = lazyRoute(() => import('./pages/admin/AuditAndSettings').then((m) => ({ default: m.AuditPage })));
const SettingsPage = lazyRoute(() => import('./pages/admin/AuditAndSettings').then((m) => ({ default: m.SettingsPage })));
const SecurityPage = lazyRoute(() => import('./pages/admin/SecurityPage').then((m) => ({ default: m.SecurityPage })));
const StatisticsPage = lazyRoute(() => import('./pages/admin/Statistics').then((m) => ({ default: m.StatisticsPage })));
const SitePage = lazyRoute(() => import('./pages/admin/SitePage').then((m) => ({ default: m.SitePage })));
const AccountPage = lazyRoute(() => import('./pages/Account').then((m) => ({ default: m.AccountPage })));

export function App() {
  const { t } = useTranslation();
  const { user, loading, config } = useAuth();
  const loc = useLocation();
  const brandName = config?.brand.name;
  useEffect(() => {
    if (brandName) document.title = brandName.slice(0, 40);
  }, [brandName]);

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

      <Route element={user ? <AppShell /> : <Navigate to="/login" replace state={{ from: loc.pathname }} />}>
        <Route path="s/:serverId/:channelId?" element={<ServerView />} />
        <Route path="dm/friends" element={<DmView mode="friends" />} />
        <Route path="dm/:channelId?" element={<DmView />} />
        <Route element={<PageFrame />}>
          <Route index element={<HomePage />} />
          <Route path="join/:code" element={<JoinPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="admin" element={isAdmin(user) ? <AdminLayout /> : <Navigate to="/" replace />}>
            <Route index element={<OverviewPage />} />
            <Route path="referrals" element={<ReferralsPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="statistics" element={<StatisticsPage />} />
            <Route path="servers" element={<ServersPage />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="site" element={<SitePage />} />
            <Route path="audit" element={<AuditPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
