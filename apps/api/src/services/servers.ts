import { and, count, desc, eq, inArray, isNull, gt, lt, or, sql } from 'drizzle-orm';
import { DEFAULT_EVERYONE, Permission, has, parsePerms, permsToString } from '@kenareham/shared';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import {
  attachments,
  channelOverwrites,
  channels,
  memberRoles,
  messages,
  readStates,
  roles,
  serverBans,
  serverInvites,
  serverMembers,
  servers,
  users,
  type Channel,
  type Role,
  type Server,
  type User,
} from '../db/schema';
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from '../lib/errors';
import { removeBlobs } from './attachments';
import * as voice from './voice';
import { getSetting } from './common';
import { newId, randomCode } from '../lib/ids';
import {
  canGrant,
  channelAccess,
  channelPermsFor,
  highestPosition,
  isPlatformAdmin,
  loadMember,
  loadEffectiveOverwrites,
  requireMember,
  requirePerm,
  serverPerms,
  type MemberCtx,
} from './access';

export const LIMITS = { ownedServers: 10, membersPerServer: 500, channelsPerServer: 100, rolesPerServer: 50 };

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export const serverDto = (s: Server) => ({
  id: s.id,
  name: s.name,
  description: s.description,
  ownerId: s.ownerId,
  suspended: s.suspendedAt !== null,
  retentionDays: s.retentionDays,
  scanRequired: s.scanRequired,
  createdAt: s.createdAt.toISOString(),
});

export const roleDto = (r: Role) => ({ id: r.id, name: r.name, color: r.color, permissions: r.permissions, position: r.position, isEveryone: r.isEveryone });

export const channelDto = (c: Channel) => ({
  id: c.id,
  serverId: c.serverId,
  type: c.type as 'text' | 'voice' | 'category',
  name: c.name,
  topic: c.topic,
  position: c.position,
  parentId: c.parentId,
});

// ---------------------------------------------------------------------------
// validation helpers
// ---------------------------------------------------------------------------

function cleanName(raw: string, min: number, max: number, field: string): string {
  const v = raw.trim().replace(/\s+/g, ' ');
  if (v.length < min || v.length > max) throw badRequest('validation', `${field} must be ${min}-${max} characters.`);
  return v;
}

export function cleanChannelName(raw: string, type: 'text' | 'voice' | 'category'): string {
  const v = cleanName(raw, 1, 50, 'Channel name');
  // text channels read like Discord: lower-case, dashes instead of spaces
  return type === 'text' ? v.toLowerCase().replace(/\s+/g, '-') : v;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
const cleanColor = (c: string | null | undefined) => {
  if (c === null || c === undefined || c === '') return null;
  if (!COLOR.test(c)) throw badRequest('validation', 'Color must look like #d4af37.');
  return c.toLowerCase();
};

const notify = (ctx: AppContext, serverId: string, what: string) => ctx.rt.toServer(serverId, 'server.changed', { serverId, what });

/** Unread messages that mention me (or @everyone) per channel, newer than my last-read marker, excluding my own and thread replies. */
export async function mentionCounts(ctx: AppContext, userId: string, channelIds: string[]): Promise<Array<{ channelId: string; n: number }>> {
  if (channelIds.length === 0) return [];
  const rows = await ctx.db.execute(sql`
    select m.channel_id as channel_id, count(*)::int as n
    from messages m
    left join read_states rs on rs.channel_id = m.channel_id and rs.user_id = ${userId}
    where m.channel_id in (${sql.join(channelIds.map((c) => sql`${c}`), sql`, `)})
      and m.thread_id is null
      and m.author_id <> ${userId}
      and (rs.last_read_id is null or m.id > rs.last_read_id)
      and (m.mention_everyone or exists (select 1 from message_mentions mm where mm.message_id = m.id and mm.user_id = ${userId}))
    group by m.channel_id`);
  const list = ((rows as unknown as { rows?: Array<{ channel_id: string; n: number }> }).rows ?? (rows as unknown as Array<{ channel_id: string; n: number }>));
  return list.map((r) => ({ channelId: r.channel_id, n: Number(r.n) }));
}

export interface ChannelActivity {
  last: Map<string, string>;
  read: Map<string, string>;
  mentions: Map<string, number>;
}

/** Newest message, my last-read marker and my unread mentions for a set of text channels (thread replies excluded). */
export async function channelActivity(ctx: AppContext, userId: string, textIds: string[]): Promise<ChannelActivity> {
  const out: ChannelActivity = { last: new Map(), read: new Map(), mentions: new Map() };
  if (textIds.length === 0) return out;
  const lastRows = await ctx.db
    .select({ channelId: messages.channelId, last: sql<string>`max(${messages.id})` })
    .from(messages)
    .where(and(inArray(messages.channelId, textIds), isNull(messages.threadId))) // thread replies never make a channel "unread"
    .groupBy(messages.channelId);
  for (const r of lastRows) out.last.set(r.channelId, r.last);
  for (const r of await mentionCounts(ctx, userId, textIds)) out.mentions.set(r.channelId, r.n);
  const readRows = await ctx.db
    .select()
    .from(readStates)
    .where(and(eq(readStates.userId, userId), inArray(readStates.channelId, textIds)));
  for (const r of readRows) out.read.set(r.channelId, r.lastReadId);
  return out;
}

const isUnread = (a: ChannelActivity, id: string) => {
  const last = a.last.get(id);
  return !!last && (!a.read.get(id) || last > a.read.get(id)!);
};

// ---------------------------------------------------------------------------
// servers
// ---------------------------------------------------------------------------

/** My servers with a rail summary: is anything unread, and how many unread mentions are waiting. */
export async function listMyServers(ctx: AppContext, userId: string) {
  const rows = await ctx.db
    .select({ s: servers })
    .from(serverMembers)
    .innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .where(eq(serverMembers.userId, userId))
    .orderBy(serverMembers.joinedAt);
  const out = [];
  for (const r of rows) {
    let unread = false;
    let mentionTotal = 0;
    if (!r.s.suspendedAt) {
      const m = await loadMember(ctx, r.s.id, userId);
      if (m) {
        const chans = (await ctx.db.select().from(channels).where(eq(channels.serverId, r.s.id))).filter((c) => c.type === 'text');
        const ow = await loadEffectiveOverwrites(ctx, chans);
        const viewable = chans.filter((c) => has(channelPermsFor(m, ow.get(c.id) ?? []), Permission.ViewChannel)).map((c) => c.id);
        const a = await channelActivity(ctx, userId, viewable);
        unread = viewable.some((id) => isUnread(a, id));
        mentionTotal = viewable.reduce((sum, id) => sum + (a.mentions.get(id) ?? 0), 0);
      }
    }
    out.push({ ...serverDto(r.s), unread, mentions: mentionTotal });
  }
  return out;
}

export async function createServer(ctx: AppContext, user: User, input: { name: string; description?: string }) {
  if (!user.canCreateServers && !isPlatformAdmin(user)) {
    throw forbidden('cannot_create_servers', 'An administrator has not enabled server creation for your account.');
  }
  const name = cleanName(input.name, 2, 50, 'Server name');
  const description = (input.description ?? '').trim().slice(0, 200);
  if (!isPlatformAdmin(user)) {
    const [{ n }] = await ctx.db.select({ n: count() }).from(servers).where(eq(servers.ownerId, user.id));
    if (Number(n) >= LIMITS.ownedServers) throw forbidden('server_limit', `You can own at most ${LIMITS.ownedServers} servers.`);
  }
  const now = new Date(ctx.now());
  const serverId = newId(ctx.now());
  await ctx.db.transaction(async (tx) => {
    await tx.insert(servers).values({ id: serverId, name, description, ownerId: user.id, createdAt: now });
    await tx.insert(roles).values({
      id: newId(ctx.now()),
      serverId,
      name: '@everyone',
      permissions: permsToString(DEFAULT_EVERYONE),
      position: 0,
      isEveryone: true,
      createdAt: now,
    });
    await tx.insert(serverMembers).values({ serverId, userId: user.id, joinedAt: now });
    const catId = newId(ctx.now());
    await tx.insert(channels).values([
      { id: catId, serverId, type: 'category', name: 'Text channels', position: 0, createdAt: now },
      { id: newId(ctx.now()), serverId, type: 'text', name: 'general', topic: 'General conversation', position: 0, parentId: catId, createdAt: now },
    ]);
    await writeAudit(tx, { actorId: user.id, action: 'server.create', targetType: 'server', targetId: serverId }, now);
  });
  await ctx.rt.addUserToServer(user.id, serverId);
  ctx.rt.toUser(user.id, 'servers.changed', {});
  return getServerDetail(ctx, user.id, serverId);
}

export async function getServerDetail(ctx: AppContext, userId: string, serverId: string) {
  const m = await requireMember(ctx, serverId, userId);
  const myPerms = serverPerms(m);

  const chans = await ctx.db.select().from(channels).where(eq(channels.serverId, serverId));
  const overwrites = await loadEffectiveOverwrites(ctx, chans);
  const visible = chans.filter((c) => has(channelPermsFor(m, overwrites.get(c.id) ?? []), Permission.ViewChannel));
  const visibleIds = new Set(visible.map((c) => c.id));
  // a category is shown when it is viewable itself or contains something viewable
  const shownCats = new Set(visible.filter((c) => c.parentId).map((c) => c.parentId!));
  const shown = chans.filter((c) => (c.type === 'category' ? visibleIds.has(c.id) || shownCats.has(c.id) : visibleIds.has(c.id)));

  const textIds = shown.filter((c) => c.type === 'text').map((c) => c.id);
  const { last, read, mentions } = await channelActivity(ctx, userId, textIds);
  const [{ n: memberCount }] = await ctx.db.select({ n: count() }).from(serverMembers).where(eq(serverMembers.serverId, serverId));

  return {
    server: serverDto(m.server),
    me: {
      permissions: permsToString(myPerms),
      isOwner: m.isOwner,
      roleIds: m.memberRoles.map((r) => r.id),
      highestPosition: Number.isFinite(highestPosition(m)) ? highestPosition(m) : 1_000_000,
    },
    roles: m.allRoles.sort((a, b) => b.position - a.position).map(roleDto),
    channels: shown
      .sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime())
      .map((c) => ({
        ...channelDto(c),
        /** my effective permissions in this channel (UI hints only; the server re-checks everything) */
        permissions: permsToString(channelPermsFor(m, overwrites.get(c.id) ?? [])),
        lastMessageId: last.get(c.id) ?? null,
        lastReadId: read.get(c.id) ?? null,
        mentionCount: mentions.get(c.id) ?? 0,
      })),
    memberCount: Number(memberCount),
    platformRetentionMaxDays: await getSetting<number | null>(ctx.db, 'retention_max_days', null),
  };
}

export async function updateServer(
  ctx: AppContext,
  userId: string,
  serverId: string,
  input: { name?: string; description?: string; retentionDays?: number | null },
) {
  const m = await requireMember(ctx, serverId, userId);
  requirePerm(serverPerms(m), Permission.ManageServer);
  const set: Partial<Server> = {};
  if (input.name !== undefined) set.name = cleanName(input.name, 2, 50, 'Server name');
  if (input.description !== undefined) set.description = input.description.trim().slice(0, 200);
  if (input.retentionDays !== undefined) {
    const d = input.retentionDays;
    if (d !== null && (!Number.isInteger(d) || d < 1 || d > 3650)) throw badRequest('validation', 'Retention must be 1-3650 days, or empty to keep messages.');
    const platformMax = await getSetting<number | null>(ctx.db, 'retention_max_days', null);
    if (d !== null && platformMax !== null && d > platformMax) {
      throw badRequest('retention_exceeds_platform', `The administrator limits retention to ${platformMax} days on this platform.`);
    }
    set.retentionDays = d;
  }
  if (Object.keys(set).length) await ctx.db.update(servers).set(set).where(eq(servers.id, serverId));
  notify(ctx, serverId, 'server');
  ctx.rt.toServer(serverId, 'servers.changed', {});
}

export async function deleteServer(ctx: AppContext, user: User, serverId: string, confirmName: string) {
  const m = await requireMember(ctx, serverId, user.id);
  if (!m.isOwner) throw forbidden('owner_only', 'Only the server owner can delete it.');
  if (confirmName.trim() !== m.server.name) throw badRequest('name_mismatch', 'Type the server name to confirm.');
  const memberIds = await ctx.db.select({ id: serverMembers.userId }).from(serverMembers).where(eq(serverMembers.serverId, serverId));
  const blobIds = await serverBlobIds(ctx, serverId);
  const voiceIds = (await ctx.db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), eq(channels.type, 'voice')))).map((c) => c.id);
  await ctx.db.transaction(async (tx) => {
    // messages and read states cascade from channels; member_roles cascade from roles/servers
    await tx.delete(serverMembers).where(eq(serverMembers.serverId, serverId));
    await tx.delete(servers).where(eq(servers.id, serverId));
    await writeAudit(tx, { actorId: user.id, action: 'server.delete', targetType: 'server', targetId: serverId }, new Date(ctx.now()));
  });
  await removeBlobs(ctx, blobIds);
  await voice.closeChannels(ctx, voiceIds);
  await ctx.rt.dropServer(serverId);
  for (const { id } of memberIds) ctx.rt.toUser(id, 'servers.changed', {});
}

async function serverBlobIds(ctx: AppContext, serverId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ id: attachments.id })
    .from(attachments)
    .innerJoin(channels, eq(channels.id, attachments.channelId))
    .where(eq(channels.serverId, serverId));
  return rows.map((r) => r.id);
}

export async function leaveServer(ctx: AppContext, userId: string, serverId: string) {
  const m = await loadMember(ctx, serverId, userId);
  if (!m) throw notFound('server_not_found');
  if (m.isOwner) throw forbidden('owner_cannot_leave', 'Transfer ownership or delete the server instead.');
  await removeMember(ctx, serverId, userId);
}

async function removeMember(ctx: AppContext, serverId: string, userId: string) {
  await ctx.db.transaction(async (tx) => {
    await tx.delete(memberRoles).where(and(eq(memberRoles.serverId, serverId), eq(memberRoles.userId, userId)));
    await tx.delete(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)));
  });
  await ctx.rt.removeUserFromServer(userId, serverId);
  ctx.rt.toUser(userId, 'servers.changed', {});
  notify(ctx, serverId, 'members');
}

// ---------------------------------------------------------------------------
// members, kick, ban
// ---------------------------------------------------------------------------

export const MAX_NICKNAME = 32;

/** My name in this server (empty: back to my display name). Shown to the server's members only. */
export async function setNickname(ctx: AppContext, userId: string, serverId: string, raw: string | null) {
  await requireMember(ctx, serverId, userId);
  // one line, no control characters, no invisible padding
  const v = (raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (v.length > MAX_NICKNAME) throw badRequest('nickname_too_long', `A nickname is at most ${MAX_NICKNAME} characters.`);
  await ctx.db.update(serverMembers).set({ nickname: v || null }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)));
  notify(ctx, serverId, 'members');
  return { nickname: v || null };
}

export async function listMembers(ctx: AppContext, userId: string, serverId: string) {
  await requireMember(ctx, serverId, userId);
  const rows = await ctx.db
    .select({ userId: users.id, username: users.username, displayName: users.displayName, nickname: serverMembers.nickname, joinedAt: serverMembers.joinedAt })
    .from(serverMembers)
    .innerJoin(users, eq(users.id, serverMembers.userId))
    .where(eq(serverMembers.serverId, serverId))
    .orderBy(users.displayName);
  const mr = await ctx.db.select().from(memberRoles).where(eq(memberRoles.serverId, serverId));
  const byUser = new Map<string, string[]>();
  for (const r of mr) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r.roleId]);
  const [srv] = await ctx.db.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId));
  return rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString(), roleIds: byUser.get(r.userId) ?? [], isOwner: r.userId === srv.ownerId }));
}

async function loadTarget(ctx: AppContext, serverId: string, targetId: string) {
  const t = await loadMember(ctx, serverId, targetId);
  if (!t) throw notFound('member_not_found');
  return t;
}

function assertOutranks(actor: MemberCtx, target: MemberCtx) {
  if (actor.userId === target.userId) throw forbidden('cannot_target_self', 'You cannot do that to yourself.');
  if (target.isOwner) throw forbidden('cannot_target_owner', 'The server owner cannot be targeted.');
  if (!actor.isOwner && highestPosition(target) >= highestPosition(actor)) {
    throw forbidden('target_outranks', 'That member has an equal or higher role than you.');
  }
}

export async function kickMember(ctx: AppContext, actorId: string, serverId: string, targetId: string) {
  const actor = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(actor), Permission.KickMembers);
  assertOutranks(actor, await loadTarget(ctx, serverId, targetId));
  await removeMember(ctx, serverId, targetId);
}

export async function banMember(ctx: AppContext, actorId: string, serverId: string, targetId: string, reason: string) {
  const actor = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(actor), Permission.BanMembers);
  assertOutranks(actor, await loadTarget(ctx, serverId, targetId));
  await ctx.db
    .insert(serverBans)
    .values({ serverId, userId: targetId, bannedBy: actorId, reason: reason.trim().slice(0, 200), createdAt: new Date(ctx.now()) })
    .onConflictDoNothing();
  await removeMember(ctx, serverId, targetId);
}

export async function listBans(ctx: AppContext, actorId: string, serverId: string) {
  const actor = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(actor), Permission.BanMembers);
  const rows = await ctx.db
    .select({ userId: users.id, username: users.username, displayName: users.displayName, reason: serverBans.reason, createdAt: serverBans.createdAt })
    .from(serverBans)
    .innerJoin(users, eq(users.id, serverBans.userId))
    .where(eq(serverBans.serverId, serverId))
    .orderBy(desc(serverBans.createdAt));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export async function unban(ctx: AppContext, actorId: string, serverId: string, targetId: string) {
  const actor = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(actor), Permission.BanMembers);
  const res = await ctx.db.delete(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, targetId))).returning({ id: serverBans.userId });
  if (res.length === 0) throw notFound('ban_not_found');
}

// ---------------------------------------------------------------------------
// roles
// ---------------------------------------------------------------------------

/** A non-owner may only touch roles strictly below their own highest role. */
function assertBelow(actor: MemberCtx, rolePosition: number) {
  if (actor.isOwner) return;
  if (rolePosition >= highestPosition(actor)) throw forbidden('role_outranks', 'That role is equal to or higher than your highest role.');
}

export async function createRole(ctx: AppContext, actorId: string, serverId: string, input: { name: string; color?: string | null; permissions: string }) {
  const m = await requireMember(ctx, serverId, actorId);
  const perms = serverPerms(m);
  requirePerm(perms, Permission.ManageRoles);
  if (m.allRoles.length >= LIMITS.rolesPerServer) throw forbidden('role_limit', 'Too many roles.');
  const wanted = parsePermsOrThrow(input.permissions);
  if (!canGrant(perms, wanted)) throw forbidden('cannot_grant_permission', 'You cannot grant permissions you do not have.');
  const id = newId(ctx.now());
  await ctx.db.transaction(async (tx) => {
    // new roles go right above @everyone; everything else shifts up, so relative order is preserved
    await tx.update(roles).set({ position: sql`${roles.position} + 1` }).where(and(eq(roles.serverId, serverId), eq(roles.isEveryone, false)));
    await tx.insert(roles).values({ id, serverId, name: cleanName(input.name, 1, 32, 'Role name'), color: cleanColor(input.color), permissions: permsToString(wanted), position: 1 });
  });
  notify(ctx, serverId, 'roles');
  const [r] = await ctx.db.select().from(roles).where(eq(roles.id, id));
  return roleDto(r);
}

function parsePermsOrThrow(s: string): bigint {
  try {
    return parsePerms(s);
  } catch {
    throw badRequest('validation', 'Invalid permissions value.');
  }
}

export async function updateRole(
  ctx: AppContext,
  actorId: string,
  serverId: string,
  roleId: string,
  input: { name?: string; color?: string | null; permissions?: string },
) {
  const m = await requireMember(ctx, serverId, actorId);
  const perms = serverPerms(m);
  requirePerm(perms, Permission.ManageRoles);
  const role = m.allRoles.find((r) => r.id === roleId);
  if (!role) throw notFound('role_not_found');
  if (!role.isEveryone) assertBelow(m, role.position);

  const set: Partial<Role> = {};
  if (input.name !== undefined && !role.isEveryone) set.name = cleanName(input.name, 1, 32, 'Role name');
  if (input.color !== undefined && !role.isEveryone) set.color = cleanColor(input.color);
  if (input.permissions !== undefined) {
    const wanted = parsePermsOrThrow(input.permissions);
    const added = wanted & ~BigInt(role.permissions);
    if (!canGrant(perms, added)) throw forbidden('cannot_grant_permission', 'You cannot grant permissions you do not have.');
    set.permissions = permsToString(wanted);
  }
  if (Object.keys(set).length) await ctx.db.update(roles).set(set).where(eq(roles.id, roleId));
  notify(ctx, serverId, 'roles');
  await ctx.rt.revalidateServer(serverId);
}

/**
 * Reorder roles. `orderedIds` lists every non-@everyone role from most to least senior.
 * A non-owner may only move roles that are, both before and after the move, below their own highest role.
 */
export async function reorderRoles(ctx: AppContext, actorId: string, serverId: string, orderedIds: string[]) {
  const m = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(m), Permission.ManageRoles);
  const ranked = m.allRoles.filter((r) => !r.isEveryone);
  const ids = new Set(orderedIds);
  if (ids.size !== orderedIds.length || ids.size !== ranked.length || !ranked.every((r) => ids.has(r.id))) {
    throw badRequest('validation', 'Provide every role exactly once.');
  }
  const next = new Map(orderedIds.map((rid, i) => [rid, orderedIds.length - i])); // most senior = highest number
  const moved = ranked.filter((r) => next.get(r.id) !== r.position);
  for (const r of moved) {
    assertBelow(m, r.position);
    assertBelow(m, next.get(r.id)!);
  }
  await ctx.db.transaction(async (tx) => {
    for (const r of moved) await tx.update(roles).set({ position: next.get(r.id)! }).where(eq(roles.id, r.id));
  });
  notify(ctx, serverId, 'roles');
}

export async function deleteRole(ctx: AppContext, actorId: string, serverId: string, roleId: string) {
  const m = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(m), Permission.ManageRoles);
  const role = m.allRoles.find((r) => r.id === roleId);
  if (!role) throw notFound('role_not_found');
  if (role.isEveryone) throw badRequest('cannot_delete_everyone', 'The @everyone role cannot be deleted.');
  assertBelow(m, role.position);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(channelOverwrites).where(and(eq(channelOverwrites.targetType, 'role'), eq(channelOverwrites.targetId, roleId)));
    await tx.delete(roles).where(eq(roles.id, roleId)); // member_roles cascade
  });
  notify(ctx, serverId, 'roles');
  await ctx.rt.revalidateServer(serverId);
}

export async function setMemberRoles(ctx: AppContext, actorId: string, serverId: string, targetId: string, roleIds: string[]) {
  const actor = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(actor), Permission.ManageRoles);
  const target = await loadTarget(ctx, serverId, targetId);
  if (target.isOwner && !actor.isOwner) throw forbidden('cannot_target_owner', 'The server owner cannot be modified.');
  if (!actor.isOwner && actor.userId !== target.userId && highestPosition(target) >= highestPosition(actor)) {
    throw forbidden('target_outranks', 'That member has an equal or higher role than you.');
  }
  const wantedIds = new Set(roleIds);
  const assignable = actor.allRoles.filter((r) => !r.isEveryone);
  for (const id of wantedIds) if (!assignable.some((r) => r.id === id)) throw badRequest('validation', 'Unknown role.');
  const current = new Set(target.memberRoles.map((r) => r.id));
  const changed = assignable.filter((r) => wantedIds.has(r.id) !== current.has(r.id));
  for (const r of changed) assertBelow(actor, r.position);

  await ctx.db.transaction(async (tx) => {
    for (const r of changed) {
      if (wantedIds.has(r.id)) await tx.insert(memberRoles).values({ serverId, userId: targetId, roleId: r.id }).onConflictDoNothing();
      else await tx.delete(memberRoles).where(and(eq(memberRoles.userId, targetId), eq(memberRoles.roleId, r.id)));
    }
  });
  notify(ctx, serverId, 'members');
  await ctx.rt.revalidateServer(serverId);
}

// ---------------------------------------------------------------------------
// channels and overwrites
// ---------------------------------------------------------------------------

export async function createChannel(
  ctx: AppContext,
  actorId: string,
  serverId: string,
  input: { name: string; type: 'text' | 'voice' | 'category'; topic?: string; parentId?: string | null },
) {
  const m = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(m), Permission.ManageChannels);
  const existing = await ctx.db.select().from(channels).where(eq(channels.serverId, serverId));
  if (existing.length >= LIMITS.channelsPerServer) throw forbidden('channel_limit', 'Too many channels.');
  let parentId: string | null = null;
  if (input.parentId) {
    const parent = existing.find((c) => c.id === input.parentId);
    if (!parent || parent.type !== 'category') throw badRequest('validation', 'Parent must be a category in this server.');
    if (input.type === 'category') throw badRequest('validation', 'Categories cannot be nested.');
    parentId = parent.id;
  }
  const siblings = existing.filter((c) => (c.parentId ?? null) === parentId && (input.type === 'category') === (c.type === 'category'));
  const id = newId(ctx.now());
  await ctx.db.insert(channels).values({
    id,
    serverId,
    type: input.type,
    name: cleanChannelName(input.name, input.type),
    topic: (input.topic ?? '').trim().slice(0, 200),
    position: siblings.length,
    parentId,
    createdAt: new Date(ctx.now()),
  });
  notify(ctx, serverId, 'channels');
  const [c] = await ctx.db.select().from(channels).where(eq(channels.id, id));
  return channelDto(c);
}

async function manageChannel(ctx: AppContext, actorId: string, channelId: string) {
  const [channel] = await ctx.db.select().from(channels).where(eq(channels.id, channelId));
  if (!channel || !channel.serverId) throw notFound('channel_not_found'); // direct messages have no server to manage
  const m = await requireMember(ctx, channel.serverId, actorId).catch((e) => {
    throw e?.status === 404 ? notFound('channel_not_found') : e;
  });
  requirePerm(serverPerms(m), Permission.ManageChannels);
  return { channel: channel as typeof channel & { serverId: string }, m };
}

export async function updateChannel(ctx: AppContext, actorId: string, channelId: string, input: { name?: string; topic?: string }) {
  const { channel } = await manageChannel(ctx, actorId, channelId);
  const set: Partial<Channel> = {};
  if (input.name !== undefined) set.name = cleanChannelName(input.name, channel.type as 'text' | 'voice' | 'category');
  if (input.topic !== undefined) set.topic = input.topic.trim().slice(0, 200);
  if (Object.keys(set).length) await ctx.db.update(channels).set(set).where(eq(channels.id, channelId));
  notify(ctx, channel.serverId, 'channels');
}

export async function deleteChannel(ctx: AppContext, actorId: string, channelId: string) {
  const { channel } = await manageChannel(ctx, actorId, channelId);
  const blobIds = (await ctx.db.select({ id: attachments.id }).from(attachments).where(eq(attachments.channelId, channelId))).map((r) => r.id);
  await ctx.db.transaction(async (tx) => {
    // children of a deleted category become top-level; messages/overwrites/read states cascade
    await tx.update(channels).set({ parentId: null }).where(eq(channels.parentId, channelId));
    await tx.delete(channels).where(eq(channels.id, channelId));
  });
  await removeBlobs(ctx, blobIds);
  if (channel.type === 'voice') await voice.closeChannels(ctx, [channelId]);
  notify(ctx, channel.serverId, 'channels');
  await ctx.rt.revalidateServer(channel.serverId);
}

export async function listOverwrites(ctx: AppContext, actorId: string, channelId: string) {
  const { channel } = await manageChannel(ctx, actorId, channelId);
  const rows = await ctx.db.select().from(channelOverwrites).where(eq(channelOverwrites.channelId, channel.id));
  return rows.map((r) => ({ targetType: r.targetType, targetId: r.targetId, allow: r.allow, deny: r.deny }));
}

export async function setOverwrite(
  ctx: AppContext,
  actorId: string,
  channelId: string,
  input: { targetType: 'role' | 'member'; targetId: string; allow: string; deny: string },
) {
  const { channel, m } = await manageChannel(ctx, actorId, channelId);
  const allow = parsePermsOrThrow(input.allow);
  const deny = parsePermsOrThrow(input.deny);
  if ((allow & deny) !== 0n) throw badRequest('validation', 'A permission cannot be both allowed and denied.');
  // targets must belong to this server
  if (input.targetType === 'role') {
    if (!m.allRoles.some((r) => r.id === input.targetId)) throw badRequest('validation', 'Unknown role.');
  } else if (!(await loadMember(ctx, channel.serverId, input.targetId))) {
    throw badRequest('validation', 'Unknown member.');
  }
  // you cannot hand out rights you do not hold
  const ow = (await loadEffectiveOverwrites(ctx, [channel])).get(channelId) ?? [];
  const myChannelPerms = channelPermsFor(m, ow);
  if (!m.isOwner && !canGrant(myChannelPerms | serverPerms(m), allow)) throw forbidden('cannot_grant_permission', 'You cannot allow permissions you do not have.');
  await ctx.db
    .insert(channelOverwrites)
    .values({ channelId, targetType: input.targetType, targetId: input.targetId, allow: permsToString(allow), deny: permsToString(deny) })
    .onConflictDoUpdate({
      target: [channelOverwrites.channelId, channelOverwrites.targetType, channelOverwrites.targetId],
      set: { allow: permsToString(allow), deny: permsToString(deny) },
    });
  notify(ctx, channel.serverId, 'channels');
  await ctx.rt.revalidateServer(channel.serverId);
}

export async function deleteOverwrite(ctx: AppContext, actorId: string, channelId: string, targetType: string, targetId: string) {
  const { channel } = await manageChannel(ctx, actorId, channelId);
  await ctx.db
    .delete(channelOverwrites)
    .where(and(eq(channelOverwrites.channelId, channelId), eq(channelOverwrites.targetType, targetType), eq(channelOverwrites.targetId, targetId)));
  notify(ctx, channel.serverId, 'channels');
  await ctx.rt.revalidateServer(channel.serverId);
}

// ---------------------------------------------------------------------------
// invites (join a server; different from platform referral codes)
// ---------------------------------------------------------------------------

const inviteDto = (i: typeof serverInvites.$inferSelect) => ({
  id: i.id,
  code: i.code,
  maxUses: i.maxUses,
  uses: i.uses,
  expiresAt: i.expiresAt?.toISOString() ?? null,
  revokedAt: i.revokedAt?.toISOString() ?? null,
  createdBy: i.createdBy,
  createdAt: i.createdAt.toISOString(),
});

export async function createInvite(ctx: AppContext, actorId: string, serverId: string, input: { maxUses: number | null; expiresInHours: number | null }) {
  const m = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(m), Permission.CreateInvite);
  const now = new Date(ctx.now());
  const expiresAt = input.expiresInHours ? new Date(now.getTime() + input.expiresInHours * 3_600_000) : null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const [row] = await ctx.db
        .insert(serverInvites)
        .values({ id: newId(ctx.now()), serverId, code: randomCode(1, 8), createdBy: actorId, maxUses: input.maxUses, expiresAt, createdAt: now })
        .returning();
      return inviteDto(row);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e; // code collision: try another
    }
  }
  throw conflict('invite_code_collision');
}

export async function listInvites(ctx: AppContext, actorId: string, serverId: string) {
  const m = await requireMember(ctx, serverId, actorId);
  requirePerm(serverPerms(m), Permission.ManageServer);
  const rows = await ctx.db.select().from(serverInvites).where(eq(serverInvites.serverId, serverId)).orderBy(desc(serverInvites.id));
  return rows.map(inviteDto);
}

export async function revokeInvite(ctx: AppContext, actorId: string, serverId: string, inviteId: string) {
  const m = await requireMember(ctx, serverId, actorId);
  const [inv] = await ctx.db.select().from(serverInvites).where(and(eq(serverInvites.id, inviteId), eq(serverInvites.serverId, serverId)));
  if (!inv) throw notFound('invite_not_found');
  if (inv.createdBy !== actorId) requirePerm(serverPerms(m), Permission.ManageServer);
  await ctx.db.update(serverInvites).set({ revokedAt: new Date(ctx.now()) }).where(eq(serverInvites.id, inviteId));
}

const validInvite = (code: string, now: Date) =>
  and(
    eq(serverInvites.code, code),
    isNull(serverInvites.revokedAt),
    or(isNull(serverInvites.expiresAt), gt(serverInvites.expiresAt, now)),
    or(isNull(serverInvites.maxUses), lt(serverInvites.uses, serverInvites.maxUses)),
  );

const normInvite = (c: string) => c.trim().toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');

export async function previewInvite(ctx: AppContext, code: string) {
  const [row] = await ctx.db
    .select({ id: servers.id, name: servers.name, description: servers.description, suspendedAt: servers.suspendedAt })
    .from(serverInvites)
    .innerJoin(servers, eq(servers.id, serverInvites.serverId))
    .where(validInvite(normInvite(code), new Date(ctx.now())));
  if (!row || row.suspendedAt) throw notFound('invalid_invite', 'This invite is invalid or has expired.');
  const [{ n }] = await ctx.db.select({ n: count() }).from(serverMembers).where(eq(serverMembers.serverId, row.id));
  return { server: { id: row.id, name: row.name, description: row.description }, memberCount: Number(n) };
}

export async function joinByInvite(ctx: AppContext, userId: string, code: string) {
  const now = new Date(ctx.now());
  const key = normInvite(code);
  const [inv] = await ctx.db.select().from(serverInvites).where(eq(serverInvites.code, key));
  if (!inv) throw notFound('invalid_invite', 'This invite is invalid or has expired.');
  const [srv] = await ctx.db.select().from(servers).where(eq(servers.id, inv.serverId));
  if (!srv || srv.suspendedAt) throw notFound('invalid_invite', 'This invite is invalid or has expired.');

  const [banned] = await ctx.db.select().from(serverBans).where(and(eq(serverBans.serverId, srv.id), eq(serverBans.userId, userId)));
  if (banned) throw forbidden('banned', 'You are banned from this server.');
  const [already] = await ctx.db.select().from(serverMembers).where(and(eq(serverMembers.serverId, srv.id), eq(serverMembers.userId, userId)));
  if (already) return { serverId: srv.id, alreadyMember: true };
  const [{ n }] = await ctx.db.select({ n: count() }).from(serverMembers).where(eq(serverMembers.serverId, srv.id));
  if (Number(n) >= LIMITS.membersPerServer) throw forbidden('server_full', 'This server is full.');

  try {
    await ctx.db.transaction(async (tx) => {
      // atomic claim, same technique as platform referral codes
      const claimed = await tx
        .update(serverInvites)
        .set({ uses: sql`${serverInvites.uses} + 1` })
        .where(validInvite(key, now))
        .returning({ id: serverInvites.id });
      if (claimed.length === 0) throw notFound('invalid_invite', 'This invite is invalid or has expired.');
      await tx.insert(serverMembers).values({ serverId: srv.id, userId, joinedAt: now });
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { serverId: srv.id, alreadyMember: true };
    throw e;
  }
  await ctx.rt.addUserToServer(userId, srv.id);
  ctx.rt.toUser(userId, 'servers.changed', {});
  notify(ctx, srv.id, 'members');
  return { serverId: srv.id, alreadyMember: false };
}

// ---------------------------------------------------------------------------
// platform admin views
// ---------------------------------------------------------------------------

export async function adminListServers(ctx: AppContext) {
  const rows = await ctx.db
    .select({
      id: servers.id,
      name: servers.name,
      createdAt: servers.createdAt,
      suspendedAt: servers.suspendedAt,
      scanRequired: servers.scanRequired,
      retentionDays: servers.retentionDays,
      ownerId: servers.ownerId,
      ownerName: users.username,
      members: sql<number>`(select count(*) from server_members sm where sm.server_id = ${servers.id})`,
    })
    .from(servers)
    .innerJoin(users, eq(users.id, servers.ownerId))
    .orderBy(desc(servers.id));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    ownerId: r.ownerId,
    ownerName: r.ownerName,
    members: Number(r.members),
    suspended: r.suspendedAt !== null,
    scanRequired: r.scanRequired,
    retentionDays: r.retentionDays,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function adminSetServerScan(ctx: AppContext, actor: User, serverId: string, value: boolean) {
  if (value && !ctx.scanner) throw badRequest('scanner_unavailable', 'No antivirus scanner is configured on this server (ClamAV).');
  const res = await ctx.db.update(servers).set({ scanRequired: value }).where(eq(servers.id, serverId)).returning({ id: servers.id });
  if (res.length === 0) throw notFound('server_not_found');
  await writeAudit(ctx.db, { actorId: actor.id, action: 'server.scan_policy', targetType: 'server', targetId: serverId, meta: { value } }, new Date(ctx.now()));
}

export async function adminSetSuspended(ctx: AppContext, actor: User, serverId: string, suspended: boolean) {
  const res = await ctx.db
    .update(servers)
    .set({ suspendedAt: suspended ? new Date(ctx.now()) : null })
    .where(eq(servers.id, serverId))
    .returning({ id: servers.id });
  if (res.length === 0) throw notFound('server_not_found');
  await writeAudit(ctx.db, { actorId: actor.id, action: suspended ? 'server.suspend' : 'server.unsuspend', targetType: 'server', targetId: serverId }, new Date(ctx.now()));
  if (suspended) await ctx.rt.dropServer(serverId);
  else {
    const members = await ctx.db.select({ id: serverMembers.userId }).from(serverMembers).where(eq(serverMembers.serverId, serverId));
    for (const { id } of members) await ctx.rt.addUserToServer(id, serverId);
  }
  const members = await ctx.db.select({ id: serverMembers.userId }).from(serverMembers).where(eq(serverMembers.serverId, serverId));
  for (const { id } of members) ctx.rt.toUser(id, 'servers.changed', {});
}

export { channelAccess };

/**
 * Hand a server to another member. The current owner can do it (typing the server name to confirm); so can a platform
 * administrator, for a server whose owner is gone. The old owner stays a member with no special rights.
 */
export async function transferServer(ctx: AppContext, actor: User, serverId: string, newOwnerId: string, confirmName: string) {
  const [srv] = await ctx.db.select().from(servers).where(eq(servers.id, serverId));
  if (!srv) throw notFound('server_not_found');
  const isPlatformAdmin = actor.role === 'owner' || actor.role === 'admin';
  if (srv.ownerId !== actor.id && !isPlatformAdmin) {
    if (!(await loadMember(ctx, serverId, actor.id))) throw notFound('server_not_found'); // a stranger learns nothing
    throw forbidden('owner_only', 'Only the server owner can hand it over.');
  }
  if (confirmName.trim() !== srv.name) throw badRequest('name_mismatch', 'Type the server name to confirm.');
  if (newOwnerId === srv.ownerId) throw badRequest('already_owner', 'That person already owns this server.');
  const [target] = await ctx.db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, newOwnerId));
  const [member] = await ctx.db.select({ id: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, newOwnerId)));
  if (!target || target.status !== 'active' || !member) throw badRequest('not_a_member', 'Choose an active member of this server.');
  const [{ n }] = await ctx.db.select({ n: count() }).from(servers).where(eq(servers.ownerId, newOwnerId));
  if (Number(n) >= LIMITS.ownedServers) throw forbidden('server_limit', `That person already owns ${LIMITS.ownedServers} servers.`);
  const from = srv.ownerId;
  await ctx.db.transaction(async (tx) => {
    await tx.update(servers).set({ ownerId: newOwnerId }).where(eq(servers.id, serverId));
    await writeAudit(tx, { actorId: actor.id, action: 'server.transfer', targetType: 'server', targetId: serverId, meta: { from, to: newOwnerId } }, new Date(ctx.now()));
  });
  for (const id of [from, newOwnerId]) ctx.rt.toUser(id, 'servers.changed', {});
  notify(ctx, serverId, 'server');
  notify(ctx, serverId, 'members');
  // the old and new owner's open sockets keep their channel rooms, but their rights changed: re-check them
  await ctx.rt.revalidateServer(serverId);
}
