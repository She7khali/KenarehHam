import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { fmtBytes, fmtNumber } from '../../components/format';

interface Storage {
  database: { bytes: number | null };
  uploads: { files: number; bytes: number };
  messages: number;
  disk: { totalBytes: number; freeBytes: number } | null;
  topServers: Array<{ id: string; name: string; files: number; bytes: number; messages: number }>;
  directMessages: { files: number; bytes: number; messages: number };
}

interface Activity {
  onlineNow: number;
  voice: { rooms: number; people: number; calls: number; screens: number; cameras: number; shareOutMbps: number };
  days: Array<{ day: string; messages: number; newAccounts: number }>;
  totals: { messagesToday: number; messagesWeek: number; newAccountsWeek: number };
}

/** How full the server is: disk, database, files, and which servers take the most room. */
export function StorageCard() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['admin', 'storage'], queryFn: () => api.get<Storage>('/api/admin/storage'), refetchInterval: 60_000 });
  const s = q.data;
  if (!s) return null;
  const used = s.disk ? s.disk.totalBytes - s.disk.freeBytes : 0;
  const pct = s.disk && s.disk.totalBytes > 0 ? Math.round((used / s.disk.totalBytes) * 100) : null;
  const tone = pct === null ? '' : pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok';
  return (
    <div className="card stack">
      <h2>{t('admin.capacity.title')}</h2>
      {s.disk && pct !== null && (
        <div>
          <div className="row">
            <span className={`badge ${tone}`}>{pct}%</span>
            <span>{t('admin.capacity.disk', { free: fmtBytes(s.disk.freeBytes), total: fmtBytes(s.disk.totalBytes) })}</span>
          </div>
          <div className="meter" role="img" aria-label={t('admin.capacity.diskUsed', { percent: pct })}>
            <div className={`meter-fill ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
          {tone === 'bad' && <p className="small">{t('admin.capacity.diskLow')}</p>}
        </div>
      )}
      <div className="grid">
        <div className="stat">
          <div className="n">{fmtBytes(s.database.bytes)}</div>
          <div className="l">{t('admin.capacity.database')}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtBytes(s.uploads.bytes)}</div>
          <div className="l">{t('admin.capacity.files', { count: s.uploads.files })}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(s.messages, i18n.language)}</div>
          <div className="l">{t('admin.capacity.messages')}</div>
        </div>
      </div>
      {s.topServers.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label={t('admin.capacity.topServers')}>
          <table>
            <caption className="sr-only">{t('admin.capacity.topServers')}</caption>
            <thead>
              <tr>
                <th>{t('admin.servers.name')}</th>
                <th>{t('admin.capacity.messages')}</th>
                <th>{t('admin.capacity.filesShort')}</th>
                <th>{t('admin.capacity.size')}</th>
              </tr>
            </thead>
            <tbody>
              {s.topServers.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>{fmtNumber(r.messages, i18n.language)}</td>
                  <td>{fmtNumber(r.files, i18n.language)}</td>
                  <td>{fmtBytes(r.bytes)}</td>
                </tr>
              ))}
              <tr>
                <td className="muted">{t('admin.capacity.dms')}</td>
                <td>{fmtNumber(s.directMessages.messages, i18n.language)}</td>
                <td>{fmtNumber(s.directMessages.files, i18n.language)}</td>
                <td>{fmtBytes(s.directMessages.bytes)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">{t('admin.capacity.hint')}</p>
    </div>
  );
}

/** Who is here right now, and how busy the last two weeks were. */
export function ActivityCard() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['admin', 'activity'], queryFn: () => api.get<Activity>('/api/admin/activity'), refetchInterval: 15_000 });
  const a = q.data;
  if (!a) return null;
  const max = Math.max(1, ...a.days.map((d) => d.messages));
  const dayLabel = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  return (
    <div className="card stack">
      <h2>{t('admin.activity.title')}</h2>
      <div className="grid">
        <div className="stat">
          <div className="n">{fmtNumber(a.onlineNow, i18n.language)}</div>
          <div className="l">{t('admin.activity.online')}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(a.voice.rooms, i18n.language)}</div>
          <div className="l">{t('admin.activity.voice', { people: a.voice.people })}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(a.voice.shareOutMbps, i18n.language)}</div>
          <div className="l">{t('admin.activity.shareOut', { screens: a.voice.screens, cameras: a.voice.cameras })}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(a.totals.messagesToday, i18n.language)}</div>
          <div className="l">{t('admin.activity.today')}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(a.totals.messagesWeek, i18n.language)}</div>
          <div className="l">{t('admin.activity.week')}</div>
        </div>
        <div className="stat">
          <div className="n">{fmtNumber(a.totals.newAccountsWeek, i18n.language)}</div>
          <div className="l">{t('admin.activity.newAccounts')}</div>
        </div>
      </div>
      <figure className="bars-figure">
        <div className="bars" role="img" aria-label={t('admin.activity.chart', { days: a.days.length })}>
          {a.days.map((d) => (
            <div key={d.day} className="bar-col" title={`${dayLabel(d.day)}: ${d.messages}`}>
              <div className="bar" style={{ height: `${Math.max(2, Math.round((d.messages / max) * 100))}%` }} />
            </div>
          ))}
        </div>
        <figcaption className="muted small">{t('admin.activity.chartCaption', { from: dayLabel(a.days[0].day), to: dayLabel(a.days[a.days.length - 1].day), max })}</figcaption>
      </figure>
    </div>
  );
}
