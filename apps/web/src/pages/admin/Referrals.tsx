import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Page, type ReferralCode } from '../../api';
import { Alert, CopyButton, Field, TextField, fmtDate, useErrorText } from '../../components/ui';

type Status = 'active' | 'usedUp' | 'expired' | 'revoked';

function statusOf(c: ReferralCode): Status {
  if (c.revokedAt) return 'revoked';
  if (c.uses >= c.maxUses) return 'usedUp';
  if (c.expiresAt && new Date(c.expiresAt) < new Date()) return 'expired';
  return 'active';
}

const inviteLink = (code: string) => `${location.origin}/register?code=${encodeURIComponent(code)}`;

export function ReferralsPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [note, setNote] = useState('');
  const [maxUses, setMaxUses] = useState(1);
  const [days, setDays] = useState<number | ''>(7);
  const [count, setCount] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReferralCode[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey: ['admin', 'referrals'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get<Page<ReferralCode>>(`/api/admin/referrals?limit=25${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? String(p.nextCursor) : undefined),
  });

  const create = useMutation({
    mutationFn: () => api.post<{ items: ReferralCode[] }>('/api/admin/referrals', { note, maxUses, count, expiresInDays: days === '' ? null : days }),
    onSuccess: (r) => {
      setFresh(r.items);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (e) => setError(errText(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/api/admin/referrals/${id}/revoke`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
    onError: (e) => setError(errText(e)),
  });

  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <h1>{t('admin.nav.referrals')}</h1>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2>{t('admin.referrals.createTitle')}</h2>
        {error && <Alert>{error}</Alert>}
        <div className="grid">
          <TextField label={t('admin.referrals.note')} value={note} onChange={setNote} maxLength={120} />
          <Field label={t('admin.referrals.maxUses')}>
            {(id) => <input id={id} type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} />}
          </Field>
          <Field label={t('admin.referrals.expires')} hint={days === '' ? t('admin.referrals.neverExpires') : undefined}>
            {(id) => (
              <input id={id} type="number" min={1} max={365} value={days} placeholder="∞" onChange={(e) => setDays(e.target.value === '' ? '' : Number(e.target.value))} />
            )}
          </Field>
          <Field label={t('admin.referrals.count')}>
            {(id) => <input id={id} type="number" min={1} max={50} value={count} onChange={(e) => setCount(Number(e.target.value))} />}
          </Field>
        </div>
        <button className="primary" disabled={create.isPending}>
          {t('admin.referrals.create')}
        </button>
      </form>

      {fresh.length > 0 && (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{t('admin.referrals.created')}</h2>
            <CopyButton text={fresh.map((c) => c.code).join('\n')} label={t('admin.referrals.copyCode')} />
          </div>
          <div className="stack">
            {fresh.map((c) => (
              <div key={c.id} className="row">
                <code className="codebox">{c.code}</code>
                <CopyButton text={c.code} />
                <CopyButton text={inviteLink(c.code)} label={t('admin.referrals.copyLink')} />
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('admin.referrals.code')}</th>
              <th>{t('admin.referrals.note')}</th>
              <th>{t('admin.referrals.uses')}</th>
              <th>{t('admin.referrals.expiresAt')}</th>
              <th>{t('admin.referrals.status')}</th>
              <th>
                <span className="sr-only">{t('common.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => {
              const s = statusOf(c);
              return (
                <Fragment key={c.id}>
                  <tr>
                    <td>
                      <code>{c.code}</code>
                    </td>
                    <td>{c.note || '—'}</td>
                    <td>
                      {c.uses}/{c.maxUses}
                    </td>
                    <td>{c.expiresAt ? fmtDate(c.expiresAt, i18n.language, false) : t('common.never')}</td>
                    <td>
                      <span className={`badge ${s === 'active' ? 'ok' : s === 'usedUp' ? '' : 'bad'}`}>{t(`admin.referrals.${s}`)}</span>
                    </td>
                    <td>
                      <div className="row end">
                        {s === 'active' && (
                          <>
                            <CopyButton text={c.code} />
                            <CopyButton text={inviteLink(c.code)} label={t('admin.referrals.copyLink')} />
                          </>
                        )}
                        <button className="small" onClick={() => setOpenId(openId === c.id ? null : c.id)}>
                          {t('admin.referrals.usage')}
                        </button>
                        {s === 'active' && (
                          <button
                            className="small danger"
                            onClick={() => {
                              if (window.confirm(t('common.confirm'))) revoke.mutate(c.id);
                            }}
                          >
                            {t('admin.referrals.revoke')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {openId === c.id && (
                    <tr>
                      <td colSpan={6}>
                        <Usage id={c.id} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {items.length === 0 && !list.isLoading && (
              <tr>
                <td colSpan={6} className="muted">
                  {t('admin.referrals.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.hasNextPage && (
        <button onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {t('common.loadMore')}
        </button>
      )}
    </>
  );
}

function Usage({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['admin', 'referral-uses', id], queryFn: () => api.get<{ items: Array<{ userId: string; username: string; displayName: string; usedAt: string }> }>(`/api/admin/referrals/${id}/uses`) });
  if (!q.data) return <span className="muted">{t('common.loading')}</span>;
  if (q.data.items.length === 0) return <span className="muted">{t('admin.referrals.noUsage')}</span>;
  return (
    <ul style={{ margin: 0, paddingInlineStart: '1.2rem' }}>
      {q.data.items.map((u) => (
        <li key={u.userId}>
          {u.displayName} <span className="muted ltr">(@{u.username})</span> · <span className="muted">{fmtDate(u.usedAt, i18n.language)}</span>
        </li>
      ))}
    </ul>
  );
}
