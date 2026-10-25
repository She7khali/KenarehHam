import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { statDays } from '../db/schema';
import { getSetting } from './common';
import { rowsOf } from './friends';
import { liveRoomStats } from './voice';

/**
 * Statistics for the platform's administrators: how the server is used over time. Counts and sizes only, never message
 * text, names of people, or anything about one person. Server names appear (the admin Servers page shows them already).
 *
 * Counts that the data itself remembers (messages, new accounts, new servers, reports) are computed when asked.
 * Things the data does not remember (how many were online, how big the database was) are written once a day into
 * `stat_days` by the maintenance job and sampled every 10 minutes for the peaks.
 */

export const STAT_RANGES = [7, 30, 90, 365] as const;
export type StatRange = (typeof STAT_RANGES)[number];

const DAY = 86_400_000;
const num = (v: unknown): number => Number(v ?? 0) || 0;
const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
const startOfDay = (t: number) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

// ---------------------------------------------------------------------------
// snapshots (written by the maintenance job)
// ---------------------------------------------------------------------------

async function currentSizes(ctx: AppContext) {
  const counts = rowsOf(
    await ctx.db.execute(sql`select
      (select count(*) from users where status <> 'deleted') as accounts,
      (select count(*) from servers) as servers,
      (select count(*) from attachments) as files,
      (select coalesce(sum(size), 0) from attachments) as file_bytes`),
  )[0] as { accounts: unknown; servers: unknown; files: unknown; file_bytes: unknown };
  let dbBytes: number | null = null;
  try {
    dbBytes = num((rowsOf(await ctx.db.execute(sql`select pg_database_size(current_database()) as n`))[0] as { n?: unknown } | undefined)?.n) || null;
  } catch {
    dbBytes = null; // the embedded development database cannot tell
  }
  return { accounts: num(counts.accounts), servers: num(counts.servers), files: num(counts.files), fileBytes: num(counts.file_bytes), dbBytes };
}

/** Today's row: sizes as they are now, peaks raised if the current moment is busier. Run hourly. */
export async function recordSnapshot(ctx: AppContext): Promise<void> {
  const sizes = await currentSizes(ctx);
  const online = ctx.rt.onlineUserCount();
  const voice = (await liveRoomStats(ctx)).people;
  await ctx.db
    .insert(statDays)
    .values({ day: dayKey(ctx.now()), ...sizes, peakOnline: online, peakVoice: voice, updatedAt: new Date(ctx.now()) })
    .onConflictDoUpdate({
      target: statDays.day,
      set: {
        accounts: sizes.accounts,
        servers: sizes.servers,
        files: sizes.files,
        fileBytes: sizes.fileBytes,
        dbBytes: sizes.dbBytes,
        peakOnline: sql`greatest(${statDays.peakOnline}, ${online})`,
        peakVoice: sql`greatest(${statDays.peakVoice}, ${voice})`,
        updatedAt: new Date(ctx.now()),
      },
    });
}

/** Cheap: only the peaks of today (online and in voice). Run every few minutes. */
export async function samplePeaks(ctx: AppContext): Promise<void> {
  const day = dayKey(ctx.now());
  const online = ctx.rt.onlineUserCount();
  const voice = (await liveRoomStats(ctx)).people;
  const res = await ctx.db
    .update(statDays)
    .set({ peakOnline: sql`greatest(${statDays.peakOnline}, ${online})`, peakVoice: sql`greatest(${statDays.peakVoice}, ${voice})` })
    .where(eq(statDays.day, day))
    .returning({ day: statDays.day });
  if (res.length === 0) await recordSnapshot(ctx); // first sample of a new day writes the whole row
}

// ---------------------------------------------------------------------------
// the report
// ---------------------------------------------------------------------------

export interface StatsDay {
  day: string;
  messages: number;
  /** people who sent at least one message that day */
  activePeople: number;
  newAccounts: number;
  newServers: number;
  reports: number;
  /** from the daily snapshot; null on days before statistics were collected */
  accounts: number | null;
  peakOnline: number | null;
  peakVoice: number | null;
  dbBytes: number | null;
  fileBytes: number | null;
}

export interface PeriodTotals {
  messages: number;
  activePeople: number;
  newAccounts: number;
  newServers: number;
  reports: number;
}

export interface StatsReport {
  range: StatRange;
  from: string;
  to: string;
  /** messages older than this many days are deleted by the retention setting, so older days count fewer */
  retentionDays: number | null;
  days: StatsDay[];
  totals: PeriodTotals & { reportsActioned: number };
  /** the period of the same length just before, for comparison */
  previous: PeriodTotals;
  now: { accounts: number; servers: number; onlineNow: number; files: number; fileBytes: number; dbBytes: number | null };
  /** the busiest servers in the period by messages; direct messages counted together */
  topServers: Array<{ id: string; name: string; messages: number; activePeople: number }>;
  directMessages: { messages: number; activePeople: number };
}

const perDay = async (ctx: AppContext, q: ReturnType<typeof sql>): Promise<Map<string, Record<string, unknown>>> =>
  new Map((rowsOf(await ctx.db.execute(q)) as Array<Record<string, unknown>>).map((r) => [String(r.day), r]));

async function periodTotals(ctx: AppContext, from: Date, to: Date): Promise<PeriodTotals> {
  const r = rowsOf(
    await ctx.db.execute(sql`select
      (select count(*) from messages where created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}) as messages,
      (select count(distinct author_id) from messages where created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}) as active,
      (select count(*) from users where status <> 'deleted' and created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}) as accounts,
      (select count(*) from servers where created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}) as servers,
      (select count(*) from reports where status <> 'withdrawn' and created_at >= ${from.toISOString()} and created_at < ${to.toISOString()}) as reports`),
  )[0] as Record<string, unknown>;
  return { messages: num(r.messages), activePeople: num(r.active), newAccounts: num(r.accounts), newServers: num(r.servers), reports: num(r.reports) };
}

async function loadStats(ctx: AppContext, range: StatRange): Promise<StatsReport> {
  const end = startOfDay(ctx.now()) + DAY; // the end of today
  const start = end - range * DAY;
  const from = new Date(start);
  const to = new Date(end);
  const iso = (d: Date) => d.toISOString();

  const msgs = await perDay(ctx, sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n, count(distinct author_id) as people from messages where created_at >= ${iso(from)} and created_at < ${iso(to)} group by 1`);
  const accts = await perDay(ctx, sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n from users where status <> 'deleted' and created_at >= ${iso(from)} and created_at < ${iso(to)} group by 1`);
  const srvs = await perDay(ctx, sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n from servers where created_at >= ${iso(from)} and created_at < ${iso(to)} group by 1`);
  const reps = await perDay(ctx, sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n from reports where status <> 'withdrawn' and created_at >= ${iso(from)} and created_at < ${iso(to)} group by 1`);
  const snaps = new Map(
    (await ctx.db.select().from(statDays).where(and(gte(statDays.day, dayKey(start)), lte(statDays.day, dayKey(end - DAY))))).map((s) => [s.day, s]),
  );

  const days: StatsDay[] = [];
  for (let t = start; t < end; t += DAY) {
    const day = dayKey(t);
    const m = msgs.get(day);
    const s = snaps.get(day);
    days.push({
      day,
      messages: num(m?.n),
      activePeople: num(m?.people),
      newAccounts: num(accts.get(day)?.n),
      newServers: num(srvs.get(day)?.n),
      reports: num(reps.get(day)?.n),
      accounts: s ? s.accounts : null,
      peakOnline: s ? s.peakOnline : null,
      peakVoice: s ? s.peakVoice : null,
      dbBytes: s ? s.dbBytes : null,
      fileBytes: s ? s.fileBytes : null,
    });
  }

  const totals = await periodTotals(ctx, from, to);
  const actioned = num((rowsOf(await ctx.db.execute(sql`select count(*) as n from reports where status = 'actioned' and created_at >= ${iso(from)} and created_at < ${iso(to)}`))[0] as { n: unknown }).n);
  const previous = await periodTotals(ctx, new Date(start - range * DAY), from);

  const top = rowsOf(
    await ctx.db.execute(sql`
      select s.id, s.name, count(m.id) as messages, count(distinct m.author_id) as people
      from messages m join channels c on c.id = m.channel_id join servers s on s.id = c.server_id
      where m.created_at >= ${iso(from)} and m.created_at < ${iso(to)}
      group by s.id, s.name order by messages desc limit 10`),
  ) as Array<{ id: string; name: string; messages: unknown; people: unknown }>;
  const dm = rowsOf(
    await ctx.db.execute(sql`
      select count(m.id) as messages, count(distinct m.author_id) as people
      from messages m join channels c on c.id = m.channel_id
      where c.server_id is null and m.created_at >= ${iso(from)} and m.created_at < ${iso(to)}`),
  )[0] as { messages: unknown; people: unknown };

  const sizes = await currentSizes(ctx);
  return {
    range,
    from: dayKey(start),
    to: dayKey(end - DAY),
    retentionDays: await getSetting<number | null>(ctx.db, 'retention_max_days', null),
    days,
    totals: { ...totals, reportsActioned: actioned },
    previous,
    now: { accounts: sizes.accounts, servers: sizes.servers, onlineNow: 0, files: sizes.files, fileBytes: sizes.fileBytes, dbBytes: sizes.dbBytes },
    topServers: top.map((r) => ({ id: r.id, name: r.name, messages: num(r.messages), activePeople: num(r.people) })),
    directMessages: { messages: num(dm.messages), activePeople: num(dm.people) },
  };
}

/** Cached for a minute (the queries scan the period); the online count is always live. */
export async function getStats(ctx: AppContext, range: StatRange): Promise<StatsReport> {
  const key = `stats:${range}`;
  let report: StatsReport | null = null;
  const hit = await ctx.kv.get(key);
  if (hit) {
    try {
      report = JSON.parse(hit) as StatsReport;
    } catch {
      report = null;
    }
  }
  if (!report) {
    report = await loadStats(ctx, range);
    await ctx.kv.set(key, JSON.stringify(report), 60);
  }
  return { ...report, now: { ...report.now, onlineNow: ctx.rt.onlineUserCount() } };
}

/** The same figures as a spreadsheet (one row per day). */
export function statsCsv(report: StatsReport): string {
  const head = ['day', 'messages', 'active_people', 'new_accounts', 'new_servers', 'reports', 'accounts', 'peak_online', 'peak_in_voice', 'database_bytes', 'file_bytes'];
  const cell = (v: number | string | null) => (v === null ? '' : String(v));
  const rows = report.days.map((d) => [d.day, d.messages, d.activePeople, d.newAccounts, d.newServers, d.reports, d.accounts, d.peakOnline, d.peakVoice, d.dbBytes, d.fileBytes].map(cell).join(','));
  return `${head.join(',')}\r\n${rows.join('\r\n')}\r\n`;
}
