import { and, count, desc, eq, inArray, isNull, lt, max, sql } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from '../context';
import type { Db } from '../db/client';
import { messageMentions, messageReactions, messages, polls, readStates, searchTokens, serverMembers, threads, users, type Message } from '../db/schema';
import { HttpError, badRequest, forbidden, notFound } from '../lib/errors';
import { MAX_MESSAGE_CHARS, extractMentions, searchWords, snippet } from '../lib/content';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { channelAccess, channelPermsFor, isDmType, loadEffectiveOverwrites, loadMember, requirePerm, type ChannelAccess } from './access';
import * as push from './push';
import { afterDmMessage, assertDmWritable } from './dms';
import { attachmentIdsOf, attachmentsByMessage, claimAttachments, removeBlobs, type AttachmentDto } from './attachments';
import { isSealed } from './e2ee';
import { checkPoll, insertPoll, pollsFor, type PollDto, type PollInput } from './polls';

export { MAX_MESSAGE_CHARS };

export interface MessageDto {
  id: string;
  channelId: string;
  threadId: string | null;
  author: { id: string; username: string; displayName: string };
  content: string;
  createdAt: string;
  editedAt: string | null;
  /** quote of the message this one answers; `deleted` when the target no longer exists; `e2ee`: the browser makes the snippet */
  replyTo: { id: string; author: string; snippet: string; deleted: boolean; e2ee?: boolean } | null;
  /** end-to-end encrypted messages: `content` is empty and this holds what only the participants' browsers can open */
  e2ee?: { epoch: number; ciphertext: string };
  attachments: AttachmentDto[];
  /** aggregated reactions; `me` is only filled for the viewer a DTO was built for (empty in broadcasts) */
  reactions: Array<{ emoji: string; count: number; me: boolean }>;
  mentions: { userIds: string[]; everyone: boolean };
  /** present on messages that started a thread */
  thread: { id: string; name: string; replyCount: number; lastReplyAt: string | null } | null;
  /** pinned to the channel: when (null when not pinned) */
  pinnedAt: string | null;
  /** present on polls: the message text is the question */
  poll?: PollDto;
}

/** what a browser sends in an end-to-end encrypted conversation instead of `content` */
export interface E2eePayload {
  epoch: number;
  /** "iv.ciphertext" (base64), AES-GCM with the conversation key of that epoch */
  ciphertext: string;
}

export interface SendInput {
  content?: string;
  e2ee?: E2eePayload;
  replyToId?: string | null;
  threadId?: string | null;
  attachmentIds?: string[];
  /** makes the message a poll (its text is the question) */
  poll?: PollInput;
}

function cleanContent(raw: string | undefined, hasAttachments: boolean): string {
  const v = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (v.length === 0 && !hasAttachments) throw badRequest('empty_message', 'Message is empty.');
  if (v.length > MAX_MESSAGE_CHARS) throw badRequest('message_too_long', `Messages are limited to ${MAX_MESSAGE_CHARS} characters.`);
  return v;
}

export function decryptMessage(ctx: AppContext, row: Pick<Message, 'id' | 'contentEnc'> & { e2eeEpoch?: number | null }): string {
  // end-to-end encrypted: the server cannot read it, by design
  if (row.e2eeEpoch !== null && row.e2eeEpoch !== undefined) return '';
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

  const [atts, reactionRows, mentionRows, threadRows, pollById] = await Promise.all([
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
    pollsFor(ctx, ids, viewerId),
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
      ...(r.e2eeEpoch !== null ? { e2ee: { epoch: r.e2eeEpoch, ciphertext: r.contentEnc } } : {}),
      createdAt: r.createdAt.toISOString(),
      editedAt: r.editedAt?.toISOString() ?? null,
      replyTo: r.replyToId
        ? reply
          ? reply.e2eeEpoch !== null
            ? { id: reply.id, author: authorById.get(reply.authorId)?.displayName ?? 'Unknown', snippet: '', deleted: false, e2ee: true }
            : { id: reply.id, author: authorById.get(reply.authorId)?.displayName ?? 'Unknown', snippet: snippet(decryptMessage(ctx, reply)), deleted: false }
          : { id: r.replyToId, author: '', snippet: '', deleted: true }
        : null,
      attachments: atts.get(r.id) ?? [],
      reactions: reactionRows.filter((x) => x.messageId === r.id).map((x) => ({ emoji: x.emoji, count: Number(x.n), me: viewerId !== null && !!x.mine })),
      mentions: { userIds: mentionRows.filter((m) => m.messageId === r.id).map((m) => m.userId), everyone: r.mentionEveryone },
      thread: t ? { id: t.id, name: t.name, replyCount: Number(stat?.n ?? 0), lastReplyAt: stat?.last ? new Date(stat.last).toISOString() : null } : null,
      pinnedAt: r.pinnedAt?.toISOString() ?? null,
      ...(pollById.has(r.id) ? { poll: pollById.get(r.id)! } : {}),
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

/**
 * End-to-end encrypted conversations take only ciphertext, made with the current key generation; other channels take only
 * plain text (which the server then seals). Files are not offered in encrypted conversations yet (ADR-084).
 */
function checkE2ee(access: ChannelAccess, payload: E2eePayload | undefined, content: string | undefined, files: number): E2eePayload | null {
  const encrypted = access.channel.encryptionMode === 'e2ee';
  if (!encrypted) {
    if (payload) throw badRequest('not_e2ee', 'This conversation is not end-to-end encrypted.');
    return null;
  }
  if (!payload || (content ?? '').trim()) throw badRequest('e2ee_required', 'This conversation is end-to-end encrypted: messages must be encrypted in the app.');
  if (files > 0) throw badRequest('e2ee_no_files', 'Files cannot be sent in end-to-end encrypted conversations yet.');
  if (!Number.isInteger(payload.epoch) || !isSealed(payload.ciphertext)) throw badRequest('e2ee_bad_message', 'The encrypted message is not in a known format.');
  if (access.channel.e2eeRotate) throw new HttpError(409, 'e2ee_rotate_needed', 'The people or keys in this conversation changed: a new key is needed first.');
  if (payload.epoch !== access.channel.e2eeEpoch) throw new HttpError(409, 'e2ee_epoch_moved', 'This conversation has a newer key. Load it again.');
  return { epoch: payload.epoch, ciphertext: payload.ciphertext };
}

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
  if (input.poll && access.channel.encryptionMode === 'e2ee') throw badRequest('e2ee_no_polls', 'Polls are not available in end-to-end encrypted conversations (the server would see the answers).');
  if (input.poll && attachmentIds.length > 0) throw badRequest('poll_no_files', 'A poll cannot carry files.');
  const sealed = checkE2ee(access, input.e2ee, input.content, attachmentIds.length);
  const content = sealed ? '' : cleanContent(input.content, attachmentIds.length > 0);
  const poll = input.poll ? checkPoll(content, input.poll) : null;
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
        // end-to-end encrypted: stored exactly as the browser sent it (and never searchable on the server)
        contentEnc: sealed ? sealed.ciphertext : ctx.keyring.seal(content, 'messages', `msg:${id}`),
        e2eeEpoch: sealed ? sealed.epoch : null,
        createdAt: new Date(ctx.now()),
        replyToId: input.replyToId ?? null,
        threadId,
        mentionEveryone: everyone,
      })
      .returning();
    if (!sealed) await indexMessage(ctx, tx as unknown as Db, channelId, id, content);
    if (poll) await insertPoll(ctx, tx as unknown as Db, id, poll);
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

export async function editMessage(ctx: AppContext, userId: string, messageId: string, rawContent: string | undefined, e2eePayload?: E2eePayload): Promise<MessageDto> {
  const row = await loadMessage(ctx, messageId);
  const access = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (row.authorId !== userId) throw forbidden('not_author', 'You can only edit your own messages.');
  requirePerm(access.perms, Permission.SendMessages);
  // a changed question would change what people already voted on
  if ((await ctx.db.select({ id: polls.messageId }).from(polls).where(eq(polls.messageId, messageId))).length) throw badRequest('poll_no_edit', 'A poll cannot be edited. Close it and start a new one.');
  const hasFiles = (await attachmentIdsOf(ctx, [messageId])).length > 0;
  const sealed = checkE2ee(access, e2eePayload, rawContent, 0);
  const content = sealed ? '' : cleanContent(rawContent, hasFiles);

  const parsed = extractMentions(content);
  const everyone = parsed.everyone && has(access.perms, Permission.MentionEveryone);
  const mentioned = await resolveMentions(ctx, access, parsed.usernames, userId);
  const before = new Set((await ctx.db.select({ u: messageMentions.userId }).from(messageMentions).where(eq(messageMentions.messageId, messageId))).map((m) => m.u));

  const updated = await ctx.db.transaction(async (tx) => {
    const [u] = await tx
      .update(messages)
      .set({
        contentEnc: sealed ? sealed.ciphertext : ctx.keyring.seal(content, 'messages', `msg:${messageId}`),
        e2eeEpoch: sealed ? sealed.epoch : null,
        editedAt: new Date(ctx.now()),
        mentionEveryone: everyone,
      })
      .where(eq(messages.id, messageId))
      .returning();
    if (sealed) await tx.delete(searchTokens).where(eq(searchTokens.messageId, messageId));
    else await indexMessage(ctx, tx as unknown as Db, row.channelId, messageId, content);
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
