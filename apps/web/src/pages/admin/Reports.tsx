import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Page, type ReportDetail, type ReportItem } from '../../api';
import { Alert, Modal, fmtDate, useErrorText } from '../../components/ui';

type Status = 'open' | 'resolved' | 'all';
type Action = 'dismiss' | 'delete_message' | 'suspend_author' | 'delete_and_suspend';

export function ReportsPage() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<Status>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['admin', 'reports', status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get<Page<ReportItem>>(`/api/admin/reports?status=${status}&limit=25${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? String(p.nextCursor) : undefined),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <h1>{t('admin.nav.reports')}</h1>
      <p className="muted small">{t('admin.reports.privacy')}</p>
      <div className="tabs" role="tablist">
        {(['open', 'resolved', 'all'] as Status[]).map((s) => (
          <button key={s} role="tab" aria-selected={status === s} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>
            {t(`admin.reports.${s}`)}
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('admin.audit.time')}</th>
              <th>{t('admin.reports.where')}</th>
              <th>{t('admin.reports.reporter')}</th>
              <th>{t('admin.reports.author')}</th>
              <th>{t('admin.reports.reason')}</th>
              <th>{t('admin.referrals.status')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className="clickable" tabIndex={0} onClick={() => setOpenId(r.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(r.id)}>
                <td className="small">{fmtDate(r.createdAt, i18n.language)}</td>
                <td>
                  {r.kind === 'channel' ? (
                    <>
                      <div>{r.serverName}</div>
                      <div className="muted small">#{r.channelName}</div>
                    </>
                  ) : (
                    <div>{t(r.kind === 'dm' ? 'admin.reports.dm' : 'admin.reports.groupDm')}</div>
                  )}
                </td>
                <td className="ltr">@{r.reporter.username}</td>
                <td className="ltr">@{r.author.username}</td>
                <td className="small">{r.reason || '—'}</td>
                <td>
                  <span className={`badge ${r.status === 'open' ? 'warn' : r.status === 'actioned' ? 'bad' : ''}`}>{t(`admin.reports.s_${r.status}`)}</span>
                </td>
              </tr>
            ))}
            {items.length === 0 && !list.isLoading && (
              <tr>
                <td colSpan={6} className="muted">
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

function ReportModalAdmin({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Opening a report reveals the reported message to you: the server writes that access to the audit log.
  const detail = useQuery({ queryKey: ['admin', 'report', id], queryFn: () => api.get<ReportDetail>(`/api/admin/reports/${id}`), staleTime: Infinity, gcTime: 0 });
  const r = detail.data;

  const act = async (action: Action) => {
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

  return (
    <Modal title={t('admin.reports.title')} onClose={onClose}>
      {detail.isError && <Alert>{errText(detail.error)}</Alert>}
      {error && <Alert>{error}</Alert>}
      {r && (
        <div className="stack">
          <Alert kind="ok">{t('admin.reports.audited')}</Alert>
          <p className="small muted">
            {r.kind === 'channel' ? `${r.snapshot.serverName} · #${r.snapshot.channelName}` : t(r.kind === 'dm' ? 'admin.reports.dm' : 'admin.reports.groupDm')} · {fmtDate(r.snapshot.messageCreatedAt, i18n.language)}
          </p>
          <div className="card" style={{ borderColor: 'var(--border-strong)' }}>
            <div className="small">
              <strong>{r.snapshot.authorName}</strong> <span className="muted ltr">@{r.author.username}</span>
            </div>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: '.4rem' }}>{r.snapshot.content || '—'}</div>
            {r.snapshot.attachments.length > 0 && (
              <div className="small muted" style={{ marginTop: '.5rem' }}>
                📎 {r.snapshot.attachments.join(', ')}
              </div>
            )}
          </div>
          <p className="small">
            {t('admin.reports.reportedBy')}: <span className="ltr">@{r.reporter.username}</span>
            {r.reason && <> — “{r.reason}”</>}
            {r.otherReports > 0 && <span className="badge warn" style={{ marginInlineStart: '.5rem' }}>{t('admin.reports.others', { count: r.otherReports })}</span>}
          </p>
          <p className="small muted">{r.messageExists ? t('admin.reports.stillThere') : t('admin.reports.alreadyGone')}</p>
          {r.status === 'open' ? (
            <>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.reports.note')} aria-label={t('admin.reports.note')} maxLength={500} />
              <div className="row">
                <button onClick={() => void act('dismiss')}>{t('admin.reports.dismiss')}</button>
                <button className="danger" onClick={() => void act('delete_message')} disabled={!r.messageExists}>
                  {t('admin.reports.deleteMessage')}
                </button>
                <button className="danger" onClick={() => void act('suspend_author')}>
                  {t('admin.reports.suspendAuthor')}
                </button>
                <button className="danger" onClick={() => void act('delete_and_suspend')}>
                  {t('admin.reports.both')}
                </button>
              </div>
            </>
          ) : (
            <p className="small">
              <span className="badge">{t(`admin.reports.s_${r.status}`)}</span> {r.resolvedBy && <>@{r.resolvedBy.username} · </>}
              {r.resolvedAt && fmtDate(r.resolvedAt, i18n.language)} {r.note && <>— {r.note}</>}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
