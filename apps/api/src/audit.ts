import { asc, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Db } from './db/client';
import { auditLog } from './db/schema';
import { newId } from './lib/ids';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  meta?: Record<string, unknown>;
}

/** JSON with recursively sorted keys, so hashing survives a jsonb round trip. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}

export function rowHash(prevHash: string, r: { id: string; at: Date; actorId: string | null; action: string; targetType: string | null; targetId: string | null; meta: unknown }): string {
  return createHash('sha256')
    .update(
      [prevHash, r.id, r.at.toISOString(), r.actorId ?? '', r.action, r.targetType ?? '', r.targetId ?? '', stableStringify(r.meta)].join('|'),
    )
    .digest('hex');
}

/**
 * Tamper-evident audit log: each row's hash covers the previous row's hash, so editing or deleting
 * any past row breaks the chain from that point on. Writes are serialized by an advisory lock.
 * Pass a transaction as `db` to make the audit entry atomic with the change it records.
 */
export async function writeAudit(db: Db, entry: AuditEntry, now: Date = new Date()): Promise<void> {
  const run = async (tx: Db) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7001)`);
    const last = await tx.select({ hash: auditLog.hash }).from(auditLog).orderBy(sql`${auditLog.seq} desc`).limit(1);
    const prevHash = last[0]?.hash ?? GENESIS_HASH;
    const row = {
      id: newId(now.getTime()),
      at: now,
      actorId: entry.actorId ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      meta: entry.meta ?? {},
    };
    await tx.insert(auditLog).values({ ...row, prevHash, hash: rowHash(prevHash, row) });
  };
  // Inside an existing transaction, `db.transaction` creates a savepoint, which is fine.
  await db.transaction(async (tx) => run(tx as unknown as Db));
}

export interface ChainCheck {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
}

export async function verifyAuditChain(db: Db): Promise<ChainCheck> {
  const rows = await db.select().from(auditLog).orderBy(asc(auditLog.seq));
  let prev = GENESIS_HASH;
  for (const r of rows) {
    if (r.prevHash !== prev || r.hash !== rowHash(prev, r)) return { ok: false, checked: rows.length, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}
