import { and, eq, inArray, sql } from 'drizzle-orm';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import type { Db } from '../db/client';
import { channels, e2eeChannelKeys, e2eeIdentities, users, type Channel, type User } from '../db/schema';
import { HttpError, badRequest, conflict, notFound, unauthorized } from '../lib/errors';
import { hit } from '../security/rate-limit';
import { areFriends, rowsOf, sharesServer } from './friends';

/**
 * End-to-end encryption for direct messages (ADR-030, ADR-084).
 *
 * The server only stores what the browsers produce and checks that it is complete and consistent:
 *  - each person's public key, and a backup of their private key that is locked with their recovery key,
 *  - for each conversation and key generation ("epoch"), the conversation key wrapped for every person in it,
 *  - messages as ciphertext.
 * It never sees a private key, a conversation key or a message's text, and cannot make any of them.
 */

export const MAX_CIPHERTEXT = 24_000;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PUBLIC_KEY = /^[A-Za-z0-9+/]{87}=$/; // 65 bytes, uncompressed P-256 point
/** "iv.ciphertext", both base64 */
const SEALED = /^[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]+={0,2}$/;

export interface Backup {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  /** how the person locked it: a generated recovery key or their own passphrase (shown to them, says nothing secret) */
  kind: 'recovery-key' | 'passphrase';
}

export interface WrappedKeyInput {
  recipientId: string;
  /** the recipient's key version the key was wrapped for */
  recipientKeyVersion: number;
  wrapped: string;
}

export function isSealed(v: string): boolean {
  return v.length <= MAX_CIPHERTEXT && SEALED.test(v);
}

function checkBackup(b: Backup): Backup {
  if (b.v !== 1 || b.kdf !== 'PBKDF2-SHA256' || !Number.isInteger(b.iterations) || b.iterations < 310_000 || b.iterations > 5_000_000) throw badRequest('e2ee_bad_backup', 'The key backup is not in a known format.');
  if (!B64.test(b.salt) || !B64.test(b.iv) || !B64.test(b.ciphertext) || b.ciphertext.length > 4000 || (b.kind !== 'recovery-key' && b.kind !== 'passphrase')) throw badRequest('e2ee_bad_backup', 'The key backup is not in a known format.');
  return { v: 1, kdf: 'PBKDF2-SHA256', iterations: b.iterations, salt: b.salt, iv: b.iv, ciphertext: b.ciphertext, kind: b.kind };
}

// ---------------------------------------------------------------------------
// my keys
// ---------------------------------------------------------------------------

/** My public key and the locked backup of my private key (useless without my recovery key). Null before setup. */
export async function getMine(ctx: AppContext, userId: string) {
  const [row] = await ctx.db.select().from(e2eeIdentities).where(eq(e2eeIdentities.userId, userId));
  return row ? { publicKey: row.publicKey, keyVersion: row.keyVersion, backup: row.backup as Backup, createdAt: row.createdAt.toISOString() } : null;
}

/** First setup on this account: the browser made a key pair and locked a copy of the private key with the recovery key. */
export async function setup(ctx: AppContext, user: User, input: { publicKey: string; backup: Backup }) {
  if (!PUBLIC_KEY.test(input.publicKey)) throw badRequest('e2ee_bad_key', 'That is not a valid public key.');
  const backup = checkBackup(input.backup);
  const [existing] = await ctx.db.select({ v: e2eeIdentities.keyVersion }).from(e2eeIdentities).where(eq(e2eeIdentities.userId, user.id));
  if (existing) throw conflict('e2ee_already_set_up', 'End-to-end encryption is already set up for this account. Unlock it with your recovery key, or reset it.');
  await ctx.db.insert(e2eeIdentities).values({ userId: user.id, publicKey: input.publicKey, keyVersion: 1, backup, createdAt: new Date(ctx.now()) });
  await writeAudit(ctx.db, { actorId: user.id, action: 'e2ee.setup', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.info('e2ee_setup', { user: user.id });
  return getMine(ctx, user.id);
}

/**
 * Lost recovery key: start over with new keys. Needs the password (a stolen session must not be able to do it).
 * Messages sent before cannot be read by this person any more; everyone else is told that the key changed, and each
 * conversation makes a new key before its next message.
 */
export async function reset(ctx: AppContext, user: User, input: { password: string; publicKey: string; backup: Backup }) {
  await hit(ctx.kv, `reauth:${user.id}`, 10, 900);
  if (!(await ctx.hasher.verify(user.passwordHash, input.password))) throw unauthorized('invalid_credentials', 'Password is wrong.');
  if (!PUBLIC_KEY.test(input.publicKey)) throw badRequest('e2ee_bad_key', 'That is not a valid public key.');
  const backup = checkBackup(input.backup);
  const [existing] = await ctx.db.select({ v: e2eeIdentities.keyVersion }).from(e2eeIdentities).where(eq(e2eeIdentities.userId, user.id));
  if (!existing) throw notFound('e2ee_not_set_up');
  await ctx.db.transaction(async (tx) => {
    await tx.update(e2eeIdentities).set({ publicKey: input.publicKey, keyVersion: existing.v + 1, backup, createdAt: new Date(ctx.now()) }).where(eq(e2eeIdentities.userId, user.id));
    await markRotation(tx as unknown as Db, user.id);
  });
  await writeAudit(ctx.db, { actorId: user.id, action: 'e2ee.reset', targetType: 'user', targetId: user.id }, new Date(ctx.now()));
  ctx.logs.auth.warn('e2ee_reset', { user: user.id, key_version: existing.v + 1 });
  for (const id of await conversationsOf(ctx, user.id)) ctx.rt.toChannel(id, 'e2ee.changed', { channelId: id });
  return getMine(ctx, user.id);
}

/** The person's encrypted conversations must make a new key: their old key is gone. */
async function markRotation(db: Db, userId: string): Promise<void> {
  await db.execute(sql`update channels set e2ee_rotate = true where encryption_mode = 'e2ee' and id in (select channel_id from dm_participants where user_id = ${userId})`);
}

async function conversationsOf(ctx: AppContext, userId: string): Promise<string[]> {
  return (rowsOf(await ctx.db.execute(sql`select c.id from channels c join dm_participants p on p.channel_id = c.id where p.user_id = ${userId} and c.encryption_mode = 'e2ee'`)) as Array<{ id: string }>).map(
    (r) => r.id,
  );
}

// ---------------------------------------------------------------------------
// other people's public keys
// ---------------------------------------------------------------------------

/**
 * Public keys of people you know (a shared server or conversation, or a friend). Others are simply left out, so the
 * answer does not reveal who exists or who uses encryption.
 */
export async function publicKeys(ctx: AppContext, me: string, ids: string[]) {
  const wanted = [...new Set(ids)].slice(0, 20);
  const rows = wanted.length
    ? await ctx.db
        .select({ userId: e2eeIdentities.userId, publicKey: e2eeIdentities.publicKey, keyVersion: e2eeIdentities.keyVersion, status: users.status })
        .from(e2eeIdentities)
        .innerJoin(users, eq(users.id, e2eeIdentities.userId))
        .where(inArray(e2eeIdentities.userId, wanted))
    : [];
  const out: Array<{ userId: string; publicKey: string; keyVersion: number }> = [];
  for (const r of rows) {
    if (r.status !== 'active') continue;
    if (r.userId !== me && !(await knows(ctx, me, r.userId))) continue;
    out.push({ userId: r.userId, publicKey: r.publicKey, keyVersion: r.keyVersion });
  }
  return out;
}

async function knows(ctx: AppContext, a: string, b: string): Promise<boolean> {
  if (await sharesServer(ctx, a, b)) return true;
  if (await areFriends(ctx, a, b)) return true;
  const res = await ctx.db.execute(sql`select 1 from dm_participants x join dm_participants y on y.channel_id = x.channel_id where x.user_id = ${a} and y.user_id = ${b} limit 1`);
  return rowsOf(res).length > 0;
}

// ---------------------------------------------------------------------------
// conversation keys
// ---------------------------------------------------------------------------

/** Everybody in a new encrypted conversation must have keys already (the app says who has not). */
export async function requireReady(ctx: AppContext, ids: string[]): Promise<void> {
  const have = new Set((await ctx.db.select({ id: e2eeIdentities.userId }).from(e2eeIdentities).where(inArray(e2eeIdentities.userId, ids))).map((r) => r.id));
  if (!have.has(ids[0])) throw new HttpError(409, 'e2ee_not_ready', 'Turn on end-to-end encryption first (Account, Security).');
  if (ids.some((id) => !have.has(id))) throw new HttpError(409, 'e2ee_not_ready', 'Some people in this conversation have not turned on end-to-end encryption yet.');
}

/**
 * Checks a full set of wrapped keys for a new key generation: exactly one for every person in the conversation,
 * each for that person's current key, made by one of them with their current key.
 */
export async function checkKeySet(ctx: AppContext, wrapperId: string, memberIds: string[], keys: WrappedKeyInput[]): Promise<{ wrapperPublicKey: string }> {
  const ids = [...new Set(memberIds)];
  const idents = await ctx.db.select().from(e2eeIdentities).where(inArray(e2eeIdentities.userId, ids));
  const byId = new Map(idents.map((i) => [i.userId, i]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new HttpError(409, 'e2ee_not_ready', 'Some people in this conversation have not turned on end-to-end encryption yet.');
  const wrapper = byId.get(wrapperId);
  if (!wrapper) throw new HttpError(409, 'e2ee_not_ready', 'Turn on end-to-end encryption first (Account, Security).');
  const given = new Map(keys.map((k) => [k.recipientId, k]));
  if (given.size !== keys.length || given.size !== ids.length || ids.some((id) => !given.has(id))) throw badRequest('e2ee_keys_incomplete', 'A key is needed for every person in the conversation, and only for them.');
  for (const id of ids) {
    const k = given.get(id)!;
    if (!isSealed(k.wrapped) || k.wrapped.length > 200) throw badRequest('e2ee_bad_key', 'A wrapped key is not in a known format.');
    if (k.recipientKeyVersion !== byId.get(id)!.keyVersion) throw new HttpError(409, 'e2ee_keys_outdated', "Someone's encryption key changed. Load the conversation again.");
  }
  return { wrapperPublicKey: wrapper.publicKey };
}

export async function storeKeySet(db: Db, channelId: string, epoch: number, wrapperId: string, wrapperPublicKey: string, keys: WrappedKeyInput[], now: Date) {
  await db.insert(e2eeChannelKeys).values(
    keys.map((k) => ({ channelId, epoch, recipientId: k.recipientId, recipientKeyVersion: k.recipientKeyVersion, wrapped: k.wrapped, wrapperId, wrapperPublicKey, createdAt: now })),
  );
}

/** What my browser needs to read and write in an encrypted conversation. */
export async function conversationKeys(ctx: AppContext, me: string, channel: Channel, participantIds: string[]) {
  if (channel.encryptionMode !== 'e2ee') throw badRequest('not_e2ee', 'This conversation is not end-to-end encrypted.');
  const mine = await ctx.db
    .select({ epoch: e2eeChannelKeys.epoch, wrapped: e2eeChannelKeys.wrapped, wrapperId: e2eeChannelKeys.wrapperId, wrapperPublicKey: e2eeChannelKeys.wrapperPublicKey, recipientKeyVersion: e2eeChannelKeys.recipientKeyVersion })
    .from(e2eeChannelKeys)
    .where(and(eq(e2eeChannelKeys.channelId, channel.id), eq(e2eeChannelKeys.recipientId, me)));
  const idents = participantIds.length ? await ctx.db.select().from(e2eeIdentities).where(inArray(e2eeIdentities.userId, participantIds)) : [];
  return {
    epoch: channel.e2eeEpoch,
    rotationNeeded: channel.e2eeRotate,
    keys: mine.sort((a, b) => a.epoch - b.epoch),
    members: participantIds.map((id) => {
      const i = idents.find((x) => x.userId === id);
      return { userId: id, publicKey: i?.publicKey ?? null, keyVersion: i?.keyVersion ?? null };
    }),
  };
}

/** A new key generation for a conversation (after people or keys changed). The first one to send it wins. */
export async function rotate(ctx: AppContext, me: string, channel: Channel, participantIds: string[], input: { epoch: number; keys: WrappedKeyInput[] }) {
  if (channel.encryptionMode !== 'e2ee') throw badRequest('not_e2ee', 'This conversation is not end-to-end encrypted.');
  await hit(ctx.kv, `e2ee-rotate:${me}`, 30, 600);
  if (input.epoch !== channel.e2eeEpoch + 1) throw new HttpError(409, 'e2ee_epoch_moved', 'Someone else just made a new key. Load the conversation again.');
  const { wrapperPublicKey } = await checkKeySet(ctx, me, participantIds, input.keys);
  await ctx.db.transaction(async (tx) => {
    // the WHERE makes it atomic: two browsers rotating at the same moment cannot both win
    const won = await tx
      .update(channels)
      .set({ e2eeEpoch: input.epoch, e2eeRotate: false })
      .where(and(eq(channels.id, channel.id), eq(channels.e2eeEpoch, channel.e2eeEpoch)))
      .returning({ id: channels.id });
    if (won.length === 0) throw new HttpError(409, 'e2ee_epoch_moved', 'Someone else just made a new key. Load the conversation again.');
    await storeKeySet(tx as unknown as Db, channel.id, input.epoch, me, wrapperPublicKey, input.keys, new Date(ctx.now()));
  });
  ctx.rt.toChannel(channel.id, 'e2ee.changed', { channelId: channel.id });
  return { epoch: input.epoch };
}

/** People joined or left an encrypted group: the next message needs a key only the current people have. */
export async function needsRotation(db: Db, channelId: string): Promise<void> {
  await db.update(channels).set({ e2eeRotate: true }).where(and(eq(channels.id, channelId), eq(channels.encryptionMode, 'e2ee')));
}

/** Account deletion: the person's keys go with it. */
export async function forget(db: Db, userId: string): Promise<void> {
  await markRotation(db, userId);
  await db.delete(e2eeChannelKeys).where(eq(e2eeChannelKeys.recipientId, userId));
  await db.delete(e2eeIdentities).where(eq(e2eeIdentities.userId, userId));
}

