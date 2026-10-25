import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as messages from '../services/messages';
import * as extras from '../services/message-extras';
import * as uploads from '../services/uploads';
import * as reactions from '../services/reactions';
import * as reports from '../services/reports';
import * as search from '../services/search';
import * as threads from '../services/threads';
import * as servers from '../services/servers';
import { badRequest, HttpError } from '../lib/errors';
import { makeGuards } from './guards';

const id = z.string().min(1).max(40);
const sid = z.object({ id });
const permStr = z.string().min(1).max(20);
const reportBody = z.object({ category: z.enum(reports.REPORT_CATEGORIES).default('other'), reason: z.string().max(300).default('') });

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
      const body = z
        .object({ name: z.string().max(100).optional(), description: z.string().max(300).optional(), retentionDays: z.number().int().nullable().optional() })
        .parse(req.body);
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
    // ---- reports of this server, for its moderators (ManageMessages) ----
    app.get('/servers/:id/reports', async (req) => {
      const serverId = sid.parse(req.params).id;
      await reports.requireModerator(ctx, uid(req), serverId);
      const q = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open'), before: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
      return reports.listReports(ctx, q, { serverId });
    });
    app.get('/servers/:id/reports/:reportId', async (req) => {
      const p = z.object({ id, reportId: id }).parse(req.params);
      await reports.requireModerator(ctx, uid(req), p.id);
      return reports.getReport(ctx, req.auth!.user, p.reportId, { serverId: p.id });
    });
    app.post('/servers/:id/reports/:reportId/resolve', async (req, reply) => {
      const p = z.object({ id, reportId: id }).parse(req.params);
      await reports.requireModerator(ctx, uid(req), p.id);
      const body = z.object({ action: z.enum(['dismiss', 'delete_message']), note: z.string().max(500).default('') }).parse(req.body);
      await reports.resolveReport(ctx, req.auth!.user, p.reportId, body.action, body.note, { serverId: p.id });
      return reply.code(204).send();
    });

    /** Hand the server to another member (the owner, or a platform administrator for an abandoned server). */
    app.post('/servers/:id/transfer', async (req, reply) => {
      const body = z.object({ userId: id, confirmName: z.string().max(100) }).parse(req.body);
      await servers.transferServer(ctx, req.auth!.user, sid.parse(req.params).id, body.userId, body.confirmName);
      return reply.code(204).send();
    });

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
      const body = z
        .object({
          content: z.string().max(20000).optional(),
          e2ee: z.object({ epoch: z.number().int().min(1).max(1_000_000), ciphertext: z.string().min(1).max(24_000) }).optional(),
          replyToId: id.nullable().optional(),
          threadId: id.nullable().optional(),
          attachmentIds: z.array(id).max(20).optional(),
          poll: z
            .object({ options: z.array(z.string().max(200)).max(20), multi: z.boolean().optional(), hours: z.number().int().nullable().optional() })
            .optional(),
        })
        .parse(req.body);
      return reply.code(201).send(await messages.sendMessage(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.get('/channels/:id/pins', async (req) => extras.listPins(ctx, uid(req), sid.parse(req.params).id));
    app.post('/channels/:id/read', async (req, reply) => {
      const body = z.object({ messageId: id }).parse(req.body);
      await messages.markRead(ctx, uid(req), sid.parse(req.params).id, body.messageId);
      return reply.code(204).send();
    });
    app.get('/servers/:id/search', async (req) => {
      const q = z
        .object({ q: z.string().min(1).max(200), channelId: id.optional(), before: id.optional(), limit: z.coerce.number().int().min(1).max(50).default(25) })
        .parse(req.query);
      return search.searchMessages(ctx, uid(req), sid.parse(req.params).id, q);
    });

    // ---- files (encrypted at rest; only ever served through these routes) ----
    app.post('/channels/:id/attachments', { bodyLimit: (uploads.MAX_UPLOAD_MB + 1) * 1024 * 1024 }, async (req, reply) => {
      const dto = await uploads.storeUpload(ctx, req.auth!.user, sid.parse(req.params).id, async (limit) => {
        const part = await req.file({ limits: { fileSize: limit, files: 1 } });
        if (!part) throw badRequest('no_file', 'No file was sent.');
        const chunks: Buffer[] = [];
        for await (const chunk of part.file) chunks.push(chunk as Buffer);
        if (part.file.truncated) throw new HttpError(413, 'file_too_large', `Files are limited to ${Math.round(limit / 1024 / 1024)} MB.`);
        return { filename: part.filename, data: Buffer.concat(chunks) };
      });
      return reply.code(201).send(dto);
    });

    const sendFile = (reply: import('fastify').FastifyReply, d: uploads.Download) => {
      const ascii = d.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      return reply
        .header('Content-Type', d.mime)
        .header('Content-Disposition', `${d.inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(d.name)}`)
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cache-Control', 'private, max-age=300')
        .send(d.data);
    };
    app.get('/attachments/:id', async (req, reply) => sendFile(reply, await uploads.readAttachment(ctx, uid(req), sid.parse(req.params).id, 'file')));
    app.get('/attachments/:id/thumb', async (req, reply) => sendFile(reply, await uploads.readAttachment(ctx, uid(req), sid.parse(req.params).id, 'thumb')));
    app.delete('/attachments/:id', async (req, reply) => {
      await uploads.discardUpload(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });

    // ---- reactions & threads ----
    const emojiParams = z.object({ id, emoji: z.string().min(1).max(40) });
    app.put('/messages/:id/reactions/:emoji', async (req, reply) => {
      const p = emojiParams.parse(req.params);
      await reactions.addReaction(ctx, uid(req), p.id, p.emoji);
      return reply.code(204).send();
    });
    app.delete('/messages/:id/reactions/:emoji', async (req, reply) => {
      const p = emojiParams.parse(req.params);
      await reactions.removeReaction(ctx, uid(req), p.id, p.emoji);
      return reply.code(204).send();
    });
    app.post('/messages/:id/thread', async (req, reply) => {
      const body = z.object({ name: z.string().max(200).optional() }).parse(req.body ?? {});
      return reply.code(201).send(await threads.createThread(ctx, uid(req), sid.parse(req.params).id, body.name));
    });
    app.get('/threads/:id/messages', async (req) => {
      const q = z.object({ before: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
      return threads.listThreadMessages(ctx, uid(req), sid.parse(req.params).id, q);
    });

    // ---- reporting: a message, a person, a server; and my own reports ----
    app.post('/messages/:id/report', async (req, reply) => {
      // `content`: for end-to-end encrypted messages the reporter's app supplies the text (the server cannot read it)
      const body = reportBody.extend({ content: z.string().max(4000).optional() }).parse(req.body ?? {});
      return reply.code(201).send(await reports.reportMessage(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.post('/users/:id/report', async (req, reply) => {
      const body = reportBody.extend({ serverId: id.optional() }).parse(req.body ?? {});
      return reply.code(201).send(await reports.reportUser(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.post('/servers/:id/report', async (req, reply) => {
      const body = reportBody.parse(req.body ?? {});
      return reply.code(201).send(await reports.reportServer(ctx, uid(req), sid.parse(req.params).id, body));
    });
    app.get('/me/reports', async (req) => {
      const q = z.object({ before: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
      return reports.listMyReports(ctx, uid(req), q);
    });
    app.delete('/me/reports/:id', async (req, reply) => {
      await reports.withdrawReport(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.patch('/messages/:id', async (req) => {
      const body = z.object({ content: z.string().max(20000).optional(), e2ee: z.object({ epoch: z.number().int().min(1).max(1_000_000), ciphertext: z.string().min(1).max(24_000) }).optional() }).parse(req.body);
      return messages.editMessage(ctx, uid(req), sid.parse(req.params).id, body.content, body.e2ee);
    });
    app.delete('/messages/:id', async (req, reply) => {
      await messages.deleteMessage(ctx, uid(req), sid.parse(req.params).id);
      return reply.code(204).send();
    });
    app.put('/messages/:id/pin', async (req) => extras.setPinned(ctx, uid(req), sid.parse(req.params).id, true));
    app.delete('/messages/:id/pin', async (req) => extras.setPinned(ctx, uid(req), sid.parse(req.params).id, false));
    app.put('/messages/:id/vote', async (req) => {
      const body = z.object({ options: z.array(z.number().int()).max(20) }).parse(req.body);
      return extras.vote(ctx, uid(req), sid.parse(req.params).id, body.options);
    });
    app.post('/messages/:id/poll/close', async (req) => extras.closePoll(ctx, uid(req), sid.parse(req.params).id));
    app.put('/servers/:id/me/nickname', async (req) => {
      const body = z.object({ nickname: z.string().max(200).nullable() }).parse(req.body);
      return servers.setNickname(ctx, uid(req), sid.parse(req.params).id, body.nickname);
    });
  };
}

