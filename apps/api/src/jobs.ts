import { and, desc, eq, inArray, isNotNull, isNull, lt, ne } from 'drizzle-orm';
import { writeAudit } from './audit';
import type { AppContext } from './context';
import { attachments, channels, messages, reports, servers } from './db/schema';
import { errFields } from './logging';
import { getSetting } from './services/common';
import { purgeMessages } from './services/messages';
import { removeBlobs } from './services/attachments';
import { recordSnapshot, samplePeaks } from './services/stats';

const DAY = 86_400_000;
const HOUR = 3_600_000;
export const UNATTACHED_TTL_MS = HOUR;
export const RESOLVED_REPORT_TTL_DAYS = 90;
const BATCH = 500;

/** The retention that really applies to a server: the smaller of its own setting and the platform maximum. */
export function effectiveRetention(serverDays: number | null, platformMax: number | null): number | null {
  const set = [serverDays, platformMax].filter((d): d is number => typeof d === 'number' && d > 0);
  return set.length ? Math.min(...set) : null;
}

/** Delete messages (and everything attached to them) older than each server's effective retention. */
export async function runRetention(ctx: AppContext): Promise<{ messages: number; servers: number; dmMessages: number }> {
  const platformMax = await getSetting<number | null>(ctx.db, 'retention_max_days', null);
  const all = await ctx.db.select({ id: servers.id, days: servers.retentionDays }).from(servers);
  let total = 0;
  let touched = 0;
  for (const s of all) {
    const days = effectiveRetention(s.days, platformMax);
    if (!days) continue;
    const cutoff = new Date(ctx.now() - days * DAY);
    const channelIds = (await ctx.db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, s.id))).map((c) => c.id);
    if (channelIds.length === 0) continue;
    let purged = 0;
    for (;;) {
      const old = await ctx.db
        .select({ id: messages.id })
        .from(messages)
        .where(and(inArray(messages.channelId, channelIds), lt(messages.createdAt, cutoff)))
        .orderBy(desc(messages.id))
        .limit(BATCH);
      if (old.length === 0) break;
      await purgeMessages(ctx, old.map((m) => m.id));
      purged += old.length;
    }
    if (purged > 0) {
      total += purged;
      touched++;
      // counts only: no content, no names
      await writeAudit(ctx.db, { actorId: null, action: 'retention.purge', targetType: 'server', targetId: s.id, meta: { messages: purged, days } }, new Date(ctx.now()));
    }
  }

  // Direct messages belong to no server, so only the platform maximum applies to them.
  let dmPurged = 0;
  if (platformMax && platformMax > 0) {
    const cutoff = new Date(ctx.now() - platformMax * DAY);
    for (;;) {
      const old = await ctx.db
        .select({ id: messages.id })
        .from(messages)
        .innerJoin(channels, eq(channels.id, messages.channelId))
        .where(and(inArray(channels.type, ['dm', 'group_dm']), lt(messages.createdAt, cutoff)))
        .orderBy(desc(messages.id))
        .limit(BATCH);
      if (old.length === 0) break;
      await purgeMessages(ctx, old.map((x) => x.id));
      dmPurged += old.length;
    }
    if (dmPurged > 0) {
      await writeAudit(ctx.db, { actorId: null, action: 'retention.purge', targetType: 'direct_messages', targetId: 'all', meta: { messages: dmPurged, days: platformMax } }, new Date(ctx.now()));
    }
  }
  return { messages: total, servers: touched, dmMessages: dmPurged };
}

/** Remove uploads nobody attached to a message, and encrypted files that no database row points to. */
export async function gcUploads(ctx: AppContext): Promise<{ abandoned: number; orphans: number }> {
  const cutoff = new Date(ctx.now() - UNATTACHED_TTL_MS);
  const stale = await ctx.db
    .delete(attachments)
    .where(and(isNull(attachments.messageId), lt(attachments.createdAt, cutoff)))
    .returning({ id: attachments.id });
  await removeBlobs(ctx, stale.map((a) => a.id));

  // Files on disk with no row (crash between write and insert, failed deletes). Only files older than the TTL are
  // considered, so an upload that is being written right now is never touched.
  const onDisk = await ctx.blobs.listIds(ctx.now() - UNATTACHED_TTL_MS);
  let orphans = 0;
  for (let i = 0; i < onDisk.length; i += 500) {
    const chunk = onDisk.slice(i, i + 500);
    const known = new Set((await ctx.db.select({ id: attachments.id }).from(attachments).where(inArray(attachments.id, chunk))).map((r) => r.id));
    const gone = chunk.filter((id) => !known.has(id));
    await removeBlobs(ctx, gone);
    orphans += gone.length;
  }
  return { abandoned: stale.length, orphans };
}

/** Handled reports are kept for a while for reference, then deleted (they hold a copy of a message). */
export async function purgeOldReports(ctx: AppContext): Promise<number> {
  const cutoff = new Date(ctx.now() - RESOLVED_REPORT_TTL_DAYS * DAY);
  const gone = await ctx.db
    .delete(reports)
    .where(and(ne(reports.status, 'open'), isNotNull(reports.resolvedAt), lt(reports.resolvedAt, cutoff)))
    .returning({ id: reports.id });
  return gone.length;
}

export interface MaintenanceResult {
  skipped?: boolean;
  retention?: { messages: number; servers: number };
  uploads?: { abandoned: number; orphans: number };
  reports?: number;
  stats?: boolean;
}

/** All periodic jobs. The KV counter acts as a lock so two API processes never run them at once. */
export async function runMaintenance(ctx: AppContext): Promise<MaintenanceResult> {
  if ((await ctx.kv.incr('job:maintenance', 1800)) !== 1) return { skipped: true };
  const result: MaintenanceResult = { retention: await runRetention(ctx), uploads: await gcUploads(ctx), reports: await purgeOldReports(ctx) };
  await recordSnapshot(ctx); // today's sizes and peaks for the statistics
  result.stats = true;
  return result;
}

export function startJobs(ctx: AppContext): () => void {
  const tick = () => {
    const started = Date.now();
    runMaintenance(ctx).then(
      (r) => {
        if (r.skipped) return ctx.logs.jobs.debug('maintenance_skipped', { why: 'another process holds the lock' });
        ctx.logs.jobs.info('maintenance_finished', {
          ms: Date.now() - started,
          retention_messages: r.retention?.messages,
          retention_servers: r.retention?.servers,
          uploads_abandoned: r.uploads?.abandoned,
          uploads_orphans: r.uploads?.orphans,
          reports_purged: r.reports,
        });
      },
      (err) => ctx.logs.jobs.error('maintenance_failed', { ms: Date.now() - started, ...errFields(err) }),
    );
  };
  const first = setTimeout(tick, 60_000);
  const every = setInterval(tick, HOUR);
  // how many people are online or in voice, sampled every 10 minutes for the statistics' daily peaks
  const peaks = setInterval(() => void samplePeaks(ctx).catch((err) => ctx.logs.jobs.warn('peaks_failed', errFields(err))), 10 * 60_000);
  first.unref();
  every.unref();
  peaks.unref();
  ctx.logs.jobs.info('scheduled', { first_run_in_s: 60, every_min: 60 });
  return () => {
    clearTimeout(first);
    clearInterval(every);
    clearInterval(peaks);
  };
}
