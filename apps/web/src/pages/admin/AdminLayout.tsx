import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../../api';

export function AdminLayout() {
  const { t } = useTranslation();
  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.get<{ reports: { open: number } }>('/api/admin/overview'), refetchInterval: 30_000 });
  const openReports = overview.data?.reports.open ?? 0;
  const links: Array<[string, string, boolean?]> = [
    ['/admin', 'overview', true],
    ['/admin/referrals', 'referrals'],
    ['/admin/users', 'users'],
    ['/admin/reports', 'reports'],
    ['/admin/servers', 'servers'],
    ['/admin/security', 'security'],
    ['/admin/site', 'site'],
    ['/admin/audit', 'audit'],
    ['/admin/settings', 'settings'],
  ];
  return (
    <div className="admin-layout">
      <nav className="sidenav" aria-label={t('admin.title')}>
        {links.map(([to, key, end]) => (
          <NavLink key={to} to={to} end={end}>
            {t(`admin.nav.${key}`)}
            {key === 'reports' && openReports > 0 && <span className="badge-count" style={{ marginInlineStart: '.5rem' }}>{openReports}</span>}
          </NavLink>
        ))}
      </nav>
      <section className="stack" style={{ minWidth: 0 }}>
        <Outlet />
      </section>
    </div>
  );
}
