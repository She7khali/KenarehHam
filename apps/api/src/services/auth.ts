import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { writeAudit } from '../audit';
import type { AppContext, ReqMeta } from '../context';
import { passwordResets, referralCodes, referralUses, users, type User } from '../db/schema';
import { HttpError, badRequest, conflict, forbidden, isUniqueViolation, tooMany, unauthorized } from '../lib/errors';
import { newId, randomCode, randomToken, sha256Hex } from '../lib/ids';
import { assertBelow, assertLoginAllowed, clearLoginFailures, recordFailure, recordLoginFailure } from '../security/rate-limit';
import { tag } from '../logging';
import { validatePasswordStrength } from '../security/password';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../security/totp';
import { codeKey, getSetting, toUserDto } from './common';

/** "knr 1234-abcd-..." -> "KNR-1234-ABCD-...". Anything that does not fit the format is returned unchanged. */
export function canonicalReferral(input: string): string {
  const k = codeKey(input);
  const m = /^KNR([0-9A-Z]{4})([0-9A-Z]{4})([0-9A-Z]{4})$/.exec(k);
  return m ? `KNR-${m[1]}-${m[2]}-${m[3]}` : k;
}

export type LoginResult =
  | { kind: 'ok'; user: User; token: string }
  | { kind: '2fa'; challenge: string };

async function finishLogin(ctx: AppContext, user: User, meta: ReqMeta): Promise<LoginResult> {
  await ctx.db.update(users).set({ lastLoginAt: new Date(ctx.now()) }).where(eq(users.id, user.id));
  await clearLoginFailures(ctx.kv, user.usernameLower, meta.ip);
  const { token } = await ctx.sessions.create(user.id, meta);
  await writeAudit(ctx.db, { actorId: user.id, action: 'auth.login', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.info('login_ok', { user: user.id, ip: meta.ip, ua: meta.userAgent.slice(0, 120), two_step: user.totpEnabled });
  return { kind: 'ok', user, token };
}

export async function register(
  ctx: AppContext,
  input: { username: string; password: string; displayName: string; referralCode: string },
  meta: ReqMeta,
): Promise<{ user: User; token: string }> {
  if (!(await getSetting(ctx.db, 'registration_enabled', true))) throw forbidden('registration_closed', 'Registration is currently closed.');
  // Guessing referral codes is the main abuse path: cap failures per IP.
  await assertBelow(ctx.kv, `reg:fail:${meta.ip}`, 10);
  validatePasswordStrength(input.password, input.username);

  const code = canonicalReferral(input.referralCode);
  const passwordHash = await ctx.hasher.hash(input.password);
  const now = new Date(ctx.now());
  const userId = newId(ctx.now());

  let user: User;
  try {
    user = await ctx.db.transaction(async (tx) => {
      // Atomic: the WHERE clause is the whole validity check, so two concurrent registrations
      // cannot both consume the last use of a code.
      const claimed = await tx
        .update(referralCodes)
        .set({ uses: sql`${referralCodes.uses} + 1` })
        .where(
          and(
            eq(referralCodes.code, code),
            isNull(referralCodes.revokedAt),
            or(isNull(referralCodes.expiresAt), gt(referralCodes.expiresAt, now)),
            lt(referralCodes.uses, referralCodes.maxUses),
          ),
        )
        .returning({ id: referralCodes.id });
      if (claimed.length === 0) throw badRequest('invalid_referral', 'The referral code is invalid, expired or already used up.');

      const [created] = await tx
        .insert(users)
        .values({
          id: userId,
          username: input.username,
          usernameLower: input.username.toLowerCase(),
          displayName: input.displayName,
          passwordHash,
          referralCodeId: claimed[0].id,
          createdAt: now,
          passwordChangedAt: now,
        })
        .returning();
      await tx.insert(referralUses).values({ id: newId(ctx.now()), codeId: claimed[0].id, userId, usedAt: now });
      await writeAudit(tx, { actorId: userId, action: 'user.register', targetType: 'user', targetId: userId, meta: { referralCodeId: claimed[0].id } }, now);
      return created;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('username_taken', 'That username is already taken.');
    if (err instanceof HttpError && err.code === 'invalid_referral') {
      await recordFailure(ctx.kv, `reg:fail:${meta.ip}`, 3600);
    }
    throw err;
  }
  const { token } = await ctx.sessions.create(user.id, meta);
  ctx.logs.auth.info('register_ok', { user: user.id, ip: meta.ip, ua: meta.userAgent.slice(0, 120) });
  return { user, token };
}

export async function login(ctx: AppContext, input: { username: string; password: string }, meta: ReqMeta): Promise<LoginResult> {
  const lower = input.username.toLowerCase();
  await assertLoginAllowed(ctx.kv, lower, meta.ip);

  const [user] = await ctx.db.select().from(users).where(eq(users.usernameLower, lower));
  if (!user) {
    await ctx.hasher.verifyDummy(input.password);
    await recordLoginFailure(ctx.kv, lower, meta.ip);
    // the typed name is not written down (people mistype passwords into it): a short tag shows repeated tries on the same name
    ctx.logs.auth.warn('login_failed', { reason: 'unknown_user', name_tag: tag(lower), ip: meta.ip });
    throw unauthorized('invalid_credentials', 'Wrong username or password.');
  }
  if (!(await ctx.hasher.verify(user.passwordHash, input.password))) {
    await recordLoginFailure(ctx.kv, lower, meta.ip);
    ctx.logs.auth.warn('login_failed', { reason: 'wrong_password', user: user.id, ip: meta.ip });
    throw unauthorized('invalid_credentials', 'Wrong username or password.');
  }
  if (user.status !== 'active') {
    ctx.logs.auth.warn('login_failed', { reason: `account_${user.status}`, user: user.id, ip: meta.ip });
    throw forbidden('account_disabled', 'This account has been disabled. Contact an administrator.');
  }

  if (user.totpEnabled) {
    const challenge = randomToken(24);
    await ctx.kv.set(`2fa:${challenge}`, JSON.stringify({ userId: user.id, tries: 0 }), 300);
    ctx.logs.auth.info('login_needs_second_step', { user: user.id, ip: meta.ip });
    return { kind: '2fa', challenge };
  }
  return finishLogin(ctx, user, meta);
}

export async function loginWithSecondFactor(
  ctx: AppContext,
  input: { challenge: string; code?: string; recoveryCode?: string },
  meta: ReqMeta,
): Promise<LoginResult> {
  const key = `2fa:${input.challenge}`;
  const raw = await ctx.kv.get(key);
  if (!raw) throw unauthorized('challenge_expired', 'Sign-in expired. Please start again.');
  const ch = JSON.parse(raw) as { userId: string; tries: number };
  const [user] = await ctx.db.select().from(users).where(eq(users.id, ch.userId));
  if (!user || user.status !== 'active' || !user.totpEnabled || !user.totpSecretEnc) {
    await ctx.kv.del(key);
    throw unauthorized('challenge_expired');
  }
  await assertLoginAllowed(ctx.kv, user.usernameLower, meta.ip);

  let ok = false;
  if (input.code) {
    const secret = ctx.keyring.openText(user.totpSecretEnc, 'key-wrap', `totp:${user.id}`);
    const step = verifyTotp(secret, input.code.trim(), ctx.now());
    if (step !== null) {
      // Replay protection: a given time-step code works once.
      const used = `totp-used:${user.id}:${step}`;
      if (!(await ctx.kv.get(used))) {
        await ctx.kv.set(used, '1', 120);
        ok = true;
      }
    }
  } else if (input.recoveryCode) {
    const h = sha256Hex(codeKey(input.recoveryCode));
    if (user.recoveryCodes.includes(h)) {
      const res = await ctx.db
        .update(users)
        .set({ recoveryCodes: sql`${users.recoveryCodes} - ${h}::text` })
        .where(and(eq(users.id, user.id), sql`${users.recoveryCodes} ? ${h}`))
        .returning({ id: users.id });
      ok = res.length === 1; // single use, even under concurrency
      if (ok) await writeAudit(ctx.db, { actorId: user.id, action: 'auth.recovery_code_used', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
    }
  }

  if (!ok) {
    await recordLoginFailure(ctx.kv, user.usernameLower, meta.ip);
    ch.tries += 1;
    ctx.logs.auth.warn('second_step_failed', { user: user.id, ip: meta.ip, kind: input.recoveryCode ? 'recovery_code' : 'app_code', tries: ch.tries });
    if (ch.tries >= 5) {
      await ctx.kv.del(key);
      throw tooMany(60);
    }
    await ctx.kv.set(key, JSON.stringify(ch), Math.max(1, await ctx.kv.ttl(key)));
    throw unauthorized('invalid_code', 'That code is not valid.');
  }
  await ctx.kv.del(key);
  return finishLogin(ctx, user, meta);
}

export async function changePassword(
  ctx: AppContext,
  user: User,
  currentSid: string,
  input: { currentPassword: string; newPassword: string },
): Promise<void> {
  if (!(await ctx.hasher.verify(user.passwordHash, input.currentPassword))) throw unauthorized('invalid_credentials', 'Current password is wrong.');
  validatePasswordStrength(input.newPassword, user.username);
  const passwordHash = await ctx.hasher.hash(input.newPassword);
  await ctx.db.update(users).set({ passwordHash, mustChangePassword: false, passwordChangedAt: new Date(ctx.now()) }).where(eq(users.id, user.id));
  await ctx.sessions.revokeAll(user.id, currentSid);
  await writeAudit(ctx.db, { actorId: user.id, action: 'auth.password_changed', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.info('password_changed', { user: user.id });
}

export async function resetPasswordWithCode(
  ctx: AppContext,
  input: { username: string; code: string; newPassword: string },
  meta: ReqMeta,
): Promise<void> {
  const lower = input.username.toLowerCase();
  await assertBelow(ctx.kv, `reset:fail:ip:${meta.ip}`, 10);
  await assertBelow(ctx.kv, `reset:fail:u:${lower}`, 5);
  const fail = async () => {
    await recordFailure(ctx.kv, `reset:fail:ip:${meta.ip}`, 3600);
    await recordFailure(ctx.kv, `reset:fail:u:${lower}`, 3600);
    throw badRequest('invalid_reset_code', 'The reset code is invalid or expired.');
  };

  const [user] = await ctx.db.select().from(users).where(eq(users.usernameLower, lower));
  if (!user) return fail();
  validatePasswordStrength(input.newPassword, user.username);
  const codeHash = sha256Hex(codeKey(input.code));
  const passwordHash = await ctx.hasher.hash(input.newPassword);
  const now = new Date(ctx.now());

  const done = await ctx.db.transaction(async (tx) => {
    const claimed = await tx
      .update(passwordResets)
      .set({ usedAt: now })
      .where(and(eq(passwordResets.userId, user.id), eq(passwordResets.codeHash, codeHash), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, now)))
      .returning({ id: passwordResets.id });
    if (claimed.length === 0) return false;
    await tx.update(users).set({ passwordHash, mustChangePassword: false, passwordChangedAt: now }).where(eq(users.id, user.id));
    await writeAudit(tx, { actorId: user.id, action: 'auth.password_reset_used', targetType: 'user', targetId: user.id }, now);
    return true;
  });
  if (!done) return fail();
  await ctx.sessions.revokeAll(user.id);
  ctx.logs.auth.info('password_reset_used', { user: user.id, ip: meta.ip });
}

// ---- two-factor authentication ----

export async function begin2faSetup(ctx: AppContext, user: User, password: string) {
  if (user.totpEnabled) throw conflict('2fa_already_enabled');
  if (!(await ctx.hasher.verify(user.passwordHash, password))) throw unauthorized('invalid_credentials', 'Password is wrong.');
  const secret = generateTotpSecret();
  await ctx.kv.set(`totp-pending:${user.id}`, ctx.keyring.seal(secret, 'key-wrap', `totp-pending:${user.id}`), 600);
  return { secret, otpauthUrl: otpauthUrl(secret, user.username) };
}

export async function enable2fa(ctx: AppContext, user: User, code: string): Promise<{ recoveryCodes: string[] }> {
  const pending = await ctx.kv.get(`totp-pending:${user.id}`);
  if (!pending) throw badRequest('2fa_setup_expired', 'Start the two-factor setup again.');
  const secret = ctx.keyring.openText(pending, 'key-wrap', `totp-pending:${user.id}`);
  const step = verifyTotp(secret, code.trim(), ctx.now());
  if (step === null) throw badRequest('invalid_code', 'That code is not valid.');
  await ctx.kv.set(`totp-used:${user.id}:${step}`, '1', 120);

  const plain = Array.from({ length: 8 }, () => randomCode(2, 5));
  await ctx.db
    .update(users)
    .set({ totpEnabled: true, totpSecretEnc: ctx.keyring.seal(secret, 'key-wrap', `totp:${user.id}`), recoveryCodes: plain.map((c) => sha256Hex(codeKey(c))) })
    .where(eq(users.id, user.id));
  await ctx.kv.del(`totp-pending:${user.id}`);
  await writeAudit(ctx.db, { actorId: user.id, action: 'auth.2fa_enabled', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.info('two_step_enabled', { user: user.id });
  return { recoveryCodes: plain };
}

export async function disable2fa(ctx: AppContext, user: User, input: { password: string; code: string }): Promise<void> {
  if (!user.totpEnabled || !user.totpSecretEnc) throw badRequest('2fa_not_enabled');
  if (!(await ctx.hasher.verify(user.passwordHash, input.password))) throw unauthorized('invalid_credentials', 'Password is wrong.');
  const secret = ctx.keyring.openText(user.totpSecretEnc, 'key-wrap', `totp:${user.id}`);
  if (verifyTotp(secret, input.code.trim(), ctx.now()) === null) throw badRequest('invalid_code', 'That code is not valid.');
  await ctx.db.update(users).set({ totpEnabled: false, totpSecretEnc: null, recoveryCodes: [] }).where(eq(users.id, user.id));
  await writeAudit(ctx.db, { actorId: user.id, action: 'auth.2fa_disabled', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.warn('two_step_disabled', { user: user.id });
}

export { toUserDto };
