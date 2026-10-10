import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';

export function AdminLayout() {
  const { t } = useTranslation();
  const links: Array<[string, string, boolean?]> = [
    ['/admin', 'overview', true],
    ['/admin/referrals', 'referrals'],
    ['/admin/users', 'users'],
    ['/admin/servers', 'servers'],
    ['/admin/audit', 'audit'],
    ['/admin/settings', 'settings'],
  ];
  return (
    <div className="admin-layout">
      <nav className="sidenav" aria-label={t('admin.title')}>
        {links.map(([to, key, end]) => (
          <NavLink key={to} to={to} end={end}>
            {t(`admin.nav.${key}`)}
          </NavLink>
        ))}
      </nav>
      <section className="stack" style={{ minWidth: 0 }}>
        <Outlet />
      </section>
    </div>
  );
}
