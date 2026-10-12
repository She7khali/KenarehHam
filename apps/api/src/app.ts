import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { AppContext } from './context';
import { authRoutes } from './http/routes-auth';
import { serverRoutes } from './http/routes-servers';
import { dmRoutes } from './http/routes-dms';
import { voiceRoutes } from './http/routes-voice';
import { pushRoutes } from './http/routes-push';
import * as push from './services/push';
import { attachRealtime } from './realtime';
import { adminRoutes } from './http/routes-admin';
import { publicRoutes } from './http/routes-public';
import { HttpError, forbidden } from './lib/errors';
import { hit } from './security/rate-limit';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: ctx.config.logLevel,
      // Never log cookies, auth headers or bodies.
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    // believe only the last N proxy hops (Caddy = 1), so a client-supplied X-Forwarded-For cannot choose its own address
    trustProxy: ctx.config.trustProxy > 0 ? (_addr: string, hop: number) => hop < ctx.config.trustProxy : false,
    bodyLimit: 256 * 1024,
  });

  // Realtime (Socket.IO) shares the HTTP server and the session cookie.
  const rt = attachRealtime(app, ctx);
  ctx.rt = rt;
  ctx.sessions.onRevoke = (_userId, sid) => {
    rt.disconnectSession(sid);
    void push.dropSession(ctx, sid).catch(() => {}); // a logged-out device stops getting notifications
  };
  app.addHook('onClose', async () => {
    await rt.close();
  });

  await app.register(helmet);
  await app.register(cookie);
  await app.register(multipart, { limits: { files: 1, fields: 5, parts: 6 } });

  // Global per-IP flood limit.
  app.addHook('onRequest', async (req) => {
    await hit(ctx.kv, `g:${req.ip}`, ctx.config.globalRatePerMin, 60);
  });

  // CSRF defense in depth (SameSite=Strict is the primary protection): browsers always send Origin
  // on cross-site unsafe requests, so a foreign Origin is rejected; Sec-Fetch-Site must not be cross-site.
  app.addHook('onRequest', async (req) => {
    if (!UNSAFE.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (origin !== ctx.config.publicOrigin) throw forbidden('bad_origin', 'Cross-origin request rejected.');
      return;
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') throw forbidden('bad_origin', 'Cross-site request rejected.');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      if (err.headers) reply.headers(err.headers);
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'validation',
          message: 'Some fields are invalid.',
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: (err as { code?: string }).code ?? 'bad_request', message: 'Bad request.' } });
    }
    const e = err instanceof Error ? err : new Error(String(err));
    req.log.error({ err: { message: e.message, stack: e.stack } }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'internal', message: 'Something went wrong.' } });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } }));

  await app.register(
    async (api) => {
      api.addHook('onSend', async (_req, reply) => {
        if (!reply.hasHeader('cache-control')) reply.header('Cache-Control', 'no-store');
      });
      await api.register(publicRoutes(ctx));
      await api.register(authRoutes(ctx));
      await api.register(serverRoutes(ctx));
      await api.register(dmRoutes(ctx));
      await api.register(voiceRoutes(ctx));
      await api.register(pushRoutes(ctx));
      await api.register(adminRoutes(ctx));
    },
    { prefix: '/api' },
  );

  return app;
}
