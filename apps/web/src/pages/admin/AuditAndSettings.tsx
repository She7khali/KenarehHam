import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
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

interface PlatformSettings {
  registrationEnabled: boolean;
  uploadMaxMb: number;
  scanUploads: boolean;
  dmRequiresFriends: boolean;
  voiceMaxParticipants: number;
  shareMaxResolution: '720' | '1080' | '1440' | 'max';
  shareMaxFps: number;
  pushEnabled: boolean;
  voiceAvailable: boolean;
  retentionMaxDays: number | null;
  scannerAvailable: boolean;
}

export function SettingsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const q = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<PlatformSettings>('/api/admin/settings') });
  const [mb, setMb] = useState<string>('');
  const [days, setDays] = useState<string>('');
  const [room, setRoom] = useState<string>('');
  const s = q.data;
  useEffect(() => {
    if (s) {
      setMb(String(s.uploadMaxMb));
      setRoom(String(s.voiceMaxParticipants));
      setDays(s.retentionMaxDays === null ? '' : String(s.retentionMaxDays));
    }
  }, [s?.uploadMaxMb, s?.retentionMaxDays, s?.voiceMaxParticipants]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (patch: Partial<Omit<PlatformSettings, 'scannerAvailable' | 'voiceAvailable'>>) => api.put('/api/admin/settings', patch),
    onSuccess: async () => {
      setError(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      await qc.invalidateQueries({ queryKey: ['admin'] });
      await qc.invalidateQueries({ queryKey: ['public-config'] });
    },
    onError: (e) => setError(errText(e)),
  });

  return (
    <>
      <h1>{t('admin.nav.settings')}</h1>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert kind="ok">{t('account.saved')}</Alert>}
      <div className="card stack">
        <h2>{t('admin.settings.accounts')}</h2>
        <label className="switch">
          <input type="checkbox" checked={s?.registrationEnabled ?? true} disabled={!s || save.isPending} onChange={(e) => save.mutate({ registrationEnabled: e.target.checked })} />
          <span>{t('admin.settings.registration')}</span>
        </label>
        <p className="muted small">{t('admin.settings.registrationHint')}</p>
        <label className="switch">
          <input type="checkbox" checked={s?.dmRequiresFriends ?? true} disabled={!s || save.isPending} onChange={(e) => save.mutate({ dmRequiresFriends: e.target.checked })} />
          <span>{t('admin.settings.dmFriends')}</span>
        </label>
        <p className="muted small">{t('admin.settings.dmFriendsHint')}</p>
        <label className="switch">
          <input type="checkbox" checked={s?.pushEnabled ?? true} disabled={!s || save.isPending} onChange={(e) => save.mutate({ pushEnabled: e.target.checked })} />
          <span>{t('admin.settings.push')}</span>
        </label>
        <p className="muted small">{t('admin.settings.pushHint')}</p>
      </div>

      <div className="card stack">
        <h2>{t('admin.settings.voice')}</h2>
        <p className="small">
          <span className={`badge ${s?.voiceAvailable ? 'ok' : 'warn'}`}>{s?.voiceAvailable ? t('admin.settings.voiceUp') : t('admin.settings.voiceDown')}</span>{' '}
          <span className="muted">{t('admin.settings.voiceHint')}</span>
        </p>
        <div className="row">
          <label className="small muted" htmlFor="voice-max">
            {t('admin.settings.voiceMax')}
          </label>
          <input id="voice-max" type="number" min={2} max={100} value={room} onChange={(e) => setRoom(e.target.value)} style={{ width: 110 }} />
          <button className="primary small" disabled={save.isPending} onClick={() => save.mutate({ voiceMaxParticipants: Number(room) })}>
            {t('common.save')}
          </button>
        </div>
        <h3>{t('admin.settings.shareTitle')}</h3>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <label className="small muted" htmlFor="share-res">
            {t('admin.settings.shareRes')}
          </label>
          <select id="share-res" value={s?.shareMaxResolution ?? 'max'} disabled={!s || save.isPending} onChange={(e) => save.mutate({ shareMaxResolution: e.target.value as PlatformSettings['shareMaxResolution'] })}>
            {(['720', '1080', '1440', 'max'] as const).map((r) => (
              <option key={r} value={r}>
                {t(`voice.shareRes.${r}`)}
              </option>
            ))}
          </select>
          <label className="small muted" htmlFor="share-fps">
            {t('admin.settings.shareFps')}
          </label>
          <select id="share-fps" value={s?.shareMaxFps ?? 60} disabled={!s || save.isPending} onChange={(e) => save.mutate({ shareMaxFps: Number(e.target.value) })}>
            {[5, 15, 24, 30, 60].map((f) => (
              <option key={f} value={f}>
                {t('voice.fps', { n: f })}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small">{t('admin.settings.shareHint')}</p>
      </div>

      <div className="card stack">
        <h2>{t('admin.settings.files')}</h2>
        <div className="row">
          <label className="small muted" htmlFor="upload-mb">
            {t('admin.settings.uploadLimit')}
          </label>
          <input id="upload-mb" type="number" min={1} max={100} value={mb} onChange={(e) => setMb(e.target.value)} style={{ width: 110 }} />
          <button className="primary small" disabled={save.isPending} onClick={() => save.mutate({ uploadMaxMb: Number(mb) })}>
            {t('common.save')}
          </button>
        </div>
        <label className="switch">
          <input
            type="checkbox"
            checked={s?.scanUploads ?? false}
            disabled={!s || save.isPending || (!s.scannerAvailable && !s.scanUploads)}
            onChange={(e) => save.mutate({ scanUploads: e.target.checked })}
          />
          <span>{t('admin.settings.scanAll')}</span>
        </label>
        <p className="small">
          <span className={`badge ${s?.scannerAvailable ? 'ok' : 'warn'}`}>{s?.scannerAvailable ? t('admin.settings.scannerUp') : t('admin.settings.scannerDown')}</span>{' '}
          <span className="muted">{t('admin.settings.scanHint')}</span>
        </p>
      </div>

      <div className="card stack">
        <h2>{t('admin.settings.retention')}</h2>
        <p className="muted small">{t('admin.settings.retentionHint')}</p>
        <div className="row">
          <label className="small muted" htmlFor="ret-days">
            {t('admin.settings.retentionMax')}
          </label>
          <input id="ret-days" type="number" min={1} max={3650} value={days} placeholder="∞" onChange={(e) => setDays(e.target.value)} style={{ width: 110 }} />
          <button className="primary small" disabled={save.isPending} onClick={() => save.mutate({ retentionMaxDays: days === '' ? null : Number(days) })}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </>
  );
}
