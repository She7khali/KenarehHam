import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { api, type Person, type Relation } from '../api';
import { Alert, TextField, useErrorText } from '../components/ui';
import { useFriends, usePeopleSearch } from './useFriends';

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

function PersonRow({ p, children }: { p: Person; children: ReactNode }) {
  return (
    <div className="person static">
      <span className="avatar sm" aria-hidden>
        {initial(p.displayName)}
      </span>
      <span className="nm">
        {p.displayName} <span className="muted small ltr">@{p.username}</span>
      </span>
      <span className="row">{children}</span>
    </div>
  );
}

/** Friends page: add people, answer requests, message or remove friends. */
export function FriendsPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const errText = useErrorText();
  const friendsQ = useFriends();
  const data = friendsQ.data;
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const { found, searched } = usePeopleSearch(q, version);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['friends'] });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errText(e));
    }
  };
  const message = (p: Person) =>
    run(async () => {
      const dm = await api.post<{ id: string }>('/api/dms', { userId: p.id });
      await qc.invalidateQueries({ queryKey: ['dms'] });
      nav(`/dm/${dm.id}`);
    });
  const ask = (p: Person) => run(() => api.post('/api/friends/requests', { userId: p.id }));
  const accept = (p: Person) => run(() => api.post(`/api/friends/requests/${p.id}/accept`));
  const drop = (p: Person) => run(() => api.del(`/api/friends/requests/${p.id}`));
  const unfriend = (p: Person) => {
    if (window.confirm(t('friends.confirmRemove', { name: p.displayName }))) void run(() => api.del(`/api/friends/${p.id}`));
  };

  const action = (p: Person, rel: Relation) => {
    switch (rel) {
      case 'friends':
        return <span className="badge ok">{t('friends.isFriend')}</span>;
      case 'pending_out':
        return <span className="badge">{t('friends.requested')}</span>;
      case 'pending_in':
        return (
          <button className="primary small" onClick={() => void accept(p)}>
            {t('friends.accept')}
          </button>
        );
      default:
        return (
          <button className="primary small" onClick={() => void ask(p)}>
            {t('friends.add')}
          </button>
        );
    }
  };

  return (
    <div className="friends-panel">
      <div className="chat-head">
        <h1 className="gold-text chat-title">{t('friends.title')}</h1>
      </div>
      <div className="friends-body">
        {error && <Alert>{error}</Alert>}
        {data && !data.dmRequiresFriends && <p className="muted small">{t('friends.optional')}</p>}

        <section>
          <h2>{t('friends.addTitle')}</h2>
          <p className="muted small">{t('friends.addHelp')}</p>
          <TextField label={t('friends.search')} value={q} onChange={setQ} maxLength={60} />
          <div className="people-list">
            {found.map((p) => (
              <PersonRow key={p.id} p={p}>
                {action(p, p.relation)}
              </PersonRow>
            ))}
            {searched && found.length === 0 && <p className="muted small">{t('dm.noPeople')}</p>}
          </div>
        </section>

        {data && data.incoming.length > 0 && (
          <section>
            <h2>
              {t('friends.incoming')} — {data.incoming.length}
            </h2>
            {data.incoming.map((p) => (
              <PersonRow key={p.id} p={p}>
                <button className="primary small" onClick={() => void accept(p)}>
                  {t('friends.accept')}
                </button>
                <button className="small" onClick={() => void drop(p)}>
                  {t('friends.decline')}
                </button>
              </PersonRow>
            ))}
          </section>
        )}

        {data && data.outgoing.length > 0 && (
          <section>
            <h2>
              {t('friends.outgoing')} — {data.outgoing.length}
            </h2>
            {data.outgoing.map((p) => (
              <PersonRow key={p.id} p={p}>
                <button className="small" onClick={() => void drop(p)}>
                  {t('friends.cancel')}
                </button>
              </PersonRow>
            ))}
          </section>
        )}

        <section>
          <h2>
            {t('friends.list')} — {data?.friends.length ?? 0}
          </h2>
          {data && data.friends.length === 0 && <p className="muted small">{t('friends.none')}</p>}
          {data?.friends.map((p) => (
            <PersonRow key={p.id} p={p}>
              <button className="primary small" onClick={() => void message(p)}>
                {t('dm.message')}
              </button>
              <button className="small danger" onClick={() => unfriend(p)}>
                {t('friends.remove')}
              </button>
            </PersonRow>
          ))}
        </section>
      </div>
    </div>
  );
}
