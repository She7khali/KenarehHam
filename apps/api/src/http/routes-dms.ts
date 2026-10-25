import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as dms from '../services/dms';
import * as e2ee from '../services/e2ee';
import { channelAccess, isDmType } from '../services/access';
import { notFound } from '../lib/errors';
import * as friends from '../services/friends';
import * as search from '../services/search';
import * as voice from '../services/voice';
import { makeGuards } from './guards';

const id = z.string().min(1).max(40);
const sid = z.object({ id });
const wrappedKey = z.object({ recipientId: id, recipientKeyVersion: z.number().int().min(1), wrapped: z.string().max(200) });

export function dmRoutes(ctx: AppContext) {
  const { requireAuth } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireAuth);
    const uid = (req: { auth?: { user: { id: string } } }) => req.auth!.user.id;

    // ---- conversations ----
    app.get('/dms', async (req) => ({ dms: await dms.listDms(ctx, uid(req)) }));
    app.get('/dms/:id', async (req) => dms.getDm(ctx, uid(req), sid.parse(req.params).id));

    /** 1:1: find or create. Group: pass `memberIds` (2 to 9 other people). */
    app.post('/dms', async (req, reply) => {
      const body = z
        .object({
          userId: id.optional(),
          memberIds: z.array(id).max(20).optional(),
          name: z.string().max(120).optional(),
          encryption: z.string().max(20).optional(),
        })
        .refine((b) => (b.userId ? !b.memberIds : !!b.memberIds), { message: 'Send either userId or memberIds.' })
        .parse(req.body);
      const dto = body.userId ? await dms.openDm(ctx, uid(req), body.userId, body.encryption) : await dms.createGroup(ctx, uid(req), { memberIds: body.memberIds!, name: body.name, encryption: body.encryption });
      return reply.code(201).send(dto);
    });

    // ---- end-to-end encryption ----
    /** public keys of people I know (others are left out) */
    app.get('/e2ee/keys', async (req) => {
      const q = z.object({ ids: z.string().max(1000) }).parse(req.query);
      return { keys: await e2ee.publicKeys(ctx, uid(req), q.ids.split(',').filter(Boolean)) };
    });
    const e2eeConversation = async (me: string, channelId: string) => {
      const access = await channelAccess(ctx, me, channelId);
      if (!isDmType(access.channel.type)) throw notFound('channel_not_found');
      return access;
    };
    /** my wrapped keys of this conversation, everyone's current public key, and whether a new key is needed */
    app.get('/dms/:id/e2ee', async (req) => {
      const access = await e2eeConversation(uid(req), sid.parse(req.params).id);
      return e2ee.conversationKeys(ctx, uid(req), access.channel, access.participantIds ?? []);
    });
    app.post('/dms/:id/e2ee/rotate', async (req) => {
      const body = z.object({ epoch: z.number().int().min(1), keys: z.array(wrappedKey).min(1).max(10) }).parse(req.body);
      const access = await e2eeConversation(uid(req), sid.parse(req.params).id);
      return e2ee.rotate(ctx, uid(req), access.channel, access.participantIds ?? [], body);
    });

    app.patch('/dms/:id', async (req) => {
      const body = z.object({ name: z.string().max(120) }).parse(req.body);
      return dms.renameGroup(ctx, uid(req), sid.parse(req.params).id, body.name);
    });
    app.post('/dms/:id/hide', async (req, reply) => {
      await dms.hideDm(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.post('/dms/:id/leave', async (req, reply) => {
      await dms.leaveGroup(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.post('/dms/:id/participants', async (req) => {
      const body = z.object({ memberIds: z.array(id).min(1).max(10) }).parse(req.body);
      return dms.addToGroup(ctx, uid(req), sid.parse(req.params).id, body.memberIds);
    });
    app.delete('/dms/:id/participants/:userId', async (req, reply) => {
      const p = z.object({ id, userId: id }).parse(req.params);
      await dms.removeFromGroup(ctx, uid(req), p.id, p.userId);
      return reply.code(204).send();
    });
    app.get('/dms/:id/search', async (req) => {
      const q = z.object({ q: z.string().min(1).max(200), before: id.optional(), limit: z.coerce.number().int().min(1).max(50).default(25) }).parse(req.query);
      return search.searchDm(ctx, uid(req), sid.parse(req.params).id, q);
    });

    // ---- friends ----
    app.get('/friends', async (req) => friends.listFriends(ctx, uid(req)));
    app.post('/friends/requests', async (req, reply) => {
      const body = z.object({ userId: id }).parse(req.body);
      return reply.code(201).send(await friends.sendRequest(ctx, uid(req), body.userId));
    });
    app.post('/friends/requests/:id/accept', async (req, reply) => {
      await friends.acceptRequest(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    /** decline a request you received, or cancel one you sent */
    app.delete('/friends/requests/:id', async (req, reply) => {
      await friends.dropRequest(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.delete('/friends/:id', async (req, reply) => {
      await friends.removeFriend(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });

    // ---- people and blocking ----
    app.get('/people', async (req) => {
      const q = z.object({ q: z.string().max(60).default('') }).parse(req.query);
      return { people: await dms.searchPeople(ctx, uid(req), q.q) };
    });
    app.get('/me/blocks', async (req) => ({ blocked: await dms.listBlocks(ctx, uid(req)) }));
    app.put('/me/blocks/:id', async (req, reply) => {
      const pair = await dms.blockUser(ctx, uid(req), sid.parse(req.params).id);
      if (pair) await voice.revalidateDm(ctx, pair).catch(() => {}); // a block ends a call between the two
      return reply.code(204).send();
    });
    app.delete('/me/blocks/:id', async (req, reply) => {
      await dms.unblockUser(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
  };
}
