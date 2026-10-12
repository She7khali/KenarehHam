import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Alert, Modal, TextField, useErrorText } from '../../components/ui';

/** "Delete my account": the danger zone at the bottom of the Security tab. */
export function DeleteAccountCard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (user?.role === 'owner') return null; // the platform owner cannot delete the account (the server would have no owner)
  return (
    <div className="card stack">
      <h2>{t('account.delete.title')}</h2>
      <p className="muted small">{t('account.delete.help')}</p>
      <div className="row">
        <button className="danger" onClick={() => setOpen(true)}>
          {t('account.delete.button')}
        </button>
      </div>
      {open && <DeleteDialog onClose={() => setOpen(false)} />}
    </div>
  );
}

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { user, refresh } = useAuth();
  const errText = useErrorText();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [typed, setTyped] = useState('');
  const [deleteMessages, setDeleteMessages] = useState(false);
  const del = useMutation({
    mutationFn: () => api.post('/api/auth/delete-account', { password, code: code || undefined, deleteMessages }),
    onSuccess: () => refresh(), // the session is gone: the app returns to the sign-in page
  });
  const matches = typed.trim().toLowerCase() === (user?.username ?? '').toLowerCase();
  return (
    <Modal title={t('account.delete.confirmTitle')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (matches) del.mutate();
        }}
      >
        <Alert>{t('account.delete.warning')}</Alert>
        {del.isError && <Alert>{errText(del.error)}</Alert>}
        <label className="switch">
          <input type="checkbox" checked={deleteMessages} onChange={(e) => setDeleteMessages(e.target.checked)} />
          <span>{t('account.delete.deleteMessages')}</span>
        </label>
        <p className="muted small">{deleteMessages ? t('account.delete.deleteMessagesOn') : t('account.delete.deleteMessagesOff')}</p>
        <TextField label={t('account.password.current')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
        {user?.totpEnabled && <TextField label={t('login.code')} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={10} required />}
        <TextField label={t('account.delete.typeName', { name: user?.username })} value={typed} onChange={setTyped} autoComplete="off" ltr required />
        <div className="row end">
          <button className="danger" disabled={!matches || !password || del.isPending}>
            {t('account.delete.submit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
