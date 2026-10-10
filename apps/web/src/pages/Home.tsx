import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type ServerSummary } from '../api';
import { isAdmin, useAuth } from '../auth';
import { Alert, useErrorText } from '../components/ui';

export function HomePage() {
  const { t } = useTranslation();
  const { user, config } = useAuth();
  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api.get<{ servers: ServerSummary[] }>('/api/me/servers') });
  const list = servers.data?.servers ?? [];
  return (
    <div className="stack">
      <div className="card glow">
        <h1 className="gold-text">{t('home.welcome', { name: user?.displayName })}</h1>
        <div className="ornament">✦</div>
        <p className="muted">{list.length ? t('home.body') : t('home.empty')}</p>
        {isAdmin(user) && (
          <Link className="btn primary" to="/admin" style={{ display: 'inline-block', textDecoration: 'none' }}>
            {t('home.adminCta')}
          </Link>
        )}
      </div>
      {list.length > 0 && (
        <div>
          <h2>{t('home.yourServers')}</h2>
          <div className="grid">
            {list.map((s) => (
              <Link key={s.id} to={`/s/${s.id}`} className="card" style={{ color: 'inherit', textDecoration: 'none' }}>
                <h3 className="gold-text">{s.name}</h3>
                <p className="muted small">{s.description || '—'}</p>
              </Link>
            ))}
          </div>
        </div>
      )}
      <p className="muted small">{t('common.version', { v: config?.version })}</p>
    </div>
  );
}

/** Landing page for shared invite links: /join/<code> */
export function JoinPage() {
  const { code = '' } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ['invite', code],
    retry: false,
    queryFn: () => api.get<{ server: { id: string; name: string; description: string }; memberCount: number }>(`/api/invites/${encodeURIComponent(code)}`),
  });
  const join = async () => {
    setError(null);
    try {
      const r = await api.post<{ serverId: string }>(`/api/invites/${encodeURIComponent(code)}/join`);
      await qc.invalidateQueries({ queryKey: ['servers'] });
      nav(`/s/${r.serverId}`, { replace: true });
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <div className="card glow" style={{ maxWidth: 480, margin: '3rem auto' }}>
      {preview.isError ? (
        <Alert>{t('join.invalid')}</Alert>
      ) : preview.data ? (
        <div className="stack" style={{ textAlign: 'center' }}>
          <p className="muted small">{t('join.title')}</p>
          <h1 className="gold-text">{preview.data.server.name}</h1>
          <p className="muted">{preview.data.server.description}</p>
          <p className="small">{t('join.members', { n: preview.data.memberCount })}</p>
          {error && <Alert>{error}</Alert>}
          <button className="primary" onClick={() => void join()}>
            {t('join.button')}
          </button>
        </div>
      ) : (
        <p className="muted">{t('common.loading')}</p>
      )}
    </div>
  );
}
