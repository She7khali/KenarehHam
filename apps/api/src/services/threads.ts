import { and, desc, eq, lt } from 'drizzle-orm';
import { Permission } from '@kenareham/shared';
import type { AppContext } from '../context';
import { messages, threads } from '../db/schema';
import { badRequest, notFound } from '../lib/errors';
import { snippet } from '../lib/content';
import { newId } from '../lib/ids';
import { requirePerm } from './access';
import { decryptMessage, requireTextChannel, toDtos } from './messages';

const cleanName = (raw: string): string => {
  const v = raw.trim().replace(/\s+/g, ' ');
  if (v.length < 1 || v.length > 80) throw badRequest('validation', 'Thread name must be 1-80 characters.');
  return v;
};

/** Start a thread under a message (idempotent: returns the existing thread when there is one). */
export async function createThread(ctx: AppContext, userId: string, messageId: string, rawName?: string) {
  const [parent] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  if (!parent) throw notFound('message_not_found');
  const access = await requireTextChannel(ctx, userId, parent.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (parent.threadId) throw badRequest('nested_thread', 'Threads cannot be started inside threads.');

  const [existing] = await ctx.db.select().from(threads).where(eq(threads.parentMessageId, messageId));
  if (existing) return { id: existing.id, name: existing.name, channelId: existing.channelId };

  requirePerm(access.perms, Permission.CreateThreads);
  requirePerm(access.perms, Permission.SendMessages);
  const name = rawName?.trim() ? cleanName(rawName) : cleanName(snippet(decryptMessage(ctx, parent), 50) || 'Thread');
  const id = newId(ctx.now());
  await ctx.db.insert(threads).values({ id, channelId: parent.channelId, parentMessageId: messageId, name, createdBy: userId, createdAt: new Date(ctx.now()) });

  // the parent now carries thread info: tell everyone who can see the channel
  const [fresh] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  const [dto] = await toDtos(ctx, [fresh], null);
  ctx.rt.toChannel(parent.channelId, 'message.update', dto);
  return { id, name, channelId: parent.channelId };
}

export async function listThreadMessages(ctx: AppContext, userId: string, threadId: string, opts: { before?: string; limit: number }) {
  const [thread] = await ctx.db.select().from(threads).where(eq(threads.id, threadId));
  if (!thread) throw notFound('thread_not_found');
  const access = await requireTextChannel(ctx, userId, thread.channelId).catch(() => {
    throw notFound('thread_not_found');
  });
  requirePerm(access.perms, Permission.ReadHistory);

  const base = eq(messages.threadId, threadId);
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(opts.before ? and(base, lt(messages.id, opts.before)) : base)
    .orderBy(desc(messages.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const [parentRow] = await ctx.db.select().from(messages).where(eq(messages.id, thread.parentMessageId));
  const [parent] = parentRow ? await toDtos(ctx, [parentRow], userId) : [];
  return {
    thread: { id: thread.id, name: thread.name, channelId: thread.channelId, parent: parent ?? null },
    items: await toDtos(ctx, page, userId),
    hasMore: rows.length > opts.limit,
  };
}
