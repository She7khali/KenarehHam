import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type Attachment, type Msg, type User } from '../api';
import type { ConversationCrypto } from '../e2ee/conversation';
import { useE2eeErrorText } from '../e2ee/E2eeUI';
import type { MessageActions } from './MessageItem';
import type { ReportSubject } from './ReportDialog';
import { parseRich, plainText } from './rich';
import type { Action } from './useMessages';

interface Options {
  dispatch: (a: Action) => void;
  me: User;
  /** the scrollable list that holds the messages (for jump-to-message) */
  getRoot: () => HTMLElement | null;
  /** open (and create if needed) the thread of a message; omit inside a thread */
  onOpenThread?: (threadId: string) => void;
  /** the server this list belongs to (null in direct messages): a person report keeps it for context */
  serverId: string | null;
  /** end-to-end encrypted conversation: edits and retries are encrypted here */
  crypto?: ConversationCrypto | null;
}

/** Everything a message list can do to a message, shared by the channel view and the thread panel. */
export function useMessageActions({ dispatch, me, getRoot, onOpenThread, serverId, crypto }: Options) {
  const { t } = useTranslation();
  const errText = useE2eeErrorText();
  const [editing, setEditing] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [reporting, setReporting] = useState<ReportSubject | null>(null);
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const flash = (id: string) => {
    setFlashId(id);
    setTimeout(() => setFlashId(null), 2200);
  };

  const actions: MessageActions = {
    onReply: setReplyTo,
    onReact: async (m, emoji) => {
      const mineNow = m.reactions.find((r) => r.emoji === emoji)?.me ?? false;
      dispatch({ type: 'reaction', messageId: m.id, emoji, userId: me.id, added: !mineNow, me: me.id }); // optimistic
      try {
        if (mineNow) await api.del(`/api/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`);
        else await api.put(`/api/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`);
      } catch (e) {
        dispatch({ type: 'reaction', messageId: m.id, emoji, userId: me.id, added: mineNow, me: me.id }); // undo
        setNotice(errText(e));
      }
    },
    onOpenThread: async (m) => {
      if (!onOpenThread) return;
      try {
        const th = m.thread ?? (await api.post<{ id: string }>(`/api/messages/${m.id}/thread`, {}));
        onOpenThread(th.id);
      } catch (e) {
        setNotice(errText(e));
      }
    },
    onStartEdit: (m) => setEditing(m.id),
    onCancelEdit: () => setEditing(null),
    onSaveEdit: async (m, text) => {
      try {
        const msg = crypto ? await crypto.send(text, (e2ee) => api.patch<Msg>(`/api/messages/${m.id}`, { e2ee })) : await api.patch<Msg>(`/api/messages/${m.id}`, { content: text });
        dispatch({ type: 'update', msg, own: true });
        setEditing(null);
      } catch (e) {
        setNotice(errText(e));
      }
    },
    onDelete: async (m) => {
      if (!window.confirm(t('chat.confirmDelete'))) return;
      try {
        await api.del(`/api/messages/${m.id}`);
        dispatch({ type: 'remove', id: m.id });
      } catch (e) {
        setNotice(errText(e));
      }
    },
    onReport: (m) => setReporting({ type: 'message', message: m, authorName: m.author.displayName, inServer: !!serverId }),
    onReportAuthor: (m) => setReporting({ type: 'user', user: { id: m.author.id, displayName: m.author.displayName, username: m.author.username }, serverId }),
    onCopy: async (m) => {
      try {
        await navigator.clipboard.writeText(plainText(parseRich(m.content)));
        setNotice(t('chat.textCopied'));
      } catch {
        setNotice(t('chat.copyFailed'));
      }
    },
    onJump: (id) => {
      const el = getRoot()?.querySelector<HTMLElement>(`[data-mid="${id}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        flash(id);
      } else setNotice(t('chat.jumpNotFound'));
    },
    onImage: setLightbox,
    onRetry: async (m) => {
      dispatch({ type: 'remove', id: m.id });
      dispatch({ type: 'add', msg: { ...m, pending: true, failed: false } });
      try {
        const base = { replyToId: m.replyTo?.id ?? null, threadId: m.threadId, attachmentIds: m.attachments.map((a) => a.id) };
        const real = crypto
          ? await crypto.send(m.content, (e2ee) => api.post<Msg>(`/api/channels/${m.channelId}/messages`, { ...base, e2ee }))
          : await api.post<Msg>(`/api/channels/${m.channelId}/messages`, { ...base, content: m.content });
        dispatch({ type: 'replace', tmpId: m.id, msg: real });
      } catch (e) {
        dispatch({ type: 'fail', tmpId: m.id });
        setNotice(errText(e));
      }
    },
    onDiscard: (m) => dispatch({ type: 'remove', id: m.id }),
    onPin: async (m) => {
      try {
        const msg = m.pinnedAt ? await api.del<Msg>(`/api/messages/${m.id}/pin`) : await api.put<Msg>(`/api/messages/${m.id}/pin`);
        dispatch({ type: 'update', msg, own: true });
        setNotice(m.pinnedAt ? t('pins.unpinned') : t('pins.pinned'));
      } catch (e) {
        setNotice(errText(e));
      }
    },
    onVote: async (m, options) => {
      try {
        dispatch({ type: 'update', msg: await api.put<Msg>(`/api/messages/${m.id}/vote`, { options }), own: true });
      } catch (e) {
        setNotice(errText(e));
      }
    },
    onClosePoll: async (m) => {
      if (!window.confirm(t('poll.confirmClose'))) return;
      try {
        dispatch({ type: 'update', msg: await api.post<Msg>(`/api/messages/${m.id}/poll/close`), own: true });
      } catch (e) {
        setNotice(errText(e));
      }
    },
  };

  return { actions, editing, setEditing, replyTo, setReplyTo, reporting, setReporting, lightbox, setLightbox, flashId, flash, notice, setNotice };
}
