import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from '../context';
import { messages, pollVotes, polls } from '../db/schema';
import { HttpError, badRequest, forbidden, notFound } from '../lib/errors';
import { hit } from '../security/rate-limit';
import { requirePerm } from './access';
import { requireTextChannel, toDtos, type MessageDto } from './messages';
import { isClosed, pollsFor } from './polls';

/** Pinned messages and poll votes (1.5.0). */

export const MAX_PINS = 50;

async function messageIn(ctx: AppContext, userId: string, messageId: string) {
  const [row] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  if (!row) throw notFound('message_not_found');
  // a message you cannot see does not exist for you
  const access = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  requirePerm(access.perms, Permission.ViewChannel);
  return { row, access };
}

async function broadcastAndReturn(ctx: AppContext, id: string, userId: string): Promise<MessageDto> {
  const [row] = await ctx.db.select().from(messages).where(eq(messages.id, id));
  const [broadcast] = await toDtos(ctx, [row], null);
  ctx.rt.toChannel(row.channelId, 'message.update', broadcast);
  const [mine] = await toDtos(ctx, [row], userId);
  return mine;
}

// ---------------------------------------------------------------------------
// pins
// ---------------------------------------------------------------------------

/** In a server: needs Manage Messages. In a conversation: anybody in it. Thread replies cannot be pinned. */
export async function setPinned(ctx: AppContext, userId: string, messageId: string, pinned: boolean): Promise<MessageDto> {
  const { row, access } = await messageIn(ctx, userId, messageId);
  if (!access.participantIds && !has(access.perms, Permission.ManageMessages)) throw forbidden('missing_permission', 'Only people who can manage messages pin them here.');
  if (row.threadId) throw badRequest('pin_thread_message', 'Messages inside a thread cannot be pinned.');
  await hit(ctx.kv, `pin:${userId}`, 30, 60);
  if (pinned && !row.pinnedAt) {
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(messages).where(and(eq(messages.channelId, row.channelId), isNotNull(messages.pinnedAt)));
    if (Number(n) >= MAX_PINS) throw new HttpError(409, 'too_many_pins', `A channel holds at most ${MAX_PINS} pinned messages. Unpin one first.`);
    await ctx.db.update(messages).set({ pinnedAt: new Date(ctx.now()), pinnedBy: userId }).where(eq(messages.id, messageId));
  } else if (!pinned && row.pinnedAt) {
    await ctx.db.update(messages).set({ pinnedAt: null, pinnedBy: null }).where(eq(messages.id, messageId));
  }
  ctx.logs.http.info('message_pin', { user: userId, message: messageId, pinned });
  return broadcastAndReturn(ctx, messageId, userId);
}

export async function listPins(ctx: AppContext, userId: string, channelId: string): Promise<{ items: MessageDto[] }> {
  const access = await requireTextChannel(ctx, userId, channelId);
  requirePerm(access.perms, Permission.ReadHistory);
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(and(eq(messages.channelId, channelId), isNotNull(messages.pinnedAt)))
    .orderBy(desc(messages.pinnedAt))
    .limit(MAX_PINS);
  return { items: await toDtos(ctx, rows, userId) };
}

// ---------------------------------------------------------------------------
// polls
// ---------------------------------------------------------------------------

/** My answers (replaces earlier ones; an empty list takes my vote back). */
export async function vote(ctx: AppContext, userId: string, messageId: string, options: number[]): Promise<MessageDto> {
  const { access } = await messageIn(ctx, userId, messageId);
  requirePerm(access.perms, Permission.ReadHistory);
  const [poll] = await ctx.db.select().from(polls).where(eq(polls.messageId, messageId));
  if (!poll) throw badRequest('not_a_poll', 'This message is not a poll.');
  if (isClosed(ctx, poll)) throw new HttpError(409, 'poll_closed', 'This poll is closed.');
  await hit(ctx.kv, `vote:${userId}`, 30, 60);
  const total = (await pollsFor(ctx, [messageId], null)).get(messageId)?.options.length ?? 0;
  const chosen = [...new Set(options)];
  if (chosen.some((o) => !Number.isInteger(o) || o < 0 || o >= total)) throw badRequest('poll_option', 'That answer does not exist.');
  if (!poll.multi && chosen.length > 1) throw badRequest('poll_single', 'Pick one answer in this poll.');
  await ctx.db.transaction(async (tx) => {
    await tx.delete(pollVotes).where(and(eq(pollVotes.messageId, messageId), eq(pollVotes.userId, userId)));
    if (chosen.length) await tx.insert(pollVotes).values(chosen.map((option) => ({ messageId, userId, option, createdAt: new Date(ctx.now()) })));
  });
  return broadcastAndReturn(ctx, messageId, userId);
}

/** The author, or someone who can manage messages, ends the voting early. */
export async function closePoll(ctx: AppContext, userId: string, messageId: string): Promise<MessageDto> {
  const { row, access } = await messageIn(ctx, userId, messageId);
  const [poll] = await ctx.db.select().from(polls).where(eq(polls.messageId, messageId));
  if (!poll) throw badRequest('not_a_poll', 'This message is not a poll.');
  if (row.authorId !== userId && !has(access.perms, Permission.ManageMessages)) throw forbidden('missing_permission', 'Only the person who started the poll can close it.');
  if (!isClosed(ctx, poll)) await ctx.db.update(polls).set({ closedAt: new Date(ctx.now()) }).where(eq(polls.messageId, messageId));
  return broadcastAndReturn(ctx, messageId, userId);
}
