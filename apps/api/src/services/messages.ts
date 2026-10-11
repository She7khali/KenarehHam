import { and, count, desc, eq, inArray, isNull, lt, max, sql } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from '../context';
import type { Db } from '../db/client';
import { messageMentions, messageReactions, messages, readStates, searchTokens, serverMembers, threads, users, type Message } from '../db/schema';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { MAX_MESSAGE_CHARS, extractMentions, searchWords, snippet } from '../lib/content';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { channelAccess, channelPermsFor, isDmType, loadEffectiveOverwrites, loadMember, requirePerm, type ChannelAccess } from './access';
import * as push from './push';
import { afterDmMessage, assertDmWritable } from './dms';
import { attachmentIdsOf, attachmentsByMessage, claimAttachments, removeBlobs, type AttachmentDto } from './attachments';

export { MAX_MESSAGE_CHARS };

export interface MessageDto {
  id: string;
  channelId: string;
  threadId: string | null;
  author: { id: string; username: string; displayName: string };
  content: string;
  createdAt: string;
  editedAt: string | null;
  /** quote of the message this one answers; `deleted` when the target no longer exists */
  replyTo: { id: string; author: string; snippet: string; deleted: boolean } | null;
  attachments: AttachmentDto[];
  /** aggregated reactions; `me` is only filled for the viewer a DTO was built for (empty in broadcasts) */
  reactions: Array<{ emoji: string; count: number; me: boolean }>;
  mentions: { userIds: string[]; everyone: boolean };
  /** present on messages that started a thread */
  thread: { id: string; name: string; replyCount: number; lastReplyAt: string | null } | null;
}

export interface SendInput {
  content?: string;
  replyToId?: string | null;
  threadId?: string | null;
  attachmentIds?: string[];
}

function cleanContent(raw: string | undefined, hasAttachments: boolean): string {
  const v = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (v.length === 0 && !hasAttachments) throw badRequest('empty_message', 'Message is empty.');
  if (v.length > MAX_MESSAGE_CHARS) throw badRequest('message_too_long', `Messages are limited to ${MAX_MESSAGE_CHARS} characters.`);
  return v;
}

export function decryptMessage(ctx: AppContext, row: Pick<Message, 'id' | 'contentEnc'>): string {
  try {
    return ctx.keyring.openText(row.contentEnc, 'messages', `msg:${row.id}`);
  } catch {
    // wrong key or corrupted row: never crash a whole page because of one message
    return '[unreadable message]';
  }
}

/**
 * Build DTOs for a batch of messages with a fixed number of queries.
 * `viewerId` personalises reaction `me` flags; pass null for broadcasts (everyone gets the same payload).
 */
export async function toDtos(ctx: AppContext, rows: Message[], viewerId: string | null): Promise<MessageDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const replyIds = [...new Set(rows.map((r) => r.replyToId).filter((x): x is string => !!x))];
  const replyRows = replyIds.length ? await ctx.db.select().from(messages).where(inArray(messages.id, replyIds)) : [];

  const authorIds = [...new Set([...rows.map((r) => r.authorId), ...replyRows.map((r) => r.authorId)])];
  const authors = await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, authorIds));
  const authorById = new Map(authors.map((a) => [a.id, a]));
  const replyById = new Map(replyRows.map((r) => [r.id, r]));

  const [atts, reactionRows, mentionRows, threadRows] = await Promise.all([
    attachmentsByMessage(ctx, ids),
    ctx.db
      .select({
        messageId: messageReactions.messageId,
        emoji: messageReactions.emoji,
        n: count(),
        mine: sql<boolean>`coalesce(bool_or(${messageReactions.userId} = ${viewerId ?? ''}), false)`,
      })
      .from(messageReactions)
      .where(inArray(messageReactions.messageId, ids))
      .groupBy(messageReactions.messageId, messageReactions.emoji)
      .orderBy(sql`min(${messageReactions.createdAt})`),
    ctx.db.select().from(messageMentions).where(inArray(messageMentions.messageId, ids)),
    ctx.db.select().from(threads).where(inArray(threads.parentMessageId, ids)),
  ]);

  const threadStats = threadRows.length
    ? await ctx.db
        .select({ threadId: messages.threadId, n: count(), last: max(messages.createdAt) })
        .from(messages)
        .where(inArray(messages.threadId, threadRows.map((t) => t.id)))
        .groupBy(messages.threadId)
    : [];
  const statsByThread = new Map(threadStats.map((s) => [s.threadId, s]));
  const threadByParent = new Map(threadRows.map((t) => [t.parentMessageId, t]));

  return rows.map((r) => {
    const reply = r.replyToId ? replyById.get(r.replyToId) : undefined;
    const t = threadByParent.get(r.id);
    const stat = t ? statsByThread.get(t.id) : undefined;
    return {
      id: r.id,
      channelId: r.channelId,
      threadId: r.threadId,
      author: authorById.get(r.authorId) ?? { id: r.authorId, username: 'unknown', displayName: 'Unknown' },
      content: decryptMessage(ctx, r),
      createdAt: r.createdAt.toISOString(),
      editedAt: r.editedAt?.toISOString() ?? null,
      replyTo: r.replyToId
        ? reply
          ? { id: reply.id, author: authorById.get(reply.authorId)?.displayName ?? 'Unknown', snippet: snippet(decryptMessage(ctx, reply)), deleted: false }
          : { id: r.replyToId, author: '', snippet: '', deleted: true }
        : null,
      attachments: atts.get(r.id) ?? [],
      reactions: reactionRows.filter((x) => x.messageId === r.id).map((x) => ({ emoji: x.emoji, count: Number(x.n), me: viewerId !== null && !!x.mine })),
      mentions: { userIds: mentionRows.filter((m) => m.messageId === r.id).map((m) => m.userId), everyone: r.mentionEveryone },
      thread: t ? { id: t.id, name: t.name, replyCount: Number(stat?.n ?? 0), lastReplyAt: stat?.last ? new Date(stat.last).toISOString() : null } : null,
    };
  });
}

export async function requireTextChannel(ctx: AppContext, userId: string, channelId: string): Promise<ChannelAccess> {
  const access = await channelAccess(ctx, userId, channelId);
  if (access.channel.type !== 'text' && !isDmType(access.channel.type)) throw badRequest('not_a_text_channel', 'This channel does not hold messages.');
  return access;
}

export async function listMessages(ctx: AppContext, userId: string, channelId: string, opts: { before?: string; limit: number }) {
  const { perms } = await requireTextChannel(ctx, userId, channelId);
  requirePerm(perms, Permission.ReadHistory);
  const base = and(eq(messages.channelId, channelId), isNull(messages.threadId)); // thread replies live in their own panel
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(opts.before ? and(base, lt(messages.id, opts.before)) : base)
    .orderBy(desc(messages.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return { items: await toDtos(ctx, page, userId), hasMore: rows.length > opts.limit };
}

export async function bumpRead(ctx: AppContext, userId: string, channelId: string, messageId: string) {
  await ctx.db
    .insert(readStates)
    .values({ userId, channelId, lastReadId: messageId })
    .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { lastReadId: messageId }, setWhere: lt(readStates.lastReadId, messageId) });
}

// ---------------------------------------------------------------------------
// indexing and mentions
// ---------------------------------------------------------------------------

/** Replace the blind-index rows of a message. */
async function indexMessage(ctx: AppContext, db: Db, channelId: string, messageId: string, content: string) {
  await db.delete(searchTokens).where(eq(searchTokens.messageId, messageId));
  const words = searchWords(content);
  if (words.length === 0) return;
  await db
    .insert(searchTokens)
    .values(words.map((w) => ({ channelId, messageId, token: ctx.keyring.blindIndex(w, channelId) })))
    .onConflictDoNothing();
}

/** Mentioned usernames that exist in this server AND can see this channel (so nobody learns about hidden channels). */
async function resolveMentions(ctx: AppContext, access: ChannelAccess, usernames: string[], authorId: string): Promise<string[]> {
  if (usernames.length === 0) return [];
  if (access.participantIds) {
    // direct message: only the people in the conversation can be mentioned
    const people = await ctx.db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, access.participantIds), inArray(users.usernameLower, usernames)));
    return people.map((p) => p.id).filter((id) => id !== authorId);
  }
  const serverId = access.channel.serverId;
  if (!serverId) return [];
  const candidates = await ctx.db
    .select({ id: users.id })
    .from(users)
    .innerJoin(serverMembers, and(eq(serverMembers.userId, users.id), eq(serverMembers.serverId, serverId)))
    .where(inArray(users.usernameLower, usernames));
  const overwrites = (await loadEffectiveOverwrites(ctx, [access.channel])).get(access.channel.id) ?? [];
  const out: string[] = [];
  for (const c of candidates) {
    if (c.id === authorId) continue;
    const m = await loadMember(ctx, serverId, c.id);
    if (m && has(channelPermsFor(m, overwrites), Permission.ViewChannel)) out.push(c.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// send / edit / delete
// ---------------------------------------------------------------------------

export async function sendMessage(ctx: AppContext, userId: string, channelId: string, input: SendInput): Promise<MessageDto> {
  const access = await requireTextChannel(ctx, userId, channelId);
  requirePerm(access.perms, Permission.SendMessages);
  await assertDmWritable(ctx, userId, access);
  if (access.participantIds && input.threadId) throw badRequest('no_threads_in_dms', 'Threads are not available in direct messages.');
  const attachmentIds = [...new Set(input.attachmentIds ?? [])];
  if (attachmentIds.length > 10) throw badRequest('too_many_attachments', 'At most 10 files per message.');
  if (attachmentIds.length > 0) requirePerm(access.perms, Permission.AttachFiles);
  const content = cleanContent(input.content, attachmentIds.length > 0);
  await hit(ctx.kv, `msg:${userId}`, 10, 10); // 10 messages / 10 s per user

  let threadId: string | null = null;
  if (input.threadId) {
    const [t] = await ctx.db.select().from(threads).where(and(eq(threads.id, input.threadId), eq(threads.channelId, channelId)));
    if (!t) throw notFound('thread_not_found');
    threadId = t.id;
  }
  if (input.replyToId) {
    const [target] = await ctx.db.select().from(messages).where(and(eq(messages.id, input.replyToId), eq(messages.channelId, channelId)));
    if (!target || (target.threadId ?? null) !== threadId) throw badRequest('invalid_reply', 'That message cannot be replied to here.');
  }

  const parsed = extractMentions(content);
  const everyone = parsed.everyone && has(access.perms, Permission.MentionEveryone); // without the right it is plain text
  const mentioned = await resolveMentions(ctx, access, parsed.usernames, userId);

  const id = newId(ctx.now());
  const row = await ctx.db.transaction(async (tx) => {
    const [r] = await tx
      .insert(messages)
      .values({
        id,
        channelId,
        authorId: userId,
        contentEnc: ctx.keyring.seal(content, 'messages', `msg:${id}`),
        createdAt: new Date(ctx.now()),
        replyToId: input.replyToId ?? null,
        threadId,
        mentionEveryone: everyone,
      })
      .returning();
    await indexMessage(ctx, tx as unknown as Db, channelId, id, content);
    if (mentioned.length) await tx.insert(messageMentions).values(mentioned.map((uid) => ({ messageId: id, userId: uid })));
    await claimAttachments(tx as unknown as Db, userId, channelId, attachmentIds, id);
    return r;
  });
  if (!threadId) await bumpRead(ctx, userId, channelId, id); // your own message is never "unread" for you

  const [broadcast] = await toDtos(ctx, [row], null);
  ctx.rt.toChannel(channelId, 'message.new', broadcast);
  if (access.participantIds) await afterDmMessage(ctx, access, userId, id);
  for (const uid of mentioned) ctx.rt.toUser(uid, 'mention', { serverId: access.channel.serverId, channelId, messageId: id });
  // in a direct message the 'dm' notification already covers it
  if (access.channel.serverId) push.notify(ctx, mentioned, 'mention', `/s/${access.channel.serverId}/${channelId}`);
  const [mine] = await toDtos(ctx, [row], userId);
  return mine;
}

async function loadMessage(ctx: AppContext, id: string) {
  const [row] = await ctx.db.select().from(messages).where(eq(messages.id, id));
  if (!row) throw notFound('message_not_found');
  return row;
}

export async function editMessage(ctx: AppContext, userId: string, messageId: string, rawContent: string): Promise<MessageDto> {
  const row = await loadMessage(ctx, messageId);
  const access = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (row.authorId !== userId) throw forbidden('not_author', 'You can only edit your own messages.');
  requirePerm(access.perms, Permission.SendMessages);
  const hasFiles = (await attachmentIdsOf(ctx, [messageId])).length > 0;
  const content = cleanContent(rawContent, hasFiles);

  const parsed = extractMentions(content);
  const everyone = parsed.everyone && has(access.perms, Permission.MentionEveryone);
  const mentioned = await resolveMentions(ctx, access, parsed.usernames, userId);
  const before = new Set((await ctx.db.select({ u: messageMentions.userId }).from(messageMentions).where(eq(messageMentions.messageId, messageId))).map((m) => m.u));

  const updated = await ctx.db.transaction(async (tx) => {
    const [u] = await tx
      .update(messages)
      .set({ contentEnc: ctx.keyring.seal(content, 'messages', `msg:${messageId}`), editedAt: new Date(ctx.now()), mentionEveryone: everyone })
      .where(eq(messages.id, messageId))
      .returning();
    await indexMessage(ctx, tx as unknown as Db, row.channelId, messageId, content);
    await tx.delete(messageMentions).where(eq(messageMentions.messageId, messageId));
    if (mentioned.length) await tx.insert(messageMentions).values(mentioned.map((uid) => ({ messageId, userId: uid })));
    return u;
  });
  const [broadcast] = await toDtos(ctx, [updated], null);
  ctx.rt.toChannel(row.channelId, 'message.update', broadcast);
  for (const uid of mentioned) if (!before.has(uid)) ctx.rt.toUser(uid, 'mention', { serverId: access.channel.serverId, channelId: row.channelId, messageId });
  const [mine] = await toDtos(ctx, [updated], userId);
  return mine;
}

export async function deleteMessage(ctx: AppContext, userId: string, messageId: string) {
  const row = await loadMessage(ctx, messageId);
  const { perms } = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (row.authorId !== userId && !has(perms, Permission.ManageMessages)) throw forbidden('missing_permission', 'You cannot delete this message.');
  await purgeMessages(ctx, [messageId]);
  ctx.rt.toChannel(row.channelId, 'message.delete', { id: messageId, channelId: row.channelId, threadId: row.threadId });
}

/**
 * Hard-delete messages: the encrypted bodies, reactions, mentions, search tokens, threads started by them (with
 * their replies) and the encrypted files are all gone, not just hidden. Used by delete, moderation and retention.
 */
export async function purgeMessages(ctx: AppContext, messageIds: string[]): Promise<void> {
  if (messageIds.length === 0) return;
  const startedThreads = await ctx.db.select({ id: threads.id }).from(threads).where(inArray(threads.parentMessageId, messageIds));
  const threadMessages = startedThreads.length
    ? await ctx.db.select({ id: messages.id }).from(messages).where(inArray(messages.threadId, startedThreads.map((t) => t.id)))
    : [];
  const all = [...messageIds, ...threadMessages.map((m) => m.id)];
  const blobIds = await attachmentIdsOf(ctx, all);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(messages).where(inArray(messages.id, all)); // reactions, mentions, tokens, attachments, threads cascade
  });
  await removeBlobs(ctx, blobIds);
}

export async function markRead(ctx: AppContext, userId: string, channelId: string, messageId: string) {
  await requireTextChannel(ctx, userId, channelId);
  const [row] = await ctx.db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, messageId), eq(messages.channelId, channelId)));
  if (!row) throw notFound('message_not_found');
  await bumpRead(ctx, userId, channelId, messageId);
}
