import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { Server as IOServer, type Socket } from 'socket.io';
import { Permission, has } from '@kenareham/shared';
import type { AppContext } from './context';
import { serverMembers, servers, users } from './db/schema';
import { cookieName } from './http/guards';
import { errFields } from './logging';
import type { Realtime } from './realtime-types';
import { hit } from './security/rate-limit';
import { channelAccess, isDmType } from './services/access';
import * as voice from './services/voice';

interface SocketData {
  userId: string;
  isAdmin: boolean;
  sid: string;
  /** channelId -> serverId (null for direct messages) for every channel room this socket joined */
  channels: Map<string, string | null>;
  /** the tab is visible (reported by the client); a hidden tab does not count as looking at the app */
  visible: boolean;
  /** simple per-socket event budget */
  budget: { count: number; resetAt: number };
}

const room = {
  user: (id: string) => `user:${id}`,
  server: (id: string) => `srv:${id}`,
  channel: (id: string) => `ch:${id}`,
  admins: 'admins',
};

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const dataOf = (s: Socket) => s.data as SocketData;

/** Can this user still read this channel? (view + read history, server not suspended) */
async function canRead(ctx: AppContext, userId: string, channelId: string): Promise<boolean> {
  try {
    const { perms, channel } = await channelAccess(ctx, userId, channelId);
    return (channel.type === 'text' || isDmType(channel.type)) && has(perms, Permission.ReadHistory);
  } catch {
    return false;
  }
}

export function attachRealtime(app: FastifyInstance, ctx: AppContext): Realtime {
  /** the visitor's address: behind the reverse proxy it is the last hop Caddy wrote into X-Forwarded-For */
  const peerIp = (socket: Socket): string => {
    if (ctx.config.trustProxy > 0) {
      const hops = String(socket.handshake.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      const ip = hops[Math.max(0, hops.length - ctx.config.trustProxy)];
      if (ip) return ip;
    }
    return socket.handshake.address;
  };

  const io = new IOServer(app.server, {
    path: '/socket.io',
    serveClient: false,
    // Browsers always send Origin on WebSocket upgrades: reject foreign pages (cross-site WebSocket hijacking).
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      const allowed = origin === undefined || origin === ctx.config.publicOrigin;
      if (!allowed) ctx.logs.security.warn('realtime_bad_origin', { origin: String(origin).slice(0, 100), expected: ctx.config.publicOrigin });
      cb(null, allowed);
    },
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 16 * 1024,
  });

  // Upgrade and handshake failures (blocked WebSocket, proxy problems) show up here and nowhere else.
  io.engine.on('connection_error', (err: { code?: number; message?: string; context?: unknown }) => {
    ctx.logs.realtime.warn('connection_error', { code: err.code, why: err.message });
  });

  // ---- authentication: same session cookie as the REST API ----
  io.use(async (socket, next) => {
    try {
      const token = parseCookies(socket.handshake.headers.cookie)[cookieName(ctx)];
      const rec = await ctx.sessions.validate(token);
      if (!rec) {
        ctx.logs.realtime.info('rejected', { why: token ? 'session_invalid_or_expired' : 'no_session_cookie', ip: peerIp(socket) });
        return next(new Error('unauthorized'));
      }
      const [u] = await ctx.db.select({ status: users.status, role: users.role }).from(users).where(eq(users.id, rec.userId));
      if (!u || u.status !== 'active') {
        ctx.logs.realtime.warn('rejected', { why: 'account_not_active', user: rec.userId, ip: peerIp(socket) });
        return next(new Error('unauthorized'));
      }
      socket.data = { userId: rec.userId, isAdmin: u.role === 'admin' || u.role === 'owner', sid: rec.sid, channels: new Map(), visible: true, budget: { count: 0, resetAt: 0 } } satisfies SocketData;
      next();
    } catch (err) {
      ctx.logs.realtime.error('auth_failed', errFields(err));
      next(new Error('unauthorized'));
    }
  });

  const rt: Realtime = {
    toChannel: (channelId, event, payload) => void io.to(room.channel(channelId)).emit(event, payload),
    toServer: (serverId, event, payload) => void io.to(room.server(serverId)).emit(event, payload),
    toUser: (userId, event, payload) => void io.to(room.user(userId)).emit(event, payload),
    toAdmins: (event, payload) => void io.to(room.admins).emit(event, payload),
    toEveryone: (event, payload) => void io.emit(event, payload),
    onlineUserCount: () => new Set([...io.sockets.sockets.values()].map((s) => dataOf(s).userId)).size,

    async addUserToServer(userId, serverId) {
      io.in(room.user(userId)).socketsJoin(room.server(serverId));
      await announcePresence(userId, true, [serverId]);
    },

    async removeUserFromServer(userId, serverId) {
      void voice.revalidateServer(ctx, serverId).catch((err) => ctx.logs.voice.warn('revalidate_failed', { server: serverId, ...errFields(err) }));
      const sockets = await io.in(room.user(userId)).fetchSockets();
      for (const s of sockets) {
        s.leave(room.server(serverId));
        for (const [chId, srvId] of dataOf(s as unknown as Socket).channels) {
          if (srvId === serverId) {
            s.leave(room.channel(chId));
            dataOf(s as unknown as Socket).channels.delete(chId);
          }
        }
      }
    },

    async dropServer(serverId) {
      void voice.revalidateServer(ctx, serverId).catch((err) => ctx.logs.voice.warn('revalidate_failed', { server: serverId, ...errFields(err) }));
      const sockets = await io.in(room.server(serverId)).fetchSockets();
      for (const s of sockets) {
        for (const [chId, srvId] of dataOf(s as unknown as Socket).channels) {
          if (srvId === serverId) {
            s.leave(room.channel(chId));
            dataOf(s as unknown as Socket).channels.delete(chId);
          }
        }
        s.leave(room.server(serverId));
      }
    },

    async revalidateServer(serverId) {
      void voice.revalidateServer(ctx, serverId).catch((err) => ctx.logs.voice.warn('revalidate_failed', { server: serverId, ...errFields(err) }));
      const sockets = await io.in(room.server(serverId)).fetchSockets();
      for (const s of sockets) {
        const d = dataOf(s as unknown as Socket);
        for (const [chId, srvId] of [...d.channels]) {
          if (srvId !== serverId) continue;
          if (!(await canRead(ctx, d.userId, chId))) {
            s.leave(room.channel(chId));
            d.channels.delete(chId);
            s.emit('channel.unsubscribed', { channelId: chId });
          }
        }
      }
    },

    async revalidateChannel(channelId) {
      void voice.revalidateDm(ctx, channelId).catch((err) => ctx.logs.voice.warn('revalidate_failed', { channel: channelId, ...errFields(err) }));
      const sockets = await io.in(room.channel(channelId)).fetchSockets();
      for (const s of sockets) {
        const d = dataOf(s as unknown as Socket);
        if (!(await canRead(ctx, d.userId, channelId))) {
          s.leave(room.channel(channelId));
          d.channels.delete(channelId);
          s.emit('channel.unsubscribed', { channelId });
        }
      }
    },

    disconnectSession(sid) {
      for (const s of io.sockets.sockets.values()) if (dataOf(s).sid === sid) s.disconnect(true);
    },

    async onlineUserIds(serverId) {
      const sockets = await io.in(room.server(serverId)).fetchSockets();
      return [...new Set(sockets.map((s) => dataOf(s as unknown as Socket).userId))];
    },

    async isUserActive(userId) {
      const sockets = await io.in(room.user(userId)).fetchSockets();
      return sockets.some((s) => (s.data as SocketData).visible);
    },

    async close() {
      // Close sockets only; Fastify closes the HTTP server itself afterwards.
      io.disconnectSockets(true);
      io.engine.close();
    },
  };

  async function memberServerIds(userId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ id: servers.id, suspendedAt: servers.suspendedAt })
      .from(serverMembers)
      .innerJoin(servers, eq(servers.id, serverMembers.serverId))
      .where(eq(serverMembers.userId, userId));
    return rows.filter((r) => !r.suspendedAt).map((r) => r.id);
  }

  async function announcePresence(userId: string, online: boolean, serverIds: string[]) {
    for (const id of serverIds) io.to(room.server(id)).emit('presence', { userId, online });
  }

  io.on('connection', async (socket) => {
    const d = dataOf(socket);
    socket.join(room.user(d.userId));
    if (d.isAdmin) socket.join(room.admins);
    const serverIds = await memberServerIds(d.userId);
    for (const id of serverIds) socket.join(room.server(id));
    // first socket of this user -> announce online
    const open = (await io.in(room.user(d.userId)).fetchSockets()).length;
    if (open === 1) await announcePresence(d.userId, true, serverIds);
    const since = Date.now();
    ctx.logs.realtime.info('connected', { user: d.userId, ip: peerIp(socket), transport: socket.conn.transport.name, tabs: open, servers: serverIds.length });
    socket.conn.on('upgrade', (t: { name: string }) => ctx.logs.realtime.debug('upgraded', { user: d.userId, transport: t.name }));

    // flood guard: 40 events per 10 s per socket
    socket.use((_packet, next) => {
      const now = Date.now();
      if (now > d.budget.resetAt) d.budget = { count: 0, resetAt: now + 10_000 };
      if (++d.budget.count > 40) {
        ctx.logs.security.warn('realtime_flood', { user: d.userId, ip: peerIp(socket), limit: '40 events / 10 s' });
        socket.disconnect(true);
        return;
      }
      next();
    });

    socket.on('channel.subscribe', async (payload: { channelId?: string }, ack?: (r: { ok: boolean }) => void) => {
      const channelId = String(payload?.channelId ?? '');
      if (!channelId || !(await canRead(ctx, d.userId, channelId))) {
        ctx.logs.realtime.debug('subscribe_denied', { user: d.userId, channel: channelId.slice(0, 40) });
        return ack?.({ ok: false });
      }
      const access = await channelAccess(ctx, d.userId, channelId);
      socket.join(room.channel(channelId));
      d.channels.set(channelId, access.channel.serverId);
      ack?.({ ok: true });
    });

    socket.on('visibility', (payload: { visible?: boolean }) => {
      d.visible = payload?.visible !== false;
    });

    socket.on('channel.unsubscribe', (payload: { channelId?: string }) => {
      const channelId = String(payload?.channelId ?? '');
      socket.leave(room.channel(channelId));
      d.channels.delete(channelId);
    });

    socket.on('typing', async (payload: { channelId?: string }) => {
      const channelId = String(payload?.channelId ?? '');
      if (!d.channels.has(channelId)) return; // must be subscribed (which implies read access)
      try {
        await hit(ctx.kv, `typing:${d.userId}:${channelId}`, 1, 2); // at most one event / 2 s
        const { perms } = await channelAccess(ctx, d.userId, channelId);
        if (!has(perms, Permission.SendMessages)) return;
        socket.to(room.channel(channelId)).emit('typing', { channelId, userId: d.userId });
      } catch {
        /* rate-limited or no longer allowed: ignore */
      }
    });

    socket.on('disconnect', async (reason) => {
      ctx.logs.realtime.info('disconnected', { user: d.userId, reason, seconds: Math.round((Date.now() - since) / 1000) });
      if ((await io.in(room.user(d.userId)).fetchSockets()).length === 0) {
        // re-read memberships: the user may have joined or left servers while connected
        await announcePresence(d.userId, false, await memberServerIds(d.userId).catch(() => serverIds));
      }
    });
  });

  return rt;
}
