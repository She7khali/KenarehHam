import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Prefs } from '../components/Prefs';
import { Alert, Brand, TextField, fieldIssues, useErrorText } from '../components/ui';

function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const { config } = useAuth();
  return (
    <main className="center-page">
      <Brand />
      <div className="card auth-card">
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </div>
      {config?.brand.welcome ? <p className="welcome-text">{config.brand.welcome}</p> : <p className="muted small">{t('common.tagline')}</p>}
      <Prefs />
    </main>
  );
}

function useSubmit() {
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setIssues({});
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
      setIssues(fieldIssues(e));
    } finally {
      setBusy(false);
    }
  };
  return { error, issues, busy, run };
}

export function LoginPage() {
  const { t } = useTranslation();
  const { refresh, config } = useAuth();
  const nav = useNavigate();
  const { error, busy, run } = useSubmit();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);

  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';
  const finish = async () => {
    await refresh();
    nav(from, { replace: true });
  };

  const onLogin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.post<{ needs2fa: boolean; challenge?: string }>('/api/auth/login', { username, password });
      if (r.needs2fa && r.challenge) setChallenge(r.challenge);
      else await finish();
    });
  };

  const on2fa = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/api/auth/login/2fa', recovery ? { challenge, recoveryCode: code } : { challenge, code });
      await finish();
    });
  };

  if (challenge) {
    return (
      <AuthShell title={t('login.twofaTitle')} subtitle={t('login.twofaPrompt')}>
        <form onSubmit={on2fa}>
          {error && <Alert>{error}</Alert>}
          <TextField
            label={recovery ? t('login.recoveryCode') : t('login.code')}
            value={code}
            onChange={setCode}
            inputMode={recovery ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            ltr
            autoFocus
            required
          />
          <button className="primary" style={{ width: '100%' }} disabled={busy}>
            {t('login.verify')}
          </button>
        </form>
        <p style={{ marginBlockStart: '1rem' }}>
          <button
            className="link"
            onClick={() => {
              setRecovery(!recovery);
              setCode('');
            }}
          >
            {recovery ? t('login.useApp') : t('login.useRecovery')}
          </button>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t('login.title')}>
      <form onSubmit={onLogin}>
        {error && <Alert>{error}</Alert>}
        <TextField label={t('login.username')} value={username} onChange={setUsername} autoComplete="username" ltr autoFocus required />
        <TextField label={t('login.password')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
        <button className="primary" style={{ width: '100%' }} disabled={busy}>
          {t('login.submit')}
        </button>
      </form>
      <p className="small" style={{ marginBlockStart: '1rem' }}>
        <Link to="/reset-password">{t('login.forgot')}</Link>
      </p>
      {config?.registrationEnabled !== false && (
        <p className="small muted">
          {t('login.noAccount')} <Link to="/register">{t('login.createAccount')}</Link>
        </p>
      )}
    </AuthShell>
  );
}

export function RegisterPage() {
  const { t } = useTranslation();
  const { refresh, config } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { error, issues, busy, run } = useSubmit();
  const [referralCode, setReferralCode] = useState(params.get('code') ?? '');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = confirm.length > 0 && confirm !== password;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    void run(async () => {
      await api.post('/api/auth/register', { referralCode, username, displayName, password });
      await refresh();
      nav('/', { replace: true });
    });
  };

  return (
    <AuthShell title={t('register.title')} subtitle={t('register.subtitle')}>
      {config?.registrationEnabled === false && <Alert>{t('register.closed')}</Alert>}
      <form onSubmit={onSubmit}>
        {error && <Alert>{error}</Alert>}
        <TextField label={t('register.referralCode')} value={referralCode} onChange={setReferralCode} ltr required autoFocus={!referralCode} error={issues.referralCode} />
        <TextField label={t('register.username')} hint={t('register.usernameHint')} value={username} onChange={setUsername} autoComplete="username" ltr required error={issues.username} />
        <TextField label={t('register.displayName')} value={displayName} onChange={setDisplayName} required maxLength={48} error={issues.displayName} />
        <TextField label={t('register.password')} hint={t('register.passwordHint')} type="password" value={password} onChange={setPassword} autoComplete="new-password" required />
        <TextField label={t('register.confirm')} type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" required error={mismatch ? t('register.mismatch') : undefined} />
        <button className="primary" style={{ width: '100%' }} disabled={busy || mismatch || config?.registrationEnabled === false}>
          {t('register.submit')}
        </button>
      </form>
      <p className="small muted" style={{ marginBlockStart: '1rem' }}>
        {t('register.haveAccount')} <Link to="/login">{t('register.signIn')}</Link>
      </p>
    </AuthShell>
  );
}

export function SetupPage() {
  const { t } = useTranslation();
  const { refresh } = useAuth();
  const nav = useNavigate();
  const { error, issues, busy, run } = useSubmit();
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');

  return (
    <AuthShell title={t('setup.title')} subtitle={t('setup.intro')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api.post('/api/setup', { token, username, displayName, password });
            await refresh();
            nav('/admin', { replace: true });
          });
        }}
      >
        {error && <Alert>{error}</Alert>}
        <TextField label={t('setup.token')} value={token} onChange={setToken} ltr required autoFocus error={issues.token} />
        <TextField label={t('register.username')} hint={t('register.usernameHint')} value={username} onChange={setUsername} autoComplete="username" ltr required error={issues.username} />
        <TextField label={t('register.displayName')} value={displayName} onChange={setDisplayName} required maxLength={48} error={issues.displayName} />
        <TextField label={t('register.password')} hint={t('register.passwordHint')} type="password" value={password} onChange={setPassword} autoComplete="new-password" required />
        <button className="primary" style={{ width: '100%' }} disabled={busy}>
          {t('setup.submit')}
        </button>
      </form>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const { error, busy, run } = useSubmit();
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [done, setDone] = useState(false);

  return (
    <AuthShell title={t('reset.title')} subtitle={t('reset.intro')}>
      {done ? (
        <>
          <Alert kind="ok">{t('reset.done')}</Alert>
          <Link to="/login">{t('reset.back')}</Link>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.post('/api/auth/reset-password', { username, code, newPassword });
              setDone(true);
            });
          }}
        >
          {error && <Alert>{error}</Alert>}
          <TextField label={t('login.username')} value={username} onChange={setUsername} autoComplete="username" ltr required autoFocus />
          <TextField label={t('reset.code')} value={code} onChange={setCode} ltr required />
          <TextField label={t('reset.newPassword')} hint={t('register.passwordHint')} type="password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" required />
          <button className="primary" style={{ width: '100%' }} disabled={busy}>
            {t('reset.submit')}
          </button>
          <p className="small" style={{ marginBlockStart: '1rem' }}>
            <Link to="/login">{t('reset.back')}</Link>
          </p>
        </form>
      )}
    </AuthShell>
  );
}
