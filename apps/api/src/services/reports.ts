import { and, count, desc, eq, inArray, lt, ne } from 'drizzle-orm';
import { Permission } from '@kenareham/shared';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { channels, messages, reports, servers, users, type Report, type User } from '../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { hit } from '../security/rate-limit';
import { requireMember, requirePerm, serverPerms } from './access';
import { attachmentNames } from './attachments';
import { setUserStatus } from './admin';
import { decryptMessage, purgeMessages, requireTextChannel } from './messages';

export type ReportAction = 'dismiss' | 'delete_message' | 'suspend_author' | 'delete_and_suspend';

interface Snapshot {
  content: string;
  attachments: string[];
  authorName: string;
  channelName: string;
  serverName: string;
  messageCreatedAt: string;
}

/** A member reports a message they can read. Only this one message (sealed) reaches the admin queue. */
export async function reportMessage(ctx: AppContext, reporterId: string, messageId: string, reason: string): Promise<{ id: string }> {
  const [msg] = await ctx.db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) throw notFound('message_not_found');
  const access = await requireTextChannel(ctx, reporterId, msg.channelId).catch(() => {
    throw notFound('message_not_found');
  });
  if (msg.authorId === reporterId) throw badRequest('cannot_report_self', 'You cannot report your own message.');
  await hit(ctx.kv, `report:${reporterId}`, 5, 3600); // 5 reports / hour

  const [author] = await ctx.db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, msg.authorId));
  const serverId = access.channel.serverId;
  const [srv] = serverId ? await ctx.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)) : [];
  const id = newId(ctx.now());
  const snapshot: Snapshot = {
    content: decryptMessage(ctx, msg),
    attachments: await attachmentNames(ctx, msg.id),
    authorName: author?.displayName ?? 'Unknown',
    channelName: serverId ? access.channel.name : '',
    serverName: srv?.name ?? '',
    messageCreatedAt: msg.createdAt.toISOString(),
  };
  try {
    await ctx.db.insert(reports).values({
      id,
      serverId,
      channelId: msg.channelId,
      messageId,
      reporterId,
      authorId: msg.authorId,
      reason: reason.trim().slice(0, 300),
      snapshotEnc: ctx.keyring.seal(JSON.stringify(snapshot), 'messages', `report:${id}`),
      createdAt: new Date(ctx.now()),
    });
  } catch (e) {
    if ((e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505') {
      throw conflict('already_reported', 'You already reported this message.');
    }
    throw e;
  }
  await writeAudit(ctx.db, { actorId: reporterId, action: 'report.create', targetType: 'report', targetId: id }, new Date(ctx.now()));
  ctx.rt.toAdmins('report.new', { id, serverId });
  return { id };
}

// ---------------------------------------------------------------------------
// admin side
// ---------------------------------------------------------------------------

async function metaFor(ctx: AppContext, rows: Report[]) {
  const userIds = [...new Set(rows.flatMap((r) => [r.reporterId, r.authorId, ...(r.resolvedBy ? [r.resolvedBy] : [])]))];
  const people = userIds.length ? await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, userIds)) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const serverIds = [...new Set(rows.flatMap((r) => (r.serverId ? [r.serverId] : [])))];
  const srvs = serverIds.length ? await ctx.db.select({ id: servers.id, name: servers.name }).from(servers).where(inArray(servers.id, serverIds)) : [];
  const chIds = [...new Set(rows.map((r) => r.channelId))];
  const chs = chIds.length ? await ctx.db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels).where(inArray(channels.id, chIds)) : [];
  const existing = rows.length ? await ctx.db.select({ id: messages.id }).from(messages).where(inArray(messages.id, rows.map((r) => r.messageId))) : [];
  const exists = new Set(existing.map((m) => m.id));
  const who = (id: string | null) => (id ? (byId.get(id) ?? { id, username: 'deleted', displayName: 'Deleted user' }) : null);
  return rows.map((r) => ({
    id: r.id,
    status: r.status as 'open' | 'dismissed' | 'actioned',
    reason: r.reason,
    createdAt: r.createdAt.toISOString(),
    serverId: r.serverId,
    serverName: r.serverId ? (srvs.find((s) => s.id === r.serverId)?.name ?? '(deleted server)') : null,
    /** 'dm' and 'group_dm' reports have no server and no channel name */
    kind: (chs.find((c) => c.id === r.channelId)?.type === 'dm' ? 'dm' : chs.find((c) => c.id === r.channelId)?.type === 'group_dm' ? 'group_dm' : 'channel') as 'channel' | 'dm' | 'group_dm',
    channelName: chs.find((c) => c.id === r.channelId)?.name ?? '(deleted channel)',
    reporter: who(r.reporterId)!,
    author: who(r.authorId)!,
    messageExists: exists.has(r.messageId),
    resolvedBy: who(r.resolvedBy),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    note: r.note,
  }));
}

/** Queue overview: metadata only, never the message text. */
export async function listReports(ctx: AppContext, opts: { status: 'open' | 'resolved' | 'all'; before?: string; limit: number; serverId?: string }) {
  const conds = [];
  if (opts.serverId) conds.push(eq(reports.serverId, opts.serverId));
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

export async function openReportCount(ctx: AppContext, serverId?: string): Promise<number> {
  const [{ n }] = await ctx.db
    .select({ n: count() })
    .from(reports)
    .where(serverId ? and(eq(reports.status, 'open'), eq(reports.serverId, serverId)) : eq(reports.status, 'open'));
  return Number(n);
}

/** Opening a report shows the reported message to the admin: that access is written to the audit log. */
export async function getReport(ctx: AppContext, actor: User, reportId: string, scope?: { serverId: string }) {
  const [row] = await ctx.db.select().from(reports).where(eq(reports.id, reportId));
  if (!row || (scope && row.serverId !== scope.serverId)) throw notFound('report_not_found');
  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(ctx.keyring.openText(row.snapshotEnc, 'messages', `report:${row.id}`)) as Snapshot;
  } catch {
    throw notFound('report_unreadable');
  }
  await writeAudit(ctx.db, { actorId: actor.id, action: 'report.view', targetType: 'report', targetId: row.id }, new Date(ctx.now()));
  const [meta] = await metaFor(ctx, [row]);
  const [{ n: others }] = await ctx.db.select({ n: count() }).from(reports).where(and(eq(reports.messageId, row.messageId), ne(reports.id, row.id)));
  return { ...meta, snapshot, otherReports: Number(others) };
}

export async function resolveReport(ctx: AppContext, actor: User, reportId: string, action: ReportAction, note: string, scope?: { serverId: string }) {
  const [row] = await ctx.db.select().from(reports).where(eq(reports.id, reportId));
  if (!row || (scope && row.serverId !== scope.serverId)) throw notFound('report_not_found');
  // a server's moderators may dismiss a report or delete the message, but suspending an account is for platform administrators
  if (scope && action !== 'dismiss' && action !== 'delete_message') throw badRequest('moderator_action', 'Moderators can dismiss a report or delete the message.');
  // nobody judges a report about their own message, or one they filed themselves: another moderator or an administrator does
  if (scope && (row.authorId === actor.id || row.reporterId === actor.id)) throw forbidden('own_report', 'Another moderator or an administrator has to handle this report.');
  if (row.status !== 'open') throw conflict('already_resolved', 'This report was already handled.');

  const deleteIt = action === 'delete_message' || action === 'delete_and_suspend';
  const suspendIt = action === 'suspend_author' || action === 'delete_and_suspend';
  // do the risky part first: if suspending is not allowed (hierarchy), nothing else changes
  if (suspendIt) await setUserStatus(ctx, actor, row.authorId, 'disabled');
  if (deleteIt) {
    const [msg] = await ctx.db.select().from(messages).where(eq(messages.id, row.messageId));
    if (msg) {
      await purgeMessages(ctx, [msg.id]);
      ctx.rt.toChannel(msg.channelId, 'message.delete', { id: msg.id, channelId: msg.channelId, threadId: msg.threadId });
    }
  }
  const status = action === 'dismiss' ? 'dismissed' : 'actioned';
  // every open report about the same message is handled together
  await ctx.db
    .update(reports)
    .set({ status, resolvedBy: actor.id, resolvedAt: new Date(ctx.now()), note: note.trim().slice(0, 500) })
    .where(and(eq(reports.messageId, row.messageId), eq(reports.status, 'open')));
  await writeAudit(ctx.db, { actorId: actor.id, action: 'report.resolve', targetType: 'report', targetId: row.id, meta: { action } }, new Date(ctx.now()));
  ctx.rt.toAdmins('report.resolved', { id: row.id });
}

// ---------------------------------------------------------------------------
// moderator side: the people who manage messages in a server see that server's reports
// ---------------------------------------------------------------------------

/** Who may handle a server's reports: members who can manage messages there (and platform administrators through the admin area). */
export async function requireModerator(ctx: AppContext, userId: string, serverId: string): Promise<void> {
  const m = await requireMember(ctx, serverId, userId);
  requirePerm(serverPerms(m), Permission.ManageMessages);
}
