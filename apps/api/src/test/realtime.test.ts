import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Client, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let url: string;
const open: Socket[] = [];

beforeAll(async () => {
  t = await makeTestApp();
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address() as { port: number };
  url = `http://127.0.0.1:${addr.port}`;
}, 60_000);
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  w = await makeWorld(t);
});
afterEach(() => {
  while (open.length) open.pop()!.disconnect();
});

const P = (...f: bigint[]) => permsToString(f.reduce((a, b) => a | b, 0n));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function connect(c: Client | string | undefined, headers: Record<string, string> = {}): Promise<Socket> {
  const cookie = typeof c === 'string' ? c : c?.cookie;
  const s = connectClient(url, {
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { ...(cookie ? { cookie } : {}), ...headers },
  });
  open.push(s);
  return new Promise((resolve, reject) => {
    s.once('connect', () => resolve(s));
    s.once('connect_error', (e) => reject(e));
  });
}

/** Record every occurrence of an event. */
function record<T = any>(s: Socket, event: string): T[] {
  const got: T[] = [];
  s.on(event, (p: T) => got.push(p));
  return got;
}

const subscribe = (s: Socket, channelId: string): Promise<{ ok: boolean }> => s.timeout(2000).emitWithAck('channel.subscribe', { channelId });
const post = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content });

describe('connection security', () => {
  it('refuses sockets without a valid session', async () => {
    await expect(connect(undefined)).rejects.toThrow(/unauthorized/);
    await expect(connect('kn_session=bogus.token')).rejects.toThrow(/unauthorized/);
  });

  it('refuses cross-site WebSocket upgrades (foreign Origin)', async () => {
    await expect(connect(w.bob, { origin: 'https://evil.example' })).rejects.toThrow();
    await expect(connect(w.bob, { origin: 'http://localhost:5173' })).resolves.toBeDefined();
  });

  it('refuses disabled accounts', async () => {
    await w.admin.post(`/api/admin/users/${w.ids.bob}/disable`);
    await expect(connect(w.bob)).rejects.toThrow(/unauthorized/);
  });

  it('drops live sockets the moment their session is revoked', async () => {
    const s = await connect(w.bob);
    const closed = new Promise((r) => s.once('disconnect', r));
    await w.admin.post(`/api/admin/users/${w.ids.bob}/logout`);
    await closed;
    expect(s.connected).toBe(false);
  });
});

describe('channel subscriptions and message events', () => {
  it('delivers new, edited and deleted messages only to subscribed, authorized sockets', async () => {
    const bob = await connect(w.bob);
    const carol = await connect(w.carol);
    const dave = await connect(await registerUser(t, w.admin, 'dave', '10.8.0.1'));
    expect((await subscribe(bob, w.generalId)).ok).toBe(true);
    expect((await subscribe(dave, w.generalId)).ok).toBe(false); // not a member
    // carol never subscribes
    const bobNew = record(bob, 'message.new');
    const bobUpd = record(bob, 'message.update');
    const bobDel = record(bob, 'message.delete');
    const carolNew = record(carol, 'message.new');
    const daveNew = record(dave, 'message.new');

    const sent = json(await post(w.alice, 'hello gold'));
    await w.alice.req('PATCH', `/api/messages/${sent.id}`, { content: 'hello gold!' });
    await w.alice.del(`/api/messages/${sent.id}`);
    await sleep(200);

    expect(bobNew).toHaveLength(1);
    expect(bobNew[0]).toMatchObject({ id: sent.id, content: 'hello gold', author: { username: 'alice' } });
    expect(bobUpd[0]).toMatchObject({ content: 'hello gold!' });
    expect(bobDel[0]).toEqual({ id: sent.id, channelId: w.generalId, threadId: null });
    expect(carolNew).toHaveLength(0);
    expect(daveNew).toHaveLength(0);
  });

  it("cannot subscribe to a channel you cannot see, or to a voice channel", async () => {
    const secret = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Vault', type: 'text' })).id;
    await w.alice.req('PUT', `/api/channels/${secret}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    const voice = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Lounge', type: 'voice' })).id;
    const bob = await connect(w.bob);
    expect((await subscribe(bob, secret)).ok).toBe(false);
    expect((await subscribe(bob, voice)).ok).toBe(false);
    expect((await subscribe(bob, 'nope')).ok).toBe(false);
  });

  it('stops delivering when access is revoked by an overwrite, a role change or a kick', async () => {
    const bob = await connect(w.bob);
    const carol = await connect(w.carol);
    await subscribe(bob, w.generalId);
    await subscribe(carol, w.generalId);
    const bobNew = record(bob, 'message.new');
    const carolNew = record(carol, 'message.new');
    const bobGone = record(bob, 'channel.unsubscribed');

    await post(w.alice, 'one');
    await sleep(150);
    expect([bobNew.length, carolNew.length]).toEqual([1, 1]);

    // 1) channel overwrite hides the channel from bob only
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: '0', deny: P(Permission.ViewChannel) });
    await sleep(150);
    expect(bobGone).toEqual([{ channelId: w.generalId }]);
    await post(w.alice, 'two');
    await sleep(150);
    expect([bobNew.length, carolNew.length]).toEqual([1, 2]);

    // 2) editing @everyone to drop ReadHistory removes carol too
    const perms = BigInt((await w.alice.get(`/api/servers/${w.serverId}`).then(json)).roles.find((r: any) => r.isEveryone).permissions);
    await w.alice.req('PATCH', `/api/servers/${w.serverId}/roles/${w.everyoneId}`, { permissions: permsToString(perms & ~Permission.ReadHistory) });
    await sleep(150);
    await post(w.alice, 'three');
    await sleep(150);
    expect(carolNew).toHaveLength(2);
  });

  it('a category overwrite revokes live subscriptions of the channels inside it', async () => {
    const cat = (await w.alice.get(`/api/servers/${w.serverId}`).then(json)).channels.find((c: any) => c.type === 'category').id;
    const bob = await connect(w.bob);
    await subscribe(bob, w.generalId);
    const got = record(bob, 'message.new');
    const gone = record(bob, 'channel.unsubscribed');
    await post(w.alice, 'before');
    await sleep(150);
    expect(got).toHaveLength(1);
    await w.alice.req('PUT', `/api/channels/${cat}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    await sleep(200);
    expect(gone).toEqual([{ channelId: w.generalId }]);
    await post(w.alice, 'after');
    await sleep(150);
    expect(got).toHaveLength(1);
  });

  it('kicked members stop receiving events immediately and get told to refresh', async () => {
    const bob = await connect(w.bob);
    await subscribe(bob, w.generalId);
    const bobNew = record(bob, 'message.new');
    const refresh = record(bob, 'servers.changed');
    await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`);
    await sleep(100);
    await post(w.alice, 'after the kick');
    await sleep(200);
    expect(bobNew).toHaveLength(0);
    expect(refresh.length).toBeGreaterThanOrEqual(1);
  });

  it('deleting a server silences its rooms; suspension does too', async () => {
    const bob = await connect(w.bob);
    await subscribe(bob, w.generalId);
    const got = record(bob, 'message.new');
    await w.admin.post(`/api/admin/servers/${w.serverId}/suspend`);
    await sleep(100);
    await post(w.alice, 'into the void'); // blocked by suspension anyway
    await sleep(150);
    expect(got).toHaveLength(0);
    await w.admin.post(`/api/admin/servers/${w.serverId}/unsuspend`);
    // sockets were dropped from the channel room: the client has to subscribe again
    await sleep(100);
    await post(w.alice, 'back again');
    await sleep(150);
    expect(got).toHaveLength(0);
    expect((await subscribe(bob, w.generalId)).ok).toBe(true);
    await post(w.alice, 'now delivered');
    await sleep(150);
    expect(got.map((m: any) => m.content)).toEqual(['now delivered']);
  });
});

describe('server events, typing and presence', () => {
  it('tells every member when channels or roles change', async () => {
    const bob = await connect(w.bob);
    const changes = record<{ serverId: string; what: string }>(bob, 'server.changed');
    await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'announcements', type: 'text' });
    await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'VIP', permissions: '0' });
    await sleep(200);
    expect(changes.map((c) => c.what)).toEqual(expect.arrayContaining(['channels', 'roles']));
    expect(changes.every((c) => c.serverId === w.serverId)).toBe(true);
  });

  it('relays typing to others only, and rate-limits it', async () => {
    const bob = await connect(w.bob);
    const carol = await connect(w.carol);
    await subscribe(bob, w.generalId);
    await subscribe(carol, w.generalId);
    const seenByBob = record<{ channelId: string; userId: string }>(bob, 'typing');
    const seenByCarol = record(carol, 'typing');
    carol.emit('typing', { channelId: w.generalId });
    carol.emit('typing', { channelId: w.generalId }); // within 2 s: dropped
    await sleep(250);
    expect(seenByBob).toEqual([{ channelId: w.generalId, userId: w.ids.carol }]);
    expect(seenByCarol).toHaveLength(0);
  });

  it('ignores typing from sockets that are not subscribed or may not send', async () => {
    const bob = await connect(w.bob);
    const carol = await connect(w.carol);
    await subscribe(bob, w.generalId);
    const seen = record(bob, 'typing');
    carol.emit('typing', { channelId: w.generalId }); // carol never subscribed
    await sleep(150);
    expect(seen).toHaveLength(0);

    await subscribe(carol, w.generalId);
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.carol, allow: '0', deny: P(Permission.SendMessages) });
    carol.emit('typing', { channelId: w.generalId }); // can read, cannot write: no typing indicator
    await sleep(200);
    expect(seen).toHaveLength(0);
  });

  it('announces presence and lists who is online', async () => {
    const alice = await connect(w.alice);
    const events = record<{ userId: string; online: boolean }>(alice, 'presence');
    const bob = await connect(w.bob);
    await sleep(200);
    expect(events).toContainEqual({ userId: w.ids.bob, online: true });
    const online = json(await w.alice.get(`/api/servers/${w.serverId}/presence`)).online as string[];
    expect(online.sort()).toEqual([w.ids.alice, w.ids.bob].sort());

    // a second tab does not flip the user offline when one of them closes
    const bob2 = await connect(w.bob);
    bob.disconnect();
    await sleep(200);
    expect(events.filter((e) => e.userId === w.ids.bob && !e.online)).toHaveLength(0);
    bob2.disconnect();
    await sleep(250);
    expect(events).toContainEqual({ userId: w.ids.bob, online: false });
    expect(json(await w.alice.get(`/api/servers/${w.serverId}/presence`)).online).toEqual([w.ids.alice]);
  });

  it('presence is only visible to fellow members', async () => {
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    const daveSock = await connect(dave);
    const events = record(daveSock, 'presence');
    await connect(w.bob);
    await sleep(200);
    expect(events).toHaveLength(0);
    expect((await dave.get(`/api/servers/${w.serverId}/presence`)).statusCode).toBe(404);
  });

  it('disconnects sockets that flood events', async () => {
    const bob = await connect(w.bob);
    const closed = new Promise((r) => bob.once('disconnect', r));
    for (let i = 0; i < 60; i++) bob.emit('channel.unsubscribe', { channelId: 'x' });
    await closed;
    expect(bob.connected).toBe(false);
  });
});

describe('realtime log', () => {
  const rtLines = () => t.lines.filter((l) => l.category === 'realtime').map((l) => l.line);

  it('writes connections, disconnections with the reason, and refusals', async () => {
    const bob = await connect(w.bob);
    expect(rtLines().some((l) => l.includes('realtime.connected') && l.includes(`user=${w.ids.bob}`) && l.includes('transport=websocket'))).toBe(true);
    bob.disconnect();
    await sleep(250);
    expect(rtLines().some((l) => l.includes('realtime.disconnected') && l.includes(`user=${w.ids.bob}`) && l.includes('reason="client namespace disconnect"'))).toBe(true);

    await expect(connect(undefined)).rejects.toThrow();
    expect(rtLines().some((l) => l.includes('realtime.rejected') && l.includes('why=no_session_cookie'))).toBe(true);
    await expect(connect('kn_session=nonsense.nonsense')).rejects.toThrow();
    expect(rtLines().some((l) => l.includes('realtime.rejected') && l.includes('why=session_invalid_or_expired'))).toBe(true);
  });

  it('writes a foreign origin and a flooding socket to the security log', async () => {
    await expect(connect(w.bob, { origin: 'https://evil.example' })).rejects.toThrow();
    expect(t.lines.some((l) => l.category === 'security' && l.line.includes('realtime_bad_origin') && l.line.includes('origin=https://evil.example'))).toBe(true);

    const bob = await connect(w.bob);
    const closed = new Promise((r) => bob.once('disconnect', r));
    for (let i = 0; i < 60; i++) bob.emit('channel.unsubscribe', { channelId: 'x' });
    await closed;
    expect(t.lines.some((l) => l.category === 'security' && l.line.includes('realtime_flood') && l.line.includes(`user=${w.ids.bob}`))).toBe(true);
  });
});
