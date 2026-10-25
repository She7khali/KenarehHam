import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type MyReport, type Page } from '../../api';
import { StatusBadge, TargetLabel } from '../../components/ReportView';
import { Alert, fmtDate, useErrorText } from '../../components/ui';

/** What I reported, and what became of it (never the moderator's note or who handled it). */
export function MyReportsTab() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['me', 'reports'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get<Page<MyReport>>(`/api/me/reports?limit=20${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? String(p.nextCursor) : undefined),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const withdraw = async (r: MyReport) => {
    if (!window.confirm(t('myReports.confirmWithdraw'))) return;
    setError(null);
    try {
      await api.del(`/api/me/reports/${r.id}`);
      await qc.invalidateQueries({ queryKey: ['me', 'reports'] });
    } catch (e) {
      setError(errText(e));
    }
  };

  const about = (r: MyReport): string => {
    if (r.target === 'server') return r.serverName ?? t('myReports.goneServer');
    const who = r.person ?? t('myReports.gonePerson');
    if (r.target === 'user') return who;
    const where = r.place === 'dm' ? t('admin.reports.dm') : r.place === 'group_dm' ? t('admin.reports.groupDm') : `${r.serverName ?? ''} · #${r.channelName ?? ''}`;
    return t('myReports.messageBy', { name: who, where });
  };

  return (
    <div className="card stack">
      <h2>{t('myReports.title')}</h2>
      <p className="muted small">{t('myReports.intro')}</p>
      {error && <Alert>{error}</Alert>}
      {items.length === 0 && !list.isLoading && <p className="muted">{t('myReports.empty')}</p>}
      {items.length > 0 && (
        <ul className="report-list">
          {items.map((r) => (
            <li key={r.id} className="report-row">
              <div className="report-row-main">
                <div>
                  <TargetLabel target={r.target} /> · <span className="small">{t(`reportCat.${r.category}`)}</span>
                </div>
                <div>{about(r)}</div>
                {r.reason && <div className="muted small">“{r.reason}”</div>}
                <div className="muted small">
                  {fmtDate(r.createdAt, i18n.language)}
                  {r.resolvedAt && r.status !== 'withdrawn' && <> · {t('myReports.handledOn', { date: fmtDate(r.resolvedAt, i18n.language) })}</>}
                </div>
              </div>
              <div className="report-row-side">
                <StatusBadge status={r.status} />
                <div className="muted small">{t(`myReports.meaning_${r.status}`)}</div>
                {r.status === 'open' && (
                  <button className="small" onClick={() => void withdraw(r)}>
                    {t('myReports.withdraw')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && <button onClick={() => list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </div>
  );
}
