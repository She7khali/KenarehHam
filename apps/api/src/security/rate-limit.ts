import type { KV } from '../kv';
import { tooMany } from '../lib/errors';

/** Fixed-window counter. Throws 429 once `max` is exceeded within `windowSec`. */
export async function hit(kv: KV, key: string, max: number, windowSec: number): Promise<void> {
  const n = await kv.incr(`rl:${key}`, windowSec);
  if (n > max) throw tooMany(await kv.ttl(`rl:${key}`));
}

/** Throw if the counter is already at/over `max`, without incrementing (used before the check). */
export async function assertBelow(kv: KV, key: string, max: number): Promise<void> {
  const v = Number((await kv.get(`rl:${key}`)) ?? 0);
  if (v >= max) throw tooMany(await kv.ttl(`rl:${key}`));
}

/** Count one failure against the key (window is refreshed from first failure). */
export async function recordFailure(kv: KV, key: string, windowSec: number): Promise<number> {
  return kv.incr(`rl:${key}`, windowSec);
}

export async function clear(kv: KV, key: string): Promise<void> {
  await kv.del(`rl:${key}`);
}

/**
 * Brute-force limits for credential checks. Three independent counters so one attacker
 * cannot lock a victim out from everywhere (per user+ip), yet distributed guessing is still capped.
 */
export const LOGIN_LIMITS = {
  perUserIp: { max: 5, windowSec: 15 * 60 },
  perUser: { max: 30, windowSec: 60 * 60 },
  perIp: { max: 40, windowSec: 15 * 60 },
};

export async function assertLoginAllowed(kv: KV, userLower: string, ip: string): Promise<void> {
  await assertBelow(kv, `login:ui:${userLower}:${ip}`, LOGIN_LIMITS.perUserIp.max);
  await assertBelow(kv, `login:u:${userLower}`, LOGIN_LIMITS.perUser.max);
  await assertBelow(kv, `login:ip:${ip}`, LOGIN_LIMITS.perIp.max);
}

export async function recordLoginFailure(kv: KV, userLower: string, ip: string): Promise<void> {
  await kv.incr(`stat:signin_fail:${new Date().toISOString().slice(0, 10)}`, 9 * 86_400); // a daily total for the owner's overview
  await recordFailure(kv, `login:ui:${userLower}:${ip}`, LOGIN_LIMITS.perUserIp.windowSec);
  await recordFailure(kv, `login:u:${userLower}`, LOGIN_LIMITS.perUser.windowSec);
  await recordFailure(kv, `login:ip:${ip}`, LOGIN_LIMITS.perIp.windowSec);
}

export async function clearLoginFailures(kv: KV, userLower: string, ip: string): Promise<void> {
  await clear(kv, `login:ui:${userLower}:${ip}`);
}
