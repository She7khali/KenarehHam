import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { getSetting } from '../services/common';
import * as site from '../services/site';
import { completeSetup } from '../services/setup';
import { toUserDto, displayNameSchema, passwordSchema, usernameSchema } from '../services/common';
import { makeGuards, metaOf, setSessionCookie } from './guards';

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
