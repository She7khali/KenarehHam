import { and, asc, desc, eq, gt, inArray, lt, or, sql } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from '../context';
import { channels, messages, searchTokens } from '../db/schema';
import { badRequest, notFound } from '../lib/errors';
import { searchWords } from '../lib/content';
import { hit } from '../security/rate-limit';
import { channelAccess, channelPermsFor, loadEffectiveOverwrites, requireMember } from './access';
import { decryptMessage, toDtos, type MessageDto } from './messages';

export const MAX_SEARCH_WORDS = 8;

export interface SearchHit extends MessageDto {
  channelName: string;
}

/**
 * Whole-word search (all words must appear) over the channels the caller may read.
 * It works on blind-index tokens (HMAC of each word per channel): the database never holds searchable text.
 * Trade-off (ADR-006): exact words only, no prefix or fuzzy matching.
 */
export async function searchMessages(
  ctx: AppContext,
  userId: string,
  serverId: string,
  opts: { q: string; channelId?: string; before?: string; limit: number },
): Promise<{ items: SearchHit[]; hasMore: boolean; words: string[] }> {
  const m = await requireMember(ctx, serverId, userId);
  await hit(ctx.kv, `search:${userId}`, 20, 60); // 20 searches / minute

  const words = searchWords(opts.q, MAX_SEARCH_WORDS);
  if (words.length === 0) throw badRequest('search_too_short', 'Search for whole words of at least 2 letters.');

  // channels this member can see AND read history in
  const chans = (await ctx.db.select().from(channels).where(eq(channels.serverId, serverId))).filter((c) => c.type === 'text');
  const overwrites = await loadEffectiveOverwrites(ctx, chans);
  let readable = chans.filter((c) => {
    const p = channelPermsFor(m, overwrites.get(c.id) ?? []);
    return has(p, Permission.ViewChannel) && has(p, Permission.ReadHistory);
  });
  if (opts.channelId) {
    readable = readable.filter((c) => c.id === opts.channelId);
    if (readable.length === 0) throw notFound('channel_not_found');
  }
  return runSearch(ctx, userId, readable, words, opts);
}

/** Search one direct message conversation (you must be a participant). */
export async function searchDm(
  ctx: AppContext,
  userId: string,
  channelId: string,
  opts: { q: string; before?: string; limit: number },
): Promise<{ items: SearchHit[]; hasMore: boolean; words: string[] }> {
  const access = await channelAccess(ctx, userId, channelId);
  if (!access.participantIds) throw notFound('channel_not_found');
  if (access.channel.encryptionMode === 'e2ee') throw badRequest('e2ee_no_search', 'Search is not available in end-to-end encrypted conversations.');
  await hit(ctx.kv, `search:${userId}`, 20, 60);
  const words = searchWords(opts.q, MAX_SEARCH_WORDS);
  if (words.length === 0) throw badRequest('search_too_short', 'Search for whole words of at least 2 letters.');
  return runSearch(ctx, userId, [access.channel], words, opts);
}

async function runSearch(
  ctx: AppContext,
  userId: string,
  readable: Array<{ id: string; name: string }>,
  words: string[],
  opts: { before?: string; limit: number },
): Promise<{ items: SearchHit[]; hasMore: boolean; words: string[] }> {
  if (readable.length === 0) return { items: [], hasMore: false, words };

  // tokens are scoped by channel, so every channel gets its own hashes of the same words
  const perChannel = readable.map((c) =>
    and(eq(searchTokens.channelId, c.id), inArray(searchTokens.token, words.map((w) => ctx.keyring.blindIndex(w, c.id)))),
  );
  const matched = await ctx.db
    .select({ messageId: searchTokens.messageId })
    .from(searchTokens)
    .where(and(or(...perChannel), opts.before ? lt(searchTokens.messageId, opts.before) : undefined))
    .groupBy(searchTokens.messageId)
    .having(sql`count(distinct ${searchTokens.token}) = ${words.length}`)
    .orderBy(desc(searchTokens.messageId))
    .limit(opts.limit + 1);

  const page = matched.slice(0, opts.limit).map((r) => r.messageId);
  if (page.length === 0) return { items: [], hasMore: false, words };
  const rows = await ctx.db.select().from(messages).where(inArray(messages.id, page)).orderBy(desc(messages.id));
  const dtos = await toDtos(ctx, rows, userId);
  const nameById = new Map(readable.map((c) => [c.id, c.name]));
  return { items: dtos.map((d) => ({ ...d, channelName: nameById.get(d.channelId) ?? '' })), hasMore: matched.length > opts.limit, words };
}

/**
 * Rebuild the whole search index with the current master key. Run this after rotating the master key
 * (the index key is derived from the current key, message bodies stay readable through the old key id).
 */
export async function reindexAll(ctx: AppContext, batch = 500): Promise<{ messages: number }> {
  let cursor = '';
  let total = 0;
  for (;;) {
    const rows = await ctx.db.select().from(messages).where(gt(messages.id, cursor)).orderBy(asc(messages.id)).limit(batch);
    if (rows.length === 0) break;
    await ctx.db.transaction(async (tx) => {
      await tx.delete(searchTokens).where(inArray(searchTokens.messageId, rows.map((r) => r.id)));
      const values = rows.flatMap((r) => searchWords(decryptMessage(ctx, r)).map((w) => ({ channelId: r.channelId, messageId: r.id, token: ctx.keyring.blindIndex(w, r.channelId) })));
      for (let i = 0; i < values.length; i += 1000) await tx.insert(searchTokens).values(values.slice(i, i + 1000)).onConflictDoNothing();
    });
    total += rows.length;
    cursor = rows[rows.length - 1].id;
  }
  return { messages: total };
}
