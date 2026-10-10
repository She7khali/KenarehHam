import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Permission, has } from '@kenareham/shared';
import { api, type Channel, type Member, type Msg, type ServerDetail, type User } from '../api';
import { useErrorText } from '../components/ui';
import { useSocket } from '../socket';
import { useChannelMessages } from './useMessages';

const MAX_LEN = 4000;
const GROUP_MS = 5 * 60_000;

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();
const dayKey = (iso: string) => new Date(iso).toDateString();

export function ChatView({ serverId, channel, me, members, onMenu, onMembers }: { serverId: string; channel: Channel; me: User; members: Member[]; onMenu?: () => void; onMembers?: () => void }) {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const qc = useQueryClient();
  const { socket } = useSocket();
  const { items, loading, loadingOlder, hasMore, error, dispatch, loadOlder } = useChannelMessages(channel.id);

  const perms = BigInt(channel.permissions);
  const canSend = has(perms, Permission.SendMessages);
  const canModerate = has(perms, Permission.ManageMessages);

  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prev = useRef<{ first?: string; last?: string; height: number; channel?: string }>({ height: 0 });
  const [newBelow, setNewBelow] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [typing, setTyping] = useState<Record<string, number>>({});

  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.nickname ?? m.displayName])), [members]);

  // ---- scrolling: stay pinned to the bottom, keep position when older history loads ----
  const scrollToBottom = useCallback(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setNewBelow(false);
  }, []);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const p = prev.current;
    const first = items[0]?.id;
    const last = items[items.length - 1]?.id;
    if (p.channel !== channel.id) {
      if (items.length > 0 || !loading) {
        scrollToBottom();
        prev.current = { first, last, height: el.scrollHeight, channel: channel.id };
      }
      return;
    }
    if (first !== p.first && last === p.last) {
      el.scrollTop += el.scrollHeight - p.height; // older page was prepended
    } else if (last !== p.last) {
      const mine = items[items.length - 1]?.author.id === me.id;
      if (atBottom.current || mine) scrollToBottom();
      else setNewBelow(true);
    }
    prev.current = { first, last, height: el.scrollHeight, channel: channel.id };
  }, [items, channel.id, loading, me.id, scrollToBottom]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom.current) setNewBelow(false);
    if (el.scrollTop < 140 && hasMore && !loadingOlder) void loadOlder();
  };

  // ---- read tracking ----
  const lastReal = [...items].reverse().find((m) => !m.pending && !m.failed);
  useEffect(() => {
    if (!lastReal) return;
    const mark = () => {
      if (document.visibilityState !== 'visible' || !atBottom.current) return;
      const cached = qc.getQueryData<ServerDetail>(['server', serverId])?.channels.find((c) => c.id === channel.id);
      if (cached?.lastReadId && cached.lastReadId >= lastReal.id) return;
      qc.setQueryData<ServerDetail>(['server', serverId], (d) =>
        d && { ...d, channels: d.channels.map((c) => (c.id === channel.id ? { ...c, lastReadId: lastReal.id, lastMessageId: c.lastMessageId && c.lastMessageId > lastReal.id ? c.lastMessageId : lastReal.id } : c)) },
      );
      void api.post(`/api/channels/${channel.id}/read`, { messageId: lastReal.id }).catch(() => {});
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    const el = listRef.current;
    el?.addEventListener('scroll', mark, { passive: true });
    return () => {
      document.removeEventListener('visibilitychange', mark);
      el?.removeEventListener('scroll', mark);
    };
  }, [lastReal?.id, channel.id, serverId, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- typing indicators from others ----
  useEffect(() => {
    if (!socket) return;
    const onTyping = (p: { channelId: string; userId: string }) => p.channelId === channel.id && setTyping((s) => ({ ...s, [p.userId]: Date.now() + 4500 }));
    const onNew = (m: Msg) => m.channelId === channel.id && setTyping((s) => ((m.author.id in s) ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== m.author.id)) : s));
    socket.on('typing', onTyping);
    socket.on('message.new', onNew);
    const tick = setInterval(() => setTyping((s) => {
      const now = Date.now();
      const alive = Object.entries(s).filter(([, until]) => until > now);
      return alive.length === Object.keys(s).length ? s : Object.fromEntries(alive);
    }), 1000);
    return () => {
      socket.off('typing', onTyping);
      socket.off('message.new', onNew);
      clearInterval(tick);
    };
  }, [socket, channel.id]);
  useEffect(() => setTyping({}), [channel.id]);

  const typers = Object.keys(typing).filter((id) => id !== me.id).map((id) => names.get(id) ?? '…');

  // ---- composer ----
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const lastTypingEmit = useRef(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setText('');
    setSendError(null);
    setEditing(null);
    taRef.current?.focus();
  }, [channel.id]);

  const sendNow = async (content: string, retryId?: string) => {
    const tmpId = retryId ?? `~${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const local: Msg = { id: tmpId, channelId: channel.id, author: { id: me.id, username: me.username, displayName: me.displayName }, content, createdAt: new Date().toISOString(), editedAt: null, pending: true };
    if (retryId) dispatch({ type: 'remove', id: retryId });
    dispatch({ type: 'add', msg: local });
    try {
      const real = await api.post<Msg>(`/api/channels/${channel.id}/messages`, { content });
      dispatch({ type: 'replace', tmpId, msg: real });
      qc.setQueryData<ServerDetail>(['server', serverId], (d) =>
        d && { ...d, channels: d.channels.map((c) => (c.id === channel.id ? { ...c, lastMessageId: real.id, lastReadId: real.id } : c)) },
      );
    } catch (e) {
      dispatch({ type: 'fail', tmpId });
      setSendError(errText(e));
    }
  };

  const submit = () => {
    const content = text.trim();
    if (!content || !canSend) return;
    setText('');
    setSendError(null);
    void sendNow(content);
  };

  const onChange = (v: string) => {
    setText(v);
    const now = Date.now();
    if (v && socket && now - lastTypingEmit.current > 2500) {
      lastTypingEmit.current = now;
      socket.emit('typing', { channelId: channel.id });
    }
  };

  // ---- rendering ----
  const fmtTime = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { timeStyle: 'short' }).format(new Date(iso));
  const fmtDay = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { dateStyle: 'full' }).format(new Date(iso));

  return (
    <>
      <div className="chat-head">
        {onMenu && (
          <button className="small mobile-bar" onClick={onMenu} aria-label={t('chat.channels')}>
            ☰
          </button>
        )}
        <span className="gold-text" style={{ fontWeight: 700 }}>
          # {channel.name}
        </span>
        {channel.topic && <span className="topic grow">{channel.topic}</span>}
        {onMembers && (
          <button className="small ghost" style={{ marginInlineStart: 'auto' }} onClick={onMembers} aria-label={t('chat.members')} title={t('chat.members')}>
            👥
          </button>
        )}
      </div>

      <div className="messages" ref={listRef} onScroll={onScroll} data-testid="messages">
        <div className="spacer" />
        {loadingOlder && <div className="muted small" style={{ textAlign: 'center' }}>{t('common.loading')}</div>}
        {!hasMore && !loading && (
          <div className="empty" style={{ padding: '1.5rem' }}>
            <div>
              <div className="big gold-text"># {channel.name}</div>
              <p>{t('chat.beginning', { name: channel.name })}</p>
            </div>
          </div>
        )}
        {error && <div className="alert error" style={{ margin: '1rem' }}>{error}</div>}
        {items.map((m, i) => {
          const before = items[i - 1];
          const newDay = !before || dayKey(before.createdAt) !== dayKey(m.createdAt);
          const compact = !newDay && before.author.id === m.author.id && !m.failed && +new Date(m.createdAt) - +new Date(before.createdAt) < GROUP_MS;
          const mine = m.author.id === me.id;
          const author = names.get(m.author.id) ?? m.author.displayName;
          return (
            <div key={m.id}>
              {newDay && <div className="day-sep">{fmtDay(m.createdAt)}</div>}
              <div className={`msg${compact ? ' compact' : ''}${m.pending ? ' pending' : ''}${m.failed ? ' failed' : ''}`} data-testid="message">
                {compact ? (
                  <div className="gutter time-hover">{fmtTime(m.createdAt)}</div>
                ) : (
                  <div className="avatar" aria-hidden>
                    {initial(author)}
                  </div>
                )}
                <div className="body">
                  {!compact && (
                    <div className="meta">
                      <span className="author">{author}</span>
                      <span className="when">{fmtTime(m.createdAt)}</span>
                    </div>
                  )}
                  {editing === m.id ? (
                    <EditBox
                      initialValue={m.content}
                      onCancel={() => setEditing(null)}
                      onSave={async (v) => {
                        try {
                          const updated = await api.patch<Msg>(`/api/messages/${m.id}`, { content: v });
                          dispatch({ type: 'update', msg: updated });
                          setEditing(null);
                        } catch (e) {
                          setSendError(errText(e));
                        }
                      }}
                    />
                  ) : (
                    <div className="text">
                      {m.content}
                      {m.editedAt && <span className="edited">({t('chat.edited')})</span>}
                    </div>
                  )}
                  {m.failed && (
                    <div className="small">
                      <button className="link" onClick={() => void sendNow(m.content, m.id)}>{t('chat.retry')}</button>{' · '}
                      <button className="link" onClick={() => dispatch({ type: 'remove', id: m.id })}>{t('chat.discard')}</button>
                    </div>
                  )}
                </div>
                {!m.pending && !m.failed && editing !== m.id && (mine || canModerate) && (
                  <div className="tools">
                    {mine && canSend && <button onClick={() => setEditing(m.id)}>{t('chat.edit')}</button>}
                    <button
                      onClick={async () => {
                        if (!window.confirm(t('chat.confirmDelete'))) return;
                        try {
                          await api.del(`/api/messages/${m.id}`);
                          dispatch({ type: 'remove', id: m.id });
                        } catch (e) {
                          setSendError(errText(e));
                        }
                      }}
                    >
                      {t('chat.delete')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {newBelow && (
        <div className="new-bar">
          <button className="primary" onClick={scrollToBottom}>
            ↓ {t('chat.newMessages')}
          </button>
        </div>
      )}

      <div className="typing" aria-live="polite">
        {typers.length === 1 && t('chat.typingOne', { name: typers[0] })}
        {typers.length === 2 && t('chat.typingTwo', { a: typers[0], b: typers[1] })}
        {typers.length > 2 && t('chat.typingMany')}
      </div>
      <div className="composer">
        {sendError && <div className="alert error">{sendError}</div>}
        <div className="composer-box">
          <textarea
            ref={taRef}
            rows={1}
            value={text}
            disabled={!canSend}
            maxLength={MAX_LEN}
            placeholder={canSend ? t('chat.placeholder', { name: channel.name }) : t('chat.readOnly')}
            aria-label={t('chat.placeholder', { name: channel.name })}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            style={{ height: 'auto' }}
            onInput={(e) => {
              const el = e.currentTarget;
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
            }}
          />
          <button className="primary" onClick={submit} disabled={!canSend || !text.trim()}>
            {t('chat.send')}
          </button>
        </div>
      </div>
    </>
  );
}

function EditBox({ initialValue, onSave, onCancel }: { initialValue: string; onSave: (v: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState(initialValue);
  return (
    <div>
      <textarea
        autoFocus
        rows={2}
        value={v}
        maxLength={MAX_LEN}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (v.trim()) onSave(v.trim());
          }
        }}
      />
      <div className="small muted">
        {t('chat.editHint')} <button className="link" onClick={() => v.trim() && onSave(v.trim())}>{t('common.save')}</button>
      </div>
    </div>
  );
}

