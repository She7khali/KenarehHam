import { inArray } from 'drizzle-orm';
import type { AppContext } from '../context';
import type { Db } from '../db/client';
import { pollVotes, polls } from '../db/schema';
import { badRequest } from '../lib/errors';

/**
 * Polls (1.5.0). A poll is a message whose text is the question; the answers are sealed like message text. Votes are
 * anonymous: only counts leave the server, and only the viewer's own choice is shown back to them.
 */

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 10;
export const POLL_OPTION_CHARS = 100;
export const POLL_QUESTION_CHARS = 300;
export const POLL_MAX_HOURS = 24 * 7;

export interface PollInput {
  options: string[];
  multi?: boolean;
  /** voting closes by itself after this many hours (1 to 168); omitted: open until closed */
  hours?: number | null;
}

export interface PollDto {
  options: Array<{ text: string; votes: number }>;
  multi: boolean;
  closesAt: string | null;
  closed: boolean;
  /** people who voted at all */
  voters: number;
  /** what the viewer chose (empty in broadcasts) */
  myVotes: number[];
}

/** Checks a new poll; the question is the message text (checked here for its own, shorter limit). */
export function checkPoll(question: string, input: PollInput): { options: string[]; multi: boolean; hours: number | null } {
  if (question.length > POLL_QUESTION_CHARS) throw badRequest('poll_question_too_long', `A poll question is at most ${POLL_QUESTION_CHARS} characters.`);
  const options = input.options.map((o) => o.replace(/\s+/g, ' ').trim());
  if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) throw badRequest('poll_options', `A poll has ${POLL_MIN_OPTIONS} to ${POLL_MAX_OPTIONS} answers.`);
  if (options.some((o) => o.length === 0 || o.length > POLL_OPTION_CHARS)) throw badRequest('poll_options', `Each answer is 1 to ${POLL_OPTION_CHARS} characters.`);
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw badRequest('poll_options_duplicate', 'Two answers are the same.');
  const hours = input.hours ?? null;
  if (hours !== null && (!Number.isInteger(hours) || hours < 1 || hours > POLL_MAX_HOURS)) throw badRequest('poll_hours', 'A poll runs 1 hour to 7 days, or until it is closed.');
  return { options, multi: !!input.multi, hours };
}

export async function insertPoll(ctx: AppContext, db: Db, messageId: string, p: { options: string[]; multi: boolean; hours: number | null }) {
  const now = ctx.now();
  await db.insert(polls).values({
    messageId,
    optionsEnc: ctx.keyring.seal(JSON.stringify(p.options), 'messages', `poll:${messageId}`),
    multi: p.multi,
    closesAt: p.hours ? new Date(now + p.hours * 3_600_000) : null,
    createdAt: new Date(now),
  });
}

export const isClosed = (ctx: AppContext, p: { closedAt: Date | null; closesAt: Date | null }) => !!p.closedAt || (!!p.closesAt && p.closesAt.getTime() <= ctx.now());

/** Poll DTOs for a batch of messages (two queries). */
export async function pollsFor(ctx: AppContext, messageIds: string[], viewerId: string | null): Promise<Map<string, PollDto>> {
  const out = new Map<string, PollDto>();
  if (messageIds.length === 0) return out;
  const rows = await ctx.db.select().from(polls).where(inArray(polls.messageId, messageIds));
  if (rows.length === 0) return out;
  const votes = await ctx.db.select().from(pollVotes).where(inArray(pollVotes.messageId, rows.map((r) => r.messageId)));
  for (const r of rows) {
    let texts: string[];
    try {
      texts = JSON.parse(ctx.keyring.openText(r.optionsEnc, 'messages', `poll:${r.messageId}`)) as string[];
    } catch {
      texts = [];
    }
    const mine = votes.filter((v) => v.messageId === r.messageId);
    out.set(r.messageId, {
      options: texts.map((text, i) => ({ text, votes: mine.filter((v) => v.option === i).length })),
      multi: r.multi,
      closesAt: r.closesAt?.toISOString() ?? null,
      closed: isClosed(ctx, r),
      voters: new Set(mine.map((v) => v.userId)).size,
      myVotes: viewerId ? mine.filter((v) => v.userId === viewerId).map((v) => v.option).sort((a, b) => a - b) : [],
    });
  }
  return out;
}
