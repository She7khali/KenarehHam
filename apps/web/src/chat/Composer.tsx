import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, formatBytes, uploadFile, type Attachment, type Channel, type Member, type Msg, type ServerDetail, type User } from '../api';
import type { ConversationCrypto } from '../e2ee/conversation';
import { useE2eeErrorText } from '../e2ee/E2eeUI';
import { useSocket } from '../socket';
import { EmojiPicker } from './EmojiPicker';
import { PollModal } from './ChatExtras';
import { parseRich, plainText } from './rich';
import type { Action } from './useMessages';

const MAX_LEN = 4000;
const MAX_FILES = 10;

interface Pending {
  key: string;
  name: string;
  size: number;
  status: 'uploading' | 'ready' | 'error';
  attachment?: Attachment;
  error?: string;
}

interface Props {
  channel: Channel;
  /** null for direct messages */
  serverId: string | null;
  me: User;
  members: Member[];
  /** set when composing inside a thread */
  threadId?: string;
  replyTo: Msg | null;
  onClearReply: () => void;
  dispatch: (a: Action) => void;
  canSend: boolean;
  canAttach: boolean;
  canMentionEveryone: boolean;
  /** show "x is typing" to others (channel timeline only) */
  announceTyping: boolean;
  /** changes when the conversation changes: resets the draft */
  resetKey: string;
  /** end-to-end encrypted conversation: the text is encrypted here, the server gets ciphertext only */
  crypto?: ConversationCrypto | null;
  /** offer "start a poll" (not in end-to-end encrypted conversations: the server would see the answers) */
  canPoll?: boolean;
}

const MENTION_AT_CARET = /(^|[\s(])@([A-Za-z0-9_.]*)$/;

export function Composer({ channel, serverId, me, members, threadId, replyTo, onClearReply, dispatch, canSend, canAttach, canMentionEveryone, announceTyping, resetKey, crypto, canPoll = false }: Props) {
  const { t } = useTranslation();
  const errText = useE2eeErrorText();
  const qc = useQueryClient();
  const { socket } = useSocket();
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [files, setFiles] = useState<Pending[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [emoji, setEmoji] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [polling, setPolling] = useState(false);
  const placeholderKey = serverId === null ? 'dm.placeholder' : 'chat.placeholder';
  const lastTypingEmit = useRef(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // new conversation: fresh draft (files not yet sent are discarded on the server after an hour)
  useEffect(() => {
    setText('');
    setFiles([]);
    setError(null);
    setEmoji(false);
    taRef.current?.focus();
  }, [resetKey]);

  // focus when the user starts a reply
  useEffect(() => {
    if (replyTo) taRef.current?.focus();
  }, [replyTo]);

  // ---- @mention autocomplete ----
  const mentionMatch = MENTION_AT_CARET.exec(text.slice(0, caret));
  const candidates = useMemo(() => {
    if (!mentionMatch) return [] as Array<{ username: string; label: string }>;
    const q = mentionMatch[2].toLowerCase();
    const people = members
      .filter((m) => m.userId !== me.id && (m.username.toLowerCase().startsWith(q) || m.displayName.toLowerCase().includes(q)))
      .slice(0, 6)
      .map((m) => ({ username: m.username, label: m.nickname ?? m.displayName }));
    const specials = canMentionEveryone ? ['everyone', 'here'].filter((s) => s.startsWith(q)).map((s) => ({ username: s, label: t('chat.mentionAll') })) : [];
    return [...specials, ...people].slice(0, 7);
  }, [mentionMatch?.[2], members, me.id, canMentionEveryone, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const showMentions = candidates.length > 0;
  useEffect(() => setMentionIndex(0), [mentionMatch?.[2]]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickMention = (username: string) => {
    if (!mentionMatch) return;
    const start = caret - mentionMatch[2].length - 1;
    const next = `${text.slice(0, start)}@${username} ${text.slice(caret)}`;
    setText(next);
    const pos = start + username.length + 2;
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  // ---- attachments ----
  const addFiles = (list: FileList | File[]) => {
    const incoming = [...list];
    if (!canAttach) {
      setError(t('chat.cannotAttach'));
      return;
    }
    for (const file of incoming) {
      if (files.length + 1 > MAX_FILES) {
        setError(t('chat.tooManyFiles', { n: MAX_FILES }));
        break;
      }
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setFiles((f) => [...f, { key, name: file.name, size: file.size, status: 'uploading' }]);
      uploadFile(channel.id, file).then(
        (attachment) => setFiles((f) => f.map((p) => (p.key === key ? { ...p, status: 'ready', attachment } : p))),
        (e) => setFiles((f) => f.map((p) => (p.key === key ? { ...p, status: 'error', error: errText(e) } : p))),
      );
    }
  };

  const removeFile = (p: Pending) => {
    setFiles((f) => f.filter((x) => x.key !== p.key));
    if (p.attachment) void api.del(`/api/attachments/${p.attachment.id}`).catch(() => {});
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  };

  // ---- sending ----
  const uploading = files.some((f) => f.status === 'uploading');
  const ready = files.filter((f) => f.status === 'ready' && f.attachment).map((f) => f.attachment!);
  const canSubmit = canSend && !uploading && (text.trim().length > 0 || ready.length > 0);

  const sendNow = async (content: string, attachments: Attachment[], reply: Msg | null, retryId?: string) => {
    const tmpId = retryId ?? `~${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const local: Msg = {
      id: tmpId,
      channelId: channel.id,
      threadId: threadId ?? null,
      author: { id: me.id, username: me.username, displayName: me.displayName },
      content,
      createdAt: new Date().toISOString(),
      editedAt: null,
      replyTo: reply ? { id: reply.id, author: reply.author.displayName, snippet: reply.content.slice(0, 140), deleted: false } : null,
      attachments,
      reactions: [],
      mentions: { userIds: [], everyone: false },
      thread: null,
      pending: true,
    };
    if (retryId) dispatch({ type: 'remove', id: retryId });
    dispatch({ type: 'add', msg: local });
    try {
      const base = { replyToId: reply?.id ?? null, threadId: threadId ?? null, attachmentIds: attachments.map((a) => a.id) };
      const real = crypto
        ? await crypto.send(content, (e2ee) => api.post<Msg>(`/api/channels/${channel.id}/messages`, { ...base, e2ee }))
        : await api.post<Msg>(`/api/channels/${channel.id}/messages`, { ...base, content });
      dispatch({ type: 'replace', tmpId, msg: real });
      if (!threadId && serverId) {
        qc.setQueryData<ServerDetail>(['server', serverId], (d) =>
          d && { ...d, channels: d.channels.map((c) => (c.id === channel.id ? { ...c, lastMessageId: real.id, lastReadId: real.id } : c)) },
        );
      }
    } catch (e) {
      dispatch({ type: 'fail', tmpId });
      setError(errText(e));
    }
  };

  const submit = () => {
    if (!canSubmit) return;
    const content = text.trim();
    const reply = replyTo;
    const atts = ready;
    setText('');
    setFiles([]);
    setError(null);
    onClearReply();
    void sendNow(content, atts, reply);
  };

  const onChange = (v: string, el: HTMLTextAreaElement) => {
    setText(v);
    setCaret(el.selectionStart ?? v.length);
    const now = Date.now();
    if (announceTyping && v && socket && now - lastTypingEmit.current > 2500) {
      lastTypingEmit.current = now;
      socket.emit('typing', { channelId: channel.id });
    }
  };

  const insertEmoji = (e: string) => {
    const start = taRef.current?.selectionStart ?? text.length;
    const end = taRef.current?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + e + text.slice(end);
    setText(next);
    setEmoji(false);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(start + e.length, start + e.length);
    });
  };

  return (
    <div
      className={`composer${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        if (canAttach) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {error && <div className="alert error">{error}</div>}
      {replyTo && (
        <div className="reply-bar">
          <span>
            {t('chat.replyingTo', { name: replyTo.author.displayName })}: <span className="muted">{plainText(parseRich(replyTo.content)).slice(0, 90) || t('chat.attachment')}</span>
          </span>
          <button className="ghost small" onClick={onClearReply} aria-label={t('common.cancel')}>
            ✕
          </button>
        </div>
      )}
      {files.length > 0 && (
        <div className="pending-files">
          {files.map((p) => (
            <div key={p.key} className={`pending-file ${p.status}`}>
              <span className="att-name">{p.name}</span>
              <span className="muted small">{p.status === 'uploading' ? t('chat.uploading') : p.status === 'error' ? p.error : formatBytes(p.size)}</span>
              <button className="ghost small" onClick={() => removeFile(p)} aria-label={t('chat.removeFile', { name: p.name })}>
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="composer-box" style={{ position: 'relative' }}>
        {showMentions && (
          <div className="mention-list" role="listbox" aria-label={t('chat.mentionSuggestions')}>
            {candidates.map((c, i) => (
              <button
                key={c.username}
                role="option"
                aria-selected={i === mentionIndex}
                className={i === mentionIndex ? 'active' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(c.username);
                }}
              >
                <strong>@{c.username}</strong> <span className="muted small">{c.label}</span>
              </button>
            ))}
          </div>
        )}
        {canAttach && (
          <>
            <button className="ghost" onClick={() => fileInput.current?.click()} aria-label={t('chat.attach')} title={t('chat.attach')}>
              📎
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <textarea
          ref={taRef}
          rows={1}
          dir="auto"
          value={text}
          disabled={!canSend}
          maxLength={MAX_LEN}
          placeholder={canSend ? (threadId ? t('chat.threadPlaceholder') : t(placeholderKey, { name: channel.name })) : t('chat.readOnly')}
          aria-label={t(placeholderKey, { name: channel.name })}
          onChange={(e) => onChange(e.target.value, e.target)}
          onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onPaste={(e) => {
            if (e.clipboardData.files.length > 0 && canAttach) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            if (showMentions) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % candidates.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionIndex((i) => (i - 1 + candidates.length) % candidates.length);
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                e.preventDefault();
                pickMention(candidates[mentionIndex].username);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setCaret(0);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
            if (e.key === 'Escape' && replyTo) onClearReply();
          }}
          style={{ height: 'auto' }}
          onInput={(e) => {
            const el = e.currentTarget;
            el.style.height = 'auto';
            el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
          }}
        />
        {canPoll && canSend && (
          <button className="ghost" onClick={() => setPolling(true)} aria-label={t('poll.new')} title={t('poll.new')}>
            📊
          </button>
        )}
        <span style={{ position: 'relative' }}>
          <button className="ghost" onClick={() => setEmoji((v) => !v)} disabled={!canSend} aria-label={t('chat.emoji')} title={t('chat.emoji')}>
            ☺
          </button>
          {emoji && <EmojiPicker style={{ position: 'absolute', insetInlineEnd: 0, bottom: '110%', zIndex: 70 }} onClose={() => setEmoji(false)} onPick={insertEmoji} />}
        </span>
        <button className="primary" onClick={submit} disabled={!canSubmit}>
          {t('chat.send')}
        </button>
      </div>
      {polling && <PollModal channelId={channel.id} threadId={threadId} onClose={() => setPolling(false)} onSent={(m) => dispatch({ type: 'add', msg: m })} />}
    </div>
  );
}
