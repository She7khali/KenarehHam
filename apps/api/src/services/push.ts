import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AppContext } from '../context';
import { pushSubscriptions, users } from '../db/schema';
import { badRequest } from '../lib/errors';
import { newId } from '../lib/ids';
import { generateVapidKeys, isAllowedPushEndpoint, type PushTarget, type Vapid } from '../push';
import { errFields } from '../logging';
import { getSetting, putSetting } from './common';

/**
 * Web push with deliberately empty messages.
 *
 * The browser vendor's push service (Google, Mozilla, Apple) sits between this server and the phone. The payload is
 * encrypted end to end so it cannot read it, but it still sees that a message was sent and when. So the payload says
 * only "New message" / "Incoming call" ... in the person's language: never a name, a channel or any text of a message.
 */

export type PushKind = 'dm' | 'mention' | 'call' | 'friend' | 'test';
export const PREF_KINDS = ['dm', 'mention', 'call', 'friend'] as const;
export type PrefKind = (typeof PREF_KINDS)[number];

const TEXT: Record<'en' | 'fa', Record<PushKind, string>> = {
  en: { dm: 'New message', mention: 'You were mentioned', call: 'Incoming call', friend: 'New friend request', test: 'Notifications are working' },
  fa: { dm: 'پیام جدید', mention: 'شما اشاره شدید', call: 'تماس ورودی', friend: 'درخواست دوستی جدید', test: 'اعلان‌ها کار می‌کنند' },
};

/** At most one push of a kind per person in this many seconds (a busy chat must not buzz the phone constantly). */
const THROTTLE_SEC: Record<PushKind, number> = { dm: 15, mention: 15, call: 5, friend: 30, test: 5 };
const TTL_SEC: Record<PushKind, number> = { dm: 86_400, mention: 86_400, call: 30, friend: 86_400, test: 60 };
const MAX_SUBSCRIPTIONS_PER_USER = 10;
const GIVE_UP_AFTER_FAILURES = 10;

export const pushEnabled = (ctx: AppContext) => getSetting<boolean>(ctx.db, 'push_enabled', true);

// ---- VAPID identity of this server -------------------------------------------------------------------------------

interface StoredVapid {
  publicKey: string;
  /** sealed (purpose key-wrap, AAD vapid:private) */
  privateEnc: string;
}

/** Created on first use and kept in the database; the private half is sealed with the master key. */
async function vapid(ctx: AppContext): Promise<Vapid> {
  let stored = await getSetting<StoredVapid | null>(ctx.db, 'push_vapid', null);
  if (!stored) {
    const keys = generateVapidKeys();
    await putSetting(ctx.db, 'push_vapid', { publicKey: keys.publicKey, privateEnc: ctx.keyring.seal(keys.privateKey, 'key-wrap', 'vapid:private') } satisfies StoredVapid);
    stored = await getSetting<StoredVapid | null>(ctx.db, 'push_vapid', null);
    if (!stored) throw new Error('Could not store the push identity.');
  }
  return { subject: ctx.config.publicOrigin, publicKey: stored.publicKey, privateKey: ctx.keyring.openText(stored.privateEnc, 'key-wrap', 'vapid:private') };
}

export async function publicConfig(ctx: AppContext) {
  if (!(await pushEnabled(ctx))) return { enabled: false, publicKey: null };
  return { enabled: true, publicKey: (await vapid(ctx)).publicKey };
}

// ---- subscriptions -------------------------------------------------------------------------------------------------

const hashEndpoint = (ctx: AppContext, endpoint: string) => ctx.keyring.blindIndex(endpoint, 'push-endpoint');

function seal(ctx: AppContext, id: string, t: PushTarget): string {
  return ctx.keyring.seal(JSON.stringify(t), 'key-wrap', `push:${id}`);
}

function unseal(ctx: AppContext, id: string, sealed: string): PushTarget {
  return JSON.parse(ctx.keyring.openText(sealed, 'key-wrap', `push:${id}`)) as PushTarget;
}

const b64url = /^[A-Za-z0-9_-]+={0,2}$/;

export async function subscribe(ctx: AppContext, userId: string, sessionId: string, input: { endpoint: string; p256dh: string; auth: string; lang: string }): Promise<void> {
  if (!(await pushEnabled(ctx))) throw badRequest('push_disabled', 'Push notifications are switched off on this server.');
  if (!isAllowedPushEndpoint(input.endpoint)) throw badRequest('invalid_push_endpoint', 'This browser uses a push service that is not supported.');
  if (!b64url.test(input.p256dh) || !b64url.test(input.auth)) throw badRequest('invalid_push_keys');
  const lang = input.lang === 'fa' ? 'fa' : 'en';
  const hash = hashEndpoint(ctx, input.endpoint);
  const target: PushTarget = { endpoint: input.endpoint, p256dh: input.p256dh, auth: input.auth };

  const [existing] = await ctx.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.endpointHash, hash));
  if (existing) {
    // the same browser registering again (a new login, a language change, or a different account on this device)
    await ctx.db
      .update(pushSubscriptions)
      .set({ userId, sessionId, lang, failures: 0, dataEnc: seal(ctx, existing.id, target) })
      .where(eq(pushSubscriptions.id, existing.id));
    return;
  }
  const own = await ctx.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).orderBy(asc(pushSubscriptions.createdAt));
  if (own.length >= MAX_SUBSCRIPTIONS_PER_USER) {
    await ctx.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, own.slice(0, own.length - MAX_SUBSCRIPTIONS_PER_USER + 1).map((r) => r.id)));
  }
  const id = newId(ctx.now());
  await ctx.db.insert(pushSubscriptions).values({ id, userId, sessionId, endpointHash: hash, dataEnc: seal(ctx, id, target), lang, createdAt: new Date(ctx.now()) });
}

export async function unsubscribe(ctx: AppContext, userId: string, endpoint: string): Promise<void> {
  await ctx.db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpointHash, hashEndpoint(ctx, endpoint)), eq(pushSubscriptions.userId, userId)));
}

/** A login session ended: so do the notifications that session asked for. */
export async function dropSession(ctx: AppContext, sessionId: string): Promise<void> {
  await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId));
}

export async function dropUser(ctx: AppContext, userId: string): Promise<void> {
  await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
}

export async function deviceCount(ctx: AppContext, userId: string): Promise<number> {
  return (await ctx.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))).length;
}

// ---- preferences -----------------------------------------------------------------------------------------------------

export type NotifyPrefs = Record<PrefKind, boolean>;

const prefsOf = (raw: Record<string, boolean>): NotifyPrefs => ({ dm: raw.dm !== false, mention: raw.mention !== false, call: raw.call !== false, friend: raw.friend !== false });

export async function getPrefs(ctx: AppContext, userId: string): Promise<NotifyPrefs & { devices: number }> {
  const [u] = await ctx.db.select({ p: users.notifyPrefs }).from(users).where(eq(users.id, userId));
  return { ...prefsOf(u?.p ?? {}), devices: await deviceCount(ctx, userId) };
}

export async function setPrefs(ctx: AppContext, userId: string, patch: Partial<NotifyPrefs>): Promise<NotifyPrefs & { devices: number }> {
  const [u] = await ctx.db.select({ p: users.notifyPrefs }).from(users).where(eq(users.id, userId));
  const next = { ...prefsOf(u?.p ?? {}), ...patch };
  await ctx.db.update(users).set({ notifyPrefs: next }).where(eq(users.id, userId));
  return getPrefs(ctx, userId);
}

// ---- sending -----------------------------------------------------------------------------------------------------------

/**
 * Push `kind` to every device of each person who wants it and is not looking at the app right now.
 * Never throws and never waits for the push services: a slow vendor must not slow down chat.
 */
export function notify(ctx: AppContext, userIds: string[], kind: PushKind, url: string): void {
  void deliver(ctx, userIds, kind, url).catch((err) => ctx.logs.push.error('deliver_failed', { kind, ...errFields(err) }));
}

export async function deliver(ctx: AppContext, userIds: string[], kind: PushKind, url: string, opts: { force?: boolean } = {}): Promise<number> {
  if (userIds.length === 0 || !(await pushEnabled(ctx))) return 0;
  let sent = 0;
  let failed = 0;
  let gone = 0;
  let skipped = 0;
  let keys: Vapid | null = null;
  for (const userId of [...new Set(userIds)]) {
    const subs = await ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
    if (subs.length === 0) continue;
    if (!opts.force) {
      if (kind !== 'test' && (await getPrefs(ctx, userId))[kind] === false) {
        skipped++;
        continue;
      }
      if (await ctx.rt.isUserActive(userId)) {
        skipped++; // they see it in the app already
        continue;
      }
      if ((await ctx.kv.incr(`push:t:${userId}:${kind}`, THROTTLE_SEC[kind])) > 1) {
        skipped++;
        continue;
      }
    }
    keys ??= await vapid(ctx);
    for (const sub of subs) {
      if (!(await ctx.sessions.isLive(sub.sessionId))) {
        await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id)); // the login behind it has expired
        continue;
      }
      let target: PushTarget;
      try {
        target = unseal(ctx, sub.id, sub.dataEnc);
      } catch {
        await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        continue;
      }
      const lang = sub.lang === 'fa' ? 'fa' : 'en';
      const payload = JSON.stringify({ kind, title: 'Kenareham', body: TEXT[lang][kind], url, tag: kind });
      const result = await ctx.pushSender.send(target, payload, keys, { ttlSec: TTL_SEC[kind], urgency: kind === 'call' ? 'high' : 'normal' });
      if (result === 'ok') {
        sent++;
        await ctx.db.update(pushSubscriptions).set({ failures: 0, lastSentAt: new Date(ctx.now()) }).where(eq(pushSubscriptions.id, sub.id));
      } else if (result === 'gone' || sub.failures + 1 >= GIVE_UP_AFTER_FAILURES) {
        gone++;
        ctx.logs.push.info('subscription_removed', { user: userId, why: result === 'gone' ? 'unsubscribed_by_browser' : 'too_many_failures', failures: sub.failures + 1 });
        await ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      } else {
        failed++;
        await ctx.db.update(pushSubscriptions).set({ failures: sub.failures + 1 }).where(eq(pushSubscriptions.id, sub.id));
      }
    }
  }
  if (sent + failed + gone > 0 || skipped > 0) ctx.logs.push.info('delivery', { kind, people: new Set(userIds).size, sent, failed, gone, skipped });
  return sent;
}
