import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { users, type User } from '../db/schema';
import { forbidden, unauthorized } from '../lib/errors';
import { requestContext } from '../logging';
import type { SessionRecord } from '../security/sessions';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: { user: User; session: SessionRecord };
  }
}

export const cookieName = (ctx: AppContext) => (ctx.config.cookieSecure ? '__Host-kn_session' : 'kn_session');

export function setSessionCookie(ctx: AppContext, reply: FastifyReply, token: string) {
  reply.setCookie(cookieName(ctx), token, {
    httpOnly: true,
    secure: ctx.config.cookieSecure,
    sameSite: 'strict',
    path: '/',
    maxAge: ctx.config.session.absoluteSec,
  });
}

export function clearSessionCookie(ctx: AppContext, reply: FastifyReply) {
  reply.clearCookie(cookieName(ctx), { path: '/', httpOnly: true, secure: ctx.config.cookieSecure, sameSite: 'strict' });
}

export const metaOf = (req: FastifyRequest) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });

export function makeGuards(ctx: AppContext) {
  const requireAuth = async (req: FastifyRequest) => {
    const rec = await ctx.sessions.validate(req.cookies[cookieName(ctx)]);
    if (!rec) throw unauthorized();
    const [user] = await ctx.db.select().from(users).where(eq(users.id, rec.userId));
    if (!user || user.status !== 'active') {
      await ctx.sessions.revoke(rec.userId, rec.sid);
      throw unauthorized();
    }
    req.auth = { user, session: rec };
    const store = requestContext.getStore();
    if (store) store.user = user.id; // every later log line of this request names the person
  };

  const requireAdmin = async (req: FastifyRequest) => {
    await requireAuth(req);
    const role = req.auth!.user.role;
    if (role !== 'admin' && role !== 'owner') throw forbidden('admin_only', 'Administrator access required.');
  };

  return { requireAuth, requireAdmin };
}
