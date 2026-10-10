import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { isAdmin, useAuth } from '../auth';
import { Prefs } from '../components/Prefs';
import { Brand } from '../components/ui';

export function Shell() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const nav = useNavigate();
  return (
    <>
      <header className="topbar">
        <Link to="/" style={{ color: 'inherit', textDecoration: 'none' }}>
          <Brand />
        </Link>
        <nav>
          <NavLink to="/" end>
            {t('nav.home')}
          </NavLink>
          {isAdmin(user) && <NavLink to="/admin">{t('nav.admin')}</NavLink>}
          <NavLink to="/account">{t('nav.account')}</NavLink>
        </nav>
        <Prefs />
        <span className="muted small">{user?.displayName}</span>
        <button
          className="small"
          onClick={async () => {
            await logout();
            nav('/login', { replace: true });
          }}
        >
          {t('nav.logout')}
        </button>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  );
}

export function HomePage() {
  const { t } = useTranslation();
  const { user, config } = useAuth();
  return (
    <div className="card stack">
      <h1>{t('home.welcome', { name: user?.displayName })}</h1>
      <p className="muted">{t('home.body')}</p>
      {isAdmin(user) && (
        <p>
          <Link className="btn primary" to="/admin" style={{ display: 'inline-block', textDecoration: 'none' }}>
            {t('home.adminCta')}
          </Link>
        </p>
      )}
      <p className="muted small">{t('common.version', { v: config?.version })}</p>
    </div>
  );
}
