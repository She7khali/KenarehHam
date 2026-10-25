import { and, eq, or } from 'drizzle-orm';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { channels, dmParticipants, friendships, messageMentions, messageReactions, messages, passwordResets, pollVotes, readStates, serverMembers, servers, userBlocks, users, type User } from '../db/schema';
import { badRequest, conflict, forbidden, unauthorized } from '../lib/errors';
import { hit } from '../security/rate-limit';
import { verifyTotp } from '../security/totp';
import { leaveGroup } from './dms';
import { dropUser } from './push';
import { forget as forgetE2ee } from './e2ee';
import { purgeMessages } from './messages';
import { leaveServer } from './servers';

/** What other people see in place of a person who deleted their account. */
export const DELETED_NAME = 'Deleted user';

/**
 * Self-service account deletion ("right to erasure").
 *
 * The person is removed from everything: servers, group conversations, friends, blocks, sessions, notification
 * devices and sign-in details. The row in `users` stays as an empty shell (other tables point at it) with no name,
 * no password and no way to sign in; others see "Deleted user".
 *
 * What happens to the messages is the person's choice: they stay (attributed to "Deleted user", so conversations
 * still make sense for everybody else) or they are permanently deleted together with their files.
 */
export async function deleteAccount(
  ctx: AppContext,
  user: User,
  input: { password: string; code?: string; deleteMessages: boolean },
): Promise<void> {
  await hit(ctx.kv, `reauth:${user.id}`, 10, 900);
  if (user.role === 'owner') throw forbidden('owner_cannot_delete', 'The owner account cannot be deleted.');
  if (!(await ctx.hasher.verify(user.passwordHash, input.password))) throw unauthorized('invalid_credentials', 'Password is wrong.');
  if (user.totpEnabled && user.totpSecretEnc) {
    const secret = ctx.keyring.openText(user.totpSecretEnc, 'key-wrap', `totp:${user.id}`);
    if (!input.code || verifyTotp(secret, input.code.trim(), ctx.now()) === null) throw badRequest('invalid_code', 'That code is not valid.');
  }
  const owned = await ctx.db.select({ id: servers.id }).from(servers).where(eq(servers.ownerId, user.id));
  if (owned.length > 0) throw conflict('owns_servers', 'You own servers. Delete them first (there is no way to hand a server over yet).');

  // ---- leave everything (the normal "leave" paths do the cleanup and tell the other people's screens) ----
  for (const m of await ctx.db.select({ id: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, user.id))) {
    await leaveServer(ctx, user.id, m.id);
  }
  const groups = await ctx.db
    .select({ id: dmParticipants.channelId })
    .from(dmParticipants)
    .innerJoin(channels, eq(channels.id, dmParticipants.channelId))
    .where(and(eq(dmParticipants.userId, user.id), eq(channels.type, 'group_dm')));
  for (const g of groups) await leaveGroup(ctx, user.id, g.id);

  // ---- messages ----
  if (input.deleteMessages) {
    for (;;) {
      const batch = await ctx.db.select({ id: messages.id, channelId: messages.channelId, threadId: messages.threadId }).from(messages).where(eq(messages.authorId, user.id)).limit(500);
      if (batch.length === 0) break;
      await purgeMessages(ctx, batch.map((m) => m.id));
      for (const m of batch) ctx.rt.toChannel(m.channelId, 'message.delete', { id: m.id, channelId: m.channelId, threadId: m.threadId });
    }
  }

  // ---- relationships and personal data ----
  const friendIds = (await ctx.db.select().from(friendships).where(or(eq(friendships.lowId, user.id), eq(friendships.highId, user.id)))).map((r) => (r.lowId === user.id ? r.highId : r.lowId));
  const dmIds = (await ctx.db.select({ id: dmParticipants.channelId }).from(dmParticipants).where(eq(dmParticipants.userId, user.id))).map((r) => r.id);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(friendships).where(or(eq(friendships.lowId, user.id), eq(friendships.highId, user.id)));
    await tx.delete(userBlocks).where(or(eq(userBlocks.blockerId, user.id), eq(userBlocks.blockedId, user.id)));
    await tx.delete(readStates).where(eq(readStates.userId, user.id));
    await tx.delete(passwordResets).where(eq(passwordResets.userId, user.id));
    await tx.delete(messageReactions).where(eq(messageReactions.userId, user.id));
    await tx.delete(messageMentions).where(eq(messageMentions.userId, user.id));
    await tx.delete(pollVotes).where(eq(pollVotes.userId, user.id)); // a vote is a personal choice: it goes with the account
    await tx
      .update(users)
      .set({
        username: `deleted-${user.id.slice(-8).toLowerCase()}`,
        usernameLower: `deleted:${user.id}`, // cannot be typed in a login form, and frees the name for somebody else
        displayName: DELETED_NAME,
        passwordHash: '!deleted',
        status: 'deleted',
        totpEnabled: false,
        totpSecretEnc: null,
        recoveryCodes: [],
        canCreateServers: false,
        forceScan: false,
        notifyPrefs: {},
        mustChangePassword: false,
      })
      .where(eq(users.id, user.id));
    await writeAudit(tx, { actorId: user.id, action: 'account.delete', targetType: 'user', targetId: user.id, meta: { deleteMessages: input.deleteMessages } }, new Date(ctx.now()));
  });

  await ctx.sessions.revokeAll(user.id); // also ends every notification device (they follow the login)
  await dropUser(ctx, user.id);
  await forgetE2ee(ctx.db, user.id); // their end-to-end keys and wrapped conversation keys
  for (const id of friendIds) ctx.rt.toUser(id, 'friend.changed', {});
  for (const id of dmIds) {
    const others = await ctx.db.select({ id: dmParticipants.userId }).from(dmParticipants).where(and(eq(dmParticipants.channelId, id)));
    for (const o of others) if (o.id !== user.id) ctx.rt.toUser(o.id, 'dm.changed', { channelId: id });
  }
}
