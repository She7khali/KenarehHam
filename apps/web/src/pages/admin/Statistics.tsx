import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type StatsReport } from '../../api';
import { ColumnChart, type ColumnDatum } from '../../components/ColumnChart';
import { fmtBytes, fmtNumber } from '../../components/format';
import { slotsOf, type Slot } from './statsSlots';

type Range = StatsReport['range'];
const RANGES: Range[] = [7, 30, 90, 365];

/** Counts and sizes over time, for the administrators. Never names of people, never message text. */
export function StatisticsPage() {
  const { t, i18n } = useTranslation();
  const [range, setRange] = useState<Range>(30);
  const q = useQuery({ queryKey: ['admin', 'stats', range], queryFn: () => api.get<StatsReport>(`/api/admin/stats?days=${range}`), placeholderData: (prev) => prev });
  const s = q.data;
  const weekly = range === 365;
  const lang = i18n.language;
  const num = (n: number) => fmtNumber(Math.round(n * 10) / 10, lang);
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }), [lang]);
  const dayLabel = (iso: string) => dayFmt.format(new Date(`${iso}T00:00:00Z`));
  const slotLabel = (sl: Slot) => (sl.from === sl.to ? dayLabel(sl.from) : `${dayLabel(sl.from)} – ${dayLabel(sl.to)}`);

  const slots = s ? slotsOf(s.days, weekly) : [];
  const series = (pick: (sl: Slot) => number | null): ColumnDatum[] => slots.map((sl) => ({ key: sl.key, label: slotLabel(sl), value: pick(sl) }));

  const delta = (now: number, before: number) => {
    if (before === 0) return now === 0 ? t('stats.noChange') : t('stats.newSince');
    const pct = Math.round(((now - before) / before) * 100);
    if (pct === 0) return t('stats.noChange');
    return `${pct > 0 ? '▲' : '▼'} ${fmtNumber(Math.abs(pct), lang)}%`;
  };

  const tiles = s
    ? [
        { key: 'messages', value: s.totals.messages, before: s.previous.messages },
        { key: 'activePeople', value: s.totals.activePeople, before: s.previous.activePeople },
        { key: 'newAccounts', value: s.totals.newAccounts, before: s.previous.newAccounts },
        { key: 'newServers', value: s.totals.newServers, before: s.previous.newServers },
        { key: 'reports', value: s.totals.reports, before: s.previous.reports },
      ]
    : [];

  return (
    <>
      <h1>{t('admin.nav.statistics')}</h1>
      <p className="muted small">{t('stats.intro')}</p>
      <div className="row filters">
        <div className="segmented" role="group" aria-label={t('stats.range')}>
          {RANGES.map((r) => (
            <button key={r} aria-pressed={range === r} className={range === r ? 'active' : ''} onClick={() => setRange(r)}>
              {t(`stats.range_${r}`)}
            </button>
          ))}
        </div>
        <a className="btn small" href={`/api/admin/stats.csv?days=${range}`} download>
          ⤓ {t('stats.download')}
        </a>
      </div>

      {s && (
        <div className={`stack${q.isFetching ? ' refetching' : ''}`}>
          <p className="muted small">{t('stats.period', { from: dayLabel(s.from), to: dayLabel(s.to), days: s.range })}</p>
          <div className="grid">
            {tiles.map((x) => (
              <div key={x.key} className="stat">
                <div className="n">{num(x.value)}</div>
                <div className="l">{t(`stats.tile_${x.key}`)}</div>
                <div className="small muted">
                  {delta(x.value, x.before)} <span className="sr-only">{t('stats.vsPrevious', { days: s.range })}</span>
                  <span aria-hidden> · {t('stats.vsPreviousShort')}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="grid">
            <div className="stat">
              <div className="n">{num(s.now.accounts)}</div>
              <div className="l">{t('stats.accountsNow')}</div>
            </div>
            <div className="stat">
              <div className="n">{num(s.now.onlineNow)}</div>
              <div className="l">{t('stats.onlineNow')}</div>
            </div>
            <div className="stat">
              <div className="n">{num(s.now.servers)}</div>
              <div className="l">{t('stats.serversNow')}</div>
            </div>
            <div className="stat">
              <div className="n">{fmtBytes(s.now.fileBytes + (s.now.dbBytes ?? 0))}</div>
              <div className="l">{t('stats.storageNow', { files: fmtBytes(s.now.fileBytes), db: fmtBytes(s.now.dbBytes) })}</div>
            </div>
          </div>

          <div className="charts">
            <div className="card">
              <ColumnChart title={t(weekly ? 'stats.chart_messages_w' : 'stats.chart_messages')} data={series((x) => x.messages)} format={num} />
            </div>
            <div className="card">
              <ColumnChart title={t(weekly ? 'stats.chart_active_w' : 'stats.chart_active')} data={series((x) => x.activePeople)} format={num} />
            </div>
            <div className="card">
              <ColumnChart title={t(weekly ? 'stats.chart_accounts_w' : 'stats.chart_accounts')} data={series((x) => x.newAccounts)} format={num} />
            </div>
            <div className="card">
              <ColumnChart title={t(weekly ? 'stats.chart_online_w' : 'stats.chart_online')} data={series((x) => x.peakOnline)} format={num} />
            </div>
            <div className="card">
              <ColumnChart title={t('stats.chart_storage')} data={series((x) => x.storage)} format={(n) => fmtBytes(n)} />
            </div>
            <div className="card">
              <ColumnChart title={t(weekly ? 'stats.chart_reports_w' : 'stats.chart_reports')} data={series((x) => x.reports)} format={num} />
            </div>
          </div>
          <p className="muted small">
            {t('stats.peaksNote')} {s.retentionDays ? t('stats.retentionNote', { days: s.retentionDays }) : ''}
          </p>

          <div className="card stack">
            <h2>{t('stats.topServers')}</h2>
            <div className="table-wrap" tabIndex={0} role="region" aria-label={t('stats.topServers')}>
              <table>
                <thead>
                  <tr>
                    <th>{t('admin.servers.name')}</th>
                    <th>{t('stats.col_messages')}</th>
                    <th>{t('stats.col_active')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.topServers.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="num">{num(r.messages)}</td>
                      <td className="num">{num(r.activePeople)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="muted">{t('admin.capacity.dms')}</td>
                    <td className="num">{num(s.directMessages.messages)}</td>
                    <td className="num">{num(s.directMessages.activePeople)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <details className="card">
            <summary>{t('stats.showTable')}</summary>
            <div className="table-wrap" tabIndex={0} role="region" aria-label={t('stats.showTable')}>
              <table>
                <thead>
                  <tr>
                    <th>{t('stats.col_day')}</th>
                    <th>{t('stats.col_messages')}</th>
                    <th>{t('stats.col_active')}</th>
                    <th>{t('stats.col_accounts')}</th>
                    <th>{t('stats.col_servers')}</th>
                    <th>{t('stats.col_reports')}</th>
                    <th>{t('stats.col_online')}</th>
                    <th>{t('stats.col_storage')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...s.days].reverse().map((d) => (
                    <tr key={d.day}>
                      <td>{dayLabel(d.day)}</td>
                      <td className="num">{num(d.messages)}</td>
                      <td className="num">{num(d.activePeople)}</td>
                      <td className="num">{num(d.newAccounts)}</td>
                      <td className="num">{num(d.newServers)}</td>
                      <td className="num">{num(d.reports)}</td>
                      <td className="num">{d.peakOnline === null ? '—' : num(d.peakOnline)}</td>
                      <td className="num">{d.fileBytes === null ? '—' : fmtBytes(d.fileBytes + (d.dbBytes ?? 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </>
  );
}
