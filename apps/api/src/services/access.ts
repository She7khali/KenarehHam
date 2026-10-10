import { and, eq, inArray } from 'drizzle-orm';
import {
  ALL_PERMISSIONS,
  Permission,
  computePermissions,
  has,
  parsePerms,
  type OverwriteInput,
  type RoleInput,
} from '@kenareham/shared';
import type { AppContext } from '../context';
import { channelOverwrites, channels, memberRoles, roles, serverMembers, servers, type Channel, type Role, type Server, type User } from '../db/schema';
import { forbidden, notFound } from '../lib/errors';

/** Everything needed to evaluate one member's rights inside one server. */
export interface MemberCtx {
  server: Server;
  userId: string;
  isOwner: boolean;
  everyone: Role;
  /** the member's roles, excluding @everyone */
  memberRoles: Role[];
  nickname: string | null;
  /** all roles of the server (for hierarchy checks) */
  allRoles: Role[];
}

export const isPlatformAdmin = (u: Pick<User, 'role'>) => u.role === 'admin' || u.role === 'owner';

/** Returns null when the user is not a member (or the server does not exist). */
export async function loadMember(ctx: AppContext, serverId: string, userId: string): Promise<MemberCtx | null> {
  const [server] = await ctx.db.select().from(servers).where(eq(servers.id, serverId));
  if (!server) return null;
  const [member] = await ctx.db
    .select()
    .from(serverMembers)
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)));
  if (!member) return null;
  const allRoles = await ctx.db.select().from(roles).where(eq(roles.serverId, serverId));
  const mine = await ctx.db
    .select({ roleId: memberRoles.roleId })
    .from(memberRoles)
    .where(and(eq(memberRoles.serverId, serverId), eq(memberRoles.userId, userId)));
  const mineSet = new Set(mine.map((m) => m.roleId));
  const everyone = allRoles.find((r) => r.isEveryone);
  if (!everyone) throw new Error(`Server ${serverId} has no @everyone role`);
  return {
    server,
    userId,
    isOwner: server.ownerId === userId,
    everyone,
    memberRoles: allRoles.filter((r) => !r.isEveryone && mineSet.has(r.id)),
    nickname: member.nickname,
    allRoles,
  };
}

/** 404 for non-members (existence is not revealed), 403 for suspended servers. */
export async function requireMember(ctx: AppContext, serverId: string, userId: string): Promise<MemberCtx> {
  const m = await loadMember(ctx, serverId, userId);
  if (!m) throw notFound('server_not_found');
  if (m.server.suspendedAt) throw forbidden('server_suspended', 'This server has been suspended by an administrator.');
  return m;
}

const asInput = (r: Role): RoleInput => ({ id: r.id, permissions: parsePerms(r.permissions) });

export function serverPerms(m: MemberCtx): bigint {
  return computePermissions({ isOwner: m.isOwner, everyone: asInput(m.everyone), memberRoles: m.memberRoles.map(asInput), memberId: m.userId });
}

export function channelPermsFor(m: MemberCtx, overwrites: OverwriteInput[]): bigint {
  const p = computePermissions({
    isOwner: m.isOwner,
    everyone: asInput(m.everyone),
    memberRoles: m.memberRoles.map(asInput),
    memberId: m.userId,
    overwrites,
  });
  // A channel you cannot view grants nothing, even when overwrites list is empty.
  return has(p, Permission.ViewChannel) ? p : 0n;
}

export function requirePerm(perms: bigint, flag: bigint, code = 'missing_permission'): void {
  if (!has(perms, flag)) throw forbidden(code, 'You do not have permission to do that.');
}

/** Seniority used for kick/ban/role rules. The owner outranks everyone. */
export function highestPosition(m: MemberCtx): number {
  if (m.isOwner) return Number.POSITIVE_INFINITY;
  return m.memberRoles.reduce((max, r) => Math.max(max, r.position), 0);
}

export const toOverwriteInput = (o: typeof channelOverwrites.$inferSelect): OverwriteInput => ({
  targetId: o.targetId,
  targetType: o.targetType as 'role' | 'member',
  allow: BigInt(o.allow),
  deny: BigInt(o.deny),
});

export async function loadOverwrites(ctx: AppContext, channelIds: string[]): Promise<Map<string, OverwriteInput[]>> {
  const map = new Map<string, OverwriteInput[]>();
  if (channelIds.length === 0) return map;
  const rows = await ctx.db.select().from(channelOverwrites).where(inArray(channelOverwrites.channelId, channelIds));
  for (const r of rows) {
    const list = map.get(r.channelId) ?? [];
    list.push(toOverwriteInput(r));
    map.set(r.channelId, list);
  }
  return map;
}

export interface ChannelAccess {
  channel: Channel;
  m: MemberCtx;
  perms: bigint;
}

/** Loads a channel and the caller's rights in it. Hidden or foreign channels are reported as not found. */
export async function channelAccess(ctx: AppContext, userId: string, channelId: string): Promise<ChannelAccess> {
  const [channel] = await ctx.db.select().from(channels).where(eq(channels.id, channelId));
  if (!channel) throw notFound('channel_not_found');
  const m = await requireMember(ctx, channel.serverId, userId).catch((e) => {
    // Do not reveal channels of servers the user is not in.
    if (e?.status === 404) throw notFound('channel_not_found');
    throw e;
  });
  const ow = (await loadOverwrites(ctx, [channelId])).get(channelId) ?? [];
  const perms = channelPermsFor(m, ow);
  if (!has(perms, Permission.ViewChannel)) throw notFound('channel_not_found');
  return { channel, m, perms };
}

export const canGrant = (actorPerms: bigint, wanted: bigint): boolean =>
  has(actorPerms, Permission.Administrator) || (wanted & ~actorPerms) === 0n;

export { ALL_PERMISSIONS };
