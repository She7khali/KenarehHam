import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as admin from '../services/admin';
import * as insights from '../services/insights';
import * as site from '../services/site';
import * as stats from '../services/stats';
import { readBackupStatus } from '../services/backup-status';
import { getSetting } from '../services/common';
import { forbidden, HttpError } from '../lib/errors';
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

    // capacity, activity and account security (counts and sizes only)
    app.get('/admin/storage', async () => insights.storage(ctx));
    app.get('/admin/activity', async () => insights.activity(ctx));

    // statistics over time (counts and sizes only) and the same as a spreadsheet
    const range = z.object({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)])).default(30) });
    app.get('/admin/stats', async (req) => stats.getStats(ctx, range.parse(req.query).days));
    app.get('/admin/stats.csv', async (req, reply) => {
      const days = range.parse(req.query).days;
      const report = await stats.getStats(ctx, days);
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="kenareham-statistics-${report.from}-to-${report.to}.csv"`)
        .send(stats.statsCsv(report));
    });
    app.get('/admin/security', async () => {
      const b = await readBackupStatus(ctx);
      return insights.security(ctx, { known: b.known, ok: b.ok, ageHours: b.ageHours }, await getSetting(ctx.db, 'registration_enabled', true));
    });

    // hand the platform to somebody else (owner only; needs the owner's password)
    app.post('/admin/owner/transfer', async (req, reply) => {
      const body = z.object({ userId: z.string().min(1).max(40), password: z.string().min(1).max(256), code: z.string().max(10).optional() }).parse(req.body);
      await admin.transferOwnership(ctx, actor(req), body.userId, body);
      return reply.code(204).send();
    });

    // bulk actions
    app.post('/admin/users/bulk', async (req) => {
      const body = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(100), action: z.enum(['disable', 'enable', 'logout']) }).parse(req.body);
      return admin.bulkUserAction(ctx, actor(req), body.ids, body.action);
    });
    app.post('/admin/referrals/bulk-revoke', async (req) => {
      const body = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(200) }).parse(req.body);
      return admin.bulkRevokeReferrals(ctx, actor(req), body.ids);
    });

    // how the site looks (owner) and what everybody is told (administrators)
    const ownerOnly = (req: { auth?: { user: import('../db/schema').User } }) => {
      if (actor(req).role !== 'owner') throw forbidden('owner_only', 'Only the owner can change this.');
    };
    app.put('/admin/brand', async (req) => {
      ownerOnly(req);
      const body = z.object({ name: z.string().max(100).optional(), welcome: z.string().max(1000).optional() }).parse(req.body);
      return site.setBrand(ctx, actor(req), body);
    });
    app.post('/admin/brand/logo', async (req) => {
      ownerOnly(req);
      const part = await req.file({ limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
      if (!part) throw new HttpError(400, 'no_file', 'Choose a picture.');
      const chunks: Buffer[] = [];
      for await (const chunk of part.file) chunks.push(chunk as Buffer);
      if (part.file.truncated) throw new HttpError(413, 'logo_too_large', 'The logo must be an image of at most 2 MB.');
      return site.setLogo(ctx, actor(req), Buffer.concat(chunks));
    });
    app.delete('/admin/brand/logo', async (req) => {
      ownerOnly(req);
      return site.clearLogo(ctx, actor(req));
    });
    app.put('/admin/announcement', async (req) => {
      const body = z.object({ text: z.string().max(2000), level: z.enum(['info', 'warning']).default('info'), expiresInHours: z.number().int().min(1).max(720).nullable().default(null) }).parse(req.body);
      return site.setAnnouncement(ctx, actor(req), body);
    });
    app.delete('/admin/announcement', async (req, reply) => {
      await site.clearAnnouncement(ctx, actor(req));
      return reply.code(204).send();
    });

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
    /** how often a person was reported (counts; the reports themselves are in the queue, filtered by person) */
    app.get('/admin/users/:id/reports', async (req) => reports.personReportCounts(ctx, idParam.parse(req.params).id));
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

    // reports (only what members report is ever shown to admins; opening one is audited)
    app.get('/admin/reports', async (req) => {
      const q = z
        .object({
          status: z.enum(['open', 'resolved', 'all']).default('open'),
          target: z.enum(['message', 'user', 'server']).optional(),
          category: z.enum(reports.REPORT_CATEGORIES).optional(),
          serverId: z.string().min(1).max(40).optional(),
          personId: z.string().min(1).max(40).optional(),
          before: z.string().max(40).optional(),
          limit: limitQ,
        })
        .parse(req.query);
      return reports.listReports(ctx, q);
    });
    /** for the badge in the main menu (cheap) */
    app.get('/admin/reports/count', async () => ({ open: await reports.openReportCount(ctx) }));
    app.get('/admin/reports/:id', async (req) => reports.getReport(ctx, actor(req), idParam.parse(req.params).id));
    app.post('/admin/reports/:id/resolve', async (req, reply) => {
      const body = z.object({ action: z.enum(['dismiss', 'delete_message', 'suspend_author', 'delete_and_suspend', 'suspend_server']), note: z.string().max(500).default('') }).parse(req.body);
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
          shareMaxResolution: z.string().max(10).optional(),
          shareMaxFps: z.number().int().optional(),
          pushEnabled: z.boolean().optional(),
          retentionMaxDays: z.number().int().nullable().optional(),
        })
        .parse(req.body);
      return admin.updateAdminSettings(ctx, actor(req), body);
    });
  };
}
