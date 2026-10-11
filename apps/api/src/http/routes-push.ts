import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { hit } from '../security/rate-limit';
import * as push from '../services/push';
import { makeGuards } from './guards';

export function pushRoutes(ctx: AppContext) {
  const { requireAuth } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireAuth);
    const uid = (req: { auth?: { user: { id: string } } }) => req.auth!.user.id;

    /** Is push on for this server, and the public key the browser needs to subscribe. */
    app.get('/push/config', async () => push.publicConfig(ctx));

    app.post('/push/subscribe', async (req, reply) => {
      const body = z
        .object({
          endpoint: z.string().url().max(1000),
          keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
          lang: z.string().max(10).default('en'),
        })
        .parse(req.body);
      await hit(ctx.kv, `push-sub:${uid(req)}`, 30, 3600);
      await push.subscribe(ctx, uid(req), req.auth!.session.sid, { endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, lang: body.lang });
      return reply.code(204).send();
    });

    /** POST rather than DELETE: the endpoint is long and belongs in the body, not in a URL that gets logged. */
    app.post('/push/unsubscribe', async (req, reply) => {
      const body = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
      await push.unsubscribe(ctx, uid(req), body.endpoint);
      return reply.code(204).send();
    });

    /** Sends one test notification to this person's devices (ignores the do-not-disturb checks). */
    app.post('/push/test', async (req) => {
      await hit(ctx.kv, `push-test:${uid(req)}`, 5, 60);
      return { sent: await push.deliver(ctx, [uid(req)], 'test', '/account', { force: true }) };
    });

    app.get('/me/notifications', async (req) => push.getPrefs(ctx, uid(req)));
    app.put('/me/notifications', async (req) => {
      const body = z.object({ dm: z.boolean().optional(), mention: z.boolean().optional(), call: z.boolean().optional(), friend: z.boolean().optional() }).parse(req.body);
      return push.setPrefs(ctx, uid(req), body);
    });
  };
}
