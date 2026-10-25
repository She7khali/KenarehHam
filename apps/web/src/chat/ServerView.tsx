import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Permission, has } from '@kenareham/shared';
import { api, ApiError, type Channel, type Member, type Msg, type SearchHit, type ServerDetail } from '../api';
import { useAuth } from '../auth';
import { useSocket } from '../socket';
import { useNav } from './AppShell';
import { ChatView, type JumpRequest } from './ChatView';
import { CreateChannelModal, InviteModal, MemberModal } from './Modals';
import { NicknameModal } from './ChatExtras';
import { ReportDialog, type ReportSubject } from './ReportDialog';
import { SearchPanel } from './SearchPanel';

const ServerSettings = lazy(() => import('./ServerSettings').then((m) => ({ default: m.ServerSettings })));
import { ThreadPanel } from './ThreadPanel';
import { VoiceChannelView } from '../voice/VoiceChannelView';
import { PeopleInRoom, useServerVoice } from '../voice/VoiceUI';

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();
const isUnread = (c: Channel) => c.type === 'text' && !!c.lastMessageId && (!c.lastReadId || c.lastMessageId > c.lastReadId);

export function ServerView() {
  const { serverId = '', channelId } = useParams();
  const { t } = useTranslation();
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { socket, online, markOnline } = useSocket();
  const { setNavOpen } = useNav();

  const detailQ = useQuery({
    queryKey: ['server', serverId],
    queryFn: () => api.get<ServerDetail>(`/api/servers/${serverId}`),
    retry: false,
  });
  const membersQ = useQuery({
    queryKey: ['members', serverId],
    queryFn: () => api.get<{ members: Member[] }>(`/api/servers/${serverId}/members`),
    enabled: detailQ.isSuccess,
  });
  const presenceQ = useQuery({
    queryKey: ['presence', serverId],
    queryFn: () => api.get<{ online: string[] }>(`/api/servers/${serverId}/presence`),
    enabled: detailQ.isSuccess,
    refetchInterval: 60_000, // safety net in case a presence event was missed
  });
  useEffect(() => {
    if (presenceQ.data) markOnline(presenceQ.data.online);
  }, [presenceQ.data, markOnline]);

  const voiceQ = useServerVoice(detailQ.isSuccess ? serverId : undefined);
  const inVoice = voiceQ.data?.channels ?? {};

  const detail = detailQ.data;
  const members = membersQ.data?.members ?? [];
  const textIds = useMemo(() => (detail?.channels ?? []).filter((c) => c.type === 'text').map((c) => c.id).join(','), [detail?.channels]);

  // Subscribe to every readable text channel of this server so unread markers stay live.
  useEffect(() => {
    if (!socket || !textIds) return;
    const ids = textIds.split(',');
    const subscribe = () => ids.forEach((id) => socket.emit('channel.subscribe', { channelId: id }));
    if (socket.connected) subscribe();
    socket.on('connect', subscribe);
    return () => {
      socket.off('connect', subscribe);
      ids.forEach((id) => socket.emit('channel.unsubscribe', { channelId: id }));
    };
  }, [socket, textIds]);

  // Track the newest message of every channel (drives the unread dots).
  useEffect(() => {
    if (!socket) return;
    const onNew = (m: Msg) => {
      if (m.threadId) return; // thread replies do not make a channel unread
      const mentionsMe = user && m.author.id !== user.id && (m.mentions.userIds.includes(user.id) || m.mentions.everyone);
      qc.setQueryData<ServerDetail>(
        ['server', serverId],
        (d) =>
          d && {
            ...d,
            channels: d.channels.map((c) =>
              c.id === m.channelId && (!c.lastMessageId || m.id > c.lastMessageId)
                ? { ...c, lastMessageId: m.id, mentionCount: c.mentionCount + (mentionsMe && c.id !== activeIdRef.current ? 1 : 0) }
                : c,
            ),
          },
      );
    };
    socket.on('message.new', onNew);
    return () => void socket.off('message.new', onNew);
  }, [socket, serverId, qc, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<null | 'invite' | 'channel' | 'settings' | 'nickname'>(null);
  const [channelParent, setChannelParent] = useState<string | null>(null);
  const [member, setMember] = useState<Member | null>(null);
  const [reporting, setReporting] = useState<ReportSubject | null>(null);
  const [reported, setReported] = useState(false);
  useEffect(() => {
    if (!reported) return;
    const id = setTimeout(() => setReported(false), 5000);
    return () => clearTimeout(id);
  }, [reported]);
  const [membersOpen, setMembersOpen] = useState(false);
  const [panel, setPanel] = useState<null | { kind: 'thread'; id: string; channelId: string } | { kind: 'search' }>(null);
  const [jump, setJump] = useState<JumpRequest | null>(null);
  const activeIdRef = useRef<string | undefined>(undefined);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenuOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  if (detailQ.isError) {
    const gone = detailQ.error instanceof ApiError && (detailQ.error.status === 404 || detailQ.error.status === 403);
    return gone ? <Navigate to="/" replace /> : <div className="empty">{t('errors.generic')}</div>;
  }
  if (!detail || !user) return <div className="empty muted">{t('common.loading')}</div>;

  const perms = BigInt(detail.me.permissions);
  const can = (p: bigint) => has(perms, p);
  const channels = [...detail.channels];
  const activeChannel = channels.find((c) => c.id === channelId && (c.type === 'text' || c.type === 'voice'));
  const firstText = channels.filter((c) => c.type === 'text').sort((a, b) => a.position - b.position)[0];

  // no (valid) channel in the URL: go to the first readable one
  activeIdRef.current = activeChannel?.id;
  if (!activeChannel && firstText) return <Navigate to={`/s/${serverId}/${firstText.id}`} replace />;

  const categories = channels.filter((c) => c.type === 'category');
  const loose = channels.filter((c) => c.type !== 'category' && !c.parentId);
  const childrenOf = (id: string) => channels.filter((c) => c.parentId === id);

  const roleColor = (m: Member): string | undefined => {
    const colored = detail.roles.filter((r) => !r.isEveryone && r.color && m.roleIds.includes(r.id)).sort((a, b) => b.position - a.position)[0];
    return colored?.color ?? undefined;
  };
  const isOnline = (id: string) => id === user.id || online.has(id);
  const onlineMembers = members.filter((m) => isOnline(m.userId));
  const offlineMembers = members.filter((m) => !isOnline(m.userId));

  const renderChannel = (c: Channel) => {
    const active = c.id === activeChannel?.id;
    if (c.type === 'voice') {
      const people = inVoice[c.id] ?? [];
      return (
        <div key={c.id}>
          <button
            className={`channel${active ? ' active' : ''}`}
            onClick={() => {
              nav(`/s/${serverId}/${c.id}`);
              setNavOpen(false);
            }}
            aria-current={active ? 'page' : undefined}
          >
            <span className="hash">🔊</span>
            <span className="name">{c.name}</span>
            {people.length > 0 && <span className="badge-count">{people.length}</span>}
          </button>
          {people.length > 0 && <PeopleInRoom people={people} />}
        </div>
      );
    }
    const unread = !active && isUnread(c);
    return (
      <button
        key={c.id}
        className={`channel${active ? ' active' : ''}${unread ? ' unread' : ''}`}
        onClick={() => {
          nav(`/s/${serverId}/${c.id}`);
          setNavOpen(false);
        }}
        aria-current={active ? 'page' : undefined}
      >
        <span className="hash">#</span>
        <span className="name">{c.name}</span>
        {c.mentionCount > 0 && !active ? (
          <span className="badge-count" aria-label={t('chat.mentionsCount', { count: c.mentionCount })}>
            {c.mentionCount}
          </span>
        ) : (
          unread && <span className="dot" aria-label={t('chat.unread')} />
        )}
      </button>
    );
  };

  const renderMember = (m: Member, off?: boolean) => (
    <button key={m.userId} className={`member${off ? ' offline' : ''}`} style={{ width: '100%', border: 'none', background: 'none', textAlign: 'start' }} onClick={() => setMember(m)}>
      <span className="avatar sm" aria-hidden>
        {initial(m.nickname ?? m.displayName)}
        <span className={`presence${off ? '' : ' on'}`} />
      </span>
      <span className="nm" style={{ color: roleColor(m) }}>
        {m.nickname ?? m.displayName}
        {m.isOwner && <span title={t('chat.owner')}> 👑</span>}
      </span>
    </button>
  );

  const showSettings = can(Permission.ManageServer) || can(Permission.ManageRoles) || can(Permission.ManageChannels) || can(Permission.BanMembers) || can(Permission.ManageMessages);

  return (
    <>
      <aside className="sidebar" aria-label={t('chat.channels')}>
        <div className="sidebar-head" style={{ position: 'relative' }} ref={menuRef}>
          <span className="title gold-text">{detail.server.name}</span>
          <button className="small ghost" onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={menuOpen} aria-label={t('chat.serverMenu')}>
            ⌄
          </button>
          {menuOpen && (
            <div className="menu" style={{ insetBlockStart: '100%', insetInlineStart: '.6rem' }} role="menu">
              {can(Permission.CreateInvite) && (
                <button role="menuitem" onClick={() => { setModal('invite'); setMenuOpen(false); }}>
                  {t('chat.invite')}
                </button>
              )}
              {can(Permission.ManageChannels) && (
                <button role="menuitem" onClick={() => { setChannelParent(null); setModal('channel'); setMenuOpen(false); }}>
                  {t('chat.createChannel')}
                </button>
              )}
              {showSettings && (
                <button role="menuitem" onClick={() => { setModal('settings'); setMenuOpen(false); }}>
                  {t('chat.settings')}
                </button>
              )}
              <button role="menuitem" onClick={() => { setModal('nickname'); setMenuOpen(false); }}>
                {t('nickname.title')}
              </button>
              {!detail.me.isOwner && (
                <>
                  <hr />
                  <button
                    role="menuitem"
                    className="danger-text"
                    onClick={() => {
                      setMenuOpen(false);
                      setReporting({ type: 'server', server: { id: serverId, name: detail.server.name } });
                    }}
                  >
                    {t('chat.reportServer')}
                  </button>
                  <button
                    role="menuitem"
                    className="danger"
                    onClick={async () => {
                      setMenuOpen(false);
                      if (!window.confirm(t('chat.confirmLeave', { name: detail.server.name }))) return;
                      await api.post(`/api/servers/${serverId}/leave`);
                      await qc.invalidateQueries({ queryKey: ['servers'] });
                      nav('/');
                    }}
                  >
                    {t('chat.leave')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <div className="channel-list" tabIndex={0}>
          {loose.map(renderChannel)}
          {categories.map((cat) => (
            <div key={cat.id}>
              <div className="cat-label">
                <span>{cat.name}</span>
                {can(Permission.ManageChannels) && (
                  <button className="ghost" title={t('chat.createChannel')} aria-label={t('chat.createChannel')} onClick={() => { setChannelParent(cat.id); setModal('channel'); }}>
                    +
                  </button>
                )}
              </div>
              {childrenOf(cat.id).map(renderChannel)}
            </div>
          ))}
        </div>
      </aside>

      <main className="main" id="main" tabIndex={-1}>
        {activeChannel?.type === 'voice' ? (
          <VoiceChannelView
            key={activeChannel.id}
            serverId={serverId}
            channel={activeChannel}
            onMenu={() => setNavOpen(true)}
            onMembers={() => {
              setPanel(null);
              setMembersOpen((v) => !v);
            }}
          />
        ) : activeChannel ? (
          <ChatView
            key={activeChannel.id}
            serverId={serverId}
            channel={activeChannel}
            me={user}
            members={members}
            onMenu={() => setNavOpen(true)}
            onMembers={() => {
              setPanel(null);
              setMembersOpen((v) => !v);
            }}
            onSearch={() => setPanel((p) => (p?.kind === 'search' ? null : { kind: 'search' }))}
            onOpenThread={(id) => setPanel({ kind: 'thread', id, channelId: activeChannel.id })}
            jump={jump && jump.messageId ? jump : null}
            onJumpDone={() => setJump(null)}
          />
        ) : (
          <div className="empty">
            <div>
              <h1 className="big gold-text">{detail.server.name}</h1>
              <p>{t('chat.noChannels')}</p>
            </div>
          </div>
        )}
      </main>

      {panel?.kind === 'thread' && activeChannel?.type === 'text' && panel.channelId === activeChannel.id && (
        <ThreadPanel key={panel.id} threadId={panel.id} channel={activeChannel} serverId={serverId} me={user} members={members} onClose={() => setPanel(null)} />
      )}
      {panel?.kind === 'search' && (
        <SearchPanel
          serverId={serverId}
          channels={channels}
          activeChannelId={activeChannel?.id}
          onClose={() => setPanel(null)}
          onJump={(hit: SearchHit) => {
            if (hit.threadId) {
              if (hit.channelId !== activeChannel?.id) nav(`/s/${serverId}/${hit.channelId}`);
              setPanel({ kind: 'thread', id: hit.threadId, channelId: hit.channelId });
              return;
            }
            if (hit.channelId !== activeChannel?.id) nav(`/s/${serverId}/${hit.channelId}`);
            setJump({ messageId: hit.id, nonce: Date.now() });
          }}
        />
      )}
      <aside className={`members${membersOpen ? ' open' : ''}${panel && (panel.kind === 'search' || panel.channelId === activeChannel?.id) ? ' hidden-by-panel' : ''}`} aria-label={t('chat.members')}>
        <h2>
          {t('chat.online')} — {onlineMembers.length}
        </h2>
        {onlineMembers.map((m) => renderMember(m))}
        {offlineMembers.length > 0 && (
          <h2>
            {t('chat.offline')} — {offlineMembers.length}
          </h2>
        )}
        {offlineMembers.map((m) => renderMember(m, true))}
      </aside>

      {modal === 'invite' && <InviteModal serverId={serverId} onClose={() => setModal(null)} />}
      {modal === 'nickname' && user && (
        <NicknameModal serverId={serverId} current={members.find((m) => m.userId === user.id)?.nickname ?? null} displayName={user.displayName} onClose={() => setModal(null)} />
      )}
      {modal === 'channel' && <CreateChannelModal serverId={serverId} detail={detail} parentId={channelParent} onClose={() => setModal(null)} />}
      {modal === 'settings' && (
        <Suspense fallback={null}>
          <ServerSettings serverId={serverId} detail={detail} members={members} onClose={() => setModal(null)} />
        </Suspense>
      )}
      {member && (
        <MemberModal
          serverId={serverId}
          detail={detail}
          member={member}
          me={user}
          onClose={() => setMember(null)}
          onReport={(m) => {
            setMember(null);
            setReporting({ type: 'user', user: { id: m.userId, displayName: m.nickname ?? m.displayName, username: m.username }, serverId });
          }}
        />
      )}
      {reporting && <ReportDialog subject={reporting} onClose={() => setReporting(null)} onDone={() => setReported(true)} />}
      {reported && (
        <div className="toast-wrap">
          <div className="toast" role="status">
            {t('chat.reportSent')}
          </div>
        </div>
      )}
    </>
  );
}
