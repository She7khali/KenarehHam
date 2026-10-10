import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from '../context';
import { messages, readStates, users, type Message } from '../db/schema';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { channelAccess, requirePerm } from './access';

export const MAX_MESSAGE_CHARS = 4000;

export interface MessageDto {
  id: string;
  channelId: string;
  author: { id: string; username: string; displayName: string };
  content: string;
  createdAt: string;
  editedAt: string | null;
}

function cleanContent(raw: string): string {
  const v = raw.replace(/\r\n/g, '\n').trim();
  if (v.length === 0) throw badRequest('empty_message', 'Message is empty.');
  if (v.length > MAX_MESSAGE_CHARS) throw badRequest('message_too_long', `Messages are limited to ${MAX_MESSAGE_CHARS} characters.`);
  return v;
}

function decrypt(ctx: AppContext, row: Pick<Message, 'id' | 'contentEnc'>): string {
  try {
    return ctx.keyring.openText(row.contentEnc, 'messages', `msg:${row.id}`);
  } catch {
    // wrong key or corrupted row: never crash a whole page because of one message
    return '[unreadable message]';
  }
}

async function toDtos(ctx: AppContext, rows: Message[]): Promise<MessageDto[]> {
  const ids = [...new Set(rows.map((r) => r.authorId))];
  const authors = ids.length
    ? await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, ids))
    : [];
  const byId = new Map(authors.map((a) => [a.id, a]));
  return rows.map((r) => ({
    id: r.id,
    channelId: r.channelId,
    author: byId.get(r.authorId) ?? { id: r.authorId, username: 'unknown', displayName: 'Unknown' },
    content: decrypt(ctx, r),
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt?.toISOString() ?? null,
  }));
}

async function requireTextChannel(ctx: AppContext, userId: string, channelId: string) {
  const access = await channelAccess(ctx, userId, channelId);
  if (access.channel.type !== 'text') throw badRequest('not_a_text_channel', 'This channel does not hold messages.');
  return access;
}

export async function listMessages(ctx: AppContext, userId: string, channelId: string, opts: { before?: string; limit: number }) {
  const { perms } = await requireTextChannel(ctx, userId, channelId);
  requirePerm(perms, Permission.ReadHistory);
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(opts.before ? and(eq(messages.channelId, channelId), lt(messages.id, opts.before)) : eq(messages.channelId, channelId))
    .orderBy(desc(messages.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return { items: await toDtos(ctx, page), hasMore: rows.length > opts.limit };
}

async function bumpRead(ctx: AppContext, userId: string, channelId: string, messageId: string) {
  await ctx.db
    .insert(readStates)
    .values({ userId, channelId, lastReadId: messageId })
    .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { lastReadId: messageId }, setWhere: lt(readStates.lastReadId, messageId) });
}

export async function sendMessage(ctx: AppContext, userId: string, channelId: string, rawContent: string): Promise<MessageDto> {
  const { perms } = await requireTextChannel(ctx, userId, channelId);
  requirePerm(perms, Permission.SendMessages);
  const content = cleanContent(rawContent);
  await hit(ctx.kv, `msg:${userId}`, 10, 10); // 10 messages / 10 s per user

  const id = newId(ctx.now());
  const [row] = await ctx.db
    .insert(messages)
    .values({ id, channelId, authorId: userId, contentEnc: ctx.keyring.seal(content, 'messages', `msg:${id}`), createdAt: new Date(ctx.now()) })
    .returning();
  await bumpRead(ctx, userId, channelId, id); // your own message is never "unread" for you
  const [dto] = await toDtos(ctx, [row]);
  ctx.rt.toChannel(channelId, 'message.new', dto);
  return dto;
}

async function loadOwnMessage(ctx: AppContext, id: string) {
  const [row] = await ctx.db.select().from(messages).where(eq(messages.id, id));
  if (!row) throw notFound('message_not_found');
  return row;
}

export async function editMessage(ctx: AppContext, userId: string, messageId: string, rawContent: string): Promise<MessageDto> {
  const row = await loadOwnMessage(ctx, messageId);
  const { perms } = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (row.authorId !== userId) throw forbidden('not_author', 'You can only edit your own messages.');
  requirePerm(perms, Permission.SendMessages);
  const content = cleanContent(rawContent);
  const [updated] = await ctx.db
    .update(messages)
    .set({ contentEnc: ctx.keyring.seal(content, 'messages', `msg:${messageId}`), editedAt: new Date(ctx.now()) })
    .where(eq(messages.id, messageId))
    .returning();
  const [dto] = await toDtos(ctx, [updated]);
  ctx.rt.toChannel(row.channelId, 'message.update', dto);
  return dto;
}

export async function deleteMessage(ctx: AppContext, userId: string, messageId: string) {
  const row = await loadOwnMessage(ctx, messageId);
  const { perms } = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (row.authorId !== userId && !has(perms, Permission.ManageMessages)) throw forbidden('missing_permission', 'You cannot delete this message.');
  // hard delete: the encrypted body is gone, not just hidden
  await ctx.db.delete(messages).where(eq(messages.id, messageId));
  ctx.rt.toChannel(row.channelId, 'message.delete', { id: messageId, channelId: row.channelId });
}

export async function markRead(ctx: AppContext, userId: string, channelId: string, messageId: string) {
  await requireTextChannel(ctx, userId, channelId);
  const [row] = await ctx.db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, messageId), eq(messages.channelId, channelId)));
  if (!row) throw notFound('message_not_found');
  await bumpRead(ctx, userId, channelId, messageId);
}
