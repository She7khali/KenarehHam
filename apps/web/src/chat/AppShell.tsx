import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, type ServerSummary } from '../api';
import { isAdmin, useAuth } from '../auth';
import { AnnouncementBanner } from '../components/AnnouncementBanner';
import { Prefs } from '../components/Prefs';
import { useAppBadge } from '../pwa/badge';
import { syncPush } from '../pwa/push';
import { SocketProvider, useSocket } from '../socket';
import { VoiceProvider, useVoice } from '../voice/VoiceProvider';
import { IncomingCall, VoiceDock, VoiceEvents } from '../voice/VoiceUI';
import type { ShareLimit } from '../voice/callTuning';
import { SoundEvents } from './SoundEvents';
import { useDms } from './DmView';
import { useFriends } from './useFriends';
import { totalUnread } from './dm';
import { CreateJoinModal } from './Modals';

interface NavState {
  navOpen: boolean;
  setNavOpen: (v: boolean) => void;
}
const NavCtx = createContext<NavState>({ navOpen: false, setNavOpen: () => {} });
export const useNav = () => useContext(NavCtx);

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[1][0] ?? '') : '')).toUpperCase();
};

export function AppShell() {
  // is a LiveKit server configured? (decides whether voice controls are offered)
  const cfg = useQuery({ queryKey: ['voice', 'config'], queryFn: () => api.get<{ enabled: boolean; shareLimit?: ShareLimit }>('/api/voice/config'), staleTime: 5 * 60_000, retry: false });
  return (
    <SocketProvider>
      <VoiceProvider enabled={!!cfg.data?.enabled} shareLimit={cfg.data?.shareLimit}>
        <Shell />
      </VoiceProvider>
    </SocketProvider>
  );
}

function Shell() {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const { connected } = useSocket();
  const nav = useNavigate();
  const loc = useLocation();
  const voice = useVoice();
  const [navOpen, setNavOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ left?: number; right?: number; bottom: number } | null>(null);

  // unread/mention summary for the rail: live on @mentions, refreshed every minute and when the window gets focus
  const serversQ = useQuery({
    queryKey: ['servers'],
    queryFn: () => api.get<{ servers: ServerSummary[] }>('/api/me/servers'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const servers = serversQ.data?.servers ?? [];
  const dmUnread = totalUnread(useDms().data?.dms ?? []) + (useFriends().data?.incoming.length ?? 0);
  // administrators: open reports, on the account button and the Admin entry (refreshed live by report.new / report.resolved)
  const reportsQ = useQuery({ queryKey: ['admin', 'reports-count'], queryFn: () => api.get<{ open: number }>('/api/admin/reports/count'), enabled: isAdmin(user), refetchInterval: 60_000 });
  const openReports = isAdmin(user) ? (reportsQ.data?.open ?? 0) : 0;
  useAppBadge(dmUnread + servers.reduce((n, s) => n + (s.mentions ?? 0), 0));
  // a notification was tapped while the app is open: the service worker asks us to go there
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; path?: string } | null;
      if (d?.type === 'navigate' && typeof d.path === 'string' && d.path.startsWith('/') && !d.path.startsWith('//')) nav(d.path);
    };
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, [nav]);
  // this browser's notification subscription belongs to the current login: renew it on start and when the language changes
  const lang = i18n.language;
  useEffect(() => {
    void syncPush(lang);
  }, [lang]);
  const inDms = loc.pathname === '/dm' || loc.pathname.startsWith('/dm/');
  const activeServerId = /^\/s\/([^/]+)/.exec(loc.pathname)?.[1];

  useEffect(() => setNavOpen(false), [loc.pathname]);
  useLayoutEffect(() => {
    if (!menu || !menuBtnRef.current) return;
    const r = menuBtnRef.current.getBoundingClientRect();
    const gap = 8;
    const bottom = Math.max(gap, window.innerHeight - r.bottom);
    if (document.documentElement.dir === 'rtl') setMenuPos({ right: Math.max(gap, window.innerWidth - r.left + gap), bottom });
    else setMenuPos({ left: Math.max(gap, Math.min(r.right + gap, window.innerWidth - 216)), bottom });
  }, [menu, navOpen]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      const inside = menuRef.current?.contains(e.target as Node) || menuPanelRef.current?.contains(e.target as Node);
      if (!inside) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  return (
    <NavCtx.Provider value={{ navOpen, setNavOpen }}>
      <div className={`app${navOpen ? ' nav-open' : ''}${voice.current ? ' has-voice' : ''}`}>
        <AnnouncementBanner />
        <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
          {t('common.skipToContent')}
        </a>
        <nav className="rail" aria-label={t('chat.servers')}>
          <Link to="/" className={`rail-btn${loc.pathname === '/' ? ' active' : ''}`} title={t('nav.home')} aria-label={t('nav.home')}>
            K
          </Link>
          <Link to="/dm" className={`rail-btn dm-btn${inDms ? ' active' : ''}`} title={t('dm.title')} aria-label={t('dm.title')}>
            <span aria-hidden>✉&#xFE0E;</span>
            {!inDms && dmUnread > 0 && (
              <span className="rail-badge" aria-label={t('dm.unreadCount', { count: dmUnread })}>
                {dmUnread > 99 ? '99+' : dmUnread}
              </span>
            )}
          </Link>
          <div className="rail-sep" />
          {servers.map((s) => (
            <Link key={s.id} to={`/s/${s.id}`} className={`rail-btn${activeServerId === s.id ? ' active' : ''}`} title={s.name} aria-label={s.name}>
              {initials(s.name)}
              {activeServerId !== s.id && (s.mentions ?? 0) > 0 && (
                <span className="rail-badge" aria-label={t('chat.mentionsCount', { count: s.mentions })}>
                  {s.mentions! > 99 ? '99+' : s.mentions}
                </span>
              )}
              {activeServerId !== s.id && !(s.mentions ?? 0) && s.unread && <span className="rail-dot" aria-label={t('chat.unread')} />}
            </Link>
          ))}
          <button className="rail-btn add" onClick={() => setJoinOpen(true)} title={t('chat.addServer')} aria-label={t('chat.addServer')}>
            +
          </button>
          <div className="rail-spacer" />
          <div style={{ position: 'relative' }} ref={menuRef}>
            <button ref={menuBtnRef} className="rail-btn" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} title={user?.displayName} aria-label={t('nav.account')}>
              {(user?.displayName[0] ?? '?').toUpperCase()}
              <span className="avatar" style={{ display: 'none' }} />
              {openReports > 0 && (
                <span className="rail-badge" aria-label={t('admin.reports.openCount', { count: openReports })}>
                  {openReports}
                </span>
              )}
            </button>
            {menu &&
              menuPos &&
              createPortal(
              <div ref={menuPanelRef} className="menu" role="menu" style={{ position: 'fixed', ...menuPos, zIndex: 120 }}>
                <div className="small muted" style={{ padding: '.4rem .7rem' }}>
                  {user?.displayName} <span className="ltr">@{user?.username}</span>
                  <div>{connected ? '● ' + t('chat.connected') : '○ ' + t('chat.reconnecting')}</div>
                </div>
                <hr />
                <button role="menuitem" onClick={() => { nav('/account'); setMenu(false); }}>
                  {t('nav.account')}
                </button>
                <button role="menuitem" onClick={() => { nav('/account?tab=reports'); setMenu(false); }}>
                  {t('myReports.title')}
                </button>
                {isAdmin(user) && (
                  <button role="menuitem" onClick={() => { nav('/admin'); setMenu(false); }}>
                    {t('nav.admin')}
                  </button>
                )}
                {isAdmin(user) && openReports > 0 && (
                  <button role="menuitem" onClick={() => { nav('/admin/reports'); setMenu(false); }}>
                    {t('admin.reports.openCount', { count: openReports })} <span className="badge-count">{openReports}</span>
                  </button>
                )}
                <hr />
                <div style={{ padding: '.3rem .7rem' }}>
                  <Prefs />
                </div>
                <hr />
                <button
                  role="menuitem"
                  className="danger"
                  onClick={async () => {
                    await logout();
                    nav('/login', { replace: true });
                  }}
                >
                  {t('nav.logout')}
                </button>
              </div>,
              document.body,
            )}
          </div>
        </nav>
        {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} />}
        <Outlet />
        <VoiceDock />
        <VoiceEvents />
        <IncomingCall />
        <SoundEvents />
      </div>
      {joinOpen && <CreateJoinModal onClose={() => setJoinOpen(false)} />}
    </NavCtx.Provider>
  );
}

/** Frame for pages that are not a server (home, account, admin). */
export function PageFrame() {
  const { setNavOpen } = useNav();
  return (
    <main className="main" id="main" tabIndex={-1}>
      <div className="chat-head mobile-bar">
        <button className="small" onClick={() => setNavOpen(true)} aria-label="Menu">
          ☰
        </button>
      </div>
      <div className="main-scroll">
        <div className="page">
          <Outlet />
        </div>
      </div>
    </main>
  );
}
