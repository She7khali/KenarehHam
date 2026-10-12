import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../../api';
import { useAuth } from '../../auth';
import { Alert, TextField, useErrorText } from '../../components/ui';

interface Announcement {
  id: string;
  text: string;
  level: 'info' | 'warning';
  expiresAt: string | null;
}

/** How the site looks (owner) and what everybody is told (administrators). */
export function SitePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  return (
    <>
      <h1>{t('admin.nav.site')}</h1>
      {user?.role === 'owner' ? <BrandCard /> : <p className="muted">{t('admin.site.ownerOnly')}</p>}
      <AnnouncementCard />
    </>
  );
}

function BrandCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const { config } = useAuth();
  const brand = config?.brand;
  const [name, setName] = useState(brand?.name ?? '');
  const [welcome, setWelcome] = useState(brand?.welcome ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (brand) {
      setName(brand.name);
      setWelcome(brand.welcome);
    }
  }, [brand?.name, brand?.welcome]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => qc.invalidateQueries({ queryKey: ['public-config'] });
  const save = useMutation({
    mutationFn: () => api.put('/api/admin/brand', { name, welcome }),
    onSuccess: async () => {
      await refresh();
      setMsg({ ok: true, text: t('admin.site.saved') });
    },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  const upload = useMutation({
    mutationFn: async (f: File) => {
      const body = new FormData();
      body.append('file', f, f.name);
      const res = await fetch('/api/admin/brand/logo', { method: 'POST', credentials: 'same-origin', body });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, data?.error?.code ?? 'unknown', data?.error?.message ?? res.statusText);
      }
    },
    onSuccess: async () => {
      await refresh();
      setMsg({ ok: true, text: t('admin.site.saved') });
    },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  const remove = useMutation({ mutationFn: () => api.del('/api/admin/brand/logo'), onSuccess: refresh });

  return (
    <form
      className="card stack"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setMsg(null);
        save.mutate();
      }}
    >
      <h2>{t('admin.site.brand')}</h2>
      <p className="muted small">{t('admin.site.brandHelp')}</p>
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      <TextField label={t('admin.site.name')} value={name} onChange={setName} maxLength={40} required />
      <div className="field">
        <label htmlFor="site-welcome">{t('admin.site.welcome')}</label>
        <textarea id="site-welcome" value={welcome} onChange={(e) => setWelcome(e.target.value)} maxLength={300} rows={3} />
        <span className="hint">{t('admin.site.welcomeHint')}</span>
      </div>
      <button className="primary" disabled={save.isPending}>
        {t('common.save')}
      </button>

      <div className="row">
        {brand?.logoVersion ? <img className="brand-logo-preview" src={`/api/brand/logo?v=${brand.logoVersion}`} alt={t('admin.site.logoAlt')} width={64} height={64} /> : <span className="muted">{t('admin.site.noLogo')}</span>}
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          aria-label={t('admin.site.logoChoose')}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) upload.mutate(f);
            e.target.value = '';
          }}
        />
        {brand?.logoVersion && (
          <button type="button" className="small" onClick={() => remove.mutate()} disabled={remove.isPending}>
            {t('admin.site.logoRemove')}
          </button>
        )}
      </div>
      <p className="muted small">{t('admin.site.logoHelp')}</p>
    </form>
  );
}

function AnnouncementCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const current = useQuery({ queryKey: ['announcement'], queryFn: () => api.get<{ announcement: Announcement | null }>('/api/announcement') });
  const [text, setText] = useState('');
  const [level, setLevel] = useState<'info' | 'warning'>('info');
  const [hours, setHours] = useState('24');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const publish = useMutation({
    mutationFn: () => api.put('/api/admin/announcement', { text, level, expiresInHours: hours === '' ? null : Number(hours) }),
    onSuccess: async () => {
      setText('');
      setMsg({ ok: true, text: t('admin.site.published') });
      await qc.invalidateQueries({ queryKey: ['announcement'] });
    },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  const clear = useMutation({
    mutationFn: () => api.del('/api/admin/announcement'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['announcement'] }),
  });
  const a = current.data?.announcement;
  return (
    <form
      className="card stack"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setMsg(null);
        publish.mutate();
      }}
    >
      <h2>{t('admin.site.announcement')}</h2>
      <p className="muted small">{t('admin.site.announcementHelp')}</p>
      {a && (
        <Alert kind={a.level === 'warning' ? 'error' : 'ok'}>
          <p>
            <strong>{t('admin.site.showing')}:</strong> {a.text}
          </p>
          <button type="button" className="small" onClick={() => clear.mutate()} disabled={clear.isPending}>
            {t('admin.site.remove')}
          </button>
        </Alert>
      )}
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      <div className="field">
        <label htmlFor="ann-text">{t('admin.site.announcementText')}</label>
        <textarea id="ann-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={500} rows={3} required />
      </div>
      <div className="row">
        <label className="switch">
          <input type="radio" name="ann-level" checked={level === 'info'} onChange={() => setLevel('info')} />
          <span>{t('admin.site.levelInfo')}</span>
        </label>
        <label className="switch">
          <input type="radio" name="ann-level" checked={level === 'warning'} onChange={() => setLevel('warning')} />
          <span>{t('admin.site.levelWarning')}</span>
        </label>
        <label htmlFor="ann-hours">{t('admin.site.hours')}</label>
        <input id="ann-hours" type="number" min={1} max={720} value={hours} placeholder="∞" onChange={(e) => setHours(e.target.value)} style={{ width: 90 }} />
      </div>
      <button className="primary" disabled={publish.isPending || text.trim() === ''}>
        {t('admin.site.publish')}
      </button>
    </form>
  );
}

