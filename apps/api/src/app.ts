import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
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
import { errFields, requestContext } from './logging';
import { hit } from './security/rate-limit';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

declare module 'fastify' {
  interface FastifyRequest {
    /** the error code the response carried, for the request log line */
    errCode?: string;
    /** names of the fields a 400 complained about (names only, never values) */
    invalidFields?: string;
  }
}

/** Requests that happen all the time and say nothing: kept out of the normal level so the files stay readable. */
const QUIET_ROUTES = new Set(['/api/health', '/api/voice/heartbeat']);
const AUTH_ROUTE = /^\/api\/(auth|setup)(\/|$)/;
const SLOW_MS = 2000;

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    // Logging is our own (logging.ts): one file per kind of event, never cookies, headers or bodies.
    logger: false,
    // a short random id for every request, sent back as X-Request-Id and written on every log line of the request
    genReqId: () => randomBytes(4).toString('hex'),
    // believe only the last N proxy hops (Caddy = 1), so a client-supplied X-Forwarded-For cannot choose its own address
    trustProxy: ctx.config.trustProxy > 0 ? (_addr: string, hop: number) => hop < ctx.config.trustProxy : false,
    bodyLimit: 256 * 1024,
  });

  // Realtime (Socket.IO) shares the HTTP server and the session cookie.
  const rt = attachRealtime(app, ctx);
  ctx.rt = rt;
  ctx.sessions.onRevoke = (_userId, sid) => {
    rt.disconnectSession(sid);
    void push.dropSession(ctx, sid).catch((err) => ctx.logs.push.warn('drop_session_failed', errFields(err))); // a logged-out device stops getting notifications
  };
  app.addHook('onClose', async () => {
    await rt.close();
  });

  await app.register(helmet);
  await app.register(cookie);
  await app.register(multipart, { limits: { files: 1, fields: 5, parts: 6 } });

  // Every log line written while a request is handled carries its id (and the person, once known).
  app.addHook('onRequest', (req, reply, done) => {
    reply.header('X-Request-Id', req.id);
    requestContext.run({ req: req.id }, done);
  });

  // One line per request, after the answer has gone out.
  app.addHook('onResponse', async (req, reply) => {
    const status = reply.statusCode;
    const route = req.routeOptions?.url;
    const ms = Math.round(reply.elapsedTime);
    const level = status >= 500 ? 'error' : status === 429 || ms >= SLOW_MS ? 'warn' : route && QUIET_ROUTES.has(route) && status < 400 ? 'debug' : 'info';
    ctx.logs.http[level]('request', {
      method: req.method,
      route: route ?? '-',
      path: route ? undefined : req.url.split('?')[0].slice(0, 80), // unknown address (scanners): the path helps
      status,
      ms,
      ip: req.ip,
      bytes: reply.getHeader('content-length'),
      code: req.errCode,
      invalid: req.invalidFields,
      slow: ms >= SLOW_MS ? true : undefined,
    });
    if (route?.startsWith('/api/admin') && UNSAFE.has(req.method) && status < 400) {
      ctx.logs.admin.info('action', { method: req.method, route, status, ip: req.ip, target: (req.params as { id?: string } | undefined)?.id });
    }
  });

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
    const route = req.routeOptions?.url ?? '';
    if (err instanceof HttpError) {
      req.errCode = err.code;
      noteRefusal(req, err.status, err.code, route);
      if (err.headers) reply.headers(err.headers);
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      req.errCode = 'validation';
      req.invalidFields = [...new Set(err.issues.map((i) => i.path.join('.') || '(body)'))].join(',').slice(0, 120);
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
      req.errCode = (err as { code?: string }).code ?? 'bad_request';
      return reply.code(status).send({ error: { code: (err as { code?: string }).code ?? 'bad_request', message: 'Bad request.' } });
    }
    // Unexpected: the full story goes to the error log under this request's id; the person sees only the id.
    req.errCode = 'internal';
    ctx.logs.error.error('unhandled', { method: req.method, route: route || '-', ip: req.ip, ...errFields(err) });
    return reply.code(500).send({ error: { code: 'internal', message: 'Something went wrong.', requestId: req.id } });
  });

  /** Refused requests that matter: wrong sign-in, forbidden, rate limited, foreign origin. Quiet 401s ("not signed in") are not noise. */
  function noteRefusal(req: FastifyRequest, status: number, code: string, route: string): void {
    const base = { method: req.method, route: route || '-', status, code, ip: req.ip };
    if (AUTH_ROUTE.test(route) && !(status === 401 && code === 'unauthorized')) {
      ctx.logs.auth[status === 401 || status === 403 || status === 429 ? 'warn' : 'info']('refused', base);
    }
    if (status === 429) ctx.logs.security.warn('rate_limited', base);
    else if (code === 'bad_origin') ctx.logs.security.warn('bad_origin', { ...base, origin: String(req.headers.origin ?? '-').slice(0, 100), site: req.headers['sec-fetch-site'] });
    else if (status === 403) ctx.logs.security.info('forbidden', base);
  }

  app.setNotFoundHandler((req, reply) => {
    req.errCode = 'not_found';
    return reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } });
  });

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
