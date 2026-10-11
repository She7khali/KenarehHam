import { and, count, eq } from 'drizzle-orm';
import { Permission } from '@kenareham/shared';
import type { AppContext } from '../context';
import { messageReactions, messages } from '../db/schema';
import { badRequest, notFound } from '../lib/errors';
import { hit } from '../security/rate-limit';
import { requirePerm } from './access';
import { requireTextChannel } from './messages';

export const MAX_DISTINCT_REACTIONS = 20;

/**
 * One emoji: a pictographic character, optionally followed by variation selectors, skin-tone modifiers and
 * zero-width-joiner sequences (family, flags of people...), or a flag (two regional indicators), or a keycap.
 */
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*)$/u;

export function isEmoji(s: string): boolean {
  return s.length > 0 && s.length <= 32 && EMOJI.test(s);
}

async function loadReactable(ctx: AppContext, userId: string, messageId: string) {
  const [msg] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) throw notFound('message_not_found');
  const access = await requireTextChannel(ctx, userId, msg.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  requirePerm(access.perms, Permission.ReadHistory);
  return { msg, access };
}

export async function addReaction(ctx: AppContext, userId: string, messageId: string, emoji: string): Promise<void> {
  if (!isEmoji(emoji)) throw badRequest('invalid_emoji', 'That is not an emoji.');
  const { msg, access } = await loadReactable(ctx, userId, messageId);
  requirePerm(access.perms, Permission.AddReactions);
  await hit(ctx.kv, `react:${userId}`, 30, 10); // 30 reactions / 10 s

  const existing = await ctx.db.select({ emoji: messageReactions.emoji }).from(messageReactions).where(eq(messageReactions.messageId, messageId)).groupBy(messageReactions.emoji);
  if (!existing.some((e) => e.emoji === emoji) && existing.length >= MAX_DISTINCT_REACTIONS) {
    throw badRequest('too_many_reactions', `A message can have at most ${MAX_DISTINCT_REACTIONS} different reactions.`);
  }
  const res = await ctx.db.insert(messageReactions).values({ messageId, userId, emoji }).onConflictDoNothing().returning({ m: messageReactions.messageId });
  if (res.length) ctx.rt.toChannel(msg.channelId, 'reaction.update', { messageId, channelId: msg.channelId, emoji, userId, added: true });
}

export async function removeReaction(ctx: AppContext, userId: string, messageId: string, emoji: string): Promise<void> {
  const { msg } = await loadReactable(ctx, userId, messageId);
  const res = await ctx.db
    .delete(messageReactions)
    .where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, userId), eq(messageReactions.emoji, emoji)))
    .returning({ m: messageReactions.messageId });
  if (res.length) ctx.rt.toChannel(msg.channelId, 'reaction.update', { messageId, channelId: msg.channelId, emoji, userId, added: false });
}

/** Who reacted with what (for the "who reacted" tooltip). */
export async function reactionUsers(ctx: AppContext, userId: string, messageId: string): Promise<Array<{ emoji: string; count: number }>> {
  await loadReactable(ctx, userId, messageId);
  const rows = await ctx.db
    .select({ emoji: messageReactions.emoji, n: count() })
    .from(messageReactions)
    .where(eq(messageReactions.messageId, messageId))
    .groupBy(messageReactions.emoji);
  return rows.map((r) => ({ emoji: r.emoji, count: Number(r.n) }));
}
