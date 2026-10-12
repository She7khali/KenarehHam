import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, type User } from '../../api';
import { useAuth } from '../../auth';
import { fmtNumber } from '../../components/format';
import { Alert, Modal, TextField, useErrorText } from '../../components/ui';

interface Security {
  accounts: { active: number; withTwoFactor: number; disabled: number };
  adminsWithoutTwoFactor: Array<{ id: string; username: string; role: string }>;
  failedSignIns: Array<{ day: string; count: number }>;
  newAccountsWeek: number;
  registrationOpen: boolean;
  backup: { known: boolean; ok: boolean; ageHours: number | null };
}

/** The owner's view of how safe the accounts and the server are, with the things worth fixing first. */
export function SecurityPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const q = useQuery({ queryKey: ['admin', 'security'], queryFn: () => api.get<Security>('/api/admin/security'), refetchInterval: 60_000 });
  const s = q.data;
  if (!s) return <p className="muted">{t('common.loading')}</p>;
  const pct = s.accounts.active > 0 ? Math.round((s.accounts.withTwoFactor / s.accounts.active) * 100) : 0;
  const failedTotal = s.failedSignIns.reduce((n, d) => n + d.count, 0);
  const failedMax = Math.max(1, ...s.failedSignIns.map((d) => d.count));
  const todo: string[] = [];
  if (s.adminsWithoutTwoFactor.length > 0) todo.push(t('admin.security.todoAdmins', { count: s.adminsWithoutTwoFactor.length }));
  if (!s.backup.known || !s.backup.ok || (s.backup.ageHours ?? 0) > 36) todo.push(t('admin.security.todoBackup'));
  if (s.registrationOpen) todo.push(t('admin.security.todoRegistration'));
  return (
    <>
      <h1>{t('admin.nav.security')}</h1>
      <div className="card stack">
        <h2>{t('admin.security.checklist')}</h2>
        {todo.length === 0 ? (
          <div className="row">
            <span className="badge ok">{t('admin.overview.ok')}</span>
            <span>{t('admin.security.allGood')}</span>
          </div>
        ) : (
          <ul className="plain">
            {todo.map((x) => (
              <li key={x}>
                <span className="badge warn">{t('admin.overview.attention')}</span> {x}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">
          <Link to="/admin/audit">{t('admin.security.auditLink')}</Link>
        </p>
      </div>

      <div className="card stack">
        <h2>{t('admin.security.accounts')}</h2>
        <div className="grid">
          <div className="stat">
            <div className="n">{fmtNumber(s.accounts.active, i18n.language)}</div>
            <div className="l">{t('admin.security.active')}</div>
          </div>
          <div className="stat">
            <div className="n">{pct}%</div>
            <div className="l">{t('admin.security.twoFactor', { count: s.accounts.withTwoFactor })}</div>
          </div>
          <div className="stat">
            <div className="n">{fmtNumber(s.accounts.disabled, i18n.language)}</div>
            <div className="l">{t('admin.overview.disabled')}</div>
          </div>
          <div className="stat">
            <div className="n">{fmtNumber(s.newAccountsWeek, i18n.language)}</div>
            <div className="l">{t('admin.activity.newAccounts')}</div>
          </div>
        </div>
        {s.adminsWithoutTwoFactor.length > 0 && (
          <div>
            <h3>{t('admin.security.adminsNoTwoFactor')}</h3>
            <ul className="plain">
              {s.adminsWithoutTwoFactor.map((a) => (
                <li key={a.id}>
                  <span className="ltr">@{a.username}</span> <span className="muted small">{t(`admin.users.${a.role}`)}</span>
                </li>
              ))}
            </ul>
            <p className="muted small">{t('admin.security.adminsHint')}</p>
          </div>
        )}
      </div>

      <div className="card stack">
        <h2>{t('admin.security.failed')}</h2>
        <p className="muted small">{t('admin.security.failedHint')}</p>
        <div className="bars small-bars" role="img" aria-label={t('admin.security.failedChart', { count: failedTotal })}>
          {s.failedSignIns.map((d) => (
            <div key={d.day} className="bar-col" title={`${d.day}: ${d.count}`}>
              <div className="bar bad" style={{ height: `${Math.max(2, Math.round((d.count / failedMax) * 100))}%` }} />
            </div>
          ))}
        </div>
        <p className="small">{t('admin.security.failedTotal', { count: failedTotal })}</p>
      </div>

      {user?.role === 'owner' && <HandOverCard />}
    </>
  );
}

/** The owner hands the platform to another account (and becomes an administrator). */
function HandOverCard() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="card stack">
      <h2>{t('admin.security.handover')}</h2>
      <p className="muted small">{t('admin.security.handoverHelp')}</p>
      <div className="row">
        <button className="danger" onClick={() => setOpen(true)}>
          {t('admin.security.handoverButton')}
        </button>
      </div>
      {open && <HandOverDialog onClose={() => setOpen(false)} />}
    </div>
  );
}

function HandOverDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { user, refresh } = useAuth();
  const errText = useErrorText();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<User | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const found = useQuery({
    queryKey: ['admin', 'handover-search', search],
    enabled: search.trim().length >= 2,
    queryFn: () => api.get<{ items: User[] }>(`/api/admin/users?q=${encodeURIComponent(search.trim())}&limit=8`),
  });
  const go = useMutation({
    mutationFn: () => api.post('/api/admin/owner/transfer', { userId: picked!.id, password, code: code || undefined }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const candidates = (found.data?.items ?? []).filter((u) => u.status === 'active' && u.id !== user?.id);
  return (
    <Modal title={t('admin.security.handoverTitle')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (picked) go.mutate();
        }}
      >
        <Alert>{t('admin.security.handoverWarning')}</Alert>
        {go.isError && <Alert>{errText(go.error)}</Alert>}
        {picked ? (
          <p>
            {t('admin.security.handoverTo')}: <strong>{picked.displayName}</strong> <span className="muted ltr">@{picked.username}</span>{' '}
            <button type="button" className="small" onClick={() => setPicked(null)}>
              {t('admin.security.handoverChange')}
            </button>
          </p>
        ) : (
          <>
            <TextField label={t('admin.security.handoverSearch')} value={search} onChange={setSearch} autoComplete="off" />
            <ul className="plain">
              {candidates.map((u) => (
                <li key={u.id}>
                  <button type="button" className="link" onClick={() => setPicked(u)}>
                    {u.displayName} <span className="muted ltr">@{u.username}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <TextField label={t('account.password.current')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
        {user?.totpEnabled && <TextField label={t('login.code')} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={10} required />}
        <div className="row end">
          <button className="danger" disabled={!picked || !password || go.isPending}>
            {t('admin.security.handoverSubmit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
