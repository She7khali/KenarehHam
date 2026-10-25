import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { attachments, channels, dmParticipants, messages, readStates, userBlocks, users, type Channel } from '../db/schema';
import { HttpError, badRequest, forbidden, isUniqueViolation, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { channelAccess, isDmType, type ChannelAccess } from './access';
import * as push from './push';
import { removeBlobs } from './attachments';
import * as e2ee from './e2ee';
import { areFriends, dropFriendship, friendsRequired, isBlockedEitherWay, relationsOf, rowsOf, sharesServer, type Relation } from './friends';

export const MAX_GROUP_MEMBERS = 10;
export const MAX_GROUP_NAME = 60;
const UNREAD_CAP = 99;

export interface PersonDto {
  id: string;
  username: string;
  displayName: string;
}

export interface PersonWithRelation extends PersonDto {
  relation: Relation;
}

export interface DmDto {
  id: string;
  type: 'dm' | 'group_dm';
  name: string | null;
  encryptionMode: 'server' | 'e2ee';
  ownerId: string | null;
  participants: PersonDto[];
  lastMessageId: string | null;
  lastReadId: string | null;
  /** messages from other people you have not read (capped at 99) */
  unread: number;
  createdAt: string;
}

export const pairKey = (a: string, b: string) => [a, b].sort().join(':');

const generic = () => forbidden('dm_unavailable', 'You cannot message this person.');

// ---------------------------------------------------------------------------
// who may message whom
// ---------------------------------------------------------------------------

/**
 * Same generic error for "no such user", "disabled", "blocked", "not friends" and "no shared server", so none of them is revealed.
 * New conversations need a friendship unless the platform setting is switched off (then a shared server is enough).
 */
export async function assertCanDm(ctx: AppContext, me: string, target: string): Promise<void> {
  if (me === target) throw badRequest('dm_self', 'You cannot message yourself.');
  const [u] = await ctx.db.select({ status: users.status }).from(users).where(eq(users.id, target));
  if (!u || u.status !== 'active') throw generic();
  if (await isBlockedEitherWay(ctx, me, target)) throw generic();
  if (await friendsRequired(ctx)) {
    if (!(await areFriends(ctx, me, target))) throw generic();
  } else if (!(await sharesServer(ctx, me, target))) throw generic();
}

/** People you could start a conversation with: members of servers you are in, minus blocks either way. */
export async function searchPeople(ctx: AppContext, me: string, q: string): Promise<PersonWithRelation[]> {
  await hit(ctx.kv, `people:${me}`, 60, 60);
  const term = q.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
  if (!term) return [];
  const res = await ctx.db.execute(sql`
    SELECT DISTINCT u.id, u.username, u.display_name AS "displayName"
    FROM users u
    JOIN server_members a ON a.user_id = u.id
    JOIN server_members b ON b.server_id = a.server_id AND b.user_id = ${me}
    WHERE u.id <> ${me} AND u.status = 'active'
      AND (u.username_lower LIKE ${term + '%'} OR lower(u.display_name) LIKE ${'%' + term + '%'})
      AND NOT EXISTS (
        SELECT 1 FROM user_blocks k
        WHERE (k.blocker_id = ${me} AND k.blocked_id = u.id) OR (k.blocker_id = u.id AND k.blocked_id = ${me})
      )
    ORDER BY "displayName"
    LIMIT 20`);
  const found = rowsOf(res) as PersonDto[];
  const rel = await relationsOf(ctx, me, found.map((p) => p.id));
  return found.map((p) => ({ ...p, relation: rel.get(p.id) ?? 'none' }));
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

function groupName(ctx: AppContext, c: Channel): string | null {
  if (c.type !== 'group_dm' || !c.name) return null;
  try {
    return ctx.keyring.openText(c.name, 'messages', `dmname:${c.id}`);
  } catch {
    return null;
  }
}

async function buildDtos(ctx: AppContext, me: string, rows: Channel[]): Promise<DmDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const people = await ctx.db
    .select({ channelId: dmParticipants.channelId, id: users.id, username: users.username, displayName: users.displayName, joinedAt: dmParticipants.joinedAt })
    .from(dmParticipants)
    .innerJoin(users, eq(users.id, dmParticipants.userId))
    .where(inArray(dmParticipants.channelId, ids))
    .orderBy(asc(dmParticipants.joinedAt), asc(users.id));
  const last = await ctx.db
    .select({ channelId: messages.channelId, id: sql<string>`max(${messages.id})` })
    .from(messages)
    .where(and(inArray(messages.channelId, ids), sql`${messages.threadId} is null`))
    .groupBy(messages.channelId);
  const reads = await ctx.db.select().from(readStates).where(and(eq(readStates.userId, me), inArray(readStates.channelId, ids)));
  const unreadRows = await ctx.db
    .select({ channelId: messages.channelId, n: sql<number>`count(*)` })
    .from(messages)
    .leftJoin(readStates, and(eq(readStates.channelId, messages.channelId), eq(readStates.userId, me)))
    .where(
      and(
        inArray(messages.channelId, ids),
        sql`${messages.threadId} is null`,
        ne(messages.authorId, me),
        sql`${messages.id} > coalesce(${readStates.lastReadId}, '')`,
      ),
    )
    .groupBy(messages.channelId);
  const lastBy = new Map(last.map((l) => [l.channelId, l.id]));
  const readBy = new Map(reads.map((r) => [r.channelId, r.lastReadId]));
  const unreadBy = new Map(unreadRows.map((u) => [u.channelId, Number(u.n)]));
  return rows.map((c) => ({
    id: c.id,
    type: c.type as 'dm' | 'group_dm',
    name: groupName(ctx, c),
    encryptionMode: c.encryptionMode as 'server' | 'e2ee',
    ownerId: c.ownerId,
    participants: people.filter((p) => p.channelId === c.id).map((p) => ({ id: p.id, username: p.username, displayName: p.displayName })),
    lastMessageId: lastBy.get(c.id) ?? null,
    lastReadId: readBy.get(c.id) ?? null,
    unread: Math.min(UNREAD_CAP, unreadBy.get(c.id) ?? 0),
    createdAt: c.createdAt.toISOString(),
  }));
}

const byActivity = (a: DmDto, b: DmDto) => (b.lastMessageId ?? b.id).localeCompare(a.lastMessageId ?? a.id);

/** Open conversations (the ones you have not closed), most recently active first. */
export async function listDms(ctx: AppContext, me: string): Promise<DmDto[]> {
  const mine = await ctx.db
    .select({ channelId: dmParticipants.channelId })
    .from(dmParticipants)
    .where(and(eq(dmParticipants.userId, me), sql`${dmParticipants.hiddenAt} is null`));
  if (mine.length === 0) return [];
  const rows = await ctx.db.select().from(channels).where(inArray(channels.id, mine.map((m) => m.channelId)));
  return (await buildDtos(ctx, me, rows)).sort(byActivity);
}

export async function getDm(ctx: AppContext, me: string, channelId: string): Promise<DmDto> {
  const access = await channelAccess(ctx, me, channelId);
  if (!isDmType(access.channel.type)) throw notFound('channel_not_found');
  return (await buildDtos(ctx, me, [access.channel]))[0];
}

/** Used by the realtime and notification code. */
export async function participantIds(ctx: AppContext, channelId: string): Promise<string[]> {
  return (await ctx.db.select({ id: dmParticipants.userId }).from(dmParticipants).where(eq(dmParticipants.channelId, channelId))).map((r) => r.id);
}

function changed(ctx: AppContext, ids: string[], channelId: string) {
  for (const id of ids) ctx.rt.toUser(id, 'dm.changed', { channelId });
}

/** ADR-030: chosen when a conversation is made, fixed for its life. */
function encryptionOf(value: string | undefined): 'server' | 'e2ee' {
  if (value === undefined || value === 'server') return 'server';
  if (value === 'e2ee') return 'e2ee';
  throw badRequest('invalid_encryption', 'Unknown encryption mode.');
}



// ---------------------------------------------------------------------------
// create / open
// ---------------------------------------------------------------------------

/** Find the conversation with this person, or create it. Re-opens it if you had closed it. */
export async function openDm(ctx: AppContext, me: string, targetId: string, encryption?: string): Promise<DmDto> {
  const mode = encryptionOf(encryption);
  await assertCanDm(ctx, me, targetId);
  // a pair of people can have one standard and one end-to-end encrypted conversation
  const key = mode === 'e2ee' ? `e2ee:${pairKey(me, targetId)}` : pairKey(me, targetId);
  let [existing] = await ctx.db.select().from(channels).where(eq(channels.pairKey, key));
  if (!existing) {
    await hit(ctx.kv, `dm-new:${me}`, 20, 3600); // 20 new conversations / hour
    const id = newId(ctx.now());
    if (mode === 'e2ee') await e2ee.requireReady(ctx, [me, targetId]);
    try {
      await ctx.db.transaction(async (tx) => {
        // e2ee: born without a key (the first key is bound to this id, so a browser makes it right after: epoch 0 -> 1)
        await tx.insert(channels).values({ id, serverId: null, type: 'dm', name: '', pairKey: key, encryptionMode: mode, e2eeRotate: mode === 'e2ee', createdAt: new Date(ctx.now()) });
        await tx.insert(dmParticipants).values([
          { channelId: id, userId: me, addedBy: me },
          { channelId: id, userId: targetId, addedBy: me, hiddenAt: new Date(ctx.now()) }, // stays out of their list until the first message
        ]);
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e; // two people opened it at the same moment: use the one that won
    }
    [existing] = await ctx.db.select().from(channels).where(eq(channels.pairKey, key));
  }
  await ctx.db.update(dmParticipants).set({ hiddenAt: null }).where(and(eq(dmParticipants.channelId, existing.id), eq(dmParticipants.userId, me)));
  changed(ctx, [me], existing.id);
  return getDm(ctx, me, existing.id);
}

export async function createGroup(ctx: AppContext, me: string, input: { memberIds: string[]; name?: string; encryption?: string }): Promise<DmDto> {
  const mode = encryptionOf(input.encryption);
  const others = [...new Set(input.memberIds)].filter((id) => id !== me);
  if (others.length < 2) throw badRequest('group_too_small', 'A group needs at least two other people.');
  if (others.length + 1 > MAX_GROUP_MEMBERS) throw badRequest('group_too_big', `A group holds at most ${MAX_GROUP_MEMBERS} people.`);
  for (const id of others) await assertCanDm(ctx, me, id);
  await hit(ctx.kv, `dm-new:${me}`, 20, 3600);
  const id = newId(ctx.now());
  const name = (input.name ?? '').trim().slice(0, MAX_GROUP_NAME);
  if (mode === 'e2ee') await e2ee.requireReady(ctx, [me, ...others]);
  await ctx.db.transaction(async (tx) => {
    await tx.insert(channels).values({
      id,
      serverId: null,
      type: 'group_dm',
      name: name ? ctx.keyring.seal(name, 'messages', `dmname:${id}`) : '',
      ownerId: me,
      encryptionMode: mode,
      e2eeRotate: mode === 'e2ee',
      createdAt: new Date(ctx.now()),
    });
    await tx.insert(dmParticipants).values([me, ...others].map((userId) => ({ channelId: id, userId, addedBy: me })));
  });
  changed(ctx, [me, ...others], id);
  return getDm(ctx, me, id);
}

// ---------------------------------------------------------------------------
// managing a conversation
// ---------------------------------------------------------------------------

async function groupAccess(ctx: AppContext, me: string, channelId: string): Promise<ChannelAccess & { ids: string[] }> {
  const access = await channelAccess(ctx, me, channelId);
  if (access.channel.type !== 'group_dm') throw badRequest('not_a_group', 'This is not a group conversation.');
  return { ...access, ids: access.participantIds ?? [] };
}

export async function renameGroup(ctx: AppContext, me: string, channelId: string, rawName: string): Promise<DmDto> {
  const { channel, ids } = await groupAccess(ctx, me, channelId);
  if (channel.ownerId !== me) throw forbidden('not_group_owner', 'Only the person who made the group can do that.');
  const name = rawName.trim().slice(0, MAX_GROUP_NAME);
  await ctx.db.update(channels).set({ name: name ? ctx.keyring.seal(name, 'messages', `dmname:${channelId}`) : '' }).where(eq(channels.id, channelId));
  changed(ctx, ids, channelId);
  return getDm(ctx, me, channelId);
}

export async function addToGroup(ctx: AppContext, me: string, channelId: string, memberIds: string[]): Promise<DmDto> {
  const { channel, ids } = await groupAccess(ctx, me, channelId);
  if (channel.ownerId !== me) throw forbidden('not_group_owner', 'Only the person who made the group can do that.');
  const add = [...new Set(memberIds)].filter((id) => !ids.includes(id));
  if (add.length === 0) throw badRequest('nothing_to_add', 'Those people are already in the group.');
  if (ids.length + add.length > MAX_GROUP_MEMBERS) throw badRequest('group_too_big', `A group holds at most ${MAX_GROUP_MEMBERS} people.`);
  for (const id of add) await assertCanDm(ctx, me, id);
  await ctx.db.insert(dmParticipants).values(add.map((userId) => ({ channelId, userId, addedBy: me })));
  await e2ee.needsRotation(ctx.db, channelId); // the new people must not read what was said before they came
  changed(ctx, [...ids, ...add], channelId);
  return getDm(ctx, me, channelId);
}

async function deleteConversation(ctx: AppContext, channelId: string, notify: string[]) {
  const blobIds = (await ctx.db.select({ id: attachments.id }).from(attachments).where(eq(attachments.channelId, channelId))).map((r) => r.id);
  await ctx.db.delete(channels).where(eq(channels.id, channelId)); // messages, reactions, tokens, files, participants cascade
  await removeBlobs(ctx, blobIds);
  changed(ctx, notify, channelId);
  await ctx.rt.revalidateChannel(channelId);
}

async function removePerson(ctx: AppContext, channelId: string, userId: string, ids: string[], ownerId: string | null) {
  await ctx.db.delete(dmParticipants).where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, userId)));
  await e2ee.needsRotation(ctx.db, channelId); // and the person who left must not read what comes after
  const rest = ids.filter((id) => id !== userId);
  if (rest.length === 0) return deleteConversation(ctx, channelId, [userId]);
  if (ownerId === userId) {
    const [next] = await ctx.db
      .select({ id: dmParticipants.userId })
      .from(dmParticipants)
      .where(eq(dmParticipants.channelId, channelId))
      .orderBy(asc(dmParticipants.joinedAt), asc(dmParticipants.userId))
      .limit(1);
    await ctx.db.update(channels).set({ ownerId: next.id }).where(eq(channels.id, channelId));
  }
  changed(ctx, [userId, ...rest], channelId);
  await ctx.rt.revalidateChannel(channelId);
}

export async function leaveGroup(ctx: AppContext, me: string, channelId: string): Promise<void> {
  const { channel, ids } = await groupAccess(ctx, me, channelId);
  await removePerson(ctx, channelId, me, ids, channel.ownerId);
}

export async function removeFromGroup(ctx: AppContext, me: string, channelId: string, targetId: string): Promise<void> {
  const { channel, ids } = await groupAccess(ctx, me, channelId);
  if (channel.ownerId !== me) throw forbidden('not_group_owner', 'Only the person who made the group can do that.');
  if (targetId === me) throw badRequest('use_leave', 'Use "leave" to leave a group.');
  if (!ids.includes(targetId)) throw notFound('participant_not_found');
  await removePerson(ctx, channelId, targetId, ids, channel.ownerId);
}

/** Close a conversation for yourself only. The other people keep it, and a new message brings it back. */
export async function hideDm(ctx: AppContext, me: string, channelId: string): Promise<void> {
  const access = await channelAccess(ctx, me, channelId);
  if (!isDmType(access.channel.type)) throw notFound('channel_not_found');
  await ctx.db
    .update(dmParticipants)
    .set({ hiddenAt: new Date(ctx.now()) })
    .where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, me)));
  changed(ctx, [me], channelId);
}

// ---------------------------------------------------------------------------
// hooks used by the message code
// ---------------------------------------------------------------------------

/** Refuse writing into a 1:1 conversation when either person blocked the other (group members stay in a group). */
export async function assertDmWritable(ctx: AppContext, me: string, access: ChannelAccess): Promise<void> {
  if (access.channel.type !== 'dm') return;
  const other = (access.participantIds ?? []).find((id) => id !== me);
  if (!other || (await isBlockedEitherWay(ctx, me, other))) throw generic();
  const [u] = await ctx.db.select({ status: users.status }).from(users).where(eq(users.id, other));
  if (!u || u.status !== 'active') throw generic();
}

/** After a message was stored: bring the conversation back for everyone and tell their clients. */
export async function afterDmMessage(ctx: AppContext, access: ChannelAccess, authorId: string, messageId: string): Promise<void> {
  const ids = access.participantIds ?? [];
  await ctx.db
    .update(dmParticipants)
    .set({ hiddenAt: null })
    .where(and(eq(dmParticipants.channelId, access.channel.id), isNotNull(dmParticipants.hiddenAt)));
  for (const id of ids) ctx.rt.toUser(id, 'dm.activity', { channelId: access.channel.id, messageId, authorId });
  push.notify(ctx, ids.filter((id) => id !== authorId), 'dm', `/dm/${access.channel.id}`);
}

// ---------------------------------------------------------------------------
// blocking
// ---------------------------------------------------------------------------

export async function listBlocks(ctx: AppContext, me: string): Promise<PersonDto[]> {
  return ctx.db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(userBlocks)
    .innerJoin(users, eq(users.id, userBlocks.blockedId))
    .where(eq(userBlocks.blockerId, me))
    .orderBy(desc(userBlocks.createdAt));
}

/** Returns the id of the 1:1 conversation between the two, if there is one (so its call can be re-checked). */
export async function blockUser(ctx: AppContext, me: string, targetId: string): Promise<string | null> {
  if (me === targetId) throw badRequest('block_self', 'You cannot block yourself.');
  const [u] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, targetId));
  if (!u) throw notFound('user_not_found');
  await hit(ctx.kv, `block:${me}`, 30, 3600);
  await ctx.db.insert(userBlocks).values({ blockerId: me, blockedId: targetId }).onConflictDoNothing();
  await dropFriendship(ctx, me, targetId); // a block ends a friendship and cancels pending requests
  const [pair] = await ctx.db.select({ id: channels.id }).from(channels).where(eq(channels.pairKey, pairKey(me, targetId)));
  return pair?.id ?? null;
}

export async function unblockUser(ctx: AppContext, me: string, targetId: string): Promise<void> {
  await ctx.db.delete(userBlocks).where(and(eq(userBlocks.blockerId, me), eq(userBlocks.blockedId, targetId)));
}
