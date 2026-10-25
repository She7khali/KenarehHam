import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Permission, has } from '@kenareham/shared';
import { api, type Channel, type Member, type Msg, type User } from '../api';
import { Composer } from './Composer';
import { MessageItem } from './MessageItem';
import { ReportDialog } from './ReportDialog';
import { useMessageActions } from './useMessageActions';
import { useThreadMessages } from './useMessages';

interface ThreadMeta {
  thread: { id: string; name: string; channelId: string; parent: Msg | null };
}

/** Side panel with one thread: the message it started from, its replies, and a composer. */
export function ThreadPanel({ threadId, channel, serverId, me, members, onClose }: { threadId: string; channel: Channel; serverId: string; me: User; members: Member[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const feed = useThreadMessages(threadId, channel.id, me.id);
  const { items, loading, hasMore, loadOlder, dispatch } = feed;
  const listRef = useRef<HTMLDivElement>(null);
  const meta = useQuery({ queryKey: ['thread', threadId], queryFn: () => api.get<ThreadMeta>(`/api/threads/${threadId}/messages?limit=1`) });
  const { actions, editing, replyTo, setReplyTo, reporting, setReporting, lightbox, setLightbox, flashId, notice, setNotice } = useMessageActions({
    dispatch,
    me,
    getRoot: () => listRef.current,
    serverId,
  });

  const perms = BigInt(channel.permissions);
  const flags = {
    canSend: has(perms, Permission.SendMessages),
    canReact: has(perms, Permission.AddReactions),
    canThread: false,
    canModerate: has(perms, Permission.ManageMessages),
    inThread: true,
  };
  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.nickname ?? m.displayName])), [members]);
  const knownUsers = useMemo(() => new Set(members.map((m) => m.username.toLowerCase())), [members]);
  const fmtTime = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'fa' ? 'fa-IR' : 'en-GB', { timeStyle: 'short' }).format(new Date(iso));

  // stay at the bottom when replies arrive
  const lastId = items[items.length - 1]?.id;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, threadId]);
  useEffect(() => {
    setReplyTo(null);
  }, [threadId, setReplyTo]);

  const parent = meta.data?.thread.parent ?? null;
  const render = (m: Msg, compact = false) => (
    <MessageItem
      key={m.id}
      m={m}
      compact={compact}
      meId={me.id}
      meUsername={me.username}
      authorName={names.get(m.author.id) ?? m.author.displayName}
      knownUsers={knownUsers}
      flags={flags}
      actions={actions}
      editing={editing === m.id}
      flash={flashId === m.id}
      time={fmtTime(m.createdAt)}
    />
  );

  return (
    <aside className="side-panel" aria-label={t('chat.thread')}>
      <div className="chat-head">
        <strong className="gold-text grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          🧵 {meta.data?.thread.name ?? t('chat.thread')}
        </strong>
        <button className="small ghost" onClick={onClose} aria-label={t('common.close')}>
          ✕
        </button>
      </div>
      <div className="messages" ref={listRef} data-testid="thread-messages" tabIndex={0}>
        <div className="spacer" />
        {hasMore && (
          <button className="link small" style={{ alignSelf: 'center' }} onClick={() => void loadOlder()}>
            {t('chat.loadEarlier')}
          </button>
        )}
        {parent && (
          <div className="thread-parent">
            {render({ ...parent, thread: null })}
            <div className="day-sep">{t('chat.replies', { count: items.length })}</div>
          </div>
        )}
        {loading && <div className="muted small" style={{ textAlign: 'center' }}>{t('common.loading')}</div>}
        {items.map((m, i) => render(m, i > 0 && items[i - 1].author.id === m.author.id && !m.replyTo && !m.failed))}
      </div>
      {notice && (
        <div className="notice" role="status">
          {notice}{' '}
          <button className="link" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      )}
      <Composer
        channel={channel}
        serverId={serverId}
        me={me}
        members={members}
        threadId={threadId}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        dispatch={dispatch}
        canSend={flags.canSend}
        canAttach={has(perms, Permission.AttachFiles) && flags.canSend}
        canMentionEveryone={has(perms, Permission.MentionEveryone)}
        announceTyping={false}
        resetKey={threadId}
      />
      {reporting && <ReportDialog subject={reporting} onClose={() => setReporting(null)} onDone={() => setNotice(t('chat.reportSent'))} />}
      {lightbox && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.name} onClick={() => setLightbox(null)}>
          <img src={`/api/attachments/${lightbox.id}`} alt={lightbox.name} />
        </div>
      )}
    </aside>
  );
}
