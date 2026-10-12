import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type User } from '../api';
import { Alert, Modal, TextField, useErrorText } from '../components/ui';

export interface Candidate {
  id: string;
  username: string;
  displayName: string;
}

/**
 * Hand a server to another member. The server owner picks from the members; a platform administrator (rescuing a
 * server whose owner is gone) searches by name, and the server checks the person really is a member.
 */
export function TransferServerDialog({
  serverId,
  serverName,
  members,
  onClose,
  onDone,
}: {
  serverId: string;
  serverName: string;
  /** the people to choose from; omit to search all accounts (administrators) */
  members?: Candidate[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [typed, setTyped] = useState('');
  const found = useQuery({
    queryKey: ['admin', 'transfer-search', search],
    enabled: !members && search.trim().length >= 2,
    queryFn: () => api.get<{ items: User[] }>(`/api/admin/users?q=${encodeURIComponent(search.trim())}&limit=8`),
  });
  const options: Candidate[] = members
    ? members.filter((m) => `${m.displayName} ${m.username}`.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 8)
    : (found.data?.items ?? []).filter((u) => u.status === 'active');
  const go = useMutation({
    mutationFn: () => api.post(`/api/servers/${serverId}/transfer`, { userId: picked!.id, confirmName: typed }),
    onSuccess: onDone,
  });
  return (
    <Modal title={t('settings.transferTitle')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (picked && typed === serverName) go.mutate();
        }}
      >
        <Alert>{t('settings.transferWarning')}</Alert>
        {go.isError && <Alert>{errText(go.error)}</Alert>}
        {picked ? (
          <p>
            {t('settings.transferTo')}: <strong>{picked.displayName}</strong> <span className="muted ltr">@{picked.username}</span>{' '}
            <button type="button" className="small" onClick={() => setPicked(null)}>
              {t('admin.security.handoverChange')}
            </button>
          </p>
        ) : (
          <>
            <TextField label={t('settings.transferSearch')} value={search} onChange={setSearch} autoComplete="off" />
            <ul className="plain">
              {options.map((o) => (
                <li key={o.id}>
                  <button type="button" className="link" onClick={() => setPicked(o)}>
                    {o.displayName} <span className="muted ltr">@{o.username}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <TextField label={t('settings.transferType', { name: serverName })} value={typed} onChange={setTyped} autoComplete="off" required />
        <div className="row end">
          <button className="danger" disabled={!picked || typed !== serverName || go.isPending}>
            {t('settings.transferSubmit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
