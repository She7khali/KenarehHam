import { io as connectClient, type Socket } from 'socket.io-client';
import { TokenVerifier } from 'livekit-server-sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_EVERYONE, Permission, permsToString } from '@kenareham/shared';
import { PRESENCE_TTL_SEC } from '../services/voice';
import { Client, befriend, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let url: string;
let lounge: string; // a voice channel in Gold Hall
const sockets: Socket[] = [];


beforeAll(async () => {
  t = await makeTestApp();
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${(t.app.server.address() as { port: number }).port}`;
}, 60_000);
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  w = await makeWorld(t);
  const c = await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Lounge', type: 'voice' });
  lounge = json(c).id;
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const join = (c: Client, channelId = lounge) => c.post('/api/voice/join', { channelId });
const claims = (token: string) => new TokenVerifier('testkey', 'testsecret-testsecret-testsecret-1234').verify(token);
const here = async (c: Client, channelId = lounge) => json(await c.get(`/api/voice/rooms/${channelId}`)).participants as any[];
const serverVoice = async (c: Client) => json(await c.get(`/api/servers/${w.serverId}/voice`)).channels as Record<string, any[]>;
const setEveryone = (perms: bigint) => w.alice.req('PATCH', `/api/servers/${w.serverId}/roles/${w.everyoneId}`, { permissions: permsToString(perms) });
const state = (c: Client, extra: object = {}, channelId = lounge) => c.post('/api/voice/heartbeat', { channelId, muted: false, deafened: false, video: false, screen: false, ...extra });

function connect(c: Client): Promise<Socket> {
  const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: c.cookie! } });
  sockets.push(s);
  return new Promise((resolve, reject) => {
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}
const record = <T = any>(s: Socket, event: string): T[] => {
  const got: T[] = [];
  s.on(event, (p: T) => got.push(p));
  return got;
};

describe('joining a voice channel', () => {
  it('reports that voice is available and the room size', async () => {
    const cfg = json(await w.bob.get('/api/voice/config'));
    expect(cfg).toEqual({ enabled: true, maxParticipants: 25, shareLimit: { resolution: 'max', fps: 60 } });
  });

  it('hands out a short-lived token that carries exactly the rights of the member', async () => {
    const res = await join(w.bob);
    expect(res.statusCode).toBe(200);
    const body = json(res);
    expect(body).toMatchObject({ url: 'wss://chat.test', room: `vc:${lounge}`, channelId: lounge, canSpeak: true, canVideo: true, serverMuted: false, maxParticipants: 25 });
    const c = await claims(body.token);
    expect(c.sub).toBe(w.ids.bob);
    expect(c.name).toBe('bob');
    expect(c.video).toMatchObject({ room: `vc:${lounge}`, roomJoin: true, canSubscribe: true, canPublish: true, canPublishData: false });
    expect([...(c.video!.canPublishSources as unknown as string[])].sort()).toEqual(['camera', 'microphone', 'screen_share', 'screen_share_audio']);
    expect(c.exp! - c.nbf!).toBeLessThanOrEqual(6 * 3600 + 5);
  });

  it('requires a session', async () => {
    expect((await new Client(t).post('/api/voice/join', { channelId: lounge })).statusCode).toBe(401);
  });

  it('refuses text channels, unknown channels and non-members (404 hides what exists)', async () => {
    expect((await join(w.bob, w.generalId)).statusCode).toBe(400);
    expect((await join(w.bob, '01ZZZZZZZZZZZZZZZZZZZZZZZZ')).statusCode).toBe(404);
    const dave = await registerUser(t, w.admin, 'dave', '10.1.0.9');
    expect((await join(dave)).statusCode).toBe(404);
  });

  it('needs the Connect permission, and a channel you cannot see does not exist for you', async () => {
    await setEveryone(DEFAULT_EVERYONE & ~Permission.Connect);
    const res = await join(w.bob);
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('missing_permission');
    expect((await join(w.alice)).statusCode).toBe(200); // the owner is not limited

    await setEveryone(DEFAULT_EVERYONE & ~Permission.ViewChannel);
    expect((await join(w.carol)).statusCode).toBe(404);
  });

  it('listen-only without Speak, and no camera or screen without Video', async () => {
    await setEveryone(DEFAULT_EVERYONE & ~Permission.Speak);
    let body = json(await join(w.bob));
    expect(body.canSpeak).toBe(false);
    let c = await claims(body.token);
    expect(c.video!.canPublishSources as unknown as string[]).not.toContain('microphone');
    expect(c.video!.canPublishSources as unknown as string[]).toContain('camera');

    await setEveryone(DEFAULT_EVERYONE & ~Permission.Speak & ~Permission.Video);
    body = json(await join(w.carol));
    c = await claims(body.token);
    expect(body.canVideo).toBe(false);
    expect(c.video!.canPublish).toBe(false);
    expect(c.video!.canPublishSources).toEqual([]);
    expect(c.video!.canSubscribe).toBe(true); // can still listen and watch
  });

  it('is refused while the server is suspended', async () => {
    await w.admin.post(`/api/admin/servers/${w.serverId}/suspend`);
    expect((await join(w.bob)).statusCode).toBe(403);
  });
});

describe('who is in a room', () => {
  it('shows people to those who may see the channel, with their state', async () => {
    await join(w.bob);
    await join(w.carol);
    await state(w.bob, { muted: true, deafened: true, video: true });
    const list = await here(w.alice);
    expect(list.map((p) => p.username)).toEqual(['bob', 'carol']);
    expect(list[0]).toMatchObject({ id: w.ids.bob, muted: true, deafened: true, video: true, screen: false, serverMuted: false });
    expect(Object.keys(await serverVoice(w.alice))).toEqual([lounge]);
  });

  it('hides rooms from people who cannot see the channel', async () => {
    await join(w.bob);
    await w.alice.req('PUT', `/api/channels/${lounge}/overwrites`, { targetType: 'member', targetId: w.ids.carol, allow: '0', deny: permsToString(Permission.ViewChannel) });
    expect((await w.carol.get(`/api/voice/rooms/${lounge}`)).statusCode).toBe(404);
    expect(await serverVoice(w.carol)).toEqual({});
    expect(Object.keys(await serverVoice(w.alice))).toEqual([lounge]);
  });

  it('forgets people who leave, and people whose heartbeat stopped', async () => {
    await join(w.bob);
    await join(w.carol);
    expect((await w.bob.post('/api/voice/leave')).statusCode).toBe(204);
    expect((await here(w.alice)).map((p) => p.username)).toEqual(['carol']);
    t.advanceKv((PRESENCE_TTL_SEC + 5) * 1000);
    expect(await here(w.alice)).toEqual([]);
    expect(await serverVoice(w.alice)).toEqual({});
  });

  it('a heartbeat keeps you in the room; an unknown one is told to rejoin', async () => {
    await join(w.bob);
    t.advanceKv((PRESENCE_TTL_SEC - 10) * 1000);
    expect((await state(w.bob)).statusCode).toBe(200);
    t.advanceKv((PRESENCE_TTL_SEC - 10) * 1000);
    expect((await here(w.alice)).map((p) => p.username)).toEqual(['bob']);
    const stray = await state(w.carol);
    expect(stray.statusCode).toBe(410);
    expect(json(stray).error.code).toBe('not_in_voice');
    expect((await state(w.bob, {}, w.generalId)).statusCode).toBe(410); // wrong room
  });

  it('allows one voice session per person: joining another room leaves the first', async () => {
    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Other', type: 'voice' })).id;
    await join(w.bob);
    await join(w.bob, other);
    expect(await here(w.alice, lounge)).toEqual([]);
    expect((await here(w.alice, other)).map((p) => p.username)).toEqual(['bob']);
    expect(t.voiceAdmin.calls).toContainEqual({ op: 'disconnect', room: `vc:${lounge}`, identity: w.ids.bob });
  });

  it('caps the room size (platform setting) but lets members re-join', async () => {
    expect((await w.admin.put('/api/admin/settings', { voiceMaxParticipants: 2 })).statusCode).toBe(200);
    await join(w.bob);
    await join(w.carol);
    const full = await join(w.alice);
    expect(full.statusCode).toBe(409);
    expect(json(full).error.code).toBe('voice_full');
    expect((await join(w.bob)).statusCode).toBe(200); // already inside: refreshing the token is fine
    expect((await w.admin.put('/api/admin/settings', { voiceMaxParticipants: 1 })).statusCode).toBe(400);
    expect(json(await w.admin.get('/api/admin/settings'))).toMatchObject({ voiceMaxParticipants: 2, voiceAvailable: true });
  });

  it('screen sharing: administrators set the highest quality; the app learns it at config and at join', async () => {
    expect((await w.bob.put('/api/admin/settings', { shareMaxResolution: '720' })).statusCode).toBe(403);
    expect((await w.admin.put('/api/admin/settings', { shareMaxResolution: '8k' })).statusCode).toBe(400);
    expect((await w.admin.put('/api/admin/settings', { shareMaxFps: 120 })).statusCode).toBe(400);
    expect((await w.admin.put('/api/admin/settings', { shareMaxResolution: '1080', shareMaxFps: 30 })).statusCode).toBe(200);
    expect(json(await w.admin.get('/api/admin/settings'))).toMatchObject({ shareMaxResolution: '1080', shareMaxFps: 30 });
    expect(json(await w.bob.get('/api/voice/config')).shareLimit).toEqual({ resolution: '1080', fps: 30 });
    expect(json(await join(w.bob)).shareLimit).toEqual({ resolution: '1080', fps: 30 });
    expect((await w.admin.put('/api/admin/settings', { shareMaxResolution: 'max' })).statusCode).toBe(200);
    expect(json(await w.bob.get('/api/voice/config')).shareLimit).toEqual({ resolution: 'max', fps: 30 });
  });

  it('screen sharing: the activity page estimates what the shares make the server send', async () => {
    await join(w.bob);
    await join(w.carol);
    await join(w.alice);
    await state(w.bob, { screen: true, shareKbps: 5000 });
    await state(w.carol, { video: true, shareKbps: 9000 }); // not sharing: its number is ignored
    const a = json(await w.admin.get('/api/admin/activity')).voice;
    expect(a).toMatchObject({ rooms: 1, people: 3, screens: 1, cameras: 1, shareOutMbps: 10 }); // 5 Mbit/s to 2 viewers
    expect((await state(w.bob, { screen: true, shareKbps: 50_000 })).statusCode).toBe(400);
  });

  it('is rate limited', async () => {
    let last = 200;
    for (let i = 0; i < 35 && last === 200; i++) last = (await join(w.bob)).statusCode;
    expect(last).toBe(429);
  });
});

describe('moderation', () => {
  async function makeMod(): Promise<void> {
    const role = json(await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'Mod', permissions: permsToString(DEFAULT_EVERYONE | Permission.MuteMembers) }));
    await w.alice.put(`/api/servers/${w.serverId}/members/${w.ids.carol}/roles`, { roleIds: [role.id] });
  }

  it('lets a moderator take away and give back a microphone, which sticks across a rejoin', async () => {
    await makeMod();
    await join(w.bob);
    const res = await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: true });
    expect(res.statusCode).toBe(204);
    expect(t.voiceAdmin.calls.at(-1)).toMatchObject({ op: 'sources', room: `vc:${lounge}`, identity: w.ids.bob });
    expect(t.voiceAdmin.calls.at(-1)!.sources).not.toContain('microphone');
    expect(t.voiceAdmin.calls.at(-1)!.sources).toContain('camera');
    expect((await here(w.alice))[0]).toMatchObject({ serverMuted: true, muted: true });
    expect(json(await state(w.bob)).serverMuted).toBe(true);

    const again = json(await join(w.bob));
    expect(again.serverMuted).toBe(true);
    expect((await claims(again.token)).video!.canPublishSources as unknown as string[]).not.toContain('microphone');

    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: false })).statusCode).toBe(204);
    expect(t.voiceAdmin.calls.at(-1)!.sources).toContain('microphone');
    expect((await here(w.alice))[0].serverMuted).toBe(false);
    const audit = json(await w.admin.get('/api/admin/audit?limit=20')).items.map((e: any) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['voice.mute', 'voice.unmute']));
  });

  it('can disconnect someone', async () => {
    await makeMod();
    await join(w.bob);
    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.bob}/disconnect`)).statusCode).toBe(204);
    expect(t.voiceAdmin.calls).toContainEqual({ op: 'disconnect', room: `vc:${lounge}`, identity: w.ids.bob });
    expect(await here(w.alice)).toEqual([]);
    expect((await state(w.bob)).statusCode).toBe(410);
    expect(json(await w.admin.get('/api/admin/audit?limit=20')).items.map((e: any) => e.action)).toContain('voice.disconnect');
  });

  it('needs MuteMembers, a higher role than the target, and a target who is in the room', async () => {
    await makeMod();
    await join(w.bob);
    await join(w.carol);
    const noPerm = await w.bob.post(`/api/voice/${lounge}/participants/${w.ids.carol}/mute`, { muted: true });
    expect(noPerm.statusCode).toBe(403);
    expect(json(noPerm).error.code).toBe('missing_permission');
    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.alice}/mute`, { muted: true })).statusCode).toBe(403); // the owner
    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.carol}/mute`, { muted: true })).statusCode).toBe(400); // yourself
    await w.bob.post('/api/voice/leave');
    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: true })).statusCode).toBe(404);
    expect(t.voiceAdmin.calls.filter((c) => c.op === 'sources')).toHaveLength(0);
    // a moderator cannot moderate someone with an equal or higher role
    const second = json(await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'Peer', permissions: permsToString(DEFAULT_EVERYONE | Permission.MuteMembers) }));
    await w.alice.put(`/api/servers/${w.serverId}/members/${w.ids.bob}/roles`, { roleIds: [second.id] });
    await join(w.bob);
    expect((await w.carol.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: true })).statusCode).toBe(204); // Peer is below Mod (created later)
  });

  it('says so when LiveKit cannot be reached, and changes nothing', async () => {
    await join(w.bob);
    t.voiceAdmin.broken = true;
    const res = await w.alice.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: true });
    expect(res.statusCode).toBe(503);
    expect(json(res).error.code).toBe('voice_unavailable');
    expect((await here(w.alice))[0].serverMuted).toBe(false);
    expect((await w.alice.post(`/api/voice/${lounge}/participants/${w.ids.bob}/disconnect`)).statusCode).toBe(503);
    expect((await here(w.alice)).map((p) => p.username)).toEqual(['bob']);
  });
});

describe('losing access while connected', () => {
  it('removes people who lose Connect and downgrades people who lose Speak or Video', async () => {
    await join(w.bob);
    await join(w.carol);
    await setEveryone(DEFAULT_EVERYONE & ~Permission.Speak);
    await sleep(100);
    const downgrade = t.voiceAdmin.calls.filter((c) => c.op === 'sources');
    expect(downgrade.map((c) => c.identity).sort()).toEqual([w.ids.bob, w.ids.carol].sort());
    expect(downgrade.every((c) => !c.sources!.includes('microphone') && c.sources!.includes('camera'))).toBe(true);
    expect(await here(w.alice)).toHaveLength(2);

    await setEveryone(DEFAULT_EVERYONE & ~Permission.Connect);
    await sleep(100);
    expect(await here(w.alice)).toEqual([]);
    expect(t.voiceAdmin.calls.filter((c) => c.op === 'disconnect').map((c) => c.identity).sort()).toEqual([w.ids.bob, w.ids.carol].sort());
  });

  it('drops a member who is kicked, banned, or leaves the server', async () => {
    await join(w.bob);
    await join(w.carol);
    await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`);
    await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/ban`, { reason: 'x' });
    await sleep(150);
    expect(await here(w.alice)).toEqual([]);
    expect(t.voiceAdmin.calls.filter((c) => c.op === 'disconnect')).toHaveLength(2);
  });

  it('empties a deleted channel and a deleted or suspended server', async () => {
    await join(w.bob);
    await w.alice.del(`/api/channels/${lounge}`);
    await sleep(100);
    expect(t.voiceAdmin.calls).toContainEqual({ op: 'disconnect', room: `vc:${lounge}`, identity: w.ids.bob });
    expect((await state(w.bob)).statusCode).toBe(410);

    const second = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Again', type: 'voice' })).id;
    await join(w.carol, second);
    await w.admin.post(`/api/admin/servers/${w.serverId}/suspend`);
    await sleep(100);
    expect((await state(w.carol, {}, second)).statusCode).toBe(410);
    expect(t.voiceAdmin.calls.filter((c) => c.op === 'disconnect' && c.room === `vc:${second}`)).toHaveLength(1);
  });
});

describe('direct-message calls', () => {
  async function friendsDm() {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await befriend(w.alice, w.ids.alice, w.carol, w.ids.carol);
    return json(await w.alice.post('/api/dms', { userId: w.ids.bob }));
  }

  it('lets the two people join a call, rings the other once, and keeps strangers out', async () => {
    const dm = await friendsDm();
    const bobSocket = await connect(w.bob);
    const rings = record(bobSocket, 'call.incoming');
    const changes = record(bobSocket, 'call.changed');
    const res = await join(w.alice, dm.id);
    expect(res.statusCode).toBe(200);
    expect(json(res).room).toBe(`dm:${dm.id}`);
    await sleep(150);
    expect(rings).toEqual([{ channelId: dm.id, from: { id: w.ids.alice, displayName: 'alice', username: 'alice' } }]);
    expect(changes.length).toBeGreaterThanOrEqual(1);

    expect((await join(w.bob, dm.id)).statusCode).toBe(200);
    await sleep(100);
    expect(rings).toHaveLength(1); // joining a call in progress does not ring again
    expect((await here(w.alice, dm.id)).map((p) => p.username)).toEqual(['alice', 'bob']);
    expect((await join(w.carol, dm.id)).statusCode).toBe(404);
    expect((await w.carol.get(`/api/voice/rooms/${dm.id}`)).statusCode).toBe(404);
  });

  it('rings everyone else in a group conversation', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await befriend(w.alice, w.ids.alice, w.carol, w.ids.carol);
    const g = json(await w.alice.post('/api/dms', { memberIds: [w.ids.bob, w.ids.carol] }));
    const b = record(await connect(w.bob), 'call.incoming');
    const c = record(await connect(w.carol), 'call.incoming');
    await join(w.alice, g.id);
    await sleep(150);
    expect(b).toHaveLength(1);
    expect(c).toHaveLength(1);
  });

  it('ends a 1:1 call when either person blocks the other', async () => {
    const dm = await friendsDm();
    await join(w.alice, dm.id);
    await join(w.bob, dm.id);
    await w.bob.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    await sleep(100);
    expect(await here(w.alice, dm.id)).toEqual([]);
    expect(t.voiceAdmin.calls.filter((c) => c.op === 'disconnect')).toHaveLength(2); // both lose the 1:1 call
  });

  it('drops someone who is removed from a group conversation', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await befriend(w.alice, w.ids.alice, w.carol, w.ids.carol);
    const g = json(await w.alice.post('/api/dms', { memberIds: [w.ids.bob, w.ids.carol] }));
    await join(w.bob, g.id);
    await join(w.carol, g.id);
    await w.alice.del(`/api/dms/${g.id}/participants/${w.ids.carol}`);
    await sleep(150);
    expect((await here(w.alice, g.id)).map((p) => p.username)).toEqual(['bob']);
    expect(t.voiceAdmin.calls).toContainEqual({ op: 'disconnect', room: `dm:${g.id}`, identity: w.ids.carol });
    expect((await join(w.carol, g.id)).statusCode).toBe(404);
  });
});

describe('live updates and availability', () => {
  it('tells server members that a voice channel changed, without saying who', async () => {
    const aliceSocket = await connect(w.alice);
    const outsider = await registerUser(t, w.admin, 'dave', '10.1.0.9');
    const daveSocket = await connect(outsider);
    const mine = record(aliceSocket, 'voice.changed');
    const theirs = record(daveSocket, 'voice.changed');
    await join(w.bob);
    await state(w.bob, { muted: true });
    await sleep(150);
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect(mine.every((e) => Object.keys(e).join() === 'channelId' && e.channelId === lounge)).toBe(true);
    expect(theirs).toHaveLength(0);
  });

  it('says voice is unavailable when no LiveKit server is configured', async () => {
    const lk = t.rt.ctx.config.livekit;
    const admin = t.rt.ctx.voiceAdmin;
    (t.rt.ctx.config as any).livekit = undefined;
    t.rt.ctx.voiceAdmin = null;
    try {
      expect(json(await w.bob.get('/api/voice/config')).enabled).toBe(false);
      const res = await join(w.bob);
      expect(res.statusCode).toBe(503);
      expect(json(res).error.code).toBe('voice_unavailable');
      expect(json(await w.admin.get('/api/admin/settings')).voiceAvailable).toBe(false);
    } finally {
      (t.rt.ctx.config as any).livekit = lk;
      t.rt.ctx.voiceAdmin = admin;
    }
  });
});

describe('voice log', () => {
  const voiceLines = () => t.lines.filter((l) => l.category === 'voice').map((l) => l.line);

  it('writes joins, leaves (with the reason) and heartbeats that were turned away', async () => {
    await join(w.bob);
    expect(voiceLines().some((l) => l.includes('voice.join') && l.includes(`user=${w.ids.bob}`) && l.includes(`room=vc:${lounge}`) && l.includes('people_before=0'))).toBe(true);
    await w.bob.post('/api/voice/leave');
    expect(voiceLines().some((l) => l.includes('voice.leave') && l.includes('why=left'))).toBe(true);
    await state(w.carol);
    expect(voiceLines().some((l) => l.includes('voice.heartbeat_rejected') && l.includes(`user=${w.ids.carol}`))).toBe(true);
  });

  it('writes why a person disappeared when the heartbeat stopped, and when LiveKit failed', async () => {
    await join(w.bob);
    t.advanceKv((PRESENCE_TTL_SEC + 5) * 1000);
    await here(w.alice);
    expect(voiceLines().some((l) => l.includes('voice.expired') && l.includes(`user=${w.ids.bob}`))).toBe(true);

    await join(w.bob);
    t.voiceAdmin.broken = true;
    await w.alice.post(`/api/voice/${lounge}/participants/${w.ids.bob}/mute`, { muted: true });
    expect(voiceLines().some((l) => l.includes('voice.livekit_failed') && l.includes('op=server_mute') && l.includes('err="livekit unreachable"'))).toBe(true);
  });
});
