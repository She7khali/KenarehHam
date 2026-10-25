import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context';
import { users } from '../db/schema';
import { notFound } from '../lib/errors';
import { deleteAccount } from '../services/account';
import * as e2ee from '../services/e2ee';
import * as auth from '../services/auth';
import { hit } from '../security/rate-limit';
import { displayNameSchema, passwordSchema, toUserDto, usernameSchema } from '../services/common';
import { clearSessionCookie, makeGuards, metaOf, setSessionCookie } from './guards';

export function authRoutes(ctx: AppContext) {
  const { requireAuth } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    const sendLogin = (reply: FastifyReply, r: auth.LoginResult) => {
      if (r.kind === '2fa') return reply.send({ needs2fa: true, challenge: r.challenge });
      setSessionCookie(ctx, reply, r.token);
      return reply.send({ needs2fa: false, user: toUserDto(r.user) });
    };

    app.post('/auth/register', async (req, reply) => {
      const body = z
        .object({
          username: usernameSchema,
          displayName: displayNameSchema,
          password: passwordSchema,
          referralCode: z.string().min(1).max(64),
        })
        .parse(req.body);
      const { user, token } = await auth.register(ctx, body, metaOf(req));
      setSessionCookie(ctx, reply, token);
      return reply.code(201).send({ user: toUserDto(user) });
    });

    app.post('/auth/login', async (req, reply) => {
      const body = z.object({ username: z.string().min(1).max(64), password: passwordSchema.min(1) }).parse(req.body);
      return sendLogin(reply, await auth.login(ctx, body, metaOf(req)));
    });

    app.post('/auth/login/2fa', async (req, reply) => {
      const body = z
        .object({ challenge: z.string().min(1).max(100), code: z.string().max(10).optional(), recoveryCode: z.string().max(32).optional() })
        .refine((b) => !!b.code !== !!b.recoveryCode, { message: 'Provide either code or recoveryCode' })
        .parse(req.body);
      return sendLogin(reply, await auth.loginWithSecondFactor(ctx, body, metaOf(req)));
    });

    app.post('/auth/reset-password', async (req, reply) => {
      const body = z.object({ username: z.string().min(1).max(64), code: z.string().min(1).max(40), newPassword: passwordSchema }).parse(req.body);
      await auth.resetPasswordWithCode(ctx, body, metaOf(req));
      return reply.code(204).send();
    });

    // ---- authenticated ----
    app.register(async (priv) => {
      priv.addHook('preHandler', requireAuth);

      priv.get('/auth/me', async (req) => ({ user: toUserDto(req.auth!.user), sessionId: req.auth!.session.sid }));

      priv.post('/auth/logout', async (req, reply) => {
        await ctx.sessions.revoke(req.auth!.user.id, req.auth!.session.sid);
        ctx.logs.auth.info('logout', { ip: req.ip });
        clearSessionCookie(ctx, reply);
        return reply.code(204).send();
      });

      priv.post('/auth/logout-all', async (req, reply) => {
        await ctx.sessions.revokeAll(req.auth!.user.id);
        ctx.logs.auth.info('logout_everywhere', { ip: req.ip });
        clearSessionCookie(ctx, reply);
        return reply.code(204).send();
      });

      priv.get('/auth/sessions', async (req) => ({
        sessions: (await ctx.sessions.list(req.auth!.user.id)).map((s) => ({ ...s, current: s.sid === req.auth!.session.sid })),
      }));

      priv.delete('/auth/sessions/:sid', async (req, reply) => {
        const { sid } = z.object({ sid: z.string().min(1).max(40) }).parse(req.params);
        const mine = (await ctx.sessions.list(req.auth!.user.id)).some((s) => s.sid === sid);
        if (!mine) throw notFound('session_not_found');
        await ctx.sessions.revoke(req.auth!.user.id, sid);
        ctx.logs.auth.info('session_revoked', { ip: req.ip, sid });
        return reply.code(204).send();
      });

      /** Re-entering a password or code is where a stolen session would try to guess: limit it. */
      const reauth = (req: { auth?: { user: { id: string } } }) => hit(ctx.kv, `reauth:${req.auth!.user.id}`, 10, 900);

      priv.post('/auth/delete-account', async (req, reply) => {
        const body = z.object({ password: passwordSchema.min(1), code: z.string().max(10).optional(), deleteMessages: z.boolean().default(false) }).parse(req.body);
        const who = req.auth!.user.id;
        await deleteAccount(ctx, req.auth!.user, body);
        ctx.logs.auth.warn('account_deleted', { user: who, ip: req.ip, messages_erased: body.deleteMessages });
        clearSessionCookie(ctx, reply);
        return reply.code(204).send();
      });

      priv.post('/auth/password', async (req, reply) => {
        await reauth(req);
        const body = z.object({ currentPassword: passwordSchema.min(1), newPassword: passwordSchema }).parse(req.body);
        await auth.changePassword(ctx, req.auth!.user, req.auth!.session.sid, body);
        return reply.code(204).send();
      });

      priv.patch('/auth/profile', async (req) => {
        const body = z.object({ displayName: displayNameSchema.optional(), locale: z.enum(['en', 'fa']).optional() }).parse(req.body);
        const set: Partial<{ displayName: string; locale: string }> = {};
        if (body.displayName) set.displayName = body.displayName;
        if (body.locale) set.locale = body.locale;
        if (Object.keys(set).length) await ctx.db.update(users).set(set).where(eq(users.id, req.auth!.user.id));
        const [u] = await ctx.db.select().from(users).where(eq(users.id, req.auth!.user.id));
        return { user: toUserDto(u) };
      });

      // ---- end-to-end encryption: my key pair (made in the browser) and its locked backup ----
      const backupBody = z.object({
        v: z.literal(1),
        kdf: z.literal('PBKDF2-SHA256'),
        iterations: z.number().int(),
        salt: z.string().max(100),
        iv: z.string().max(40),
        ciphertext: z.string().max(4000),
        kind: z.enum(['recovery-key', 'passphrase']),
      });
      priv.get('/me/e2ee', async (req) => ({ identity: await e2ee.getMine(ctx, req.auth!.user.id) }));
      priv.post('/me/e2ee', async (req, reply) => {
        const body = z.object({ publicKey: z.string().max(200), backup: backupBody }).parse(req.body);
        return reply.code(201).send({ identity: await e2ee.setup(ctx, req.auth!.user, body) });
      });
      priv.post('/me/e2ee/reset', async (req) => {
        const body = z.object({ password: passwordSchema.min(1), publicKey: z.string().max(200), backup: backupBody }).parse(req.body);
        return { identity: await e2ee.reset(ctx, req.auth!.user, body) };
      });

      priv.post('/auth/2fa/setup', async (req) => {
        await reauth(req);
        const body = z.object({ password: passwordSchema.min(1) }).parse(req.body);
        return auth.begin2faSetup(ctx, req.auth!.user, body.password);
      });

      priv.post('/auth/2fa/enable', async (req) => {
        const body = z.object({ code: z.string().min(6).max(10) }).parse(req.body);
        return auth.enable2fa(ctx, req.auth!.user, body.code);
      });

      priv.post('/auth/2fa/disable', async (req, reply) => {
        await reauth(req);
        const body = z.object({ password: passwordSchema.min(1), code: z.string().min(6).max(10) }).parse(req.body);
        await auth.disable2fa(ctx, req.auth!.user, body);
        return reply.code(204).send();
      });
    });
  };
}
