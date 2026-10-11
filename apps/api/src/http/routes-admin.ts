import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as admin from '../services/admin';
import * as reports from '../services/reports';
import * as servers from '../services/servers';
import { makeGuards } from './guards';

const idParam = z.object({ id: z.string().min(1).max(40) });
const limitQ = z.coerce.number().int().min(1).max(100).default(50);

export function adminRoutes(ctx: AppContext) {
  const { requireAdmin } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireAdmin);
    const actor = (req: { auth?: { user: import('../db/schema').User } }) => req.auth!.user;

    app.get('/admin/overview', async () => admin.overview(ctx));

    // referral codes
    app.get('/admin/referrals', async (req) => {
      const q = z.object({ before: z.string().max(40).optional(), limit: limitQ }).parse(req.query);
      return admin.listReferralCodes(ctx, q);
    });
    app.post('/admin/referrals', async (req, reply) => {
      const body = z
        .object({
          note: z.string().trim().max(120).default(''),
          maxUses: z.number().int().min(1).max(1000).default(1),
          expiresInDays: z.number().int().min(1).max(365).nullable().default(7),
          count: z.number().int().min(1).max(50).default(1),
        })
        .parse(req.body ?? {});
      return reply.code(201).send({ items: await admin.createReferralCodes(ctx, actor(req), body) });
    });
    app.post('/admin/referrals/:id/revoke', async (req, reply) => {
      const { id } = idParam.parse(req.params);
      await admin.revokeReferralCode(ctx, actor(req), id);
      return reply.code(204).send();
    });
    app.get('/admin/referrals/:id/uses', async (req) => {
      const { id } = idParam.parse(req.params);
      return { items: await admin.referralUsage(ctx, id) };
    });

    // users
    app.get('/admin/users', async (req) => {
      const q = z.object({ q: z.string().trim().max(64).optional(), before: z.string().max(40).optional(), limit: limitQ }).parse(req.query);
      return admin.listUsers(ctx, q);
    });
    app.get('/admin/users/:id', async (req) => admin.getUserDetail(ctx, idParam.parse(req.params).id));
    app.post('/admin/users/:id/disable', async (req, reply) => {
      await admin.setUserStatus(ctx, actor(req), idParam.parse(req.params).id, 'disabled');
      return reply.code(204).send();
    });
    app.post('/admin/users/:id/enable', async (req, reply) => {
      await admin.setUserStatus(ctx, actor(req), idParam.parse(req.params).id, 'active');
      return reply.code(204).send();
    });
    app.post('/admin/users/:id/logout', async (req) => ({ revoked: await admin.forceLogout(ctx, actor(req), idParam.parse(req.params).id) }));
    app.post('/admin/users/:id/reset-password', async (req) => admin.issuePasswordReset(ctx, actor(req), idParam.parse(req.params).id));
    app.post('/admin/users/:id/reset-2fa', async (req, reply) => {
      await admin.resetUserTwoFactor(ctx, actor(req), idParam.parse(req.params).id);
      return reply.code(204).send();
    });
    app.post('/admin/users/:id/role', async (req, reply) => {
      const body = z.object({ role: z.enum(['admin', 'user']) }).parse(req.body);
      await admin.setUserRole(ctx, actor(req), idParam.parse(req.params).id, body.role);
      return reply.code(204).send();
    });

    app.post('/admin/users/:id/can-create-servers', async (req, reply) => {
      const body = z.object({ value: z.boolean() }).parse(req.body);
      await admin.setCanCreateServers(ctx, actor(req), idParam.parse(req.params).id, body.value);
      return reply.code(204).send();
    });

    app.post('/admin/users/:id/force-scan', async (req, reply) => {
      const body = z.object({ value: z.boolean() }).parse(req.body);
      await admin.setUserForceScan(ctx, actor(req), idParam.parse(req.params).id, body.value);
      return reply.code(204).send();
    });
    app.post('/admin/servers/:id/scan', async (req, reply) => {
      const body = z.object({ value: z.boolean() }).parse(req.body);
      await servers.adminSetServerScan(ctx, actor(req), idParam.parse(req.params).id, body.value);
      return reply.code(204).send();
    });

    // servers
    app.get('/admin/servers', async () => ({ servers: await servers.adminListServers(ctx) }));
    app.post('/admin/servers/:id/suspend', async (req, reply) => {
      await servers.adminSetSuspended(ctx, actor(req), idParam.parse(req.params).id, true);
      return reply.code(204).send();
    });
    app.post('/admin/servers/:id/unsuspend', async (req, reply) => {
      await servers.adminSetSuspended(ctx, actor(req), idParam.parse(req.params).id, false);
      return reply.code(204).send();
    });

    // reports (only reported messages are ever shown to admins; opening one is audited)
    app.get('/admin/reports', async (req) => {
      const q = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open'), before: z.string().max(40).optional(), limit: limitQ }).parse(req.query);
      return reports.listReports(ctx, q);
    });
    app.get('/admin/reports/:id', async (req) => reports.getReport(ctx, actor(req), idParam.parse(req.params).id));
    app.post('/admin/reports/:id/resolve', async (req, reply) => {
      const body = z.object({ action: z.enum(['dismiss', 'delete_message', 'suspend_author', 'delete_and_suspend']), note: z.string().max(500).default('') }).parse(req.body);
      await reports.resolveReport(ctx, actor(req), idParam.parse(req.params).id, body.action, body.note);
      return reply.code(204).send();
    });

    // audit
    app.get('/admin/audit', async (req) => {
      const q = z
        .object({ before: z.coerce.number().int().optional(), action: z.string().max(64).optional(), actorId: z.string().max(40).optional(), limit: limitQ })
        .parse(req.query);
      return admin.listAudit(ctx, q);
    });
    app.get('/admin/audit/verify', async () => admin.auditVerify(ctx));

    // settings
    app.get('/admin/settings', async () => admin.getAdminSettings(ctx));
    app.put('/admin/settings', async (req) => {
      const body = z
        .object({
          registrationEnabled: z.boolean().optional(),
          uploadMaxMb: z.number().int().optional(),
          scanUploads: z.boolean().optional(),
          dmRequiresFriends: z.boolean().optional(),
          voiceMaxParticipants: z.number().int().optional(),
          pushEnabled: z.boolean().optional(),
          retentionMaxDays: z.number().int().nullable().optional(),
        })
        .parse(req.body);
      return admin.updateAdminSettings(ctx, actor(req), body);
    });
  };
}
