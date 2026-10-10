import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Page } from '../../api';
import { Alert, fmtDate, useErrorText } from '../../components/ui';

interface AuditItem {
  seq: number;
  at: string;
  action: string;
  actorName: string | null;
  targetType: string | null;
  targetId: string | null;
}

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const [action, setAction] = useState('');
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['admin', 'audit', action],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      api.get<Page<AuditItem>>(`/api/admin/audit?limit=50${action.trim() ? `&action=${encodeURIComponent(action.trim())}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? Number(p.nextCursor) : undefined),
  });
  const verify = useMutation({
    mutationFn: () => api.get<{ ok: boolean; checked: number; brokenAtSeq?: number }>('/api/admin/audit/verify'),
    onSuccess: (r) =>
      setVerifyMsg(r.ok ? { ok: true, text: t('admin.audit.verifyOk', { n: r.checked }) } : { ok: false, text: t('admin.audit.verifyBroken', { seq: r.brokenAtSeq }) }),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <h1>{t('admin.nav.audit')}</h1>
      <div className="row">
        <input className="grow" placeholder={t('admin.audit.filter')} value={action} onChange={(e) => setAction(e.target.value)} aria-label={t('admin.audit.filter')} style={{ maxWidth: 360 }} />
        <button onClick={() => verify.mutate()} disabled={verify.isPending}>
          {t('admin.audit.verify')}
        </button>
      </div>
      {verifyMsg && <Alert kind={verifyMsg.ok ? 'ok' : 'error'}>{verifyMsg.text}</Alert>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>{t('admin.audit.time')}</th>
              <th>{t('admin.audit.action')}</th>
              <th>{t('admin.audit.actor')}</th>
              <th>{t('admin.audit.target')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.seq}>
                <td className="muted small">{e.seq}</td>
                <td className="small">{fmtDate(e.at, i18n.language)}</td>
                <td>
                  <code>{e.action}</code>
                </td>
                <td className="ltr">{e.actorName ?? '—'}</td>
                <td className="small muted ltr">{e.targetType ? `${e.targetType}:${e.targetId?.slice(-6)}` : '—'}</td>
              </tr>
            ))}
            {items.length === 0 && !list.isLoading && (
              <tr>
                <td colSpan={5} className="muted">
                  {t('admin.audit.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.hasNextPage && <button onClick={() => list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<{ registrationEnabled: boolean }>('/api/admin/settings') });
  const save = useMutation({
    mutationFn: (registrationEnabled: boolean) => api.put('/api/admin/settings', { registrationEnabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }).then(() => qc.invalidateQueries({ queryKey: ['public-config'] })),
    onError: (e) => setError(errText(e)),
  });
  return (
    <>
      <h1>{t('admin.nav.settings')}</h1>
      <div className="card">
        {error && <Alert>{error}</Alert>}
        <label className="switch">
          <input type="checkbox" checked={q.data?.registrationEnabled ?? true} disabled={!q.data || save.isPending} onChange={(e) => save.mutate(e.target.checked)} />
          <span>{t('admin.settings.registration')}</span>
        </label>
        <p className="muted small" style={{ marginBlockStart: '.5rem' }}>
          {t('admin.settings.registrationHint')}
        </p>
      </div>
    </>
  );
}
