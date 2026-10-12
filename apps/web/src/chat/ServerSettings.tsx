import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CHANNEL_PERMS, PERMISSION_GROUPS, Permission, has, permsToString, type PermissionName } from '@kenareham/shared';
import { api, type Channel, type Invite, type Member, type Role, type ServerDetail } from '../api';
import { Alert, CopyButton, TextField, fmtDate, useErrorText } from '../components/ui';
import { useDialog } from '../components/useDialog';
import { InviteForm, inviteLink } from './Modals';
import { ModReportsTab } from './ModReports';
import { TransferServerDialog } from './TransferServer';

type Tab = 'overview' | 'roles' | 'channels' | 'invites' | 'bans' | 'reports';

export function ServerSettings({ serverId, detail, members, onClose }: { serverId: string; detail: ServerDetail; members: Member[]; onClose: () => void }) {
  const { t } = useTranslation();
  const perms = BigInt(detail.me.permissions);
  const can = (p: bigint) => has(perms, p);
  const tabs: Tab[] = [
    ...(can(Permission.ManageServer) ? (['overview'] as Tab[]) : []),
    ...(can(Permission.ManageRoles) ? (['roles'] as Tab[]) : []),
    ...(can(Permission.ManageChannels) ? (['channels'] as Tab[]) : []),
    ...(can(Permission.ManageServer) || can(Permission.CreateInvite) ? (['invites'] as Tab[]) : []),
    ...(can(Permission.BanMembers) ? (['bans'] as Tab[]) : []),
    ...(can(Permission.ManageMessages) ? (['reports'] as Tab[]) : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'overview');

  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="card modal wide" role="dialog" aria-modal="true" aria-label={t('chat.settings')} tabIndex={-1}>
        <div className="row between">
          <h2>
            {detail.server.name} · {t('chat.settings')}
          </h2>
          <button onClick={onClose}>{t('common.close')}</button>
        </div>
        <div className="tabs" role="tablist">
          {tabs.map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
              {t(`settings.tab.${k}`)}
            </button>
          ))}
        </div>
        {tab === 'overview' && <OverviewTab serverId={serverId} detail={detail} members={members} onClose={onClose} />}
        {tab === 'roles' && <RolesTab serverId={serverId} detail={detail} />}
        {tab === 'channels' && <ChannelsTab serverId={serverId} detail={detail} members={members} />}
        {tab === 'invites' && <InvitesTab serverId={serverId} canManage={can(Permission.ManageServer)} />}
        {tab === 'bans' && <BansTab serverId={serverId} />}
        {tab === 'reports' && <ModReportsTab serverId={serverId} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function OverviewTab({ serverId, detail, members, onClose }: { serverId: string; detail: ServerDetail; members: Member[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const errText = useErrorText();
  const [name, setName] = useState(detail.server.name);
  const [description, setDescription] = useState(detail.server.description);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [transferring, setTransferring] = useState(false);
  const platformMax = detail.platformRetentionMaxDays;
  const [retention, setRetention] = useState<string>(detail.server.retentionDays ? String(detail.server.retentionDays) : '');
  const presets = [7, 30, 90, 180, 365, 730].filter((d) => platformMax === null || d <= platformMax);

  return (
    <div className="stack">
      {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.patch(`/api/servers/${serverId}`, { name, description });
            await qc.invalidateQueries({ queryKey: ['server', serverId] });
            await qc.invalidateQueries({ queryKey: ['servers'] });
            setMsg({ ok: true, text: t('account.saved') });
          } catch (err) {
            setMsg({ ok: false, text: errText(err) });
          }
        }}
      >
        <TextField label={t('chat.serverName')} value={name} onChange={setName} maxLength={50} required />
        <TextField label={t('chat.serverDescription')} value={description} onChange={setDescription} maxLength={200} />
        <button className="primary">{t('common.save')}</button>
      </form>
      <div className="card stack">
        <h3>{t('settings.retention')}</h3>
        <p className="muted small">{t('settings.retentionHelp')}</p>
        {platformMax !== null && <Alert>{t('settings.retentionPlatform', { n: platformMax })}</Alert>}
        <div className="row">
          <select value={retention} onChange={(e) => setRetention(e.target.value)} aria-label={t('settings.retention')} style={{ maxWidth: 240 }}>
            {platformMax === null && <option value="">{t('settings.keepForever')}</option>}
            {presets.map((d) => (
              <option key={d} value={d}>
                {t('settings.deleteAfter', { n: d })}
              </option>
            ))}
            {retention && !presets.includes(Number(retention)) && <option value={retention}>{t('settings.deleteAfter', { n: retention })}</option>}
          </select>
          <button
            className="primary small"
            onClick={async () => {
              try {
                await api.patch(`/api/servers/${serverId}`, { retentionDays: retention === '' ? null : Number(retention) });
                await qc.invalidateQueries({ queryKey: ['server', serverId] });
                setMsg({ ok: true, text: t('account.saved') });
              } catch (err) {
                setMsg({ ok: false, text: errText(err) });
              }
            }}
          >
            {t('common.save')}
          </button>
        </div>
        {detail.server.scanRequired && <p className="small muted">🛡 {t('settings.scanRequired')}</p>}
      </div>
      {detail.me.isOwner && (
        <div className="card stack">
          <h3>{t('settings.transfer')}</h3>
          <p className="muted small">{t('settings.transferHelp')}</p>
          <div className="row">
            <button className="danger" onClick={() => setTransferring(true)}>
              {t('settings.transferButton')}
            </button>
          </div>
          {transferring && (
            <TransferServerDialog
              serverId={serverId}
              serverName={detail.server.name}
              members={members.filter((m) => !m.isOwner).map((m) => ({ id: m.userId, username: m.username, displayName: m.displayName }))}
              onClose={() => setTransferring(false)}
              onDone={async () => {
                setTransferring(false);
                await qc.invalidateQueries({ queryKey: ['server', serverId] });
                await qc.invalidateQueries({ queryKey: ['members', serverId] });
                await qc.invalidateQueries({ queryKey: ['servers'] });
                onClose();
              }}
            />
          )}
        </div>
      )}
      {detail.me.isOwner && (
        <div className="card" style={{ borderColor: 'color-mix(in srgb, var(--danger) 40%, var(--border))' }}>
          <h3>{t('settings.deleteServer')}</h3>
          <p className="muted small">{t('settings.deleteHelp', { name: detail.server.name })}</p>
          <div className="row">
            <input className="grow" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label={t('chat.serverName')} />
            <button
              className="danger"
              disabled={confirm !== detail.server.name}
              onClick={async () => {
                try {
                  await api.del(`/api/servers/${serverId}`, { confirmName: confirm });
                  await qc.invalidateQueries({ queryKey: ['servers'] });
                  onClose();
                  nav('/');
                } catch (err) {
                  setMsg({ ok: false, text: errText(err) });
                }
              }}
            >
              {t('settings.deleteServer')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// roles
// ---------------------------------------------------------------------------

function PermissionEditor({ value, onChange, disabled, allowed }: { value: bigint; onChange: (v: bigint) => void; disabled?: boolean; allowed: bigint }) {
  const { t } = useTranslation();
  return (
    <div className="stack">
      {PERMISSION_GROUPS.map((g) => (
        <div key={g.id}>
          <h3>{t(`perm.group.${g.id}`)}</h3>
          <div className="perm-grid">
            {g.perms.map((name) => {
              const bit = Permission[name];
              // you can only hand out what you hold yourself (Administrator holds everything)
              const grantable = has(allowed, Permission.Administrator) || has(allowed, bit);
              return (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={has(value, bit)}
                    disabled={disabled || (!has(value, bit) && !grantable)}
                    onChange={(e) => onChange(e.target.checked ? value | bit : value & ~bit)}
                  />
                  {t(`perm.${name}`)}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function RolesTab({ serverId, detail }: { serverId: string; detail: ServerDetail }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const myPerms = BigInt(detail.me.permissions);
  const myTop = detail.me.highestPosition;
  const [selected, setSelected] = useState<string>(detail.roles[0]?.id ?? '');
  const role = detail.roles.find((r) => r.id === selected) ?? detail.roles[0];
  const [name, setName] = useState(role?.name ?? '');
  const [color, setColor] = useState(role?.color ?? '#d4af37');
  const [perms, setPerms] = useState(BigInt(role?.permissions ?? '0'));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!role) return;
    setName(role.name);
    setColor(role.color ?? '#d4af37');
    setPerms(BigInt(role.permissions));
    setMsg(null);
  }, [role?.id, role?.permissions, role?.name, role?.color]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => qc.invalidateQueries({ queryKey: ['server', serverId] });
  const guard = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try {
      await fn();
      await refresh();
      if (ok) setMsg({ ok: true, text: ok });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    }
  };

  const ranked = detail.roles.filter((r) => !r.isEveryone); // most senior first
  const editable = !!role && (role.isEveryone || detail.me.isOwner || role.position < myTop);
  const move = (id: string, dir: -1 | 1) => {
    const ids = ranked.map((r) => r.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void guard(() => api.put(`/api/servers/${serverId}/roles/order`, { roleIds: ids }));
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 240px) 1fr', gap: '1rem' }}>
      <div className="stack">
        <button
          className="primary small"
          onClick={() =>
            void guard(async () => {
              const r = await api.post<Role>(`/api/servers/${serverId}/roles`, { name: t('settings.newRole'), color: '#d4af37', permissions: '0' });
              setSelected(r.id);
            })
          }
        >
          + {t('settings.newRole')}
        </button>
        {detail.roles.map((r) => (
          <div key={r.id} className="row" style={{ flexWrap: 'nowrap' }}>
            <button className={`channel${r.id === role?.id ? ' active' : ''}`} onClick={() => setSelected(r.id)} style={{ flex: 1 }}>
              <span className="role-dot" style={{ background: r.color ?? undefined }} />
              <span className="name">{r.name}</span>
            </button>
            {!r.isEveryone && (detail.me.isOwner || r.position < myTop) && (
              <>
                <button className="ghost small" onClick={() => move(r.id, -1)} aria-label={t('settings.moveUp')} disabled={ranked[0]?.id === r.id}>
                  ↑
                </button>
                <button className="ghost small" onClick={() => move(r.id, 1)} aria-label={t('settings.moveDown')} disabled={ranked[ranked.length - 1]?.id === r.id}>
                  ↓
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {role && (
        <div className="stack">
          {msg && <Alert kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Alert>}
          {!editable && <Alert>{t('settings.roleLocked')}</Alert>}
          {!role.isEveryone && (
            <div className="row">
              <div className="grow">
                <TextField label={t('settings.roleName')} value={name} onChange={setName} maxLength={32} />
              </div>
              <div style={{ width: 90 }}>
                <label className="small muted" htmlFor="role-color">
                  {t('settings.roleColor')}
                </label>
                <input id="role-color" type="color" value={color} onChange={(e) => setColor(e.target.value)} disabled={!editable} />
              </div>
            </div>
          )}
          {role.isEveryone && <p className="muted small">{t('settings.everyoneHelp')}</p>}
          <PermissionEditor value={perms} onChange={setPerms} disabled={!editable} allowed={myPerms} />
          <div className="row">
            <button
              className="primary"
              disabled={!editable}
              onClick={() => void guard(() => api.patch(`/api/servers/${serverId}/roles/${role.id}`, { ...(role.isEveryone ? {} : { name, color }), permissions: permsToString(perms) }), t('account.saved'))}
            >
              {t('common.save')}
            </button>
            {!role.isEveryone && (
              <button
                className="danger"
                disabled={!editable}
                onClick={() => window.confirm(t('common.confirm')) && void guard(async () => { await api.del(`/api/servers/${serverId}/roles/${role.id}`); setSelected(detail.roles[0]?.id ?? ''); })}
              >
                {t('settings.deleteRole')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// channels & per-channel permission overwrites
// ---------------------------------------------------------------------------

type Tri = 'inherit' | 'allow' | 'deny';

interface Overwrite {
  targetType: 'role' | 'member';
  targetId: string;
  allow: string;
  deny: string;
}

function ChannelsTab({ serverId, detail, members }: { serverId: string; detail: ServerDetail; members: Member[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errText = useErrorText();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chans = detail.channels;
  // same grouping as the sidebar: loose channels first, then each category followed by its children
  const byPosition = (a: Channel, b: Channel) => a.position - b.position;
  const ordered = [
    ...chans.filter((c) => c.type !== 'category' && !c.parentId).sort(byPosition).map((c) => ({ c, depth: 0 })),
    ...chans
      .filter((c) => c.type === 'category')
      .sort(byPosition)
      .flatMap((cat) => [{ c: cat, depth: 0 }, ...chans.filter((x) => x.parentId === cat.id).sort(byPosition).map((c) => ({ c, depth: 1 }))]),
  ];
  const refresh = () => qc.invalidateQueries({ queryKey: ['server', serverId] });
  const current = chans.find((c) => c.id === selected);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 240px) 1fr', gap: '1rem' }}>
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        {ordered.map(({ c, depth }) => (
          <button
            key={c.id}
            className={`channel${c.id === selected ? ' active' : ''}`}
            style={depth ? { paddingInlineStart: '1.6rem' } : undefined}
            onClick={() => setSelected(c.id)}
          >
            <span className="hash">{c.type === 'category' ? '▾' : c.type === 'voice' ? '🔊' : '#'}</span>
            <span className="name">{c.name}</span>
          </button>
        ))}
      </div>
      {current ? (
        <ChannelEditor key={current.id} channel={current} detail={detail} members={members} onChanged={refresh} onDeleted={() => { setSelected(null); void refresh(); }} setError={(e) => setError(e ? errText(e) : null)} />
      ) : (
        <p className="muted">{t('settings.pickChannel')}</p>
      )}
    </div>
  );
}

function ChannelEditor({ channel, detail, members, onChanged, onDeleted, setError }: { channel: Channel; detail: ServerDetail; members: Member[]; onChanged: () => void; onDeleted: () => void; setError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic);
  const ow = useQuery({ queryKey: ['overwrites', channel.id], queryFn: () => api.get<{ overwrites: Overwrite[] }>(`/api/channels/${channel.id}/overwrites`) });
  const [adding, setAdding] = useState('');

  const guard = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChanged();
      await ow.refetch();
    } catch (e) {
      setError(e);
    }
  };

  const parent = channel.parentId ? detail.channels.find((c) => c.id === channel.parentId) : undefined;
  const rows = ow.data?.overwrites ?? [];
  const nameOf = (o: Overwrite) =>
    o.targetType === 'role' ? (detail.roles.find((r) => r.id === o.targetId)?.name ?? o.targetId) : (members.find((m) => m.userId === o.targetId)?.displayName ?? o.targetId);
  const freeRoles = detail.roles.filter((r) => !rows.some((o) => o.targetType === 'role' && o.targetId === r.id));

  return (
    <div className="stack">
      <div className="row">
        <div className="grow">
          <TextField label={t('chat.channelName')} value={name} onChange={setName} maxLength={50} />
        </div>
        {channel.type === 'text' && (
          <div className="grow">
            <TextField label={t('settings.topic')} value={topic} onChange={setTopic} maxLength={200} />
          </div>
        )}
      </div>
      <div className="row">
        <button className="primary" onClick={() => void guard(() => api.patch(`/api/channels/${channel.id}`, { name, ...(channel.type === 'text' ? { topic } : {}) }))}>
          {t('common.save')}
        </button>
        <button className="danger" onClick={() => window.confirm(t('common.confirm')) && void (async () => { try { await api.del(`/api/channels/${channel.id}`); onDeleted(); } catch (e) { setError(e); } })()}>
          {t('settings.deleteChannel')}
        </button>
      </div>

      <>
        <h3>{t('settings.overwrites')}</h3>
        <p className="muted small">{t('settings.overwritesHelp')}</p>
        {channel.type === 'category' && <p className="muted small">{t('settings.categoryHelp')}</p>}
        {parent && <p className="muted small">{t('settings.inheritsFrom', { name: parent.name })}</p>}
        {rows.map((o) => (
          <OverwriteRow key={`${o.targetType}:${o.targetId}`} o={o} title={nameOf(o)} channelId={channel.id} perms={channel.type === 'text' ? CHANNEL_PERMS.filter((p) => !['Connect', 'Speak', 'Video', 'MuteMembers'].includes(p)) : CHANNEL_PERMS} guard={guard} />
        ))}
        <div className="row">
          <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label={t('settings.addOverwrite')} style={{ maxWidth: 260 }}>
            <option value="">{t('settings.addOverwrite')}</option>
            {freeRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button
            disabled={!adding}
            onClick={() => void guard(async () => { await api.put(`/api/channels/${channel.id}/overwrites`, { targetType: 'role', targetId: adding, allow: '0', deny: '0' }); setAdding(''); })}
          >
            {t('settings.add')}
          </button>
        </div>
      </>
    </div>
  );
}

function OverwriteRow({ o, title, channelId, perms, guard }: { o: Overwrite; title: string; channelId: string; perms: PermissionName[]; guard: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useTranslation();
  const [allow, setAllow] = useState(BigInt(o.allow));
  const [deny, setDeny] = useState(BigInt(o.deny));
  const stateOf = (name: PermissionName): Tri => (has(allow, Permission[name]) ? 'allow' : has(deny, Permission[name]) ? 'deny' : 'inherit');
  const set = (name: PermissionName, s: Tri) => {
    const bit = Permission[name];
    setAllow((a) => (s === 'allow' ? a | bit : a & ~bit));
    setDeny((d) => (s === 'deny' ? d | bit : d & ~bit));
  };
  return (
    <div className="card" style={{ padding: '.8rem' }}>
      <div className="row between">
        <strong>
          {o.targetType === 'member' ? '👤 ' : ''}
          {title}
        </strong>
        <div className="row">
          <button className="small primary" onClick={() => void guard(() => api.put(`/api/channels/${channelId}/overwrites`, { targetType: o.targetType, targetId: o.targetId, allow: permsToString(allow), deny: permsToString(deny) }))}>
            {t('common.save')}
          </button>
          <button className="small danger" onClick={() => void guard(() => api.del(`/api/channels/${channelId}/overwrites/${o.targetType}/${o.targetId}`))}>
            {t('settings.remove')}
          </button>
        </div>
      </div>
      <div className="perm-grid" style={{ marginBlockStart: '.6rem' }}>
        {perms.map((p) => {
          const s = stateOf(p);
          return (
            <div key={p} className="row between" style={{ flexWrap: 'nowrap' }}>
              <span className="small">{t(`perm.${p}`)}</span>
              <span className="tri" role="group" aria-label={t(`perm.${p}`)}>
                <button className={s === 'deny' ? 'on-deny' : ''} onClick={() => set(p, 'deny')} aria-pressed={s === 'deny'} title={t('settings.deny')}>
                  ✕
                </button>
                <button className={s === 'inherit' ? 'on-inherit' : ''} onClick={() => set(p, 'inherit')} aria-pressed={s === 'inherit'} title={t('settings.inherit')}>
                  /
                </button>
                <button className={s === 'allow' ? 'on-allow' : ''} onClick={() => set(p, 'allow')} aria-pressed={s === 'allow'} title={t('settings.allow')}>
                  ✓
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function InvitesTab({ serverId, canManage }: { serverId: string; canManage: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['invites', serverId], queryFn: () => api.get<{ invites: Invite[] }>(`/api/servers/${serverId}/invites`), enabled: canManage });
  const status = (i: Invite) =>
    i.revokedAt ? 'revoked' : i.expiresAt && new Date(i.expiresAt) < new Date() ? 'expired' : i.maxUses !== null && i.uses >= i.maxUses ? 'usedUp' : 'active';
  return (
    <div className="stack">
      <InviteForm serverId={serverId} onCreated={() => void qc.invalidateQueries({ queryKey: ['invites', serverId] })} />
      {canManage && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('chat.inviteCode')}</th>
                <th>{t('admin.referrals.uses')}</th>
                <th>{t('admin.referrals.expiresAt')}</th>
                <th>{t('admin.referrals.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(q.data?.invites ?? []).map((i) => {
                const s = status(i);
                return (
                  <tr key={i.id}>
                    <td>
                      <code>{i.code}</code>
                    </td>
                    <td>
                      {i.uses}/{i.maxUses ?? '∞'}
                    </td>
                    <td className="small">{i.expiresAt ? fmtDate(i.expiresAt, i18n.language) : t('common.never')}</td>
                    <td>
                      <span className={`badge ${s === 'active' ? 'ok' : 'bad'}`}>{t(`admin.referrals.${s}`)}</span>
                    </td>
                    <td>
                      <div className="row end">
                        {s === 'active' && <CopyButton text={inviteLink(i.code)} label={t('admin.referrals.copyLink')} />}
                        {s === 'active' && (
                          <button
                            className="small danger"
                            onClick={async () => {
                              await api.del(`/api/servers/${serverId}/invites/${i.id}`);
                              await qc.invalidateQueries({ queryKey: ['invites', serverId] });
                            }}
                          >
                            {t('admin.referrals.revoke')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BansTab({ serverId }: { serverId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['bans', serverId], queryFn: () => api.get<{ bans: Array<{ userId: string; username: string; displayName: string; reason: string; createdAt: string }> }>(`/api/servers/${serverId}/bans`) });
  const bans = q.data?.bans ?? [];
  if (q.isSuccess && bans.length === 0) return <p className="muted">{t('settings.noBans')}</p>;
  return (
    <div className="stack">
      {bans.map((b) => (
        <div key={b.userId} className="row between card" style={{ padding: '.7rem 1rem' }}>
          <div>
            <strong>{b.displayName}</strong> <span className="muted small ltr">@{b.username}</span>
            <div className="muted small">
              {b.reason || '—'} · {fmtDate(b.createdAt, i18n.language)}
            </div>
          </div>
          <button
            className="small"
            onClick={async () => {
              await api.del(`/api/servers/${serverId}/bans/${b.userId}`);
              await qc.invalidateQueries({ queryKey: ['bans', serverId] });
            }}
          >
            {t('settings.unban')}
          </button>
        </div>
      ))}
    </div>
  );
}

