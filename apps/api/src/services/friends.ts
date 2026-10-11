import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { friendships, userBlocks, users } from '../db/schema';
import { badRequest, forbidden } from '../lib/errors';
import { hit } from '../security/rate-limit';
import { getSetting } from './common';
import * as push from './push';

export interface PersonRef {
  id: string;
  username: string;
  displayName: string;
}

export type Relation = 'none' | 'friends' | 'pending_out' | 'pending_in';

/** Same answer for every reason (no such user, disabled, no shared server, blocked) so none of them can be probed. */
const generic = () => forbidden('friend_unavailable', 'You cannot send a friend request to this person.');

/** drizzle returns different shapes for node-postgres and PGlite */
export function rowsOf(res: unknown): unknown[] {
  const r = res as { rows?: unknown[] } | unknown[];
  return Array.isArray(r) ? r : (r.rows ?? []);
}

export const pairOf = (a: string, b: string): { lowId: string; highId: string } => (a < b ? { lowId: a, highId: b } : { lowId: b, highId: a });
const pairWhere = (a: string, b: string) => {
  const p = pairOf(a, b);
  return and(eq(friendships.lowId, p.lowId), eq(friendships.highId, p.highId));
};

// ---------------------------------------------------------------------------
// shared relationship helpers (also used by the DM code)
// ---------------------------------------------------------------------------

export async function isBlockedEitherWay(ctx: AppContext, a: string, b: string): Promise<boolean> {
  const rows = await ctx.db
    .select({ x: userBlocks.blockerId })
    .from(userBlocks)
    .where(sql`(${userBlocks.blockerId} = ${a} AND ${userBlocks.blockedId} = ${b}) OR (${userBlocks.blockerId} = ${b} AND ${userBlocks.blockedId} = ${a})`)
    .limit(1);
  return rows.length > 0;
}

export async function sharesServer(ctx: AppContext, a: string, b: string): Promise<boolean> {
  const res = await ctx.db.execute(
    sql`SELECT 1 FROM server_members x JOIN server_members y ON y.server_id = x.server_id WHERE x.user_id = ${a} AND y.user_id = ${b} LIMIT 1`,
  );
  return rowsOf(res).length > 0;
}

/** Platform setting: must two people be friends before they can start a conversation? (default yes) */
export const friendsRequired = (ctx: AppContext): Promise<boolean> => getSetting<boolean>(ctx.db, 'dm_requires_friends', true);

export async function areFriends(ctx: AppContext, a: string, b: string): Promise<boolean> {
  const [row] = await ctx.db.select({ s: friendships.status }).from(friendships).where(and(pairWhere(a, b), eq(friendships.status, 'accepted')));
  return !!row;
}

/** Called when someone blocks: a block ends a friendship and cancels any pending request between the two. */
export async function dropFriendship(ctx: AppContext, a: string, b: string): Promise<void> {
  await ctx.db.delete(friendships).where(pairWhere(a, b));
  notify(ctx, [a, b]);
}

function notify(ctx: AppContext, ids: string[]) {
  for (const id of ids) ctx.rt.toUser(id, 'friend.changed', {});
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

export interface FriendsDto {
  friends: PersonRef[];
  /** people who asked you */
  incoming: PersonRef[];
  /** people you asked */
  outgoing: PersonRef[];
  /** when true, new conversations need a friendship (platform setting) */
  dmRequiresFriends: boolean;
}

export async function listFriends(ctx: AppContext, me: string): Promise<FriendsDto> {
  const rows = await ctx.db
    .select()
    .from(friendships)
    .where(or(eq(friendships.lowId, me), eq(friendships.highId, me)));
  const otherId = (r: (typeof rows)[number]) => (r.lowId === me ? r.highId : r.lowId);
  const ids = rows.map(otherId);
  const people = ids.length
    ? await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName, status: users.status }).from(users).where(inArray(users.id, ids))
    : [];
  const byId = new Map(people.filter((p) => p.status === 'active').map((p) => [p.id, { id: p.id, username: p.username, displayName: p.displayName }]));
  const pick = (pred: (r: (typeof rows)[number]) => boolean) =>
    rows
      .filter(pred)
      .map((r) => byId.get(otherId(r)))
      .filter((p): p is PersonRef => !!p)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return {
    friends: pick((r) => r.status === 'accepted'),
    incoming: pick((r) => r.status === 'pending' && r.requestedBy !== me),
    outgoing: pick((r) => r.status === 'pending' && r.requestedBy === me),
    dmRequiresFriends: await friendsRequired(ctx),
  };
}

/** How each of these people relates to me (for the people search). */
export async function relationsOf(ctx: AppContext, me: string, ids: string[]): Promise<Map<string, Relation>> {
  const out = new Map<string, Relation>(ids.map((id) => [id, 'none']));
  if (ids.length === 0) return out;
  const rows = await ctx.db
    .select()
    .from(friendships)
    .where(or(eq(friendships.lowId, me), eq(friendships.highId, me)));
  for (const r of rows) {
    const other = r.lowId === me ? r.highId : r.lowId;
    if (!out.has(other)) continue;
    out.set(other, r.status === 'accepted' ? 'friends' : r.requestedBy === me ? 'pending_out' : 'pending_in');
  }
  return out;
}

// ---------------------------------------------------------------------------
// requests
// ---------------------------------------------------------------------------

/**
 * Ask someone to be friends. Needs a shared server (so there is no way to find strangers) and no block.
 * If they already asked you, this accepts their request.
 */
export async function sendRequest(ctx: AppContext, me: string, targetId: string): Promise<{ status: 'pending' | 'friends' }> {
  if (me === targetId) throw badRequest('friend_self', 'You cannot add yourself.');
  const [u] = await ctx.db.select({ status: users.status }).from(users).where(eq(users.id, targetId));
  if (!u || u.status !== 'active') throw generic();
  if (await isBlockedEitherWay(ctx, me, targetId)) throw generic();

  const [existing] = await ctx.db.select().from(friendships).where(pairWhere(me, targetId));
  if (existing?.status === 'accepted') return { status: 'friends' };
  if (existing && existing.requestedBy === me) return { status: 'pending' }; // already asked: nothing new
  if (existing) {
    // they asked me first: asking back means yes
    await ctx.db.update(friendships).set({ status: 'accepted', acceptedAt: new Date(ctx.now()) }).where(pairWhere(me, targetId));
    notify(ctx, [me, targetId]);
    return { status: 'friends' };
  }

  if (!(await sharesServer(ctx, me, targetId))) throw generic();
  await hit(ctx.kv, `friend-req:${me}`, 20, 3600); // 20 requests / hour
  const p = pairOf(me, targetId);
  await ctx.db.insert(friendships).values({ ...p, requestedBy: me, createdAt: new Date(ctx.now()) }).onConflictDoNothing();
  notify(ctx, [me, targetId]);
  push.notify(ctx, [targetId], 'friend', '/dm/friends');
  const [now] = await ctx.db.select().from(friendships).where(pairWhere(me, targetId));
  return { status: now?.status === 'accepted' ? 'friends' : 'pending' };
}

export async function acceptRequest(ctx: AppContext, me: string, fromId: string): Promise<void> {
  const res = await ctx.db
    .update(friendships)
    .set({ status: 'accepted', acceptedAt: new Date(ctx.now()) })
    .where(and(pairWhere(me, fromId), eq(friendships.status, 'pending'), eq(friendships.requestedBy, fromId)))
    .returning({ low: friendships.lowId });
  if (res.length === 0) throw badRequest('no_request', 'There is no request from this person.');
  notify(ctx, [me, fromId]);
}

/** Decline a request you received, or cancel one you sent. Quietly does nothing when there is none. */
export async function dropRequest(ctx: AppContext, me: string, otherId: string): Promise<void> {
  const res = await ctx.db.delete(friendships).where(and(pairWhere(me, otherId), eq(friendships.status, 'pending'))).returning({ low: friendships.lowId });
  if (res.length) notify(ctx, [me, otherId]);
}

/** Remove a friend. Existing conversations stay; starting new ones needs a new friendship. */
export async function removeFriend(ctx: AppContext, me: string, otherId: string): Promise<void> {
  const res = await ctx.db.delete(friendships).where(and(pairWhere(me, otherId), eq(friendships.status, 'accepted'))).returning({ low: friendships.lowId });
  if (res.length) notify(ctx, [me, otherId]);
}
