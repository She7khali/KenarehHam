import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Client, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let url: string;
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
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.disconnect();
});

const P = (...f: bigint[]) => permsToString(f.reduce((a, b) => a | b, 0n));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (c: Client, body: object, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, body).then(json);
const rail = async (c: Client) => json(await c.get('/api/me/servers')).servers.find((s: any) => s.id === w.serverId);

describe('server rail summary (/api/me/servers)', () => {
  it('flags unread messages and counts unread mentions per server', async () => {
    expect(await rail(w.bob)).toMatchObject({ unread: false, mentions: 0 });
    await send(w.alice, { content: 'plain message' });
    expect(await rail(w.bob)).toMatchObject({ unread: true, mentions: 0 });
    const m = await send(w.alice, { content: 'hey @bob look' });
    await send(w.alice, { content: '@bob again' });
    expect(await rail(w.bob)).toMatchObject({ unread: true, mentions: 2 });
    expect(await rail(w.carol)).toMatchObject({ unread: true, mentions: 0 });
    expect(await rail(w.alice)).toMatchObject({ unread: false, mentions: 0 }); // own messages are read

    const last = (await w.bob.get(`/api/channels/${w.generalId}/messages?limit=1`).then(json)).items[0];
    await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: last.id });
    expect(await rail(w.bob)).toMatchObject({ unread: false, mentions: 0 });
    void m;
  });

  it('counts mentions across all channels of the server and ignores thread replies and hidden channels', async () => {
    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'other', type: 'text' })).id;
    await send(w.alice, { content: '@bob in general' });
    await send(w.alice, { content: '@bob in other' }, other);
    expect((await rail(w.bob)).mentions).toBe(2);

    // thread replies are not part of the unread/mention counts
    const parent = await send(w.alice, { content: 'topic' });
    const th = json(await w.alice.post(`/api/messages/${parent.id}/thread`, {}));
    await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: parent.id });
    await send(w.alice, { content: '@bob inside the thread', threadId: th.id });
    expect((await rail(w.bob)).mentions).toBe(1); // only "in other" is still unread

    // a channel bob cannot see never contributes
    await w.alice.req('PUT', `/api/channels/${other}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: '0', deny: P(Permission.ViewChannel) });
    expect((await rail(w.bob)).mentions).toBe(0);
  });

  it('shows nothing for suspended servers', async () => {
    await send(w.alice, { content: '@bob hello' });
    expect((await rail(w.bob)).mentions).toBe(1);
    await w.admin.post(`/api/admin/servers/${w.serverId}/suspend`);
    expect(await rail(w.bob)).toMatchObject({ unread: false, mentions: 0, suspended: true });
  });

  it('server detail carries the per-channel mention count', async () => {
    await send(w.alice, { content: 'psst @carol' });
    const ch = (await w.carol.get(`/api/servers/${w.serverId}`).then(json)).channels.find((c: any) => c.id === w.generalId);
    expect(ch.mentionCount).toBe(1);
  });
});

describe('mention events', () => {
  it('pushes a "mention" event to the mentioned user only', async () => {
    const connect = (c: Client): Promise<Socket> => {
      const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: c.cookie! } });
      sockets.push(s);
      return new Promise((res, rej) => {
        s.once('connect', () => res(s));
        s.once('connect_error', rej);
      });
    };
    const bob = await connect(w.bob);
    const carol = await connect(w.carol);
    const forBob: any[] = [];
    const forCarol: any[] = [];
    bob.on('mention', (p) => forBob.push(p));
    carol.on('mention', (p) => forCarol.push(p));
    const m = await send(w.alice, { content: 'attention @bob' });
    await sleep(250);
    expect(forBob).toEqual([{ serverId: w.serverId, channelId: w.generalId, messageId: m.id }]);
    expect(forCarol).toEqual([]);
  });

  it('pushes reaction deltas to the channel', async () => {
    const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: w.bob.cookie! } });
    sockets.push(s);
    await new Promise<void>((res) => s.once('connect', () => res()));
    await s.timeout(2000).emitWithAck('channel.subscribe', { channelId: w.generalId });
    const events: any[] = [];
    s.on('reaction.update', (p) => events.push(p));
    const m = await send(w.alice, { content: 'react to this' });
    await w.carol.req('PUT', `/api/messages/${m.id}/reactions/${encodeURIComponent('🎉')}`);
    await w.carol.req('DELETE', `/api/messages/${m.id}/reactions/${encodeURIComponent('🎉')}`);
    await sleep(250);
    expect(events).toEqual([
      { messageId: m.id, channelId: w.generalId, emoji: '🎉', userId: w.ids.carol, added: true },
      { messageId: m.id, channelId: w.generalId, emoji: '🎉', userId: w.ids.carol, added: false },
    ]);
  });
});
