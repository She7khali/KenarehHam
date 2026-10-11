import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Permission, has } from '@kenareham/shared';
import { api, type Invite, type Member, type Msg, type ServerDetail, type ServerSummary, type User } from '../api';
import { useAuth } from '../auth';
import { Alert, CopyButton, Field, Modal, TextField, useErrorText } from '../components/ui';
import { parseRich, plainText } from './rich';
import { useFriends } from './useFriends';

export const inviteLink = (code: string) => `${location.origin}/join/${code}`;

/** Accepts a bare code or a full invite link. */
export const parseInviteCode = (input: string): string => {
  const t = input.trim().replace(/[#?].*$/, '').replace(/\/+$/, '');
  return t.split('/').pop() ?? '';
};

// ---------------------------------------------------------------------------

export function CreateJoinModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [tab, setTab] = useState<'join' | 'create'>('join');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const join = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.post<{ serverId: string }>(`/api/invites/${encodeURIComponent(parseInviteCode(code))}/join`);
      await qc.invalidateQueries({ queryKey: ['servers'] });
      onClose();
      nav(`/s/${r.serverId}`);
    });
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.post<{ server: ServerSummary }>('/api/servers', { name, description });
      await qc.invalidateQueries({ queryKey: ['servers'] });
      onClose();
      nav(`/s/${r.server.id}`);
    });
  };

  return (
    <Modal title={t('chat.addServer')} onClose={onClose}>
      <div className="tabs">
        <button className={tab === 'join' ? 'active' : ''} onClick={() => setTab('join')}>
          {t('chat.joinTab')}
        </button>
        <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>
          {t('chat.createTab')}
        </button>
      </div>
      {error && <Alert>{error}</Alert>}
      {tab === 'join' ? (
        <form onSubmit={join}>
          <p className="muted">{t('chat.joinHelp')}</p>
          <TextField label={t('chat.inviteCode')} value={code} onChange={setCode} ltr required autoFocus />
          <button className="primary" disabled={busy || !code.trim()}>
            {t('chat.join')}
          </button>
        </form>
      ) : user?.canCreateServers ? (
        <form onSubmit={create}>
          <TextField label={t('chat.serverName')} value={name} onChange={setName} required maxLength={50} autoFocus />
          <TextField label={t('chat.serverDescription')} value={description} onChange={setDescription} maxLength={200} />
          <button className="primary" disabled={busy || name.trim().length < 2}>
            {t('chat.create')}
          </button>
        </form>
      ) : (
        <Alert kind="ok">{t('chat.cannotCreate')}</Alert>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------

export function InviteForm({ serverId, onCreated }: { serverId: string; onCreated?: (i: Invite) => void }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [hours, setHours] = useState<number | null>(168);
  const [maxUses, setMaxUses] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Invite | null>(null);

  const make = async () => {
    setError(null);
    try {
      const inv = await api.post<Invite>(`/api/servers/${serverId}/invites`, { maxUses, expiresInHours: hours });
      setCreated(inv);
      onCreated?.(inv);
    } catch (e) {
      setError(errText(e));
    }
  };
  const opt = (v: number | null) => (v === null ? '' : String(v));
  return (
    <div className="stack">
      {error && <Alert>{error}</Alert>}
      <div className="row">
        <Field label={t('chat.inviteExpires')}>
          {(id) => (
            <select id={id} value={opt(hours)} onChange={(e) => setHours(e.target.value ? Number(e.target.value) : null)}>
              <option value="1">{t('chat.hours', { n: 1 })}</option>
              <option value="24">{t('chat.hours', { n: 24 })}</option>
              <option value="168">{t('chat.days', { n: 7 })}</option>
              <option value="720">{t('chat.days', { n: 30 })}</option>
              <option value="">{t('common.never')}</option>
            </select>
          )}
        </Field>
        <Field label={t('chat.inviteMaxUses')}>
          {(id) => (
            <select id={id} value={opt(maxUses)} onChange={(e) => setMaxUses(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t('chat.unlimited')}</option>
              <option value="1">1</option>
              <option value="5">5</option>
              <option value="25">25</option>
              <option value="100">100</option>
            </select>
          )}
        </Field>
      </div>
      <button className="primary" onClick={() => void make()}>
        {t('chat.createInvite')}
      </button>
      {created && (
        <div className="card" style={{ borderStyle: 'dashed' }}>
          <p className="muted small">{t('chat.shareInvite')}</p>
          <div className="row">
            <code className="codebox">{inviteLink(created.code)}</code>
            <CopyButton text={inviteLink(created.code)} />
          </div>
        </div>
      )}
    </div>
  );
}

export function InviteModal({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal title={t('chat.invite')} onClose={onClose}>
      <InviteForm serverId={serverId} />
    </Modal>
  );
}

// ---------------------------------------------------------------------------

export function CreateChannelModal({ serverId, detail, parentId, onClose }: { serverId: string; detail: ServerDetail; parentId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [name, setName] = useState('');
  const [type, setType] = useState<'text' | 'voice' | 'category'>('text');
  const [parent, setParent] = useState<string>(parentId ?? '');
  const [error, setError] = useState<string | null>(null);
  const categories = detail.channels.filter((c) => c.type === 'category');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.post(`/api/servers/${serverId}/channels`, { name, type, parentId: type === 'category' ? null : parent || null });
      await qc.invalidateQueries({ queryKey: ['server', serverId] });
      onClose();
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <Modal title={t('chat.createChannel')} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <Field label={t('chat.channelType')}>
          {(id) => (
            <select id={id} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              <option value="text">{t('chat.typeText')}</option>
              <option value="voice">{t('chat.typeVoice')}</option>
              <option value="category">{t('chat.typeCategory')}</option>
            </select>
          )}
        </Field>
        <TextField label={t('chat.channelName')} value={name} onChange={setName} required maxLength={50} autoFocus />
        {type !== 'category' && (
          <Field label={t('chat.category')}>
            {(id) => (
              <select id={id} value={parent} onChange={(e) => setParent(e.target.value)}>
                <option value="">{t('common.none')}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {type === 'voice' && <p className="muted small">{t('chat.voiceSoon')}</p>}
        <button className="primary" disabled={!name.trim()}>
          {t('chat.create')}
        </button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

export function MemberModal({ serverId, detail, member, me, onClose }: { serverId: string; detail: ServerDetail; member: Member; me: User; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const errText = useErrorText();
  const friendsQ = useFriends();
  const fd = friendsQ.data;
  const rel = fd?.friends.some((p) => p.id === member.userId) ? 'friends' : fd?.outgoing.some((p) => p.id === member.userId) ? 'pending_out' : fd?.incoming.some((p) => p.id === member.userId) ? 'pending_in' : 'none';
  const canMessage = fd ? !fd.dmRequiresFriends || rel === 'friends' : false;
  const perms = BigInt(detail.me.permissions);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<string[]>(member.roleIds);
  const isMe = member.userId === me.id;
  const myTop = detail.me.highestPosition;
  const memberTop = Math.max(0, ...detail.roles.filter((r) => member.roleIds.includes(r.id)).map((r) => r.position));
  const outranks = detail.me.isOwner || (!member.isOwner && memberTop < myTop);
  const assignable = detail.roles.filter((r) => !r.isEveryone && (detail.me.isOwner || r.position < myTop));
  const canRoles = has(perms, Permission.ManageRoles) && (outranks || isMe) && !(member.isOwner && !detail.me.isOwner);

  const run = async (fn: () => Promise<unknown>, close = false) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['members', serverId] });
      await qc.invalidateQueries({ queryKey: ['server', serverId] });
      if (close) onClose();
    } catch (e) {
      setError(errText(e));
    }
  };

  return (
    <Modal title={member.nickname ?? member.displayName} onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      <p className="muted small ltr">@{member.username}</p>
      {!isMe && !canMessage && friendsQ.data && (
        <div className="row">
          {rel === 'pending_out' ? (
            <span className="badge">{t('friends.requested')}</span>
          ) : (
            <button
              className="primary small"
              onClick={() =>
                void run(async () => {
                  await api.post(rel === 'pending_in' ? `/api/friends/requests/${member.userId}/accept` : '/api/friends/requests', { userId: member.userId });
                  await qc.invalidateQueries({ queryKey: ['friends'] });
                })
              }
            >
              {rel === 'pending_in' ? t('friends.accept') : t('friends.add')}
            </button>
          )}
          <span className="muted small">{t('friends.needFirst')}</span>
        </div>
      )}
      {!isMe && canMessage && (
        <button
          className="primary small"
          onClick={async () => {
            setError(null);
            try {
              const dm = await api.post<{ id: string }>('/api/dms', { userId: member.userId });
              await qc.invalidateQueries({ queryKey: ['dms'] });
              onClose();
              nav(`/dm/${dm.id}`);
            } catch (e) {
              setError(errText(e));
            }
          }}
        >
          ✉&#xFE0E; {t('dm.message')}
        </button>
      )}
      {assignable.length > 0 && (
        <div>
          <h3>{t('chat.roles')}</h3>
          <div className="stack">
            {assignable.map((r) => (
              <label key={r.id} className="switch">
                <input
                  type="checkbox"
                  checked={picked.includes(r.id)}
                  disabled={!canRoles}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))}
                />
                <span>
                  <span className="role-dot" style={{ background: r.color ?? undefined }} />
                  {r.name}
                </span>
              </label>
            ))}
          </div>
          {canRoles && (
            <button className="primary small" style={{ marginBlockStart: '.6rem' }} onClick={() => void run(() => api.put(`/api/servers/${serverId}/members/${member.userId}/roles`, { roleIds: picked }))}>
              {t('common.save')}
            </button>
          )}
        </div>
      )}
      {!isMe && !member.isOwner && outranks && (has(perms, Permission.KickMembers) || has(perms, Permission.BanMembers)) && (
        <div className="stack" style={{ marginBlockStart: '1rem' }}>
          <h3>{t('chat.moderation')}</h3>
          {has(perms, Permission.KickMembers) && (
            <button className="danger" onClick={() => window.confirm(t('common.confirm')) && void run(() => api.post(`/api/servers/${serverId}/members/${member.userId}/kick`), true)}>
              {t('chat.kick')}
            </button>
          )}
          {has(perms, Permission.BanMembers) && (
            <div className="row">
              <input className="grow" placeholder={t('chat.banReason')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
              <button className="danger" onClick={() => window.confirm(t('common.confirm')) && void run(() => api.post(`/api/servers/${serverId}/members/${member.userId}/ban`, { reason }), true)}>
                {t('chat.ban')}
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function useInvites(serverId: string, enabled: boolean) {
  return useQuery({ queryKey: ['invites', serverId], queryFn: () => api.get<{ invites: Invite[] }>(`/api/servers/${serverId}/invites`), enabled });
}

// ---------------------------------------------------------------------------

/** Report a message: only that message (and your reason) goes to the platform administrators. */
export function ReportModal({ message, onClose, onDone }: { message: Msg; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/messages/${message.id}/report`, { reason });
      onDone();
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('report.title')} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <p className="muted small">{t('report.privacy')}</p>
        <blockquote className="reply-quote" style={{ display: 'block', margin: '.5rem 0 1rem' }}>
          <strong>{message.author.displayName}</strong>: <span className="muted">{plainText(parseRich(message.content)).slice(0, 200) || t('chat.attachment')}</span>
        </blockquote>
        <Field label={t('report.reason')}>
          {(id) => <textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={t('report.reasonHint')} autoFocus />}
        </Field>
        <button className="danger" disabled={busy}>
          {t('report.submit')}
        </button>
      </form>
    </Modal>
  );
}
