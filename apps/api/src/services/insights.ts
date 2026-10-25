import { statfs } from 'node:fs/promises';
import { count, eq, sql } from 'drizzle-orm';
import { verifyAuditChain } from '../audit';
import type { AppContext } from '../context';
import { users } from '../db/schema';
import { rowsOf } from './friends';
import { liveRoomStats } from './voice';

/**
 * What the owner needs to see to run the server: how full it is, how busy it is, and how safe the accounts are.
 * Only counts and sizes: never names of conversations or any message content.
 */

const CACHE_SEC = 30;

async function cached<T>(ctx: AppContext, key: string, load: () => Promise<T>): Promise<T> {
  const hit = await ctx.kv.get(`insight:${key}`);
  if (hit) {
    try {
      return JSON.parse(hit) as T;
    } catch {
      /* fall through and recompute */
    }
  }
  const fresh = await load();
  await ctx.kv.set(`insight:${key}`, JSON.stringify(fresh), CACHE_SEC);
  return fresh;
}

const num = (v: unknown): number => Number(v ?? 0) || 0;

// ---------------------------------------------------------------------------
// storage and capacity
// ---------------------------------------------------------------------------

export interface StorageInsight {
  database: { bytes: number | null };
  uploads: { files: number; bytes: number };
  messages: number;
  disk: { totalBytes: number; freeBytes: number } | null;
  /** servers by the space their files take (direct messages are counted together as one line) */
  topServers: Array<{ id: string; name: string; files: number; bytes: number; messages: number }>;
  directMessages: { files: number; bytes: number; messages: number };
}

export const storage = (ctx: AppContext): Promise<StorageInsight> => cached(ctx, 'storage', () => loadStorage(ctx));

async function loadStorage(ctx: AppContext): Promise<StorageInsight> {
  let dbBytes: number | null = null;
  try {
    const res = await ctx.db.execute(sql`select pg_database_size(current_database()) as n`);
    dbBytes = num((rowsOf(res)[0] as { n?: unknown } | undefined)?.n);
  } catch {
    dbBytes = null; // the embedded development database cannot tell
  }

  const up = rowsOf(await ctx.db.execute(sql`select count(*) as files, coalesce(sum(size), 0) as bytes from attachments`))[0] as { files: unknown; bytes: unknown };
  const msgs = rowsOf(await ctx.db.execute(sql`select count(*) as n from messages`))[0] as { n: unknown };

  const top = rowsOf(
    await ctx.db.execute(sql`
      select s.id, s.name,
        (select count(*) from attachments a join channels c on c.id = a.channel_id where c.server_id = s.id) as files,
        (select coalesce(sum(a.size), 0) from attachments a join channels c on c.id = a.channel_id where c.server_id = s.id) as bytes,
        (select count(*) from messages m join channels c on c.id = m.channel_id where c.server_id = s.id) as messages
      from servers s
      order by bytes desc, messages desc
      limit 10`),
  ) as Array<{ id: string; name: string; files: unknown; bytes: unknown; messages: unknown }>;

  const dm = rowsOf(
    await ctx.db.execute(sql`
      select
        (select count(*) from attachments a join channels c on c.id = a.channel_id where c.server_id is null) as files,
        (select coalesce(sum(a.size), 0) from attachments a join channels c on c.id = a.channel_id where c.server_id is null) as bytes,
        (select count(*) from messages m join channels c on c.id = m.channel_id where c.server_id is null) as messages`),
  )[0] as { files: unknown; bytes: unknown; messages: unknown };

  let disk: StorageInsight['disk'] = null;
  try {
    const s = await statfs(ctx.config.uploadDir).catch(() => statfs('.'));
    disk = { totalBytes: num(s.blocks) * num(s.bsize), freeBytes: num(s.bavail) * num(s.bsize) };
  } catch {
    disk = null;
  }

  return {
    database: { bytes: dbBytes },
    uploads: { files: num(up.files), bytes: num(up.bytes) },
    messages: num(msgs.n),
    disk,
    topServers: top.map((r) => ({ id: r.id, name: r.name, files: num(r.files), bytes: num(r.bytes), messages: num(r.messages) })),
    directMessages: { files: num(dm.files), bytes: num(dm.bytes), messages: num(dm.messages) },
  };
}

// ---------------------------------------------------------------------------
// activity
// ---------------------------------------------------------------------------

export interface ActivityInsight {
  onlineNow: number;
  voice: { rooms: number; people: number; calls: number; screens: number; cameras: number; shareOutMbps: number };
  /** the last 14 days, oldest first, including days with zero */
  days: Array<{ day: string; messages: number; newAccounts: number }>;
  totals: { messagesToday: number; messagesWeek: number; newAccountsWeek: number };
}

const DAYS = 14;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export async function activity(ctx: AppContext): Promise<ActivityInsight> {
  const base = await cached(ctx, 'activity', async () => {
    const since = new Date(ctx.now() - DAYS * 86_400_000);
    const sinceDay = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()));
    const msgRows = rowsOf(await ctx.db.execute(sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n from messages where created_at >= ${sinceDay.toISOString()} group by 1`)) as Array<{ day: string; n: unknown }>;
    const userRows = rowsOf(await ctx.db.execute(sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n from users where created_at >= ${sinceDay.toISOString()} and status <> 'deleted' group by 1`)) as Array<{ day: string; n: unknown }>;
    const m = new Map(msgRows.map((r) => [r.day, num(r.n)]));
    const u = new Map(userRows.map((r) => [r.day, num(r.n)]));
    const days: ActivityInsight['days'] = [];
    for (let i = DAYS - 1; i >= 0; i--) {
      const day = dayKey(new Date(ctx.now() - i * 86_400_000));
      days.push({ day, messages: m.get(day) ?? 0, newAccounts: u.get(day) ?? 0 });
    }
    return days;
  });
  const week = base.slice(-7);
  return {
    // live numbers are never cached
    onlineNow: ctx.rt.onlineUserCount(),
    voice: await liveRoomStats(ctx),
    days: base,
    totals: {
      messagesToday: base[base.length - 1]?.messages ?? 0,
      messagesWeek: week.reduce((n, d) => n + d.messages, 0),
      newAccountsWeek: week.reduce((n, d) => n + d.newAccounts, 0),
    },
  };
}

// ---------------------------------------------------------------------------
// account security
// ---------------------------------------------------------------------------

// Failed sign-ins are counted per day only (see security/rate-limit.ts): no names, no addresses, so the owner can
// see an attack without a list of targets.

export interface SecurityInsight {
  accounts: { active: number; withTwoFactor: number; disabled: number };
  /** administrators and the owner who have not turned on two-step sign-in */
  adminsWithoutTwoFactor: Array<{ id: string; username: string; role: string }>;
  failedSignIns: Array<{ day: string; count: number }>;
  newAccountsWeek: number;
  registrationOpen: boolean;
  backup: { known: boolean; ok: boolean; ageHours: number | null };
}

export async function security(ctx: AppContext, backup: SecurityInsight['backup'], registrationOpen: boolean): Promise<SecurityInsight> {
  const [{ n: active }] = await ctx.db.select({ n: count() }).from(users).where(eq(users.status, 'active'));
  const [{ n: withTotp }] = await ctx.db.select({ n: count() }).from(users).where(sql`${users.status} = 'active' and ${users.totpEnabled}`);
  const [{ n: disabled }] = await ctx.db.select({ n: count() }).from(users).where(eq(users.status, 'disabled'));
  const admins = await ctx.db
    .select({ id: users.id, username: users.username, role: users.role })
    .from(users)
    .where(sql`${users.status} = 'active' and ${users.role} in ('owner', 'admin') and not ${users.totpEnabled}`);
  const failed: SecurityInsight['failedSignIns'] = [];
  for (let i = 6; i >= 0; i--) {
    const day = dayKey(new Date(ctx.now() - i * 86_400_000));
    failed.push({ day, count: num(await ctx.kv.get(`stat:signin_fail:${day}`)) });
  }
  const weekAgo = new Date(ctx.now() - 7 * 86_400_000);
  const [{ n: fresh }] = await ctx.db.select({ n: count() }).from(users).where(sql`${users.createdAt} >= ${weekAgo.toISOString()} and ${users.status} <> 'deleted'`);
  return {
    accounts: { active: Number(active), withTwoFactor: Number(withTotp), disabled: Number(disabled) },
    adminsWithoutTwoFactor: admins,
    failedSignIns: failed,
    newAccountsWeek: Number(fresh),
    registrationOpen,
    backup,
  };
}

/** The audit log is hash-chained; this says whether the chain is intact (can take a moment on a long log). */
export const auditChain = (ctx: AppContext) => verifyAuditChain(ctx.db);

