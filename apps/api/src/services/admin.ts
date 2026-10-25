import { and, count, desc, eq, gt, ilike, isNull, lt, or, sql } from 'drizzle-orm';
import { verifyAuditChain, writeAudit } from '../audit';
import type { AppContext } from '../context';
import { auditLog, passwordResets, referralCodes, referralUses, users, type User } from '../db/schema';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors';
import { newId, randomCode, sha256Hex } from '../lib/ids';
import { codeKey, getSetting, putSetting, toUserDto } from './common';
import { readBackupStatus } from './backup-status';
import { hit } from '../security/rate-limit';
import { verifyTotp } from '../security/totp';
import { openReportCount } from './reports';
import { SHARE_FPS, SHARE_RESOLUTIONS, shareLimit } from './voice';

type Actor = User;

/** Admins manage normal users; only the owner manages admins; nobody manages the owner or themselves destructively. */
export function assertCanManage(actor: Actor, target: User): void {
  if (actor.id === target.id) throw forbidden('cannot_manage_self', 'You cannot do this to your own account.');
  if (target.role === 'owner') throw forbidden('cannot_manage_owner', 'The owner account cannot be modified.');
  if (actor.role === 'owner') return;
  if (actor.role === 'admin' && target.role === 'user') return;
  throw forbidden('insufficient_role', 'Only the owner can manage administrators.');
}

async function loadUser(ctx: AppContext, id: string, opts: { allowDeleted?: boolean } = {}): Promise<User> {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, id));
  if (!u) throw notFound('user_not_found');
  if (u.status === 'deleted' && !opts.allowDeleted) throw badRequest('user_deleted', 'This account was deleted by its owner.');
  return u;
}

const audit = (ctx: AppContext, actor: Actor, action: string, targetType: string, targetId: string, meta: Record<string, unknown> = {}) =>
  writeAudit(ctx.db, { actorId: actor.id, action, targetType, targetId, meta }, new Date(ctx.now()));

// ---- overview ----

export async function overview(ctx: AppContext) {
  const [{ total }] = await ctx.db.select({ total: count() }).from(users);
  const [{ disabled }] = await ctx.db.select({ disabled: count() }).from(users).where(eq(users.status, 'disabled'));
  const [{ admins }] = await ctx.db.select({ admins: count() }).from(users).where(or(eq(users.role, 'admin'), eq(users.role, 'owner')));
  const now = new Date(ctx.now());
  const [{ activeCodes }] = await ctx.db
    .select({ activeCodes: count() })
    .from(referralCodes)
    .where(and(isNull(referralCodes.revokedAt), or(isNull(referralCodes.expiresAt), gt(referralCodes.expiresAt, now)), lt(referralCodes.uses, referralCodes.maxUses)));
  const dbOk = await ctx.db.execute(sql`select 1`).then(() => true, () => false);
  const kvOk = await ctx.kv.ping().catch(() => false);
  return {
    users: { total: Number(total), disabled: Number(disabled), admins: Number(admins) },
    referralCodes: { active: Number(activeCodes) },
    reports: { open: await openReportCount(ctx) },
    health: { database: dbOk, cache: kvOk },
    registrationEnabled: await getSetting(ctx.db, 'registration_enabled', true),
    backup: await readBackupStatus(ctx),
    server: { version: ctx.config.version, uptimeSec: Math.round(process.uptime()), node: process.version },
  };
}

// ---- referral codes ----

export async function createReferralCodes(
  ctx: AppContext,
  actor: Actor,
  input: { note: string; maxUses: number; expiresInDays: number | null; count: number },
) {
  const now = new Date(ctx.now());
  const expiresAt = input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null;
  const rows = Array.from({ length: input.count }, () => ({
    id: newId(ctx.now()),
    code: randomCode(3, 4, 'KNR'),
    note: input.note,
    maxUses: input.maxUses,
    expiresAt,
    createdBy: actor.id,
    createdAt: now,
  }));
  await ctx.db.insert(referralCodes).values(rows);
  await audit(ctx, actor, 'referral.create', 'referral', rows[0].id, { count: rows.length, maxUses: input.maxUses, note: input.note });
  return rows.map((r) => referralDto({ ...r, uses: 0, revokedAt: null }));
}

function referralDto(r: typeof referralCodes.$inferSelect) {
  return {
    id: r.id,
    code: r.code,
    note: r.note,
    maxUses: r.maxUses,
    uses: r.uses,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listReferralCodes(ctx: AppContext, opts: { before?: string; limit: number }) {
  const rows = await ctx.db
    .select()
    .from(referralCodes)
    .where(opts.before ? lt(referralCodes.id, opts.before) : undefined)
    .orderBy(desc(referralCodes.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return { items: page.map(referralDto), nextCursor: rows.length > opts.limit ? page[page.length - 1].id : null };
}

export async function revokeReferralCode(ctx: AppContext, actor: Actor, id: string) {
  const res = await ctx.db
    .update(referralCodes)
    .set({ revokedAt: new Date(ctx.now()) })
    .where(and(eq(referralCodes.id, id), isNull(referralCodes.revokedAt)))
    .returning({ id: referralCodes.id });
  if (res.length === 0) throw notFound('referral_not_found', 'Code not found or already revoked.');
  await audit(ctx, actor, 'referral.revoke', 'referral', id);
}

export async function referralUsage(ctx: AppContext, id: string) {
  const rows = await ctx.db
    .select({ userId: users.id, username: users.username, displayName: users.displayName, usedAt: referralUses.usedAt })
    .from(referralUses)
    .innerJoin(users, eq(users.id, referralUses.userId))
    .where(eq(referralUses.codeId, id))
    .orderBy(desc(referralUses.usedAt));
  return rows.map((r) => ({ ...r, usedAt: r.usedAt.toISOString() }));
}

// ---- users ----

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export async function listUsers(ctx: AppContext, opts: { q?: string; before?: string; limit: number }) {
  const conds = [];
  if (opts.q) {
    const pat = `%${escapeLike(opts.q.toLowerCase())}%`;
    conds.push(or(ilike(users.usernameLower, pat), ilike(users.displayName, pat)));
  }
  if (opts.before) conds.push(lt(users.id, opts.before));
  const rows = await ctx.db
    .select()
    .from(users)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(users.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return { items: page.map(toUserDto), nextCursor: rows.length > opts.limit ? page[page.length - 1].id : null };
}

export async function getUserDetail(ctx: AppContext, id: string) {
  const u = await loadUser(ctx, id, { allowDeleted: true }); // read-only view of an erased account
  return { user: toUserDto(u), sessions: await ctx.sessions.list(id) };
}

export async function setUserStatus(ctx: AppContext, actor: Actor, id: string, status: 'active' | 'disabled') {
  const target = await loadUser(ctx, id);
  assertCanManage(actor, target);
  await ctx.db.update(users).set({ status }).where(eq(users.id, id));
  if (status === 'disabled') await ctx.sessions.revokeAll(id); // takes effect immediately
  await audit(ctx, actor, status === 'disabled' ? 'user.disable' : 'user.enable', 'user', id);
}

export async function forceLogout(ctx: AppContext, actor: Actor, id: string) {
  const target = await loadUser(ctx, id);
  assertCanManage(actor, target);
  const n = await ctx.sessions.revokeAll(id);
  await audit(ctx, actor, 'user.force_logout', 'user', id, { sessions: n });
  return n;
}

export async function issuePasswordReset(ctx: AppContext, actor: Actor, id: string) {
  const target = await loadUser(ctx, id);
  assertCanManage(actor, target);
  const code = randomCode(2, 5, 'RST');
  const now = new Date(ctx.now());
  const expiresAt = new Date(now.getTime() + 24 * 3600_000);
  await ctx.db.transaction(async (tx) => {
    // Only one live reset code per user.
    await tx.update(passwordResets).set({ usedAt: now }).where(and(eq(passwordResets.userId, id), isNull(passwordResets.usedAt)));
    await tx.insert(passwordResets).values({ id: newId(ctx.now()), userId: id, codeHash: sha256Hex(codeKey(code)), expiresAt, createdBy: actor.id, createdAt: now });
  });
  await audit(ctx, actor, 'user.password_reset_issued', 'user', id);
  return { code, expiresAt: expiresAt.toISOString() };
}

export async function resetUserTwoFactor(ctx: AppContext, actor: Actor, id: string) {
  const target = await loadUser(ctx, id);
  assertCanManage(actor, target);
  await ctx.db.update(users).set({ totpEnabled: false, totpSecretEnc: null, recoveryCodes: [] }).where(eq(users.id, id));
  await ctx.sessions.revokeAll(id);
  await audit(ctx, actor, 'user.2fa_reset', 'user', id);
}

export async function setUserRole(ctx: AppContext, actor: Actor, id: string, role: 'admin' | 'user') {
  if (actor.role !== 'owner') throw forbidden('owner_only', 'Only the owner can change roles.');
  const target = await loadUser(ctx, id);
  assertCanManage(actor, target);
  await ctx.db.update(users).set({ role }).where(eq(users.id, id));
  await audit(ctx, actor, 'user.role_change', 'user', id, { from: target.role, to: role });
}

export async function setCanCreateServers(ctx: AppContext, actor: Actor, id: string, value: boolean) {
  const target = await loadUser(ctx, id);
  if (target.role !== 'user') throw badRequest('not_needed', 'Administrators can always create servers.');
  await ctx.db.update(users).set({ canCreateServers: value }).where(eq(users.id, id));
  await audit(ctx, actor, 'user.can_create_servers', 'user', id, { value });
}

// ---- audit & settings ----

export async function listAudit(ctx: AppContext, opts: { before?: number; action?: string; actorId?: string; limit: number }) {
  const conds = [];
  if (opts.before) conds.push(lt(auditLog.seq, opts.before));
  if (opts.action) conds.push(eq(auditLog.action, opts.action));
  if (opts.actorId) conds.push(eq(auditLog.actorId, opts.actorId));
  const rows = await ctx.db
    .select({
      seq: auditLog.seq,
      at: auditLog.at,
      action: auditLog.action,
      actorId: auditLog.actorId,
      actorName: users.username,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      meta: auditLog.meta,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.seq))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return {
    items: page.map((r) => ({ ...r, at: r.at.toISOString() })),
    nextCursor: rows.length > opts.limit ? page[page.length - 1].seq : null,
  };
}

export const auditVerify = (ctx: AppContext) => verifyAuditChain(ctx.db);

export async function getAdminSettings(ctx: AppContext) {
  return {
    registrationEnabled: await getSetting(ctx.db, 'registration_enabled', true),
    uploadMaxMb: await getSetting<number>(ctx.db, 'upload_max_mb', 25),
    scanUploads: await getSetting<boolean>(ctx.db, 'scan_uploads', false),
    /** new conversations need a friendship (otherwise a shared server is enough) */
    dmRequiresFriends: await getSetting<boolean>(ctx.db, 'dm_requires_friends', true),
    /** people allowed in one voice room or call at the same time */
    voiceMaxParticipants: await getSetting<number>(ctx.db, 'voice_max_participants', 25),
    /** the most a screen share may use (resolution and frame rate) */
    shareMaxResolution: (await shareLimit(ctx)).resolution,
    shareMaxFps: (await shareLimit(ctx)).fps,
    /** web push notifications (they pass through the browser vendors' push services, with empty messages) */
    pushEnabled: await getSetting<boolean>(ctx.db, 'push_enabled', true),
    /** is a LiveKit server configured for this API? */
    voiceAvailable: !!ctx.config.livekit,
    /** platform-wide ceiling for message retention; null = no ceiling */
    retentionMaxDays: await getSetting<number | null>(ctx.db, 'retention_max_days', null),
    scannerAvailable: ctx.scanner ? await ctx.scanner.ping() : false,
  };
}

export interface SettingsPatch {
  registrationEnabled?: boolean;
  uploadMaxMb?: number;
  scanUploads?: boolean;
  dmRequiresFriends?: boolean;
  voiceMaxParticipants?: number;
  shareMaxResolution?: string;
  shareMaxFps?: number;
  pushEnabled?: boolean;
  retentionMaxDays?: number | null;
}

export async function updateAdminSettings(ctx: AppContext, actor: Actor, input: SettingsPatch) {
  const changes: Record<string, unknown> = {};
  if (input.registrationEnabled !== undefined) changes.registration_enabled = input.registrationEnabled;
  if (input.uploadMaxMb !== undefined) {
    if (!Number.isInteger(input.uploadMaxMb) || input.uploadMaxMb < 1 || input.uploadMaxMb > 100) throw badRequest('validation', 'Upload limit must be 1-100 MB.');
    changes.upload_max_mb = input.uploadMaxMb;
  }
  if (input.scanUploads !== undefined) changes.scan_uploads = input.scanUploads;
  if (input.dmRequiresFriends !== undefined) changes.dm_requires_friends = input.dmRequiresFriends;
  if (input.pushEnabled !== undefined) changes.push_enabled = input.pushEnabled;
  if (input.voiceMaxParticipants !== undefined) {
    if (!Number.isInteger(input.voiceMaxParticipants) || input.voiceMaxParticipants < 2 || input.voiceMaxParticipants > 100) throw badRequest('validation', 'A room holds 2 to 100 people.');
    changes.voice_max_participants = input.voiceMaxParticipants;
  }
  if (input.shareMaxResolution !== undefined) {
    if (!(SHARE_RESOLUTIONS as readonly string[]).includes(input.shareMaxResolution)) throw badRequest('validation', 'Unknown screen-share resolution.');
    changes.share_max_resolution = input.shareMaxResolution === 'max' ? 0 : Number(input.shareMaxResolution);
  }
  if (input.shareMaxFps !== undefined) {
    if (!(SHARE_FPS as readonly number[]).includes(input.shareMaxFps)) throw badRequest('validation', 'Screen-share frame rate must be 5, 15, 24, 30 or 60.');
    changes.share_max_fps = input.shareMaxFps;
  }
  if (input.retentionMaxDays !== undefined) {
    if (input.retentionMaxDays !== null && (!Number.isInteger(input.retentionMaxDays) || input.retentionMaxDays < 1 || input.retentionMaxDays > 3650)) {
      throw badRequest('validation', 'Retention must be 1-3650 days, or empty for no limit.');
    }
    changes.retention_max_days = input.retentionMaxDays;
  }
  if (Object.keys(changes).length === 0) throw badRequest('nothing_to_update');
  if (changes.scan_uploads === true && !ctx.scanner) throw badRequest('scanner_unavailable', 'No antivirus scanner is configured on this server (ClamAV).');
  for (const [key, value] of Object.entries(changes)) {
    await putSetting(ctx.db, key, value);
    await audit(ctx, actor, 'settings.update', 'settings', key, { value });
  }
  return getAdminSettings(ctx);
}

export async function setUserForceScan(ctx: AppContext, actor: Actor, id: string, value: boolean) {
  const target = await loadUser(ctx, id);
  if (!ctx.scanner && value) throw badRequest('scanner_unavailable', 'No antivirus scanner is configured on this server (ClamAV).');
  await ctx.db.update(users).set({ forceScan: value }).where(eq(users.id, target.id));
  await audit(ctx, actor, 'user.force_scan', 'user', id, { value });
}

/**
 * The owner hands the platform to somebody else: the person becomes the owner and the previous owner becomes an
 * administrator. Needs the owner's password (and authenticator code), because it cannot be undone by the old owner.
 */
export async function transferOwnership(ctx: AppContext, actor: Actor, targetId: string, input: { password: string; code?: string }) {
  if (actor.role !== 'owner') throw forbidden('owner_only', 'Only the owner can hand over the platform.');
  await hit(ctx.kv, `reauth:${actor.id}`, 10, 900);
  if (!(await ctx.hasher.verify(actor.passwordHash, input.password))) throw unauthorized('invalid_credentials', 'Password is wrong.');
  if (actor.totpEnabled && actor.totpSecretEnc) {
    const secret = ctx.keyring.openText(actor.totpSecretEnc, 'key-wrap', `totp:${actor.id}`);
    if (!input.code || verifyTotp(secret, input.code.trim(), ctx.now()) === null) throw badRequest('invalid_code', 'That code is not valid.');
  }
  if (targetId === actor.id) throw badRequest('already_owner', 'You are the owner already.');
  const target = await loadUser(ctx, targetId);
  if (target.status !== 'active') throw badRequest('user_not_active', 'Choose an active account.');
  await ctx.db.transaction(async (tx) => {
    await tx.update(users).set({ role: 'owner' }).where(eq(users.id, target.id));
    await tx.update(users).set({ role: 'admin' }).where(eq(users.id, actor.id));
    await writeAudit(tx, { actorId: actor.id, action: 'owner.transfer', targetType: 'user', targetId: target.id, meta: { from: actor.id, to: target.id } }, new Date(ctx.now()));
  });
}

/** Several accounts at once. Accounts the actor may not manage are skipped (and counted), never half-changed. */
export async function bulkUserAction(ctx: AppContext, actor: Actor, ids: string[], action: 'disable' | 'enable' | 'logout') {
  const unique = [...new Set(ids)].slice(0, 100);
  let done = 0;
  let skipped = 0;
  for (const id of unique) {
    try {
      if (action === 'disable') await setUserStatus(ctx, actor, id, 'disabled');
      else if (action === 'enable') await setUserStatus(ctx, actor, id, 'active');
      else await forceLogout(ctx, actor, id);
      done++;
    } catch {
      skipped++;
    }
  }
  return { done, skipped };
}

/** Revoke many referral codes in one go (already revoked or unknown ones are skipped). */
export async function bulkRevokeReferrals(ctx: AppContext, actor: Actor, ids: string[]) {
  const unique = [...new Set(ids)].slice(0, 200);
  let done = 0;
  for (const id of unique) {
    try {
      await revokeReferralCode(ctx, actor, id);
      done++;
    } catch {
      /* skipped */
    }
  }
  return { done, skipped: unique.length - done };
}
