import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { getSetting } from '../services/common';
import * as site from '../services/site';
import { completeSetup } from '../services/setup';
import { toUserDto, displayNameSchema, passwordSchema, usernameSchema } from '../services/common';
import { requestContext } from '../logging';
import { hit } from '../security/rate-limit';
import { cookieName, makeGuards, metaOf, setSessionCookie } from './guards';

/** What a browser may tell us about a problem. Text only, short, no message content: the app never puts any here. */
const clientEvent = z.object({
  kind: z.enum(['error', 'rejection', 'render', 'voice', 'api', 'network', 'info']),
  message: z.string().max(300),
  name: z.string().max(60).optional(),
  stack: z.string().max(1500).optional(),
  area: z.string().max(40).optional(),
  data: z.record(z.string().max(30), z.union([z.string().max(160), z.number(), z.boolean()])).optional(),
});

export function publicRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.get('/health', async (_req, reply) => {
      const [db, kv] = await Promise.all([
        ctx.db.execute(sql`select 1`).then(() => true, () => false),
        ctx.kv.ping().catch(() => false),
      ]);
      return reply.code(db && kv ? 200 : 503).send({ status: db && kv ? 'ok' : 'degraded' });
    });

    app.get('/public-config', async () => ({
      version: ctx.config.version,
      needsSetup: ctx.setup.token !== null,
      registrationEnabled: await getSetting(ctx.db, 'registration_enabled', true),
      brand: await site.getBrand(ctx),
    }));

    /** The logo the owner chose, for the sign-in page (public). Always a clean re-encoded WebP. */
    app.get('/brand/logo', async (_req, reply) => {
      const logo = await site.getLogo(ctx);
      if (!logo) return reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } });
      return reply.header('Content-Type', 'image/webp').header('Cache-Control', 'public, max-age=86400').send(logo);
    });

    /** The announcement everybody who is signed in sees (null when there is none). */
    const { requireAuth } = makeGuards(ctx);
    app.get('/announcement', { preHandler: requireAuth }, async () => ({ announcement: await site.getAnnouncement(ctx) }));

    /**
     * Problems seen by a browser (a crashed screen, a microphone that was refused, a call that could not connect) end up
     * in the `client` log. Open to anybody (the sign-in page can break too) but limited per address and per request.
     */
    app.post('/client-log', async (req, reply) => {
      await hit(ctx.kv, `clientlog:${req.ip}`, 30, 60);
      const body = z
        .object({ events: z.array(clientEvent).min(1).max(5), page: z.string().max(100).optional(), version: z.string().max(20).optional() })
        .parse(req.body);
      const rec = await ctx.sessions.validate(req.cookies[cookieName(ctx)]).catch(() => null);
      const store = requestContext.getStore();
      if (store && rec) store.user = rec.userId;
      const ua = String(req.headers['user-agent'] ?? '').slice(0, 160);
      for (const e of body.events) {
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(e.data ?? {})) data[`d_${k}`] = v;
        const level = e.kind === 'info' ? 'info' : e.kind === 'voice' || e.kind === 'api' || e.kind === 'network' ? 'warn' : 'error';
        ctx.logs.client[level](e.kind, {
          message: e.message,
          name: e.name,
          area: e.area,
          page: body.page?.split(/[?#]/)[0],
          app_version: body.version,
          ip: req.ip,
          ua,
          ...data,
          stack: e.stack?.replace(/\s*[\r\n]+\s*/g, ' | '),
        });
      }
      return reply.code(204).send();
    });

    app.post('/setup', async (req, reply) => {
      const body = z
        .object({ token: z.string().min(1).max(200), username: usernameSchema, displayName: displayNameSchema, password: passwordSchema })
        .parse(req.body);
      const { user, token } = await completeSetup(ctx, body, metaOf(req));
      setSessionCookie(ctx, reply, token);
      return reply.code(201).send({ user: toUserDto(user) });
    });
  };
}
