import { timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { writeAudit } from '../audit';
import type { AppContext, ReqMeta } from '../context';
import { users, type User } from '../db/schema';
import { badRequest, conflict, forbidden, isUniqueViolation } from '../lib/errors';
import { newId, randomToken } from '../lib/ids';
import { validatePasswordStrength } from '../security/password';
import { assertBelow, recordFailure } from '../security/rate-limit';
import { userCount } from './common';

/** Called at startup: if there is no user yet, create the one-time setup token. */
export async function initSetupToken(ctx: AppContext): Promise<string | null> {
  if ((await userCount(ctx.db)) > 0) {
    ctx.setup.token = null;
    return null;
  }
  ctx.setup.token = randomToken(24);
  return ctx.setup.token;
}

export async function completeSetup(
  ctx: AppContext,
  input: { token: string; username: string; password: string; displayName: string },
  meta: ReqMeta,
): Promise<{ user: User; token: string }> {
  await assertBelow(ctx.kv, `setup:fail:${meta.ip}`, 10);
  const expected = ctx.setup.token;
  const a = Buffer.from(input.token);
  const b = Buffer.from(expected ?? '');
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
    await recordFailure(ctx.kv, `setup:fail:${meta.ip}`, 3600);
    throw forbidden('invalid_setup_token', 'The setup token is wrong.');
  }
  validatePasswordStrength(input.password, input.username);
  const passwordHash = await ctx.hasher.hash(input.password);
  const now = new Date(ctx.now());
  const id = newId(ctx.now());

  let user: User;
  try {
    user = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(7002)`);
      if ((await userCount(tx as never)) > 0) throw conflict('already_set_up', 'Kenareham is already set up.');
      const [created] = await tx
        .insert(users)
        .values({
          id,
          username: input.username,
          usernameLower: input.username.toLowerCase(),
          displayName: input.displayName,
          passwordHash,
          role: 'owner',
          createdAt: now,
          passwordChangedAt: now,
        })
        .returning();
      await writeAudit(tx, { actorId: id, action: 'setup.owner_created', targetType: 'user', targetId: id }, now);
      return created;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw badRequest('username_taken');
    throw err;
  }
  ctx.setup.token = null;
  const { token } = await ctx.sessions.create(user.id, meta);
  ctx.logs.auth.warn('owner_created', { user: user.id, ip: meta.ip, ua: meta.userAgent.slice(0, 120) });
  return { user, token };
}
