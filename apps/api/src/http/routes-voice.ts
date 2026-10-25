import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import * as voice from '../services/voice';
import { makeGuards } from './guards';

const id = z.string().min(1).max(40);
const sid = z.object({ id });
const stateBody = z.object({
  muted: z.boolean().default(false),
  deafened: z.boolean().default(false),
  video: z.boolean().default(false),
  screen: z.boolean().default(false),
  shareKbps: z.number().int().min(0).max(20_000).default(0),
});

export function voiceRoutes(ctx: AppContext) {
  const { requireAuth } = makeGuards(ctx);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireAuth);

    app.get('/voice/config', async () => ({ enabled: voice.voiceEnabled(ctx), maxParticipants: await voice.maxParticipants(ctx), shareLimit: await voice.shareLimit(ctx) }));

    /** Join a voice channel or a direct-message call: returns a short-lived LiveKit token. */
    app.post('/voice/join', async (req) => {
      const body = z.object({ channelId: id }).parse(req.body);
      return voice.joinVoice(ctx, req.auth!.user, body.channelId);
    });
    app.post('/voice/heartbeat', async (req) => {
      const body = stateBody.extend({ channelId: id }).parse(req.body);
      return voice.heartbeat(ctx, req.auth!.user.id, body.channelId, { muted: body.muted, deafened: body.deafened, video: body.video, screen: body.screen, shareKbps: body.shareKbps }); // only counted while `screen` is on (liveRoomStats)
    });
    app.post('/voice/leave', async (req, reply) => {
      await voice.leaveVoice(ctx, req.auth!.user.id);
      return reply.code(204).send();
    });

    /** Who is in this voice channel or conversation call. */
    app.get('/voice/rooms/:id', async (req) => voice.roomParticipants(ctx, req.auth!.user.id, sid.parse(req.params).id));
    app.get('/servers/:id/voice', async (req) => ({ channels: await voice.serverVoice(ctx, req.auth!.user.id, sid.parse(req.params).id) }));

    // moderation (MuteMembers, and you must outrank the target)
    const target = z.object({ id, userId: id });
    app.post('/voice/:id/participants/:userId/mute', async (req, reply) => {
      const p = target.parse(req.params);
      const body = z.object({ muted: z.boolean() }).parse(req.body);
      await voice.setServerMute(ctx, req.auth!.user, p.id, p.userId, body.muted);
      return reply.code(204).send();
    });
    app.post('/voice/:id/participants/:userId/disconnect', async (req, reply) => {
      const p = target.parse(req.params);
      await voice.disconnectMember(ctx, req.auth!.user, p.id, p.userId);
      return reply.code(204).send();
    });
  };
}
