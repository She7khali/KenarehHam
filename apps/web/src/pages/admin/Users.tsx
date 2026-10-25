import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, type Page, type SessionInfo, type User } from '../../api';
import { useAuth } from '../../auth';
import { Alert, CopyButton, Modal, fmtDate, useErrorText } from '../../components/ui';

function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

export function UsersPage() {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim());
  const [selected, setSelected] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey: ['admin', 'users', dq],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<Page<User>>(`/api/admin/users?limit=25${dq ? `&q=${encodeURIComponent(dq)}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    getNextPageParam: (p) => (p.nextCursor ? String(p.nextCursor) : undefined),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const qc = useQueryClient();
  const errText = useErrorText();
  const { user: me } = useAuth();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkMsg, setBulkMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // people you cannot manage (yourself, the owner, other administrators if you are not the owner) are not offered
  const selectable = (u: User) => u.id !== me?.id && u.role !== 'owner' && u.status !== 'deleted' && (me?.role === 'owner' || u.role === 'user');
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const bulk = useMutation({
    mutationFn: (action: 'disable' | 'enable' | 'logout') => api.post<{ done: number; skipped: number }>('/api/admin/users/bulk', { ids: [...picked], action }),
    onSuccess: async (r) => {
      setBulkMsg({ ok: true, text: t('admin.users.bulkDone', { done: r.done, skipped: r.skipped }) });
      setPicked(new Set());
      await qc.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (e) => setBulkMsg({ ok: false, text: errText(e) }),
  });
  const runBulk = (action: 'disable' | 'enable' | 'logout') => {
    if (action === 'disable' && !window.confirm(t('admin.users.bulkConfirm', { count: picked.size }))) return;
    setBulkMsg(null);
    bulk.mutate(action);
  };
  const allSelectable = items.filter(selectable);

  return (
    <>
      <h1>{t('admin.nav.users')}</h1>
      <input type="search" placeholder={t('admin.users.search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('admin.users.search')} />
      {bulkMsg && <Alert kind={bulkMsg.ok ? 'ok' : 'error'}>{bulkMsg.text}</Alert>}
      {picked.size > 0 && (
        <div className="row bulk-bar" role="group" aria-label={t('admin.users.bulk')}>
          <strong>{t('admin.users.selected', { count: picked.size })}</strong>
          <button className="small danger" disabled={bulk.isPending} onClick={() => runBulk('disable')}>
            {t('admin.users.disable')}
          </button>
          <button className="small" disabled={bulk.isPending} onClick={() => runBulk('enable')}>
            {t('admin.users.enable')}
          </button>
          <button className="small" disabled={bulk.isPending} onClick={() => runBulk('logout')}>
            {t('admin.users.forceLogout')}
          </button>
          <button className="small ghost" onClick={() => setPicked(new Set())}>
            {t('admin.users.clearSelection')}
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label={t('admin.users.selectAll')}
                  checked={allSelectable.length > 0 && allSelectable.every((u) => picked.has(u.id))}
                  onChange={(e) => setPicked(e.target.checked ? new Set(allSelectable.map((u) => u.id)) : new Set())}
                />
              </th>
              <th>{t('admin.users.name')}</th>
              <th>{t('admin.users.role')}</th>
              <th>{t('admin.users.status')}</th>
              <th>{t('admin.users.twofa')}</th>
              <th>{t('admin.users.lastLogin')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((u) => (
              <tr key={u.id} className="clickable" tabIndex={0} onClick={() => setSelected(u.id)} onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && setSelected(u.id)}>
                <td onClick={(e) => e.stopPropagation()}>
                  {selectable(u) && <input type="checkbox" aria-label={`${t('admin.users.select')}: ${u.displayName}`} checked={picked.has(u.id)} onChange={() => toggle(u.id)} />}
                </td>
                <td>
                  <div>{u.displayName}</div>
                  <div className="muted small ltr">@{u.username}</div>
                </td>
                <td>
                  <span className={`badge ${u.role !== 'user' ? 'warn' : ''}`}>{t(`admin.users.${u.role}`)}</span>
                </td>
                <td>
                  <span className={`badge ${u.status === 'active' ? 'ok' : 'bad'}`}>{t(`admin.users.${u.status}`)}</span>
                </td>
                <td>{u.totpEnabled ? t('common.yes') : t('common.no')}</td>
                <td className="small">{fmtDate(u.lastLoginAt, i18n.language)}</td>
              </tr>
            ))}
            {items.length === 0 && !list.isLoading && (
              <tr>
                <td colSpan={6} className="muted">
                  {t('admin.users.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.hasNextPage && <button onClick={() => list.fetchNextPage()}>{t('common.loadMore')}</button>}
      {selected && <UserModal id={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function UserModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resetCode, setResetCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const detail = useQuery({ queryKey: ['admin', 'user', id], queryFn: () => api.get<{ user: User; sessions: SessionInfo[] }>(`/api/admin/users/${id}`) });
  const reportsAbout = useQuery({ queryKey: ['admin', 'user', id, 'reports'], queryFn: () => api.get<{ total: number; open: number; actioned: number }>(`/api/admin/users/${id}/reports`) });
  const u = detail.data?.user;

  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      const r = await fn();
      await qc.invalidateQueries({ queryKey: ['admin'] });
      return r;
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    }
  };
  const confirmed = () => window.confirm(t('common.confirm'));

  // Mirrors the server rules (the server enforces them regardless).
  const canManage = !!u && !!me && u.id !== me.id && u.role !== 'owner' && u.status !== 'deleted' && (me.role === 'owner' || (me.role === 'admin' && u.role === 'user'));

  return (
    <Modal title={u ? u.displayName : t('common.loading')} onClose={onClose}>
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      {u && (
        <div className="stack">
          <p className="small muted ltr">
            @{u.username} · {t(`admin.users.${u.role}`)} · {t(`admin.users.${u.status}`)}
            <br />
            {t('admin.users.joined')}: {fmtDate(u.createdAt, i18n.language)}
          </p>
          {reportsAbout.data && (
            <p className="small">
              {reportsAbout.data.total === 0 ? (
                <span className="muted">{t('admin.users.noReports')}</span>
              ) : (
                <>
                  {t('admin.users.reportsAbout', { total: reportsAbout.data.total, open: reportsAbout.data.open, actioned: reportsAbout.data.actioned })}{' '}
                  <Link to={`/admin/reports?status=all&person=${u.id}&name=${encodeURIComponent(u.username)}`} onClick={onClose}>
                    {t('admin.reports.seeAll')}
                  </Link>
                </>
              )}
            </p>
          )}

          {resetCode && (
            <Alert kind="ok">
              <p>{t('admin.users.resetIssued', { when: fmtDate(resetCode.expiresAt, i18n.language) })}</p>
              <div className="row">
                <code className="codebox">{resetCode.code}</code>
                <CopyButton text={resetCode.code} />
              </div>
            </Alert>
          )}

          {canManage && (
            <div className="row">
              {u.status === 'active' ? (
                <button
                  className="danger small"
                  onClick={async () => {
                    if (confirmed()) await act(() => api.post(`/api/admin/users/${id}/disable`));
                  }}
                >
                  {t('admin.users.disable')}
                </button>
              ) : (
                <button className="small" onClick={() => act(() => api.post(`/api/admin/users/${id}/enable`))}>
                  {t('admin.users.enable')}
                </button>
              )}
              <button
                className="small"
                onClick={async () => {
                  if (confirmed() && (await act(() => api.post(`/api/admin/users/${id}/logout`))) !== undefined) setMsg({ ok: true, text: t('admin.users.done') });
                }}
              >
                {t('admin.users.forceLogout')}
              </button>
              <button
                className="small"
                onClick={async () => {
                  const r = (await act(() => api.post<{ code: string; expiresAt: string }>(`/api/admin/users/${id}/reset-password`))) as { code: string; expiresAt: string } | undefined;
                  if (r) setResetCode(r);
                }}
              >
                {t('admin.users.resetPassword')}
              </button>
              {u.totpEnabled && (
                <button
                  className="small"
                  onClick={async () => {
                    if (confirmed()) await act(() => api.post(`/api/admin/users/${id}/reset-2fa`));
                  }}
                >
                  {t('admin.users.reset2fa')}
                </button>
              )}
              <label className="switch small" style={{ flexBasis: '100%' }}>
                <input type="checkbox" checked={u.forceScan} onChange={(e) => act(() => api.post(`/api/admin/users/${id}/force-scan`, { value: e.target.checked }))} />
                <span>{t('admin.users.forceScan')}</span>
              </label>
              {u.role === 'user' && (
                <label className="switch small" style={{ flexBasis: '100%' }}>
                  <input
                    type="checkbox"
                    checked={u.canCreateServersFlag}
                    onChange={(e) => act(() => api.post(`/api/admin/users/${id}/can-create-servers`, { value: e.target.checked }))}
                  />
                  <span>{t('admin.users.canCreate')}</span>
                </label>
              )}
              {me?.role === 'owner' && (
                <button className="small" onClick={() => act(() => api.post(`/api/admin/users/${id}/role`, { role: u.role === 'admin' ? 'user' : 'admin' }))}>
                  {u.role === 'admin' ? t('admin.users.makeUser') : t('admin.users.makeAdmin')}
                </button>
              )}
            </div>
          )}

          <div>
            <h3>{t('admin.users.sessions')}</h3>
            {detail.data!.sessions.length === 0 && <p className="muted small">{t('admin.users.noSessions')}</p>}
            {detail.data!.sessions.map((s) => (
              <div key={s.sid} className="small">
                <span className="ltr">{s.userAgent.slice(0, 60) || '—'}</span> <span className="muted">· {s.ip} · {fmtDate(s.lastSeenAt, i18n.language)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
