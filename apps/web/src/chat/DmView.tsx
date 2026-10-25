import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, MAX_GROUP_MEMBERS, type Dm, type Person, type SearchHit } from '../api';
import { useAuth } from '../auth';
import { Alert, Field, Modal, TextField, useErrorText } from '../components/ui';
import { useSocket } from '../socket';
import { useNav } from './AppShell';
import { ChatView, type JumpRequest } from './ChatView';
import { ReportDialog, type ReportSubject } from './ReportDialog';
import { dmChannel, dmMembers, dmTitle } from './dm';
import { FriendsPanel } from './FriendsPanel';
import { useFriends, usePeopleSearch } from './useFriends';
import { useVoice } from '../voice/VoiceProvider';
import { JoinButton, PeopleInRoom, VoiceStage, useRoom } from '../voice/VoiceUI';
import { SearchPanel } from './SearchPanel';
import { useE2ee } from '../e2ee/E2eeProvider';
import { SafetyNumbers, UnlockModal, useConversationCrypto, useE2eeErrorText } from '../e2ee/E2eeUI';
import type { ConversationCrypto } from '../e2ee/conversation';

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

/** The conversation list, shared by the sidebar, the rail badge and the chat. */
export function useDms() {
  return useQuery({
    queryKey: ['dms'],
    queryFn: () => api.get<{ dms: Dm[] }>('/api/dms'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

// ---------------------------------------------------------------------------
// choosing people
// ---------------------------------------------------------------------------

/** Pick people to talk to: your friends when the platform requires friendship, otherwise anyone you share a server with. */
function PeoplePicker({ exclude, picked, onChange, max }: { exclude: string[]; picked: Person[]; onChange: Dispatch<SetStateAction<Person[]>>; max: number }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const friendsQ = useFriends();
  const friendsOnly = friendsQ.data?.dmRequiresFriends ?? true;
  const remote = usePeopleSearch(friendsOnly ? '' : q);
  const term = q.trim().toLowerCase();
  const local = (friendsQ.data?.friends ?? []).filter((p) => !term || p.displayName.toLowerCase().includes(term) || p.username.toLowerCase().startsWith(term));
  const found: Person[] = friendsOnly ? local : remote.found;
  const searched = friendsOnly ? true : remote.searched;

  const isPicked = (id: string) => picked.some((p) => p.id === id);
  const toggle = (p: Person) => onChange((cur) => (cur.some((x) => x.id === p.id) ? cur.filter((x) => x.id !== p.id) : cur.length < max ? [...cur, p] : cur));
  const visible = found.filter((p) => !exclude.includes(p.id));

  return (
    <div className="people-picker">
      {picked.length > 0 && (
        <div className="chips" aria-label={t('dm.picked')}>
          {picked.map((p) => (
            <button key={p.id} type="button" className="chip" onClick={() => toggle(p)} aria-label={t('dm.unpick', { name: p.displayName })}>
              {p.displayName} ✕
            </button>
          ))}
        </div>
      )}
      <TextField label={friendsOnly ? t('dm.searchFriends') : t('dm.searchPeople')} value={q} onChange={setQ} autoFocus maxLength={60} />
      <div className="people-list" role="listbox" aria-multiselectable="true">
        {visible.map((p) => (
          <button key={p.id} type="button" role="option" aria-selected={isPicked(p.id)} className={`person${isPicked(p.id) ? ' picked' : ''}`} onClick={() => toggle(p)}>
            <span className="avatar sm" aria-hidden>
              {initial(p.displayName)}
            </span>
            <span className="nm">
              {p.displayName} <span className="muted small ltr">@{p.username}</span>
            </span>
            {isPicked(p.id) && <span aria-hidden>✓</span>}
          </button>
        ))}
        {searched && visible.length === 0 && (
          <p className="muted small">
            {friendsOnly ? t('dm.noFriends') : t('dm.noPeople')}{' '}
            {friendsOnly && (
              <Link to="/dm/friends" className="link">
                {t('friends.title')}
              </Link>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// new conversation / group
// ---------------------------------------------------------------------------

function NewDmModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useE2eeErrorText();
  const e2ee = useE2ee();
  const [picked, setPicked] = useState<Person[]>([]);
  const [name, setName] = useState('');
  const [encryption, setEncryption] = useState<'server' | 'e2ee'>('server');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = picked.length >= 2;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (picked.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const dm = group
        ? await api.post<Dm>('/api/dms', { memberIds: picked.map((p) => p.id), name: name.trim() || undefined, encryption })
        : await api.post<Dm>('/api/dms', { userId: picked[0].id, encryption });
      // end-to-end: the first key is made here, in this browser, for everybody in the conversation
      if (dm.encryptionMode === 'e2ee') await e2ee.conversation(dm.id)?.current();
      await qc.invalidateQueries({ queryKey: ['dms'] });
      onCreated(dm.id);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('dm.new')} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <p className="muted small">{t('dm.pickMore')}</p>
        <PeoplePicker exclude={[]} picked={picked} onChange={setPicked} max={MAX_GROUP_MEMBERS - 1} />
        {group && <TextField label={t('dm.groupName')} value={name} onChange={setName} maxLength={60} />}
        <fieldset className="enc-choice">
          <legend>{t('dm.encryption')}</legend>
          <label className="switch">
            <input type="radio" name="enc" checked={encryption === 'server'} onChange={() => setEncryption('server')} />
            <span>{t('dm.standard')}</span>
          </label>
          <label className={`switch${e2ee.status === 'ready' ? '' : ' disabled'}`}>
            <input type="radio" name="enc" checked={encryption === 'e2ee'} disabled={e2ee.status !== 'ready'} onChange={() => setEncryption('e2ee')} />
            <span>{t('dm.e2ee')}</span>
          </label>
          <p className="muted small" style={{ margin: '.3rem 0 0' }}>
            {encryption === 'e2ee' ? (
              t('dm.e2eeHint')
            ) : e2ee.status === 'ready' ? (
              t('dm.standardHint')
            ) : (
              <>
                {e2ee.status === 'locked' ? t('dm.e2eeLocked') : t('dm.e2eeOff')}{' '}
                <Link to="/account?tab=security" className="link" onClick={onClose}>
                  {t('dm.e2eeSetupLink')}
                </Link>
              </>
            )}
          </p>
        </fieldset>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary" disabled={busy || picked.length === 0}>
            {group ? t('dm.createGroup') : t('dm.startMessage')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AddPeopleModal({ dm, onClose }: { dm: Dm; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [picked, setPicked] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const room = MAX_GROUP_MEMBERS - dm.participants.length;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.post(`/api/dms/${dm.id}/participants`, { memberIds: picked.map((p) => p.id) });
      await qc.invalidateQueries({ queryKey: ['dms'] });
      await qc.invalidateQueries({ queryKey: ['dm', dm.id] });
      onClose();
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <Modal title={t('dm.addPeople')} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <p className="muted small">{t('dm.limit', { count: MAX_GROUP_MEMBERS })}</p>
        <PeoplePicker exclude={dm.participants.map((p) => p.id)} picked={picked} onChange={setPicked} max={room} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary" disabled={picked.length === 0}>
            {t('dm.addPeople')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// details panel: people, group management, blocking
// ---------------------------------------------------------------------------

function InfoPanel({ dm, meId, open, hidden, onClosed, crypto }: { dm: Dm; meId: string; open: boolean; hidden: boolean; onClosed: () => void; crypto: ConversationCrypto | null }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(dm.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState<ReportSubject | null>(null);
  const [reported, setReported] = useState(false);
  const isGroup = dm.type === 'group_dm';
  const isOwner = dm.ownerId === meId;
  const other = dm.participants.find((p) => p.id !== meId);
  const blocksQ = useQuery({ queryKey: ['blocks'], queryFn: () => api.get<{ blocked: Person[] }>('/api/me/blocks'), enabled: !isGroup });
  const blocked = !!other && !!blocksQ.data?.blocked.some((b) => b.id === other.id);
  useEffect(() => setName(dm.name ?? ''), [dm.id, dm.name]);

  const run = async (fn: () => Promise<unknown>, done?: () => void) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['dms'] });
      await qc.invalidateQueries({ queryKey: ['dm', dm.id] });
      await qc.invalidateQueries({ queryKey: ['blocks'] });
      done?.();
    } catch (e) {
      setError(errText(e));
    }
  };

  return (
    <aside className={`members dm-info${open ? ' open' : ''}${hidden ? ' hidden-by-panel' : ''}`} aria-label={t('dm.info')}>
      {error && <Alert>{error}</Alert>}
      <h2>
        {t('dm.people')} — {dm.participants.length}
      </h2>
      {dm.participants.map((p) => (
        <div key={p.id} className="member" style={{ width: '100%' }}>
          <span className="avatar sm" aria-hidden>
            {initial(p.displayName)}
          </span>
          <span className="nm">
            {p.displayName}
            {p.id === dm.ownerId && <span title={t('dm.owner')}> 👑</span>}
            <span className="muted small ltr" style={{ display: 'block' }}>
              @{p.username}
            </span>
          </span>
          {isGroup && isOwner && p.id !== meId && (
            <button
              className="small ghost"
              aria-label={t('dm.remove', { name: p.displayName })}
              title={t('dm.remove', { name: p.displayName })}
              onClick={() => window.confirm(t('dm.confirmRemove', { name: p.displayName })) && void run(() => api.del(`/api/dms/${dm.id}/participants/${p.id}`))}
            >
              ✕
            </button>
          )}
        </div>
      ))}

      {isGroup && isOwner && (
        <div className="stack" style={{ marginBlockStart: '.8rem' }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.patch(`/api/dms/${dm.id}`, { name }));
            }}
          >
            <Field label={t('dm.rename')}>{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={t('dm.renamePlaceholder')} />}</Field>
            <button className="small" disabled={name.trim() === (dm.name ?? '')}>
              {t('common.save')}
            </button>
          </form>
          {dm.participants.length < MAX_GROUP_MEMBERS && (
            <button className="small" onClick={() => setAdding(true)}>
              ＋ {t('dm.addPeople')}
            </button>
          )}
        </div>
      )}

      <div className="stack" style={{ marginBlockStart: '1rem' }}>
        {isGroup ? (
          <button
            className="small danger"
            onClick={() => window.confirm(t('dm.confirmLeave')) && void run(() => api.post(`/api/dms/${dm.id}/leave`), onClosed)}
          >
            {t('dm.leave')}
          </button>
        ) : (
          <>
            <button className="small" onClick={() => void run(() => api.post(`/api/dms/${dm.id}/hide`), onClosed)}>
              {t('dm.close')}
            </button>
            {other &&
              (blocked ? (
                <>
                  <p className="muted small">{t('dm.blockedNote')}</p>
                  <button className="small" onClick={() => void run(() => api.del(`/api/me/blocks/${other.id}`))}>
                    {t('dm.unblock', { name: other.displayName })}
                  </button>
                </>
              ) : (
                <button
                  className="small danger"
                  onClick={() => window.confirm(t('dm.confirmBlock', { name: other.displayName })) && void run(() => api.put(`/api/me/blocks/${other.id}`))}
                >
                  {t('dm.block', { name: other.displayName })}
                </button>
              ))}
            {other && (
              <button className="small danger-text ghost" onClick={() => setReporting({ type: 'user', user: { id: other.id, displayName: other.displayName, username: other.username }, serverId: null })}>
                ⚑&#xFE0E; {t('chat.reportPerson', { name: other.displayName })}
              </button>
            )}
          </>
        )}
      </div>
      {dm.encryptionMode === 'e2ee' ? (
        <SafetyNumbers dm={dm} meId={meId} crypto={crypto} />
      ) : (
        <p className="muted small" style={{ marginBlockStart: '1rem' }}>
          🔒 {t('dm.encryptionServer')}
        </p>
      )}
      {adding && <AddPeopleModal dm={dm} onClose={() => setAdding(false)} />}
      {reported && <Alert kind="ok">{t('chat.reportSent')}</Alert>}
      {reporting && <ReportDialog subject={reporting} onClose={() => setReporting(null)} onDone={() => setReported(true)} />}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------

export function DmView({ mode }: { mode?: 'friends' } = {}) {
  const { channelId } = useParams();
  const { t } = useTranslation();
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { socket } = useSocket();
  const { setNavOpen } = useNav();
  const dmsQ = useDms();
  const incoming = useFriends().data?.incoming.length ?? 0;
  const voice = useVoice();
  const call = useRoom(mode === 'friends' ? undefined : channelId);
  const [creating, setCreating] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [panel, setPanel] = useState<null | 'search'>(null);
  const [jump, setJump] = useState<JumpRequest | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const noop = useRef(() => {}).current;

  const dms = dmsQ.data?.dms ?? [];
  const detailQ = useQuery({
    queryKey: ['dm', channelId],
    queryFn: () => api.get<Dm>(`/api/dms/${channelId}`),
    enabled: !!channelId && mode !== 'friends',
    retry: false,
  });
  const active = detailQ.data;
  const enc = useConversationCrypto(active, user?.id);
  const e2eeErr = useE2eeErrorText();
  const namesOf = (ids: string[]) => ids.map((id) => active?.participants.find((p) => p.id === id)?.displayName ?? '…').join(', ');

  // listen to the open conversation (the server only lets participants in)
  useEffect(() => {
    if (!socket || !channelId || mode === 'friends') return;
    const subscribe = () => socket.emit('channel.subscribe', { channelId });
    if (socket.connected) subscribe();
    socket.on('connect', subscribe);
    const onGone = (p: { channelId: string }) => p.channelId === channelId && nav('/dm', { replace: true });
    socket.on('channel.unsubscribed', onGone);
    return () => {
      socket.off('connect', subscribe);
      socket.off('channel.unsubscribed', onGone);
      socket.emit('channel.unsubscribe', { channelId });
    };
  }, [socket, channelId, nav]);

  // the open conversation always appears in the list (a freshly opened one is hidden until its first message)
  const listed = useMemo(() => (active && !dms.some((d) => d.id === active.id) ? [active, ...dms] : dms), [dms, active]);
  const members = useMemo(() => (active ? dmMembers(active) : []), [active]);
  const channel = useMemo(() => (active && user ? dmChannel(active, user.id) : null), [active, user]);

  if (!user) return null;
  if (channelId && mode !== 'friends' && detailQ.isError) {
    const gone = detailQ.error instanceof ApiError && (detailQ.error.status === 404 || detailQ.error.status === 403);
    return gone ? <Navigate to="/dm" replace /> : <div className="empty">{t('errors.generic')}</div>;
  }

  return (
    <>
      <aside className="sidebar" aria-label={t('dm.title')}>
        <div className="sidebar-head">
          <span className="title gold-text">{t('dm.title')}</span>
          <button className="small" onClick={() => setCreating(true)} aria-label={t('dm.new')} title={t('dm.new')}>
            ＋
          </button>
        </div>
        <div className="dm-tabs" role="tablist">
          <Link role="tab" aria-selected={mode !== 'friends'} className={mode !== 'friends' ? 'active' : ''} to="/dm">
            {t('dm.messagesTab')}
          </Link>
          <Link role="tab" aria-selected={mode === 'friends'} className={mode === 'friends' ? 'active' : ''} to="/dm/friends" onClick={() => setNavOpen(false)}>
            {t('friends.title')}
            {incoming > 0 && <span className="badge-count">{incoming}</span>}
          </Link>
        </div>
        <div className="channel-list" tabIndex={0}>
          {listed.length === 0 && <p className="muted small" style={{ padding: '.8rem' }}>{t('dm.empty')}</p>}
          {listed.map((d) => {
            const isActive = d.id === channelId;
            const title = dmTitle(d, user.id);
            return (
              <button
                key={d.id}
                className={`channel dm-item${isActive ? ' active' : ''}${!isActive && d.unread > 0 ? ' unread' : ''}`}
                onClick={() => {
                  nav(`/dm/${d.id}`);
                  setNavOpen(false);
                }}
                aria-current={isActive ? 'page' : undefined}
              >
                <span className="avatar sm" aria-hidden>
                  {d.type === 'group_dm' ? '👥' : initial(title)}
                </span>
                <span className="name">{title}</span>
                {!isActive && d.unread > 0 && (
                  <span className="badge-count" aria-label={t('dm.unreadCount', { count: d.unread })}>
                    {d.unread > 99 ? '99+' : d.unread}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </aside>

      <main className="main" id="main" tabIndex={-1}>
        {mode === 'friends' ? (
          <FriendsPanel />
        ) : active && channel ? (
          <ChatView
            key={active.id}
            serverId={null}
            dm={active.type}
            channel={channel}
            me={user}
            members={members}
            onMenu={() => setNavOpen(true)}
            onMembers={() => {
              setPanel(null);
              setInfoOpen((v) => !v);
            }}
            onSearch={enc.encrypted ? undefined : () => setPanel((p) => (p === 'search' ? null : 'search'))}
            onOpenThread={noop}
            headExtra={
              voice.enabled ? (
                <JoinButton
                  target={{ channelId: active.id, title: channel.name, serverId: null, kind: 'dm' }}
                  label={(call.data?.participants.length ?? 0) > 0 ? t('voice.joinCall', { count: call.data!.participants.length }) : `📞 ${t('voice.call')}`}
                />
              ) : null
            }
            banner={
              enc.changed.length > 0 ? (
                <div className="e2ee-bar" role="alert">
                  <span className="grow">⚠ {t('e2ee.keyChanged', { names: namesOf(enc.changed) })}</span>
                  <button className="small" onClick={() => setInfoOpen(true)}>
                    {t('e2ee.safety.compare')}
                  </button>
                  <button className="small" onClick={() => enc.changed.forEach(enc.accept)}>
                    {t('e2ee.keyChangedOk')}
                  </button>
                </div>
              ) : voice.current?.channelId === active.id ? (
                <VoiceStage channelId={active.id} compact />
              ) : (call.data?.participants.length ?? 0) > 0 ? (
                <div className="call-banner">
                  <span>{t('voice.callInProgress')}</span>
                  <PeopleInRoom people={call.data!.participants} />
                </div>
              ) : null
            }
            jump={jump && jump.messageId ? jump : null}
            onJumpDone={() => setJump(null)}
            encrypted={enc.encrypted}
            crypto={enc.crypto}
            composerSlot={
              enc.encrypted && !enc.crypto ? (
                <div className="e2ee-bar" role="status">
                  <span className="grow">🔒 {enc.status === 'loading' ? t('common.loading') : t('e2ee.lockedConversation')}</span>
                  {enc.status === 'locked' && (
                    <button className="primary small" onClick={() => setUnlocking(true)}>
                      {t('e2ee.unlock')}
                    </button>
                  )}
                  {enc.status === 'off' && (
                    <Link className="btn small" to="/account?tab=security">
                      {t('dm.e2eeSetupLink')}
                    </Link>
                  )}
                </div>
              ) : enc.problem ? (
                <div className="e2ee-bar" role="alert">
                  <span className="grow">⚠ {e2eeErr(enc.problem, namesOf)}</span>
                </div>
              ) : undefined
            }
          />
        ) : (
          <div className="empty">
            <div>
              <h1 className="big gold-text">{t('dm.title')}</h1>
              <p>{t('dm.none')}</p>
              <button className="primary" onClick={() => setCreating(true)}>
                {t('dm.new')}
              </button>
            </div>
          </div>
        )}
      </main>

      {mode !== 'friends' && panel === 'search' && active && channel && (
        <SearchPanel
          dmId={active.id}
          channels={[channel]}
          activeChannelId={active.id}
          onClose={() => setPanel(null)}
          onJump={(hit: SearchHit) => setJump({ messageId: hit.id, nonce: Date.now() })}
        />
      )}
      {mode !== 'friends' && active && <InfoPanel dm={active} meId={user.id} open={infoOpen} hidden={panel === 'search'} onClosed={() => nav('/dm', { replace: true })} crypto={enc.crypto} />}
      {unlocking && <UnlockModal onClose={() => setUnlocking(false)} />}

      {creating && (
        <NewDmModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            void qc.invalidateQueries({ queryKey: ['dm', id] });
            nav(`/dm/${id}`);
          }}
        />
      )}
    </>
  );
}
