import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Channel, type SearchHit } from '../api';
import { Alert, fmtDate, useErrorText } from '../components/ui';
import { RichText } from './RichText';

interface Result {
  items: SearchHit[];
  hasMore: boolean;
  words: string[];
}

/** Whole-word search over the channels you can read. Click a result to jump to the message. */
export function SearchPanel({ serverId, dmId, channels, activeChannelId, onJump, onClose }: { serverId?: string; dmId?: string; channels: Channel[]; activeChannelId?: string; onJump: (hit: SearchHit) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'server' | 'channel'>('server');
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState('');

  const run = async (term: string, before?: string) => {
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ q: term, limit: '25' });
      if (!dmId && scope === 'channel' && activeChannelId) params.set('channelId', activeChannelId);
      if (before) params.set('before', before);
      const r = await api.get<Result>(dmId ? `/api/dms/${dmId}/search?${params}` : `/api/servers/${serverId}/search?${params}`);
      setResult((prev) => (before && prev ? { ...r, items: [...prev.items, ...r.items] } : r));
    } catch (e) {
      setError(errText(e));
      if (!before) setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setSubmitted(q);
    void run(q);
  };

  const channelName = (id: string) => channels.find((c) => c.id === id)?.name ?? '';

  return (
    <aside className="side-panel" aria-label={t('chat.search')}>
      <div className="chat-head">
        <strong className="gold-text grow">🔍 {t('chat.search')}</strong>
        <button className="small ghost" onClick={onClose} aria-label={t('common.close')}>
          ✕
        </button>
      </div>
      <form className="search-form" onSubmit={submit}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('chat.searchPlaceholder')} aria-label={t('chat.searchPlaceholder')} autoFocus maxLength={200} />
        <div className="row">
          {!dmId && (
            <label className="switch small">
              <input type="radio" name="scope" checked={scope === 'server'} onChange={() => setScope('server')} />
              <span>{t('chat.searchServer')}</span>
            </label>
          )}
          {!dmId && activeChannelId && (
            <label className="switch small">
              <input type="radio" name="scope" checked={scope === 'channel'} onChange={() => setScope('channel')} />
              <span>#{channelName(activeChannelId)}</span>
            </label>
          )}
          <button className="primary small" disabled={busy || !q.trim()} style={{ marginInlineStart: 'auto' }}>
            {t('chat.search')}
          </button>
        </div>
        <p className="muted small">{t('chat.searchHelp')}</p>
      </form>
      <div className="search-results">
        {error && <Alert>{error}</Alert>}
        {result && result.items.length === 0 && <p className="muted" style={{ padding: '1rem' }}>{t('chat.noResults')}</p>}
        {result?.items.map((hit) => (
          <button key={hit.id} className="search-hit" onClick={() => onJump(hit)}>
            <div className="small">
              <strong>{hit.author.displayName}</strong> <span className="muted">{dmId ? '' : `in #${hit.channelName} · `}{fmtDate(hit.createdAt, i18n.language)}</span>
              {hit.threadId && <span className="badge" style={{ marginInlineStart: '.4rem' }}>🧵</span>}
            </div>
            <div className="text" dir="auto">
              <RichText content={hit.content} highlight={result.words} />
            </div>
          </button>
        ))}
        {result?.hasMore && (
          <button className="small" style={{ margin: '.6rem auto' }} onClick={() => void run(submitted, result.items[result.items.length - 1].id)} disabled={busy}>
            {t('common.loadMore')}
          </button>
        )}
      </div>
    </aside>
  );
}
