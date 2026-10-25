import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, type Person, type SessionInfo } from '../api';
import { useAuth } from '../auth';
import { Prefs } from '../components/Prefs';
import { Alert, CopyButton, TextField, fmtDate, useErrorText } from '../components/ui';
import { E2eeCard } from '../e2ee/E2eeUI';
import { DeleteAccountCard } from './account/DeleteAccount';
import { NotificationsTab } from './account/Notifications';
import { MyReportsTab } from './account/MyReports';
import { SupportTab } from './account/Support';

export function AccountPage() {
  const { t } = useTranslation();
  type Tab = 'profile' | 'security' | 'appearance' | 'notifications' | 'reports' | 'support';
  const [params] = useSearchParams();
  const wanted = params.get('tab');
  const [tab, setTab] = useState<Tab>(wanted === 'reports' || wanted === 'support' || wanted === 'notifications' || wanted === 'security' ? wanted : 'profile');
  return (
    <div className="stack">
      <h1>{t('account.title')}</h1>
      <div className="tabs" role="tablist">
        {(['profile', 'security', 'appearance', 'notifications', 'reports', 'support'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
            {t(`account.${k}`)}
          </button>
        ))}
      </div>
      {tab === 'profile' && <ProfileTab />}
      {tab === 'security' && (
        <div className="stack">
          <PasswordCard />
          <TwoFactorCard />
          <E2eeCard />
          <SessionsCard />
          <BlockedCard />
          <DeleteAccountCard />
        </div>
      )}
      {tab === 'notifications' && <NotificationsTab />}
      {tab === 'reports' && <MyReportsTab />}
      {tab === 'support' && <SupportTab />}
      {tab === 'appearance' && (
        <div className="card">
          <Prefs />
        </div>
      )}
    </div>
  );
}

function ProfileTab() {
  const { t, i18n } = useTranslation();
  const { user, refresh } = useAuth();
  const errText = useErrorText();
  const [name, setName] = useState(user?.displayName ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: () => api.patch('/api/auth/profile', { displayName: name, locale: i18n.language === 'fa' ? 'fa' : 'en' }),
    onSuccess: async () => {
      await refresh();
      setMsg({ ok: true, text: t('account.saved') });
    },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      <TextField label={t('account.displayName')} value={name} onChange={setName} maxLength={48} required />
      <button className="primary" disabled={save.isPending}>
        {t('common.save')}
      </button>
    </form>
  );
}

function PasswordCard() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const change = useMutation({
    mutationFn: () => api.post('/api/auth/password', { currentPassword: current, newPassword: next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setMsg({ ok: true, text: t('account.password.done') });
    },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  return (
    <form
      className="card"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setMsg(null);
        change.mutate();
      }}
    >
      <h2>{t('account.password.title')}</h2>
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      <TextField label={t('account.password.current')} type="password" value={current} onChange={setCurrent} autoComplete="current-password" required />
      <TextField label={t('account.password.new')} hint={t('register.passwordHint')} type="password" value={next} onChange={setNext} autoComplete="new-password" required />
      <button className="primary" disabled={change.isPending}>
        {t('account.password.submit')}
      </button>
    </form>
  );
}

function TwoFactorCard() {
  const { t } = useTranslation();
  const { user, refresh } = useAuth();
  const errText = useErrorText();
  const [step, setStep] = useState<'idle' | 'password' | 'scan' | 'recovery' | 'disable'>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState<string>('');
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (setup) void QRCode.toDataURL(setup.otpauthUrl, { margin: 0, width: 360 }).then(setQr);
  }, [setup]);

  const wrap = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{t('account.twofa.title')}</h2>
        <span className={`badge ${user?.totpEnabled ? 'ok' : ''}`}>{user?.totpEnabled ? t('account.twofa.on') : t('account.twofa.off')}</span>
      </div>
      {error && <Alert>{error}</Alert>}

      {step === 'idle' && !user?.totpEnabled && (
        <>
          <p className="muted">{t('account.twofa.intro')}</p>
          <button className="primary" onClick={() => setStep('password')}>
            {t('account.twofa.start')}
          </button>
        </>
      )}
      {step === 'idle' && user?.totpEnabled && (
        <>
          <p className="muted">{t('account.twofa.disableHint')}</p>
          <button className="danger" onClick={() => setStep('disable')}>
            {t('account.twofa.disable')}
          </button>
        </>
      )}

      {step === 'password' && (
        <form
          onSubmit={wrap(async () => {
            setSetup(await api.post('/api/auth/2fa/setup', { password }));
            setPassword('');
            setStep('scan');
          })}
        >
          <TextField label={t('account.twofa.confirmPassword')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required autoFocus />
          <button className="primary">{t('account.twofa.start')}</button>
        </form>
      )}

      {step === 'scan' && setup && (
        <form
          onSubmit={wrap(async () => {
            const r = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/enable', { code });
            setCodes(r.recoveryCodes);
            setCode('');
            setStep('recovery');
            await refresh();
          })}
        >
          <p className="muted">{t('account.twofa.scan')}</p>
          {qr && (
            <div className="qr">
              <img src={qr} alt="" />
            </div>
          )}
          <p className="small">
            {t('account.twofa.key')}: <code className="codebox">{setup.secret}</code>
          </p>
          <TextField label={t('account.twofa.enter')} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" ltr required maxLength={6} />
          <button className="primary">{t('account.twofa.enable')}</button>
        </form>
      )}

      {step === 'recovery' && (
        <div>
          <h3>{t('account.twofa.recoveryTitle')}</h3>
          <p className="muted">{t('account.twofa.recoveryBody')}</p>
          <div className="recovery">
            {codes.map((c) => (
              <code key={c} className="codebox">
                {c}
              </code>
            ))}
          </div>
          <div className="row">
            <CopyButton text={codes.join('\n')} small={false} />
            <button
              className="primary"
              onClick={() => {
                setCodes([]);
                setSetup(null);
                setStep('idle');
              }}
            >
              {t('account.twofa.done')}
            </button>
          </div>
        </div>
      )}

      {step === 'disable' && (
        <form
          onSubmit={wrap(async () => {
            await api.post('/api/auth/2fa/disable', { password, code });
            setPassword('');
            setCode('');
            setStep('idle');
            await refresh();
          })}
        >
          <TextField label={t('login.password')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
          <TextField label={t('login.code')} value={code} onChange={setCode} inputMode="numeric" ltr required maxLength={6} />
          <div className="row">
            <button className="danger">{t('account.twofa.disable')}</button>
            <button type="button" onClick={() => setStep('idle')}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function SessionsCard() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { refresh } = useAuth();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<{ sessions: SessionInfo[] }>('/api/auth/sessions') });
  const revoke = useMutation({
    mutationFn: (sid: string) => api.del(`/api/auth/sessions/${sid}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });
  const all = useMutation({
    mutationFn: () => api.post('/api/auth/logout-all'),
    onSuccess: () => refresh(),
  });
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{t('account.sessions.title')}</h2>
        <button className="danger small" onClick={() => all.mutate()}>
          {t('account.sessions.logoutAll')}
        </button>
      </div>
      <div className="stack">
        {q.data?.sessions.map((s) => (
          <div key={s.sid} className="row" style={{ justifyContent: 'space-between' }}>
            <div className="grow">
              <div className="small ltr">{s.userAgent.slice(0, 80) || '—'}</div>
              <div className="muted small">
                {s.ip} · {t('account.sessions.lastSeen')}: {fmtDate(s.lastSeenAt, i18n.language)}
              </div>
            </div>
            {s.current ? (
              <span className="badge ok">{t('account.sessions.current')}</span>
            ) : (
              <button className="small" onClick={() => revoke.mutate(s.sid)}>
                {t('account.sessions.revoke')}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function BlockedCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const q = useQuery({ queryKey: ['blocks'], queryFn: () => api.get<{ blocked: Person[] }>('/api/me/blocks') });
  const unblock = useMutation({
    mutationFn: (id: string) => api.del(`/api/me/blocks/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['blocks'] }),
  });
  const list = q.data?.blocked ?? [];
  return (
    <div className="card">
      <h2>{t('account.blocked.title')}</h2>
      <p className="muted small">{t('account.blocked.help')}</p>
      {unblock.isError && <Alert>{errText(unblock.error)}</Alert>}
      {list.length === 0 && !q.isLoading && <p className="muted">{t('account.blocked.empty')}</p>}
      {list.map((p) => (
        <div key={p.id} className="row" style={{ justifyContent: 'space-between', padding: '.3rem 0' }}>
          <span>
            {p.displayName} <span className="muted small ltr">@{p.username}</span>
          </span>
          <button className="small" disabled={unblock.isPending} onClick={() => unblock.mutate(p.id)}>
            {t('account.blocked.unblock')}
          </button>
        </div>
      ))}
    </div>
  );
}
