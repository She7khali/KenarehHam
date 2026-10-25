import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Msg } from '../api';
import { Alert, Modal, TextField, useErrorText } from '../components/ui';
import type { ConversationCrypto } from '../e2ee/conversation';
import { useDecrypted } from '../e2ee/E2eeUI';
import { RichText } from './RichText';

/** Pins, polls and nicknames (1.5.0). */

// ---------------------------------------------------------------------------
// polls
// ---------------------------------------------------------------------------

export const POLL_MAX_OPTIONS = 10;
const DURATIONS = [null, 1, 24, 72, 168] as const;

/** The answers of a poll inside a message: pick, see the counts, close it. */
export function PollView({ m, canVote, canClose, onVote, onClose }: { m: Msg; canVote: boolean; canClose: boolean; onVote: (options: number[]) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const p = m.poll!;
  const total = p.options.reduce((n, o) => n + o.votes, 0);
  const open = !p.closed && canVote;
  const toggle = (i: number) => {
    if (!open) return;
    const mine = p.myVotes.includes(i);
    if (p.multi) onVote(mine ? p.myVotes.filter((x) => x !== i) : [...p.myVotes, i].sort((a, b) => a - b));
    else onVote(mine ? [] : [i]);
  };
  const ends = p.closesAt ? new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(p.closesAt)) : null;
  return (
    <div className="poll" role="group" aria-label={t('poll.label')}>
      <ul className="poll-options">
        {p.options.map((o, i) => {
          const pct = total ? Math.round((o.votes / total) * 100) : 0;
          const mine = p.myVotes.includes(i);
          return (
            <li key={i}>
              <button
                type="button"
                className={`poll-option${mine ? ' mine' : ''}`}
                role={p.multi ? 'checkbox' : 'radio'}
                aria-checked={mine}
                disabled={!open}
                onClick={() => toggle(i)}
              >
                <span className="poll-bar" style={{ inlineSize: `${pct}%` }} aria-hidden />
                <span className="poll-text" dir="auto">
                  {mine ? '✓ ' : ''}
                  {o.text}
                </span>
                <span className="poll-count">
                  {pct}% · {o.votes}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="muted small">
        {t('poll.voters', { count: p.voters })} · {p.multi ? t('poll.multi') : t('poll.single')} · {t('poll.anonymous')}
        {p.closed ? ` · ${t('poll.closed')}` : ends ? ` · ${t('poll.ends', { when: ends })}` : ''}
        {!p.closed && canClose && (
          <>
            {' · '}
            <button className="link" onClick={onClose}>
              {t('poll.close')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Starting a poll: the question, 2 to 10 answers, one or several choices, how long it runs. */
export function PollModal({ channelId, threadId, onClose, onSent }: { channelId: string; threadId?: string; onClose: () => void; onSent: (m: Msg) => void }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [hours, setHours] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const ready = question.trim().length > 0 && filled.length >= 2;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const m = await api.post<Msg>(`/api/channels/${channelId}/messages`, { content: question.trim(), threadId: threadId ?? null, poll: { options: filled, multi, hours } });
      onSent(m);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('poll.new')} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        {error && <Alert>{error}</Alert>}
        <TextField label={t('poll.question')} value={question} onChange={setQuestion} maxLength={300} autoFocus required />
        <fieldset className="enc-choice">
          <legend>{t('poll.answers')}</legend>
          {options.map((o, i) => (
            <div key={i} className="poll-answer">
              <input
                value={o}
                maxLength={100}
                aria-label={t('poll.answerN', { n: i + 1 })}
                placeholder={t('poll.answerN', { n: i + 1 })}
                onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {options.length > 2 && (
                <button type="button" className="small ghost" aria-label={t('poll.removeAnswer', { n: i + 1 })} onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                  ✕
                </button>
              )}
            </div>
          ))}
          {options.length < POLL_MAX_OPTIONS && (
            <button type="button" className="small" onClick={() => setOptions([...options, ''])}>
              ＋ {t('poll.addAnswer')}
            </button>
          )}
        </fieldset>
        <label className="switch">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />
          <span>{t('poll.allowMulti')}</span>
        </label>
        <label className="field">
          <span>{t('poll.duration')}</span>
          <select value={hours ?? ''} onChange={(e) => setHours(e.target.value ? Number(e.target.value) : null)}>
            {DURATIONS.map((h) => (
              <option key={h ?? 'none'} value={h ?? ''}>
                {h === null ? t('poll.untilClosed') : t(`poll.after.h${h}`)}
              </option>
            ))}
          </select>
        </label>
        <p className="muted small" style={{ margin: 0 }}>
          {t('poll.privacy')}
        </p>
        <div className="row">
          <button className="primary" disabled={busy || !ready}>
            📊 {t('poll.start')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// pins
// ---------------------------------------------------------------------------

export function PinsModal({
  channelId,
  canPin,
  crypto,
  encrypted,
  onJump,
  onClose,
}: {
  channelId: string;
  canPin: boolean;
  crypto: ConversationCrypto | null;
  encrypted: boolean;
  onJump: (id: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['pins', channelId], queryFn: () => api.get<{ items: Msg[] }>(`/api/channels/${channelId}/pins`) });
  const items = useDecrypted(q.data?.items ?? [], crypto, encrypted);
  const when = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { dateStyle: 'medium' }).format(new Date(iso));
  const unpin = async (m: Msg) => {
    setError(null);
    try {
      await api.del(`/api/messages/${m.id}/pin`);
      await qc.invalidateQueries({ queryKey: ['pins', channelId] });
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <Modal title={`📌 ${t('pins.title')}`} onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      {q.isLoading && <p className="muted">{t('common.loading')}</p>}
      {q.data && items.length === 0 && <p className="muted">{t('pins.none')}</p>}
      <ul className="pins">
        {items.map((m) => (
          <li key={m.id} className="pin">
            <div className="small">
              <strong>{m.author.displayName}</strong> <span className="muted">{when(m.createdAt)}</span>
            </div>
            <div className="text" dir="auto">
              {m.sealed ? <em className="muted">🔒 {t(`e2ee.sealed.${m.sealed}`)}</em> : m.poll ? `📊 ${m.content}` : <RichText content={m.content} knownUsers={new Set()} me="" />}
            </div>
            <div className="row">
              <button
                className="small"
                onClick={() => {
                  onClose();
                  onJump(m.id);
                }}
              >
                {t('pins.jump')}
              </button>
              {canPin && (
                <button className="small ghost" onClick={() => void unpin(m)}>
                  {t('pins.unpin')}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// nickname
// ---------------------------------------------------------------------------

export function NicknameModal({ serverId, current, displayName, onClose }: { serverId: string; current: string | null; displayName: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [name, setName] = useState(current ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string | null) => {
    setError(null);
    try {
      await api.put(`/api/servers/${serverId}/me/nickname`, { nickname: value });
      await qc.invalidateQueries({ queryKey: ['members', serverId] });
      onClose();
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <Modal title={t('nickname.title')} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save(name);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <p className="muted small" style={{ margin: 0 }}>
          {t('nickname.help', { name: displayName })}
        </p>
        <TextField label={t('nickname.label')} value={name} onChange={setName} maxLength={32} autoFocus />
        <div className="row">
          <button className="primary">{t('common.save')}</button>
          {current && (
            <button type="button" onClick={() => void save(null)}>
              {t('nickname.reset')}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
