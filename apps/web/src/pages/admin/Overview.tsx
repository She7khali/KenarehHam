import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';

interface Overview {
  users: { total: number; disabled: number; admins: number };
  referralCodes: { active: number };
  reports: { open: number };
  health: { database: boolean; cache: boolean };
  registrationEnabled: boolean;
  server: { version: string; uptimeSec: number; node: string };
}

function uptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function OverviewPage() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.get<Overview>('/api/admin/overview'), refetchInterval: 15_000 });
  const o = q.data;
  if (!o) return <p className="muted">{t('common.loading')}</p>;
  return (
    <>
      <h1>{t('admin.nav.overview')}</h1>
      <div className="grid">
        <div className="stat">
          <div className="n">{o.users.total}</div>
          <div className="l">{t('admin.overview.users')}</div>
        </div>
        <div className="stat">
          <div className="n">{o.users.disabled}</div>
          <div className="l">{t('admin.overview.disabled')}</div>
        </div>
        <div className="stat">
          <div className="n">{o.users.admins}</div>
          <div className="l">{t('admin.overview.admins')}</div>
        </div>
        <div className="stat">
          <div className="n">{o.referralCodes.active}</div>
          <div className="l">{t('admin.overview.activeCodes')}</div>
        </div>
        <div className="stat">
          <div className="n">{o.reports.open}</div>
          <div className="l">{t('admin.overview.openReports')}</div>
        </div>
      </div>
      <div className="card">
        <h2>{t('admin.overview.health')}</h2>
        <div className="row">
          <span>{t('admin.overview.database')}</span>
          <span className={`badge ${o.health.database ? 'ok' : 'bad'}`}>{o.health.database ? t('admin.overview.ok') : t('admin.overview.down')}</span>
          <span>{t('admin.overview.cache')}</span>
          <span className={`badge ${o.health.cache ? 'ok' : 'bad'}`}>{o.health.cache ? t('admin.overview.ok') : t('admin.overview.down')}</span>
          <span>{t('admin.overview.registration')}</span>
          <span className={`badge ${o.registrationEnabled ? 'ok' : 'warn'}`}>{o.registrationEnabled ? t('admin.overview.open') : t('admin.overview.closed')}</span>
        </div>
      </div>
      <div className="card">
        <h2>{t('admin.overview.server')}</h2>
        <p className="muted small ltr">
          v{o.server.version} · Node {o.server.node} · {t('admin.overview.uptime')}: {uptime(o.server.uptimeSec)}
        </p>
      </div>
    </>
  );
}
