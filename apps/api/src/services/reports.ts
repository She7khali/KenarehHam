import { and, count, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { Permission, REPORT_CATEGORIES, type ReportCategory, type ReportTarget } from '@kenareham/shared';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { channels, messages, reports, serverMembers, servers, users, type Report, type User } from '../db/schema';
import { HttpError, badRequest, conflict, forbidden, isUniqueViolation, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { loadMember, requireMember, requirePerm, serverPerms } from './access';
import { attachmentNames } from './attachments';
import { setUserStatus } from './admin';
import { areFriends, rowsOf, sharesServer } from './friends';
import { decryptMessage, purgeMessages, requireTextChannel } from './messages';
import { adminSetSuspended } from './servers';

/**
 * Reports: a member tells the moderators about a message, a person or a whole server.
 *
 * - A message report copies that one message (sealed) so it can be judged even after it is edited or deleted.
 * - A person report copies only the person's names at that moment; no messages of theirs reach anybody through it.
 * - A server report copies the server's name and size.
 *
 * Message reports from a server are seen by that server's moderators (ManageMessages) and by platform administrators.
 * Person and server reports go to platform administrators only: a server's moderators may be the people reported.
 */

export { REPORT_CATEGORIES };
export type { ReportCategory, ReportTarget };
export type ReportAction = 'dismiss' | 'delete_message' | 'suspend_author' | 'delete_and_suspend' | 'suspend_server';
export type ReportStatus = 'open' | 'dismissed' | 'actioned' | 'withdrawn';

/** What may be done about each kind of report. */
export const ACTIONS: Record<ReportTarget, readonly ReportAction[]> = {
  message: ['dismiss', 'delete_message', 'suspend_author', 'delete_and_suspend'],
  user: ['dismiss', 'suspend_author'],
  server: ['dismiss', 'suspend_server'],
};

interface MessageSnapshot {
  content: string;
  /** end-to-end encrypted message: the text was supplied by the reporter's app and cannot be checked by the server */
  supplied?: boolean;
  attachments: string[];
  authorName: string;
  channelName: string;
  serverName: string;
  messageCreatedAt: string;
}
interface UserSnapshot {
  displayName: string;
  username: string;
  accountCreatedAt: string;
  /** the server it was reported from, if any */
  serverName: string;
}
interface ServerSnapshot {
  serverName: string;
  ownerName: string;
  members: number;
  serverCreatedAt: string;
}
type Snapshot = MessageSnapshot | UserSnapshot | ServerSnapshot;

interface ReportInput {
  reason: string;
  category: ReportCategory;
}

const clean = (reason: string) => reason.trim().slice(0, 300);

/** Writes the report and tells the administrators. A second open report about the same thing gives `dupCode` (409). */
async function file(ctx: AppContext, row: Omit<typeof reports.$inferInsert, 'id' | 'createdAt' | 'snapshotEnc'>, snapshot: Snapshot, dupCode: string, dupText: string): Promise<{ id: string }> {
  const id = newId(ctx.now());
  try {
    await ctx.db.insert(reports).values({
      ...row,
      id,
      snapshotEnc: ctx.keyring.seal(JSON.stringify(snapshot), 'messages', `report:${id}`),
      createdAt: new Date(ctx.now()),
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(dupCode, dupText);
    throw e;
  }
  await writeAudit(ctx.db, { actorId: row.reporterId, action: 'report.create', targetType: 'report', targetId: id, meta: { target: row.targetType, category: row.category } }, new Date(ctx.now()));
  ctx.rt.toAdmins('report.new', { id, serverId: row.targetType === 'message' ? row.serverId : null });
  return { id };
}

/** A member reports a message they can read. Only this one message (sealed) reaches the queue. */
export async function reportMessage(ctx: AppContext, reporterId: string, messageId: string, input: ReportInput & { content?: string }): Promise<{ id: string }> {
  const [msg] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) throw notFound('message_not_found');
  const access = await requireTextChannel(ctx, reporterId, msg.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (msg.authorId === reporterId) throw badRequest('cannot_report_self', 'You cannot report your own message.');
  await hit(ctx.kv, `report:${reporterId}`, 5, 3600); // 5 message reports / hour

  const [author] = await ctx.db.select({ displayName: users.displayName }).from(users).where(eq(users.id, msg.authorId));
  const serverId = access.channel.serverId;
  const [srv] = serverId ? await ctx.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)) : [];
  const encrypted = msg.e2eeEpoch !== null;
  if (encrypted && !(input.content ?? '').trim()) throw badRequest('e2ee_report_needs_text', 'Your app has to include the text of an end-to-end encrypted message in the report.');
  const snapshot: MessageSnapshot = {
    // end-to-end encrypted: only what the reporter's app shows them (the server has no way to read or check it)
    content: encrypted ? (input.content ?? '').trim().slice(0, 4000) : decryptMessage(ctx, msg),
    ...(encrypted ? { supplied: true } : {}),
    attachments: await attachmentNames(ctx, msg.id),
    authorName: author?.displayName ?? 'Unknown',
    channelName: serverId ? access.channel.name : '',
    serverName: srv?.name ?? '',
    messageCreatedAt: msg.createdAt.toISOString(),
  };
  return file(
    ctx,
    { targetType: 'message', category: input.category, serverId, channelId: msg.channelId, messageId, reporterId, authorId: msg.authorId, reason: clean(input.reason) },
    snapshot,
    'already_reported',
    'You already reported this message.',
  );
}

async function sharesConversation(ctx: AppContext, a: string, b: string): Promise<boolean> {
  const res = await ctx.db.execute(sql`SELECT 1 FROM dm_participants x JOIN dm_participants y ON y.channel_id = x.channel_id WHERE x.user_id = ${a} AND y.user_id = ${b} LIMIT 1`);
  return rowsOf(res).length > 0;
}

/**
 * A member reports a person: someone who shares a server or a conversation with them, or a friend. Anybody else gets the
 * same "not found" as for an unknown id, so reports cannot be used to find out who exists.
 */
export async function reportUser(ctx: AppContext, reporterId: string, targetId: string, input: ReportInput & { serverId?: string }): Promise<{ id: string }> {
  if (targetId === reporterId) throw badRequest('cannot_report_self', 'You cannot report yourself.');
  const [target] = await ctx.db.select().from(users).where(eq(users.id, targetId));
  if (!target || target.status === 'deleted') throw notFound('user_not_found');
  const known = (await sharesServer(ctx, reporterId, targetId)) || (await sharesConversation(ctx, reporterId, targetId)) || (await areFriends(ctx, reporterId, targetId));
  if (!known) throw notFound('user_not_found');
  await hit(ctx.kv, `report-user:${reporterId}`, 5, 3600);

  // the server it was reported from is kept for context, but only if both people are in it
  let serverId: string | null = null;
  let serverName = '';
  if (input.serverId) {
    const [mine, theirs] = await Promise.all([loadMember(ctx, input.serverId, reporterId), loadMember(ctx, input.serverId, targetId)]);
    if (mine && theirs) {
      serverId = input.serverId;
      serverName = mine.server.name;
    }
  }
  const snapshot: UserSnapshot = { displayName: target.displayName, username: target.username, accountCreatedAt: target.createdAt.toISOString(), serverName };
  return file(
    ctx,
    { targetType: 'user', category: input.category, serverId, channelId: null, messageId: null, reporterId, authorId: targetId, reason: clean(input.reason) },
    snapshot,
    'already_reported_user',
    'You already reported this person. The administrators will look at it.',
  );
}

/** A member reports a whole server they are in (not their own). Goes to the platform administrators. */
export async function reportServer(ctx: AppContext, reporterId: string, serverId: string, input: ReportInput): Promise<{ id: string }> {
  const m = await requireMember(ctx, serverId, reporterId);
  if (m.server.ownerId === reporterId) throw badRequest('cannot_report_own_server', 'You cannot report your own server.');
  await hit(ctx.kv, `report-server:${reporterId}`, 3, 3600);
  const [owner] = await ctx.db.select({ displayName: users.displayName }).from(users).where(eq(users.id, m.server.ownerId));
  const [{ n }] = await ctx.db.select({ n: count() }).from(serverMembers).where(eq(serverMembers.serverId, serverId));
  const snapshot: ServerSnapshot = { serverName: m.server.name, ownerName: owner?.displayName ?? 'Unknown', members: Number(n), serverCreatedAt: m.server.createdAt.toISOString() };
  return file(
    ctx,
    { targetType: 'server', category: input.category, serverId, channelId: null, messageId: null, reporterId, authorId: m.server.ownerId, reason: clean(input.reason) },
    snapshot,
    'already_reported_server',
    'You already reported this server. The administrators will look at it.',
  );
}

// ---------------------------------------------------------------------------
// the reporter's own view
// ---------------------------------------------------------------------------

/**
 * What I reported and what became of it. Never the moderator's note or who handled it, and never the reported text
 * (the reporter saw it already; it is not kept on their screen longer than needed).
 */
export async function listMyReports(ctx: AppContext, userId: string, opts: { before?: string; limit: number }) {
  const rows = await ctx.db
    .select()
    .from(reports)
    .where(and(eq(reports.reporterId, userId), opts.before ? lt(reports.id, opts.before) : undefined))
    .orderBy(desc(reports.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const userIds = [...new Set(page.map((r) => r.authorId))];
  const people = userIds.length ? await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName, status: users.status }).from(users).where(inArray(users.id, userIds)) : [];
  const serverIds = [...new Set(page.flatMap((r) => (r.serverId ? [r.serverId] : [])))];
  const srvs = serverIds.length ? await ctx.db.select({ id: servers.id, name: servers.name }).from(servers).where(inArray(servers.id, serverIds)) : [];
  const chIds = [...new Set(page.flatMap((r) => (r.channelId ? [r.channelId] : [])))];
  const chs = chIds.length ? await ctx.db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels).where(inArray(channels.id, chIds)) : [];
  const items = page.map((r) => {
    const person = people.find((p) => p.id === r.authorId);
    const name = !person || person.status === 'deleted' ? null : person.displayName;
    const srv = r.serverId ? (srvs.find((s) => s.id === r.serverId)?.name ?? null) : null;
    const ch = r.channelId ? chs.find((c) => c.id === r.channelId) : undefined;
    return {
      id: r.id,
      target: r.targetType as ReportTarget,
      category: r.category as ReportCategory,
      reason: r.reason,
      status: r.status as ReportStatus,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      /** the person (message author, reported person, server owner) as they are called now; null when gone */
      person: r.targetType === 'server' ? null : name,
      username: r.targetType === 'user' && person && person.status !== 'deleted' ? person.username : null,
      serverName: srv,
      /** message reports: channel | dm | group_dm */
      place: r.targetType === 'message' ? (ch?.type === 'dm' ? 'dm' : ch?.type === 'group_dm' ? 'group_dm' : 'channel') : null,
      channelName: r.targetType === 'message' && ch?.type !== 'dm' && ch?.type !== 'group_dm' ? (ch?.name ?? null) : null,
    };
  });
  return { items, nextCursor: rows.length > opts.limit ? page[page.length - 1].id : null };
}

/** The reporter takes back an open report (it then disappears from the queue). */
export async function withdrawReport(ctx: AppContext, userId: string, reportId: string): Promise<void> {
  const res = await ctx.db
    .update(reports)
    .set({ status: 'withdrawn', resolvedAt: new Date(ctx.now()) })
    .where(and(eq(reports.id, reportId), eq(reports.reporterId, userId), eq(reports.status, 'open')))
    .returning({ id: reports.id });
  if (res.length === 0) {
    const [row] = await ctx.db.select({ reporterId: reports.reporterId }).from(reports).where(eq(reports.id, reportId));
    if (!row || row.reporterId !== userId) throw notFound('report_not_found');
    throw conflict('already_resolved', 'This report was already handled.');
  }
  await writeAudit(ctx.db, { actorId: userId, action: 'report.withdraw', targetType: 'report', targetId: reportId }, new Date(ctx.now()));
  ctx.rt.toAdmins('report.resolved', { id: reportId });
}

// ---------------------------------------------------------------------------
// moderators and administrators
// ---------------------------------------------------------------------------

/** A server's moderators: they see message reports from their own server, nothing else. */
export interface ModeratorScope {
  serverId: string;
}

async function metaFor(ctx: AppContext, rows: Report[]) {
  const userIds = [...new Set(rows.flatMap((r) => [r.reporterId, r.authorId, ...(r.resolvedBy ? [r.resolvedBy] : [])]))];
  const people = userIds.length ? await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName, status: users.status }).from(users).where(inArray(users.id, userIds)) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const serverIds = [...new Set(rows.flatMap((r) => (r.serverId ? [r.serverId] : [])))];
  const srvs = serverIds.length ? await ctx.db.select({ id: servers.id, name: servers.name, suspendedAt: servers.suspendedAt }).from(servers).where(inArray(servers.id, serverIds)) : [];
  const chIds = [...new Set(rows.flatMap((r) => (r.channelId ? [r.channelId] : [])))];
  const chs = chIds.length ? await ctx.db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels).where(inArray(channels.id, chIds)) : [];
  const msgIds = rows.flatMap((r) => (r.messageId ? [r.messageId] : []));
  const existing = msgIds.length ? await ctx.db.select({ id: messages.id }).from(messages).where(inArray(messages.id, msgIds)) : [];
  const exists = new Set(existing.map((m) => m.id));
  const who = (id: string | null) => {
    if (!id) return null;
    const p = byId.get(id);
    return p ? { id: p.id, username: p.username, displayName: p.displayName, status: p.status } : { id, username: 'deleted', displayName: 'Deleted user', status: 'deleted' };
  };
  return rows.map((r) => {
    const ch = r.channelId ? chs.find((c) => c.id === r.channelId) : undefined;
    const srv = r.serverId ? srvs.find((s) => s.id === r.serverId) : undefined;
    return {
      id: r.id,
      target: r.targetType as ReportTarget,
      category: r.category as ReportCategory,
      status: r.status as ReportStatus,
      reason: r.reason,
      createdAt: r.createdAt.toISOString(),
      serverId: r.serverId,
      serverName: r.serverId ? (srv?.name ?? '(deleted server)') : null,
      serverSuspended: !!srv?.suspendedAt,
      /** where a reported message was: a server channel, a 1:1 or a group conversation (null for person and server reports) */
      kind: (r.targetType !== 'message' ? null : ch?.type === 'dm' ? 'dm' : ch?.type === 'group_dm' ? 'group_dm' : 'channel') as 'channel' | 'dm' | 'group_dm' | null,
      channelName: r.targetType === 'message' ? (ch?.name ?? '(deleted channel)') : null,
      reporter: who(r.reporterId)!,
      /** the person the report is about (for a server report: its owner) */
      author: who(r.authorId)!,
      messageExists: r.messageId ? exists.has(r.messageId) : false,
      resolvedBy: who(r.resolvedBy),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      note: r.note,
    };
  });
}

export interface ListOptions {
  status: 'open' | 'resolved' | 'all';
  before?: string;
  limit: number;
  target?: ReportTarget;
  category?: ReportCategory;
  /** only reports from (message) or about (person, server) this server */
  serverId?: string;
  /** only reports about this person */
  personId?: string;
}

/** Queue overview: metadata only, never the reported text. */
export async function listReports(ctx: AppContext, opts: ListOptions, scope?: ModeratorScope) {
  const conds = [];
  if (scope) conds.push(eq(reports.serverId, scope.serverId), eq(reports.targetType, 'message'));
  else {
    if (opts.serverId) conds.push(eq(reports.serverId, opts.serverId));
    if (opts.target) conds.push(eq(reports.targetType, opts.target));
  }
  if (opts.category) conds.push(eq(reports.category, opts.category));
  if (opts.personId) conds.push(eq(reports.authorId, opts.personId));
  if (opts.status === 'open') conds.push(eq(reports.status, 'open'));
  if (opts.status === 'resolved') conds.push(ne(reports.status, 'open'));
  if (opts.before) conds.push(lt(reports.id, opts.before));
  const rows = await ctx.db
    .select()
    .from(reports)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(reports.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return { items: await metaFor(ctx, page), nextCursor: rows.length > opts.limit ? page[page.length - 1].id : null };
}

/** Open reports of every kind (the administrators' badge). */
export async function openReportCount(ctx: AppContext): Promise<number> {
  const [{ n }] = await ctx.db.select({ n: count() }).from(reports).where(eq(reports.status, 'open'));
  return Number(n);
}

/** How often a person was reported, for the administrators (counts only). */
export async function personReportCounts(ctx: AppContext, personId: string): Promise<{ total: number; open: number; actioned: number }> {
  const rows = rowsOf(
    await ctx.db.execute(sql`select count(*) filter (where status <> 'withdrawn') as total, count(*) filter (where status = 'open') as open, count(*) filter (where status = 'actioned') as actioned from reports where author_id = ${personId}`),
  ) as Array<{ total: unknown; open: unknown; actioned: unknown }>;
  const r = rows[0] ?? { total: 0, open: 0, actioned: 0 };
  return { total: Number(r.total ?? 0), open: Number(r.open ?? 0), actioned: Number(r.actioned ?? 0) };
}

async function loadReport(ctx: AppContext, reportId: string, scope?: ModeratorScope): Promise<Report> {
  const [row] = await ctx.db.select().from(reports).where(eq(reports.id, reportId));
  if (!row || (scope && (row.serverId !== scope.serverId || row.targetType !== 'message'))) throw notFound('report_not_found');
  return row;
}

/** The open reports that are about the same thing as `row` (they are handled together). */
const sameTarget = (row: Report) =>
  row.targetType === 'message'
    ? eq(reports.messageId, row.messageId!)
    : row.targetType === 'user'
      ? and(eq(reports.targetType, 'user'), eq(reports.authorId, row.authorId))
      : and(eq(reports.targetType, 'server'), eq(reports.serverId, row.serverId!));

/** Opening a report shows what was reported: that access is written to the audit log. */
export async function getReport(ctx: AppContext, actor: User, reportId: string, scope?: ModeratorScope) {
  const row = await loadReport(ctx, reportId, scope);
  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(ctx.keyring.openText(row.snapshotEnc, 'messages', `report:${row.id}`)) as Snapshot;
  } catch {
    throw notFound('report_unreadable');
  }
  await writeAudit(ctx.db, { actorId: actor.id, action: 'report.view', targetType: 'report', targetId: row.id }, new Date(ctx.now()));
  const [meta] = await metaFor(ctx, [row]);
  const [{ n: others }] = await ctx.db.select({ n: count() }).from(reports).where(and(sameTarget(row), ne(reports.id, row.id), ne(reports.status, 'withdrawn')));
  // moderators judge a message, not a person's record: the history is for platform administrators
  const history = scope ? null : await personReportCounts(ctx, row.authorId);
  return { ...meta, snapshot, otherReports: Number(others), history, actions: scope ? (['dismiss', 'delete_message'] as ReportAction[]) : [...ACTIONS[row.targetType as ReportTarget]] };
}

export async function resolveReport(ctx: AppContext, actor: User, reportId: string, action: ReportAction, note: string, scope?: ModeratorScope) {
  const row = await loadReport(ctx, reportId, scope);
  const target = row.targetType as ReportTarget;
  if (!ACTIONS[target].includes(action)) throw badRequest('invalid_action', 'That action does not fit this kind of report.');
  // a server's moderators may dismiss a report or delete the message, but suspending an account is for platform administrators
  if (scope && action !== 'dismiss' && action !== 'delete_message') throw badRequest('moderator_action', 'Moderators can dismiss a report or delete the message.');
  // nobody judges a report about their own message, or one they filed themselves: another moderator or an administrator does
  if (scope && (row.authorId === actor.id || row.reporterId === actor.id)) throw forbidden('own_report', 'Another moderator or an administrator has to handle this report.');
  if (row.status !== 'open') throw conflict('already_resolved', 'This report was already handled.');

  const deleteIt = action === 'delete_message' || action === 'delete_and_suspend';
  const suspendIt = action === 'suspend_author' || action === 'delete_and_suspend';
  // do the risky part first: if suspending is not allowed (hierarchy), nothing else changes
  if (suspendIt) await setUserStatus(ctx, actor, row.authorId, 'disabled');
  if (action === 'suspend_server') {
    if (!row.serverId) throw new HttpError(409, 'server_gone', 'The server no longer exists.');
    await adminSetSuspended(ctx, actor, row.serverId, true);
  }
  if (deleteIt && row.messageId) {
    const [msg] = await ctx.db.select().from(messages).where(eq(messages.id, row.messageId));
    if (msg) {
      await purgeMessages(ctx, [msg.id]);
      ctx.rt.toChannel(msg.channelId, 'message.delete', { id: msg.id, channelId: msg.channelId, threadId: msg.threadId });
    }
  }
  const status = action === 'dismiss' ? 'dismissed' : 'actioned';
  // every open report about the same message, person or server is handled together
  await ctx.db
    .update(reports)
    .set({ status, resolvedBy: actor.id, resolvedAt: new Date(ctx.now()), note: note.trim().slice(0, 500) })
    .where(and(sameTarget(row), eq(reports.status, 'open')));
  await writeAudit(ctx.db, { actorId: actor.id, action: 'report.resolve', targetType: 'report', targetId: row.id, meta: { action, target } }, new Date(ctx.now()));
  ctx.rt.toAdmins('report.resolved', { id: row.id });
}

/** Who may handle a server's reports: members who can manage messages there (and platform administrators through the admin area). */
export async function requireModerator(ctx: AppContext, userId: string, serverId: string): Promise<void> {
  const m = await requireMember(ctx, serverId, userId);
  requirePerm(serverPerms(m), Permission.ManageMessages);
}
