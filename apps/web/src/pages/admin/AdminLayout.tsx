import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../../api';

export function AdminLayout() {
  const { t } = useTranslation();
  const count = useQuery({ queryKey: ['admin', 'reports-count'], queryFn: () => api.get<{ open: number }>('/api/admin/reports/count'), refetchInterval: 30_000 });
  const openReports = count.data?.open ?? 0;
  const links: Array<[string, string, boolean?]> = [
    ['/admin', 'overview', true],
    ['/admin/referrals', 'referrals'],
    ['/admin/users', 'users'],
    ['/admin/reports', 'reports'],
    ['/admin/statistics', 'statistics'],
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
            {key === 'reports' && openReports > 0 && (
              <span className="badge-count" style={{ marginInlineStart: '.5rem' }} aria-label={t('admin.reports.openCount', { count: openReports })}>
                {openReports}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
      <section className="stack" style={{ minWidth: 0 }}>
        <Outlet />
      </section>
    </div>
  );
}
