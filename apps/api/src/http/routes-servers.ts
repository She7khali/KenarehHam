import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as messages from '../services/messages';
import * as servers from '../services/servers';
import { makeGuards } from './guards';

const id = z.string().min(1).max(40);
const sid = z.object({ id });
const permStr = z.string().min(1).max(20);

export function serverRoutes(ctx: AppContext) {
  const { requireAuth } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireAuth);
    const uid = (req: { auth?: { user: { id: string } } }) => req.auth!.user.id;

    // ---- servers ----
    app.get('/me/servers', async (req) => ({ servers: await servers.listMyServers(ctx, uid(req)) }));

    app.post('/servers', async (req, reply) => {
      const body = z.object({ name: z.string().min(1).max(100), description: z.string().max(300).optional() }).parse(req.body);
      return reply.code(201).send(await servers.createServer(ctx, req.auth!.user, body));
    });

    app.get('/servers/:id', async (req) => servers.getServerDetail(ctx, uid(req), sid.parse(req.params).id));

    app.patch('/servers/:id', async (req, reply) => {
      const body = z.object({ name: z.string().max(100).optional(), description: z.string().max(300).optional() }).parse(req.body);
      await servers.updateServer(ctx, uid(req), sid.parse(req.params).id, body);
      return reply.code(204).send();
    });

    app.delete('/servers/:id', async (req, reply) => {
      const body = z.object({ confirmName: z.string().max(100) }).parse(req.body ?? {});
      await servers.deleteServer(ctx, req.auth!.user, sid.parse(req.params).id, body.confirmName);
      return reply.code(204).send();
    });

    app.post('/servers/:id/leave', async (req, reply) => {
      await servers.leaveServer(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });

    // ---- members ----
    app.get('/servers/:id/members', async (req) => ({ members: await servers.listMembers(ctx, uid(req), sid.parse(req.params).id) }));

    app.get('/servers/:id/presence', async (req) => {
      const { id: serverId } = sid.parse(req.params);
      await servers.listMembers(ctx, uid(req), serverId); // membership check
      return { online: await ctx.rt.onlineUserIds(serverId) };
    });

    const memberParams = z.object({ id, userId: id });
    app.post('/servers/:id/members/:userId/kick', async (req, reply) => {
      const p = memberParams.parse(req.params);
      await servers.kickMember(ctx, uid(req), p.id, p.userId);
      return reply.code(204).send();
    });
    app.post('/servers/:id/members/:userId/ban', async (req, reply) => {
      const p = memberParams.parse(req.params);
      const body = z.object({ reason: z.string().max(200).default('') }).parse(req.body ?? {});
      await servers.banMember(ctx, uid(req), p.id, p.userId, body.reason);
      return reply.code(204).send();
    });
    app.put('/servers/:id/members/:userId/roles', async (req, reply) => {
      const p = memberParams.parse(req.params);
      const body = z.object({ roleIds: z.array(id).max(50) }).parse(req.body);
      await servers.setMemberRoles(ctx, uid(req), p.id, p.userId, body.roleIds);
      return reply.code(204).send();
    });
    app.get('/servers/:id/bans', async (req) => ({ bans: await servers.listBans(ctx, uid(req), sid.parse(req.params).id) }));
    app.delete('/servers/:id/bans/:userId', async (req, reply) => {
      const p = memberParams.parse(req.params);
      await servers.unban(ctx, uid(req), p.id, p.userId);
      return reply.code(204).send();
    });

    // ---- roles ----
    app.post('/servers/:id/roles', async (req, reply) => {
      const body = z.object({ name: z.string().max(60), color: z.string().max(7).nullable().optional(), permissions: permStr }).parse(req.body);
      return reply.code(201).send(await servers.createRole(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.put('/servers/:id/roles/order', async (req, reply) => {
      const body = z.object({ roleIds: z.array(id).max(100) }).parse(req.body);
      await servers.reorderRoles(ctx, uid(req), sid.parse(req.params).id, body.roleIds);
      return reply.code(204).send();
    });
    const roleParams = z.object({ id, roleId: id });
    app.patch('/servers/:id/roles/:roleId', async (req, reply) => {
      const p = roleParams.parse(req.params);
      const body = z.object({ name: z.string().max(60).optional(), color: z.string().max(7).nullable().optional(), permissions: permStr.optional() }).parse(req.body);
      await servers.updateRole(ctx, uid(req), p.id, p.roleId, body);
      return reply.code(204).send();
    });
    app.delete('/servers/:id/roles/:roleId', async (req, reply) => {
      const p = roleParams.parse(req.params);
      await servers.deleteRole(ctx, uid(req), p.id, p.roleId);
      return reply.code(204).send();
    });

    // ---- channels ----
    app.post('/servers/:id/channels', async (req, reply) => {
      const body = z
        .object({ name: z.string().max(100), type: z.enum(['text', 'voice', 'category']), topic: z.string().max(300).optional(), parentId: id.nullable().optional() })
        .parse(req.body);
      return reply.code(201).send(await servers.createChannel(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.patch('/channels/:id', async (req, reply) => {
      const body = z.object({ name: z.string().max(100).optional(), topic: z.string().max(300).optional() }).parse(req.body);
      await servers.updateChannel(ctx, uid(req), sid.parse(req.params).id, body);
      return reply.code(204).send();
    });
    app.delete('/channels/:id', async (req, reply) => {
      await servers.deleteChannel(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.get('/channels/:id/overwrites', async (req) => ({ overwrites: await servers.listOverwrites(ctx, uid(req), sid.parse(req.params).id) }));
    app.put('/channels/:id/overwrites', async (req, reply) => {
      const body = z.object({ targetType: z.enum(['role', 'member']), targetId: id, allow: permStr, deny: permStr }).parse(req.body);
      await servers.setOverwrite(ctx, uid(req), sid.parse(req.params).id, body);
      return reply.code(204).send();
    });
    app.delete('/channels/:id/overwrites/:targetType/:targetId', async (req, reply) => {
      const p = z.object({ id, targetType: z.enum(['role', 'member']), targetId: id }).parse(req.params);
      await servers.deleteOverwrite(ctx, uid(req), p.id, p.targetType, p.targetId);
      return reply.code(204).send();
    });

    // ---- invites ----
    app.post('/servers/:id/invites', async (req, reply) => {
      const body = z
        .object({ maxUses: z.number().int().min(1).max(1000).nullable().default(null), expiresInHours: z.number().int().min(1).max(720).nullable().default(168) })
        .parse(req.body ?? {});
      return reply.code(201).send(await servers.createInvite(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.get('/servers/:id/invites', async (req) => ({ invites: await servers.listInvites(ctx, uid(req), sid.parse(req.params).id) }));
    app.delete('/servers/:id/invites/:inviteId', async (req, reply) => {
      const p = z.object({ id, inviteId: id }).parse(req.params);
      await servers.revokeInvite(ctx, uid(req), p.id, p.inviteId);
      return reply.code(204).send();
    });
    const codeParam = z.object({ code: z.string().min(1).max(32) });
    app.get('/invites/:code', async (req) => servers.previewInvite(ctx, codeParam.parse(req.params).code));
    app.post('/invites/:code/join', async (req) => servers.joinByInvite(ctx, uid(req), codeParam.parse(req.params).code));

    // ---- messages ----
    app.get('/channels/:id/messages', async (req) => {
      const q = z.object({ before: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
      return messages.listMessages(ctx, uid(req), sid.parse(req.params).id, q);
    });
    app.post('/channels/:id/messages', async (req, reply) => {
      const body = z.object({ content: z.string().max(20000) }).parse(req.body);
      return reply.code(201).send(await messages.sendMessage(ctx, uid(req), sid.parse(req.params).id, body.content));
    });
    app.post('/channels/:id/read', async (req, reply) => {
      const body = z.object({ messageId: id }).parse(req.body);
      await messages.markRead(ctx, uid(req), sid.parse(req.params).id, body.messageId);
      return reply.code(204).send();
    });
    app.patch('/messages/:id', async (req) => {
      const body = z.object({ content: z.string().max(20000) }).parse(req.body);
      return messages.editMessage(ctx, uid(req), sid.parse(req.params).id, body.content);
    });
    app.delete('/messages/:id', async (req, reply) => {
      await messages.deleteMessage(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
  };
}

