import { AccessToken } from 'livekit-server-sdk';
import { and, eq, inArray } from 'drizzle-orm';
import { Permission, has } from '@kenareham/shared';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { channels, users, type User } from '../db/schema';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { sourceEnum, type PublishSource } from '../livekit';
import { errFields } from '../logging';
import { hit } from '../security/rate-limit';
import { channelAccess, channelPermsFor, highestPosition, isDmType, loadEffectiveOverwrites, loadMember, requireMember, requirePerm } from './access';
import { getSetting } from './common';
import * as push from './push';
import { assertDmWritable, participantIds } from './dms';

export const DEFAULT_MAX_PARTICIPANTS = 25;
export const MAX_PARTICIPANTS_LIMIT = 100;
/** A participant disappears this long after their last heartbeat (clients send one every 20 s). */
export const PRESENCE_TTL_SEC = 45;
const TOKEN_TTL = '6h';
const SERVER_MUTE_TTL_SEC = 12 * 3600;

const unavailable = () => new HttpError(503, 'voice_unavailable', 'Voice and video are not available on this server.');

/** What a client reports about itself (shown to the others). */
export interface VoiceState {
  muted: boolean;
  deafened: boolean;
  video: boolean;
  screen: boolean;
  /** what the person's screen share sends, as their app chose it (kbit/s; 0 when not sharing); for the bandwidth estimate */
  shareKbps?: number;
}

/** The most a screen share may use, set by the platform administrators (the app offers nothing above it). */
export interface ShareLimit {
  resolution: '720' | '1080' | '1440' | 'max';
  fps: number;
}
export const SHARE_RESOLUTIONS = ['720', '1080', '1440', 'max'] as const;
export const SHARE_FPS = [5, 15, 24, 30, 60] as const;

export async function shareLimit(ctx: AppContext): Promise<ShareLimit> {
  // stored as a number (picture height; 0 = no limit): a numeric-looking text would come back from JSON as a number
  const r = String(await getSetting<number>(ctx.db, 'share_max_resolution', 0));
  const f = await getSetting<number>(ctx.db, 'share_max_fps', 60);
  return {
    resolution: (SHARE_RESOLUTIONS as readonly string[]).includes(r) ? (r as ShareLimit['resolution']) : 'max',
    fps: (SHARE_FPS as readonly number[]).includes(f) ? f : 60,
  };
}

interface Presence extends VoiceState {
  room: string;
  channelId: string;
  serverId: string | null;
  joinedAt: number;
  /** a moderator took away the microphone */
  serverMuted: boolean;
  canSpeak: boolean;
  canVideo: boolean;
}

export interface VoiceParticipant extends VoiceState {
  id: string;
  username: string;
  displayName: string;
  serverMuted: boolean;
  joinedAt: number;
}

export interface JoinResult {
  shareLimit: ShareLimit;
  token: string;
  url: string;
  room: string;
  channelId: string;
  canSpeak: boolean;
  canVideo: boolean;
  serverMuted: boolean;
  maxParticipants: number;
}

const roomOf = (type: string, channelId: string) => (isDmType(type) ? `dm:${channelId}` : `vc:${channelId}`);
const presenceKey = (userId: string) => `voice:u:${userId}`;
const roomKey = (room: string) => `voice:r:${room}`;
const ROOM_INDEX = 'voice:rooms';
const muteKey = (room: string, userId: string) => `voice:smute:${room}:${userId}`;

export const voiceEnabled = (ctx: AppContext): boolean => !!ctx.config.livekit && !!ctx.voiceAdmin;

export async function maxParticipants(ctx: AppContext): Promise<number> {
  const n = await getSetting<number>(ctx.db, 'voice_max_participants', DEFAULT_MAX_PARTICIPANTS);
  return Math.min(Math.max(Math.floor(n), 2), MAX_PARTICIPANTS_LIMIT);
}

// ---------------------------------------------------------------------------
// who may enter, and with which rights
// ---------------------------------------------------------------------------

interface VoiceAccess {
  room: string;
  channelId: string;
  serverId: string | null;
  canSpeak: boolean;
  canVideo: boolean;
}

/** Rights to join a voice channel or a direct-message call. Hidden channels and strangers get 404, like everywhere else. */
async function voiceAccess(ctx: AppContext, userId: string, channelId: string): Promise<VoiceAccess> {
  const access = await channelAccess(ctx, userId, channelId);
  const { channel } = access;
  if (isDmType(channel.type)) {
    await assertDmWritable(ctx, userId, access); // 1:1 blocked either way, or the other person is disabled
    return { room: roomOf(channel.type, channel.id), channelId: channel.id, serverId: null, canSpeak: true, canVideo: true };
  }
  if (channel.type !== 'voice') throw badRequest('not_a_voice_channel', 'This is not a voice channel.');
  requirePerm(access.perms, Permission.Connect);
  return {
    room: roomOf(channel.type, channel.id),
    channelId: channel.id,
    serverId: channel.serverId,
    canSpeak: has(access.perms, Permission.Speak),
    canVideo: has(access.perms, Permission.Video),
  };
}

/** Which sources this person may publish: the microphone needs Speak (and no moderator mute), camera and screen need Video. */
function sourcesFor(canSpeak: boolean, canVideo: boolean, serverMuted: boolean): PublishSource[] {
  return [...(canSpeak && !serverMuted ? (['microphone'] as const) : []), ...(canVideo ? (['camera', 'screen_share', 'screen_share_audio'] as const) : [])];
}

// ---------------------------------------------------------------------------
// presence (who is in which room)
// ---------------------------------------------------------------------------

async function getPresence(ctx: AppContext, userId: string): Promise<Presence | null> {
  const raw = await ctx.kv.get(presenceKey(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Presence;
  } catch {
    return null;
  }
}

const savePresence = (ctx: AppContext, userId: string, p: Presence) => ctx.kv.set(presenceKey(userId), JSON.stringify(p), PRESENCE_TTL_SEC);

/** Tell the people who can see this room that something changed (they re-read the list, which is filtered per viewer). */
async function announce(ctx: AppContext, p: Pick<Presence, 'serverId' | 'channelId'>): Promise<void> {
  if (p.serverId) {
    ctx.rt.toServer(p.serverId, 'voice.changed', { channelId: p.channelId });
    return;
  }
  for (const id of await participantIds(ctx, p.channelId)) ctx.rt.toUser(id, 'call.changed', { channelId: p.channelId });
}

interface Member {
  id: string;
  p: Presence;
}

/** Live members of a room. Entries whose heartbeat stopped are dropped (and everyone is told). */
async function members(ctx: AppContext, room: string): Promise<Member[]> {
  const ids = await ctx.kv.smembers(roomKey(room));
  const out: Member[] = [];
  let pruned: Pick<Presence, 'serverId' | 'channelId'> | null = null;
  for (const id of ids) {
    const p = await getPresence(ctx, id);
    if (p && p.room === room) out.push({ id, p });
    else {
      await ctx.kv.srem(roomKey(room), id);
      ctx.logs.voice.info('expired', { user: id, room, why: 'no heartbeat for 45 s (tab closed, network lost or phone asleep)' });
      pruned = pruned ?? { serverId: p?.serverId ?? null, channelId: room.slice(room.indexOf(':') + 1) };
    }
  }
  if (pruned) {
    // find where to announce: from a live member, or from the channel row
    const sample = out[0]?.p;
    const channelId = room.slice(room.indexOf(':') + 1);
    const [c] = sample ? [] : await ctx.db.select({ serverId: channels.serverId }).from(channels).where(eq(channels.id, channelId));
    await announce(ctx, { channelId, serverId: sample ? sample.serverId : (c?.serverId ?? null) });
  }
  return out;
}

async function participantsOf(ctx: AppContext, list: Member[]): Promise<VoiceParticipant[]> {
  if (list.length === 0) return [];
  const rows = await ctx.db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, list.map((m) => m.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return list
    .map((m) => {
      const u = byId.get(m.id);
      return u
        ? { id: u.id, username: u.username, displayName: u.displayName, muted: m.p.muted, deafened: m.p.deafened, video: m.p.video, screen: m.p.screen, serverMuted: m.p.serverMuted, joinedAt: m.p.joinedAt }
        : null;
    })
    .filter((x): x is VoiceParticipant => !!x)
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

async function dropPresence(ctx: AppContext, userId: string, p: Presence, opts: { disconnect: boolean; why: string }): Promise<void> {
  await ctx.kv.srem(roomKey(p.room), userId);
  await ctx.kv.del(presenceKey(userId));
  ctx.logs.voice.info('leave', { user: userId, room: p.room, why: opts.why, seconds: Math.round((ctx.now() - p.joinedAt) / 1000) });
  if (opts.disconnect && ctx.voiceAdmin) await ctx.voiceAdmin.disconnect(p.room, userId).catch((err) => ctx.logs.voice.warn('livekit_failed', { op: 'disconnect', room: p.room, user: userId, ...errFields(err) }));
  await announce(ctx, p);
}

// ---------------------------------------------------------------------------
// join / heartbeat / leave
// ---------------------------------------------------------------------------

export async function joinVoice(ctx: AppContext, user: User, channelId: string): Promise<JoinResult> {
  const lk = ctx.config.livekit;
  if (!lk || !ctx.voiceAdmin) {
    ctx.logs.voice.warn('join_refused', { user: user.id, why: 'voice is not configured (LIVEKIT_* secrets missing)' });
    throw unavailable();
  }
  await hit(ctx.kv, `voice-join:${user.id}`, 30, 60); // 30 joins / minute
  const acc = await voiceAccess(ctx, user.id, channelId);
  const max = await maxParticipants(ctx);
  const live = await members(ctx, acc.room);
  const already = live.some((m) => m.id === user.id);
  if (!already && live.length >= max) throw conflict('voice_full', `This room is full (${max} people).`);

  // one voice session per person: joining here leaves the old room
  const prev = await getPresence(ctx, user.id);
  if (prev && prev.room !== acc.room) await dropPresence(ctx, user.id, prev, { disconnect: true, why: 'joined another room' });

  const serverMuted = (await ctx.kv.get(muteKey(acc.room, user.id))) === '1';
  const sources = sourcesFor(acc.canSpeak, acc.canVideo, serverMuted);
  const token = new AccessToken(lk.apiKey, lk.apiSecret, { identity: user.id, name: user.displayName, ttl: TOKEN_TTL });
  token.addGrant({
    room: acc.room,
    roomJoin: true,
    canSubscribe: true,
    canPublish: sources.length > 0,
    canPublishData: false,
    canPublishSources: sources.map(sourceEnum),
  });
  const jwt = await token.toJwt();

  const presence: Presence = {
    room: acc.room,
    channelId: acc.channelId,
    serverId: acc.serverId,
    joinedAt: already ? (live.find((m) => m.id === user.id)!.p.joinedAt) : ctx.now(),
    muted: false,
    deafened: false,
    video: false,
    screen: false,
    serverMuted,
    canSpeak: acc.canSpeak,
    canVideo: acc.canVideo,
  };
  await savePresence(ctx, user.id, presence);
  await ctx.kv.sadd(roomKey(acc.room), user.id);
  await ctx.kv.sadd(ROOM_INDEX, acc.room); // lets the admin overview count live rooms without scanning

  if (!acc.serverId && !already && live.length === 0) await ring(ctx, user, acc.channelId);
  await announce(ctx, presence);
  ctx.logs.voice.info('join', {
    user: user.id,
    room: acc.room,
    people_before: live.length,
    rejoin: already,
    can_speak: acc.canSpeak,
    can_video: acc.canVideo,
    server_muted: serverMuted,
    livekit_url: lk.url,
  });
  return { token: jwt, url: lk.url, room: acc.room, channelId: acc.channelId, canSpeak: acc.canSpeak, canVideo: acc.canVideo, serverMuted, maxParticipants: max, shareLimit: await shareLimit(ctx) };
}

/** Starting a call in an empty conversation rings everyone else in it. */
async function ring(ctx: AppContext, caller: User, channelId: string): Promise<void> {
  try {
    await hit(ctx.kv, `call-ring:${caller.id}`, 10, 60);
  } catch {
    return; // too many calls: still join, just do not ring
  }
  const others = (await participantIds(ctx, channelId)).filter((id) => id !== caller.id);
  for (const id of others) ctx.rt.toUser(id, 'call.incoming', { channelId, from: { id: caller.id, displayName: caller.displayName, username: caller.username } });
  push.notify(ctx, others, 'call', `/dm/${channelId}`);
}

/** Sent by the client every ~20 s while connected; also carries mute / deafen / camera / screen state. */
export async function heartbeat(ctx: AppContext, userId: string, channelId: string, state: VoiceState): Promise<{ serverMuted: boolean; canSpeak: boolean; canVideo: boolean }> {
  await hit(ctx.kv, `voice-hb:${userId}`, 20, 60);
  const p = await getPresence(ctx, userId);
  if (!p || p.channelId !== channelId) {
    ctx.logs.voice.info('heartbeat_rejected', { user: userId, room_wanted: channelId, in_room: p?.channelId ?? 'none' });
    throw new HttpError(410, 'not_in_voice', 'You are not in this room any more. Join again.');
  }
  // the bitrate is not shown to anybody in the room, so a change of it alone is not announced
  const changed = p.muted !== state.muted || p.deafened !== state.deafened || p.video !== state.video || p.screen !== state.screen;
  const next: Presence = { ...p, ...state };
  await savePresence(ctx, userId, next);
  await ctx.kv.sadd(roomKey(p.room), userId); // heals the set if it expired
  if (changed) await announce(ctx, next);
  return { serverMuted: next.serverMuted, canSpeak: next.canSpeak, canVideo: next.canVideo };
}

export async function leaveVoice(ctx: AppContext, userId: string): Promise<void> {
  const p = await getPresence(ctx, userId);
  if (p) await dropPresence(ctx, userId, p, { disconnect: false, why: 'left' }); // the client closes its own connection
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

/** Who is in one room you may see (a voice channel you can view, or a conversation you are in). */
export async function roomParticipants(ctx: AppContext, userId: string, channelId: string): Promise<{ participants: VoiceParticipant[]; maxParticipants: number }> {
  const access = await channelAccess(ctx, userId, channelId);
  if (!isDmType(access.channel.type) && access.channel.type !== 'voice') throw badRequest('not_a_voice_channel', 'This is not a voice channel.');
  const list = await members(ctx, roomOf(access.channel.type, channelId));
  return { participants: await participantsOf(ctx, list), maxParticipants: await maxParticipants(ctx) };
}

/** Everyone currently in the voice channels of a server that you can see. */
export async function serverVoice(ctx: AppContext, userId: string, serverId: string): Promise<Record<string, VoiceParticipant[]>> {
  const m = await requireMember(ctx, serverId, userId);
  const voice = (await ctx.db.select().from(channels).where(and(eq(channels.serverId, serverId), eq(channels.type, 'voice'))));
  const overwrites = await loadEffectiveOverwrites(ctx, voice);
  const out: Record<string, VoiceParticipant[]> = {};
  for (const c of voice) {
    if (!has(channelPermsFor(m, overwrites.get(c.id) ?? []), Permission.ViewChannel)) continue;
    const people = await participantsOf(ctx, await members(ctx, roomOf('voice', c.id)));
    if (people.length) out[c.id] = people;
  }
  return out;
}

// ---------------------------------------------------------------------------
// moderation
// ---------------------------------------------------------------------------

async function moderationTarget(ctx: AppContext, actorId: string, channelId: string, targetId: string) {
  const access = await channelAccess(ctx, actorId, channelId);
  if (access.channel.type !== 'voice' || !access.m || !access.channel.serverId) throw badRequest('not_a_voice_channel', 'Only server voice channels can be moderated.');
  requirePerm(access.perms, Permission.MuteMembers);
  if (targetId === actorId) throw badRequest('cannot_target_self', 'Use your own controls for that.');
  const target = await loadMember(ctx, access.channel.serverId, targetId);
  if (!target) throw notFound('member_not_found');
  if (target.isOwner) throw forbidden('cannot_target_owner', 'The server owner cannot be moderated.');
  if (!(highestPosition(access.m) > highestPosition(target))) throw forbidden('target_outranks', 'You can only moderate people below your highest role.');
  const room = roomOf('voice', channelId);
  const p = await getPresence(ctx, targetId);
  if (!p || p.room !== room) throw notFound('not_in_voice', 'That person is not in this channel.');
  return { access, room, p };
}

async function admin(ctx: AppContext) {
  if (!ctx.voiceAdmin) throw unavailable();
  return ctx.voiceAdmin;
}

/** Take away (or give back) someone's microphone. They cannot unmute themselves while it is taken. */
export async function setServerMute(ctx: AppContext, actor: User, channelId: string, targetId: string, muted: boolean): Promise<void> {
  const { room, p } = await moderationTarget(ctx, actor.id, channelId, targetId);
  const lk = await admin(ctx);
  try {
    await lk.setPublishSources(room, targetId, sourcesFor(p.canSpeak, p.canVideo, muted));
  } catch (err) {
    ctx.logs.voice.error('livekit_failed', { op: 'server_mute', room, target: targetId, ...errFields(err) });
    throw unavailable();
  }
  if (muted) await ctx.kv.set(muteKey(room, targetId), '1', SERVER_MUTE_TTL_SEC);
  else await ctx.kv.del(muteKey(room, targetId));
  const next: Presence = { ...p, serverMuted: muted, muted: muted ? true : p.muted };
  await savePresence(ctx, targetId, next);
  await writeAudit(ctx.db, { actorId: actor.id, action: muted ? 'voice.mute' : 'voice.unmute', targetType: 'user', targetId, meta: { channelId } }, new Date(ctx.now()));
  await announce(ctx, next);
}

export async function disconnectMember(ctx: AppContext, actor: User, channelId: string, targetId: string): Promise<void> {
  const { p } = await moderationTarget(ctx, actor.id, channelId, targetId);
  const lk = await admin(ctx);
  try {
    await lk.disconnect(p.room, targetId);
  } catch (err) {
    ctx.logs.voice.error('livekit_failed', { op: 'disconnect', room: p.room, target: targetId, ...errFields(err) });
    throw unavailable();
  }
  await dropPresence(ctx, targetId, p, { disconnect: false, why: 'disconnected by a moderator' });
  await writeAudit(ctx.db, { actorId: actor.id, action: 'voice.disconnect', targetType: 'user', targetId, meta: { channelId } }, new Date(ctx.now()));
}

// ---------------------------------------------------------------------------
// revocation: keep rooms in line with permissions
// ---------------------------------------------------------------------------

/** Re-check everyone in a room: remove people who may no longer be there, and update what the others may publish. */
export async function revalidateRoom(ctx: AppContext, room: string): Promise<void> {
  const channelId = room.slice(room.indexOf(':') + 1);
  for (const m of await members(ctx, room)) {
    try {
      const acc = await voiceAccess(ctx, m.id, channelId);
      if (acc.canSpeak !== m.p.canSpeak || acc.canVideo !== m.p.canVideo) {
        const next: Presence = { ...m.p, canSpeak: acc.canSpeak, canVideo: acc.canVideo };
        await savePresence(ctx, m.id, next);
        await ctx.voiceAdmin?.setPublishSources(room, m.id, sourcesFor(acc.canSpeak, acc.canVideo, m.p.serverMuted)).catch((err) => ctx.logs.voice.warn('livekit_failed', { op: 'update_sources', room, user: m.id, ...errFields(err) }));
      }
    } catch {
      await dropPresence(ctx, m.id, m.p, { disconnect: true, why: 'lost access' });
    }
  }
}

/** Called after roles, overwrites, bans or suspensions changed in a server. */
export async function revalidateServer(ctx: AppContext, serverId: string): Promise<void> {
  if (!voiceEnabled(ctx)) return;
  const voice = await ctx.db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), eq(channels.type, 'voice')));
  for (const c of voice) await revalidateRoom(ctx, roomOf('voice', c.id));
}

/** Called when a conversation's people changed or a block was made. */
export async function revalidateDm(ctx: AppContext, channelId: string): Promise<void> {
  if (!voiceEnabled(ctx)) return;
  const [c] = await ctx.db.select({ type: channels.type }).from(channels).where(eq(channels.id, channelId));
  await revalidateRoom(ctx, roomOf(c?.type ?? 'dm', channelId));
}

/** Channels or a server were deleted: empty their rooms. */
export async function closeChannels(ctx: AppContext, channelIds: string[], kind: 'voice' | 'dm' = 'voice'): Promise<void> {
  if (!voiceEnabled(ctx)) return;
  for (const id of channelIds) {
    const room = roomOf(kind, id);
    for (const m of await members(ctx, room)) await dropPresence(ctx, m.id, m.p, { disconnect: true, why: 'channel or conversation removed' });
  }
}

/** Rooms that have someone in them right now (for the admin overview). Rooms that emptied are dropped from the index. */
/**
 * Live call figures for the administrators. `shareOutMbps` estimates what screen shares make the server send: each
 * sharer's bitrate (as their app reports it) times the number of other people in that room. Cameras and voices are
 * not counted (they adapt per viewer and are small next to a film).
 */
export async function liveRoomStats(ctx: AppContext): Promise<{ rooms: number; people: number; calls: number; screens: number; cameras: number; shareOutMbps: number }> {
  let rooms = 0;
  let people = 0;
  let calls = 0;
  let screens = 0;
  let cameras = 0;
  let outKbps = 0;
  for (const room of await ctx.kv.smembers(ROOM_INDEX)) {
    const live = await members(ctx, room);
    if (live.length === 0) {
      await ctx.kv.srem(ROOM_INDEX, room);
      continue;
    }
    rooms++;
    people += live.length;
    if (room.startsWith('dm:')) calls++;
    for (const m of live) {
      if (m.p.video) cameras++;
      if (!m.p.screen) continue;
      screens++;
      outKbps += (m.p.shareKbps ?? 0) * (live.length - 1);
    }
  }
  return { rooms, people, calls, screens, cameras, shareOutMbps: Math.round(outKbps / 100) / 10 };
}
