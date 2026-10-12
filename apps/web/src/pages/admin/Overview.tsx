import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Alert, fmtDate } from '../../components/ui';
import { ActivityCard, StorageCard } from './Capacity';

interface BackupInfo {
  configured: boolean;
  known: boolean;
  ok: boolean;
  at: string | null;
  ageHours: number | null;
  message: string;
  bytes: number;
  copyError: string;
  scheduled: boolean;
  history: Array<{ name: string; at: string; bytes: number; app: string }>;
}

interface Overview {
  users: { total: number; disabled: number; admins: number };
  referralCodes: { active: number };
  reports: { open: number };
  health: { database: boolean; cache: boolean };
  registrationEnabled: boolean;
  backup: BackupInfo;
  server: { version: string; uptimeSec: number; node: string };
}

function uptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const fmtSize = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);

export function OverviewPage() {
  const { t, i18n } = useTranslation();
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
      <ActivityCard />
      <StorageCard />
      <BackupCard backup={o.backup} lang={i18n.language} />
      <div className="card">
        <h2>{t('admin.overview.server')}</h2>
        <p className="muted small ltr">
          v{o.server.version} · Node {o.server.node} · {t('admin.overview.uptime')}: {uptime(o.server.uptimeSec)}
        </p>
      </div>
    </>
  );
}

/** Is there a recent, working backup? The most important thing on this page after the user count. */
function BackupCard({ backup: b, lang }: { backup: BackupInfo; lang: string }) {
  const { t } = useTranslation();
  const stale = b.ageHours !== null && b.ageHours > 36;
  let tone: 'ok' | 'warn' | 'bad' = 'ok';
  let line: string;
  if (!b.configured) {
    tone = 'warn';
    line = t('admin.overview.backupNotConfigured');
  } else if (!b.known) {
    tone = 'bad';
    line = t('admin.overview.backupNone');
  } else if (!b.ok) {
    tone = 'bad';
    line = t('admin.overview.backupFailed', { message: b.message });
  } else {
    tone = stale ? 'warn' : 'ok';
    line = t('admin.overview.backupLast', { when: fmtDate(b.at, lang), size: fmtSize(b.bytes) }) + (stale ? ` · ${t('admin.overview.backupOld')}` : '');
  }
  return (
    <div className="card stack">
      <h2>{t('admin.overview.backups')}</h2>
      <div className="row">
        <span className={`badge ${tone}`}>{tone === 'ok' ? t('admin.overview.ok') : tone === 'warn' ? t('admin.overview.attention') : t('admin.overview.down')}</span>
        <span>{line}</span>
      </div>
      {b.configured && b.known && <p className="muted small">{b.scheduled ? t('admin.overview.backupScheduled') : t('admin.overview.backupNotScheduled')}</p>}
      {b.copyError && <Alert>{t('admin.overview.backupCopyFailed', { message: b.copyError })}</Alert>}
      {b.history && b.history.length > 0 && (
        <details>
          <summary>{t('admin.overview.backupHistory', { count: b.history.length })}</summary>
          <div className="table-wrap" tabIndex={0} role="region" aria-label={t('admin.overview.backupHistory', { count: b.history.length })}>
            <table>
              <thead>
                <tr>
                  <th>{t('admin.audit.time')}</th>
                  <th>{t('admin.capacity.size')}</th>
                  <th>{t('admin.overview.backupVersion')}</th>
                  <th>{t('admin.overview.backupFolder')}</th>
                </tr>
              </thead>
              <tbody>
                {b.history.map((h) => (
                  <tr key={h.name}>
                    <td className="small">{fmtDate(h.at, lang)}</td>
                    <td>{fmtSize(h.bytes)}</td>
                    <td className="ltr">{h.app}</td>
                    <td className="small ltr">{h.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">{t('admin.overview.backupRestoreHint')}</p>
        </details>
      )}
      <p className="muted small">{t('admin.overview.backupHint')}</p>
    </div>
  );
}
