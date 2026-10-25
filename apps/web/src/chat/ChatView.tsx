import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Permission, has } from '@kenareham/shared';
import { api, type Channel, type Dm, type Member, type Msg, type ServerDetail, type User } from '../api';
import type { ConversationCrypto } from '../e2ee/conversation';
import { useDecrypted } from '../e2ee/E2eeUI';
import { useSocket } from '../socket';
import { Composer } from './Composer';
import { MessageItem } from './MessageItem';
import { ReportDialog } from './ReportDialog';
import { PinsModal } from './ChatExtras';
import { useMessageActions } from './useMessageActions';
import { useChannelMessages } from './useMessages';

const GROUP_MS = 5 * 60_000;
const dayKey = (iso: string) => new Date(iso).toDateString();

export interface JumpRequest {
  messageId: string;
  nonce: number;
}

interface Props {
  /** null when this is a direct message (no server) */
  serverId: string | null;
  /** set for direct messages: the channel is then a stand-in built from the conversation */
  dm?: 'dm' | 'group_dm';
  channel: Channel;
  me: User;
  members: Member[];
  onMenu?: () => void;
  onMembers?: () => void;
  onSearch?: () => void;
  onOpenThread: (threadId: string) => void;
  /** extra buttons in the header (direct-message call button) */
  headExtra?: ReactNode;
  /** shown between the header and the messages (the call stage) */
  banner?: ReactNode;
  jump: JumpRequest | null;
  onJumpDone: () => void;
  /** end-to-end encrypted conversation (crypto is null while this browser's keys are locked) */
  encrypted?: boolean;
  crypto?: ConversationCrypto | null;
  /** shown instead of the composer (encrypted conversation that cannot be written to from here) */
  composerSlot?: ReactNode;
}

export function ChatView({ serverId, dm, channel, me, members, onMenu, onMembers, onSearch, onOpenThread, headExtra, banner, jump, onJumpDone, encrypted = false, crypto = null, composerSlot }: Props) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { socket } = useSocket();
  const feed = useChannelMessages(channel.id, me.id);
  const { loading, loadingOlder, hasMore, error, dispatch, loadOlder } = feed;
  // encrypted conversation: the same list with each message's text opened in this browser
  const items = useDecrypted(feed.items, crypto, encrypted);

  const perms = BigInt(channel.permissions);
  const flags = {
    canSend: has(perms, Permission.SendMessages),
    canReact: has(perms, Permission.AddReactions),
    canThread: has(perms, Permission.CreateThreads) && has(perms, Permission.SendMessages),
    canModerate: has(perms, Permission.ManageMessages),
    // in a conversation everybody may pin; in a server, people who manage messages
    canPin: dm ? true : has(perms, Permission.ManageMessages),
  };
  const [pinsOpen, setPinsOpen] = useState(false);
  const [ownJump, setOwnJump] = useState<JumpRequest | null>(null);
  const jumpReq = ownJump ?? jump;

  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prev = useRef<{ first?: string; last?: string; height: number; channel?: string }>({ height: 0 });
  const [newBelow, setNewBelow] = useState(false);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const { actions, editing, setEditing, replyTo, setReplyTo, reporting, setReporting, lightbox, setLightbox, flashId, flash, notice, setNotice } = useMessageActions({
    dispatch,
    me,
    getRoot: () => listRef.current,
    onOpenThread,
    serverId,
    crypto,
  });

  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.nickname ?? m.displayName])), [members]);
  const knownUsers = useMemo(() => new Set(members.map((m) => m.username.toLowerCase())), [members]);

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

  // ---- jump to a message (reply quote, search result): load older pages until it is in the list ----
  const latest = useRef({ items, hasMore, loadingOlder, loadOlder });
  latest.current = { items, hasMore, loadingOlder, loadOlder };
  useEffect(() => {
    if (!jumpReq) return;
    const jump = jumpReq;
    let cancelled = false;
    (async () => {
      const find = () => listRef.current?.querySelector<HTMLElement>(`[data-mid="${jump.messageId}"]`);
      for (let i = 0; i < 40 && !cancelled && !find(); i++) {
        if (latest.current.loadingOlder) {
          await new Promise((r) => setTimeout(r, 60));
          continue;
        }
        if (!latest.current.hasMore) break;
        await latest.current.loadOlder();
        await new Promise((r) => setTimeout(r, 80)); // let React render the new page
      }
      if (cancelled) return;
      const el = find();
      if (el) {
        atBottom.current = false;
        el.scrollIntoView({ block: 'center' });
        flash(jump.messageId);
      } else setNotice(t('chat.jumpNotFound'));
      setOwnJump(null);
      if (jump !== ownJump) onJumpDone();
    })();
    return () => {
      cancelled = true;
    };
  }, [jumpReq?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- read tracking (also clears this channel's unread mentions) ----
  const lastReal = [...items].reverse().find((m) => !m.pending && !m.failed);
  useEffect(() => {
    if (!lastReal) return;
    const mark = () => {
      if (document.visibilityState !== 'visible' || !atBottom.current) return;
      if (serverId === null) {
        // direct message: the conversation list carries the unread count
        const cachedDm = qc.getQueryData<{ dms: Dm[] }>(['dms'])?.dms.find((d) => d.id === channel.id);
        if (cachedDm && cachedDm.unread === 0 && cachedDm.lastReadId && cachedDm.lastReadId >= lastReal.id) return;
        qc.setQueryData<{ dms: Dm[] }>(['dms'], (d) => d && { dms: d.dms.map((x) => (x.id === channel.id ? { ...x, unread: 0, lastReadId: lastReal.id } : x)) });
        void api
          .post(`/api/channels/${channel.id}/read`, { messageId: lastReal.id })
          .then(() => qc.invalidateQueries({ queryKey: ['dms'] }))
          .catch(() => {});
        return;
      }
      const cached = qc.getQueryData<ServerDetail>(['server', serverId])?.channels.find((c) => c.id === channel.id);
      if (cached?.lastReadId && cached.lastReadId >= lastReal.id) return;
      qc.setQueryData<ServerDetail>(['server', serverId], (d) =>
        d && {
          ...d,
          channels: d.channels.map((c) =>
            c.id === channel.id ? { ...c, lastReadId: lastReal.id, mentionCount: 0, lastMessageId: c.lastMessageId && c.lastMessageId > lastReal.id ? c.lastMessageId : lastReal.id } : c,
          ),
        },
      );
      void api
        .post(`/api/channels/${channel.id}/read`, { messageId: lastReal.id })
        .then(() => qc.invalidateQueries({ queryKey: ['servers'] }))
        .catch(() => {});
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
    const onNew = (m: Msg) => m.channelId === channel.id && setTyping((s) => (m.author.id in s ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== m.author.id)) : s));
    socket.on('typing', onTyping);
    socket.on('message.new', onNew);
    const tick = setInterval(
      () =>
        setTyping((s) => {
          const now = Date.now();
          const alive = Object.entries(s).filter(([, until]) => until > now);
          return alive.length === Object.keys(s).length ? s : Object.fromEntries(alive);
        }),
      1000,
    );
    return () => {
      socket.off('typing', onTyping);
      socket.off('message.new', onNew);
      clearInterval(tick);
    };
  }, [socket, channel.id]);
  useEffect(() => {
    setTyping({});
    setEditing(null);
    setReplyTo(null);
    setNotice(null);
  }, [channel.id]);
  const typers = Object.keys(typing).filter((id) => id !== me.id).map((id) => names.get(id) ?? '…');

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
        <h1 className="gold-text chat-title">
          {dm === 'dm' ? '@ ' : dm === 'group_dm' ? '👥 ' : '# '}
          {channel.name}
        </h1>
        {encrypted && (
          <span className="e2ee-chip" title={t('e2ee.chipTitle')}>
            🔒 {t('e2ee.chip')}
          </span>
        )}
        {channel.topic && <span className="topic grow">{channel.topic}</span>}
        <span style={{ marginInlineStart: 'auto' }} className="row">
          {headExtra}
          <button className="small ghost" onClick={() => setPinsOpen(true)} aria-label={t('pins.title')} title={t('pins.title')}>
            📌
          </button>
          {onSearch && (
            <button className="small ghost" onClick={onSearch} aria-label={t('chat.search')} title={t('chat.search')}>
              🔍
            </button>
          )}
          {onMembers && (
            <button className="small ghost" onClick={onMembers} aria-label={t('chat.members')} title={t('chat.members')}>
              👥
            </button>
          )}
        </span>
      </div>

      {banner}
      <div className="messages" ref={listRef} onScroll={onScroll} data-testid="messages" tabIndex={0} role="log" aria-live="polite" aria-relevant="additions" aria-label={t('chat.messages')}>
        <div className="spacer" />
        {loadingOlder && (
          <div className="muted small" style={{ textAlign: 'center' }}>
            {t('common.loading')}
          </div>
        )}
        {!hasMore && !loading && (
          <div className="empty" style={{ padding: '1.5rem' }}>
            <div>
              <div className="big gold-text">
                {dm === 'dm' ? '@ ' : dm === 'group_dm' ? '👥 ' : '# '}
                {channel.name}
              </div>
              <p>{dm ? t(dm === 'dm' ? 'dm.beginning' : 'dm.beginningGroup', { name: channel.name }) : t('chat.beginning', { name: channel.name })}</p>
            </div>
          </div>
        )}
        {error && (
          <div className="alert error" style={{ margin: '1rem' }}>
            {error}
          </div>
        )}
        {items.map((m, i) => {
          const before = items[i - 1];
          const newDay = !before || dayKey(before.createdAt) !== dayKey(m.createdAt);
          const compact = !newDay && before.author.id === m.author.id && !m.failed && !m.replyTo && +new Date(m.createdAt) - +new Date(before.createdAt) < GROUP_MS;
          return (
            <div key={m.id}>
              {newDay && <div className="day-sep">{fmtDay(m.createdAt)}</div>}
              <MessageItem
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
      {notice && (
        <div className="notice" role="status">
          {notice}{' '}
          <button className="link" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      )}

      <div className="typing" aria-live="polite">
        {typers.length === 1 && t('chat.typingOne', { name: typers[0] })}
        {typers.length === 2 && t('chat.typingTwo', { a: typers[0], b: typers[1] })}
        {typers.length > 2 && t('chat.typingMany')}
      </div>
      {composerSlot ?? (
      <Composer
        channel={channel}
        serverId={serverId}
        me={me}
        members={members}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        dispatch={dispatch}
        canSend={flags.canSend}
        canAttach={has(perms, Permission.AttachFiles) && flags.canSend && !encrypted}
        canMentionEveryone={has(perms, Permission.MentionEveryone)}
        announceTyping
        resetKey={channel.id}
        crypto={crypto}
        canPoll={!encrypted}
      />
      )}

      {pinsOpen && (
        <PinsModal
          channelId={channel.id}
          canPin={!!flags.canPin}
          crypto={crypto}
          encrypted={encrypted}
          onJump={(id) => setOwnJump({ messageId: id, nonce: Date.now() })}
          onClose={() => setPinsOpen(false)}
        />
      )}
      {reporting && <ReportDialog subject={reporting} onClose={() => setReporting(null)} onDone={() => setNotice(t('chat.reportSent'))} />}
      {lightbox && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={lightbox.name} onClick={() => setLightbox(null)}>
          <img src={`/api/attachments/${lightbox.id}`} alt={lightbox.name} />
          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span>{lightbox.name}</span>
            <a className="btn small" href={`/api/attachments/${lightbox.id}`} download={lightbox.name}>
              {t('chat.download')}
            </a>
            <button className="small" onClick={() => setLightbox(null)}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
