import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { REPORT_CATEGORIES } from '@kenareham/shared';
import { api, type Page, type ReportAction, type ReportDetail, type ReportItem } from '../../api';
import { placeOf, ReportedContent, StatusBadge, TargetLabel } from '../../components/ReportView';
import { Alert, Modal, fmtDate, useErrorText } from '../../components/ui';

type Status = 'open' | 'resolved' | 'all';
const TARGETS = ['message', 'user', 'server'] as const;

/**
 * Everything members reported: messages, people and servers. Filters live in the address (so a link such as
 * "all reports about this person" can be shared between administrators).
 */
export function ReportsPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as Status) || 'open';
  const target = params.get('target') ?? '';
  const category = params.get('category') ?? '';
  const person = params.get('person') ?? '';
  const personName = params.get('name') ?? '';
  const [openId, setOpenId] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === 'person' && !value) next.delete('name');
    setParams(next, { replace: true });
  };

  const query = new URLSearchParams({ status, limit: '25' });
  if (target) query.set('target', target);
  if (category) query.set('category', category);
  if (person) query.set('personId', person);
  const list = useInfiniteQuery({
    queryKey: ['admin', 'reports', status, target, category, person],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get<Page<ReportItem>>(`/api/admin/reports?${query.toString()}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? String(p.nextCursor) : undefined),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <h1>{t('admin.nav.reports')}</h1>
      <p className="muted small">{t('admin.reports.privacy')}</p>
      <div className="tabs" role="tablist">
        {(['open', 'resolved', 'all'] as Status[]).map((s) => (
          <button key={s} role="tab" aria-selected={status === s} className={status === s ? 'active' : ''} onClick={() => set('status', s === 'open' ? '' : s)}>
            {t(`admin.reports.${s}`)}
          </button>
        ))}
      </div>
      <div className="row filters">
        <label className="inline-field">
          <span>{t('admin.reports.filterTarget')}</span>
          <select value={target} onChange={(e) => set('target', e.target.value)}>
            <option value="">{t('admin.reports.any')}</option>
            {TARGETS.map((x) => (
              <option key={x} value={x}>
                {t(`reportTarget.${x}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>{t('admin.reports.category')}</span>
          <select value={category} onChange={(e) => set('category', e.target.value)}>
            <option value="">{t('admin.reports.any')}</option>
            {REPORT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`reportCat.${c}`)}
              </option>
            ))}
          </select>
        </label>
        {person && (
          <span className="badge">
            {t('admin.reports.aboutPerson', { name: personName || person })}{' '}
            <button className="link" onClick={() => set('person', '')} aria-label={t('admin.reports.clearPerson')}>
              ✕
            </button>
          </span>
        )}
      </div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label={t('admin.nav.reports')}>
        <table>
          <thead>
            <tr>
              <th>{t('admin.audit.time')}</th>
              <th>{t('admin.reports.type')}</th>
              <th>{t('admin.reports.about')}</th>
              <th>{t('admin.reports.reporter')}</th>
              <th>{t('admin.reports.category')}</th>
              <th>{t('admin.reports.reason')}</th>
              <th>{t('admin.referrals.status')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className="clickable" tabIndex={0} onClick={() => setOpenId(r.id)} onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && setOpenId(r.id)}>
                <td className="small">{fmtDate(r.createdAt, i18n.language)}</td>
                <td className="small">
                  <TargetLabel target={r.target} />
                </td>
                <td>
                  {r.target === 'server' ? <div>{r.serverName}</div> : <div className="ltr">@{r.author.username}</div>}
                  <div className="muted small">{r.target === 'server' ? t('admin.reports.ownerIs', { name: r.author.username }) : placeOf(r, t)}</div>
                </td>
                <td className="ltr">@{r.reporter.username}</td>
                <td className="small">{t(`reportCat.${r.category}`)}</td>
                <td className="small">{r.reason || '—'}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
              </tr>
            ))}
            {items.length === 0 && !list.isLoading && (
              <tr>
                <td colSpan={7} className="muted">
                  {t('admin.reports.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.hasNextPage && <button onClick={() => list.fetchNextPage()}>{t('common.loadMore')}</button>}
      {openId && <ReportModalAdmin id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

const ACTION_LABEL: Record<ReportAction, string> = {
  dismiss: 'admin.reports.dismiss',
  delete_message: 'admin.reports.deleteMessage',
  suspend_author: 'admin.reports.suspendAuthor',
  delete_and_suspend: 'admin.reports.both',
  suspend_server: 'admin.reports.suspendServer',
};

function ReportModalAdmin({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Opening a report reveals what was reported to you: the server writes that access to the audit log.
  const detail = useQuery({ queryKey: ['admin', 'report', id], queryFn: () => api.get<ReportDetail>(`/api/admin/reports/${id}`), staleTime: Infinity, gcTime: 0 });
  const r = detail.data;

  const act = async (action: ReportAction) => {
    if (!window.confirm(t('admin.reports.confirm'))) return;
    setError(null);
    try {
      await api.post(`/api/admin/reports/${id}/resolve`, { action, note });
      await qc.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    } catch (e) {
      setError(errText(e));
    }
  };

  const title = r ? t(`admin.reports.title_${r.target}`) : t('admin.reports.title');
  return (
    <Modal title={title} onClose={onClose}>
      {detail.isError && <Alert>{errText(detail.error)}</Alert>}
      {error && <Alert>{error}</Alert>}
      {r && (
        <div className="stack">
          <Alert kind="ok">{t('admin.reports.audited')}</Alert>
          <ReportedContent r={r} />
          <p className="small">
            <span className="badge">{t(`reportCat.${r.category}`)}</span> {t('admin.reports.reportedBy')}: <span className="ltr">@{r.reporter.username}</span> · {fmtDate(r.createdAt, i18n.language)}
            {r.reason && <> — “{r.reason}”</>}
            {r.otherReports > 0 && <span className="badge warn" style={{ marginInlineStart: '.5rem' }}>{t('admin.reports.others', { count: r.otherReports })}</span>}
          </p>
          {r.history && r.history.total > 1 && (
            <p className="small">
              {t('admin.reports.history', { name: r.author.username, total: r.history.total, actioned: r.history.actioned })}{' '}
              <Link to={`/admin/reports?status=all&person=${r.author.id}&name=${encodeURIComponent(r.author.username)}`} onClick={onClose}>
                {t('admin.reports.seeAll')}
              </Link>
            </p>
          )}
          {r.status === 'open' ? (
            <>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.reports.note')} aria-label={t('admin.reports.note')} maxLength={500} />
              <div className="row">
                {r.actions.map((a) => (
                  <button key={a} className={a === 'dismiss' ? undefined : 'danger'} onClick={() => void act(a)} disabled={(a === 'delete_message' || a === 'delete_and_suspend') && !r.messageExists}>
                    {t(r.target === 'user' && a === 'suspend_author' ? 'admin.reports.suspendPerson' : ACTION_LABEL[a])}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="small">
              <StatusBadge status={r.status} /> {r.resolvedBy && <>@{r.resolvedBy.username} · </>}
              {r.resolvedAt && fmtDate(r.resolvedAt, i18n.language)} {r.note && <>— {r.note}</>}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
