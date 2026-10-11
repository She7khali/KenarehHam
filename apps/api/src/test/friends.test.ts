import { sql } from 'drizzle-orm';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, befriend, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ask = (c: Client, userId: string) => c.post('/api/friends/requests', { userId });
const accept = (c: Client, fromId: string) => c.post(`/api/friends/requests/${fromId}/accept`);
const lists = async (c: Client) => json(await c.get('/api/friends'));
const names = (people: Array<{ username: string }>) => people.map((p) => p.username).sort();
const count = async (table: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(`select count(*)::int as n from ${table}`));
  return (res.rows ?? res)[0].n;
};
async function makeDave(): Promise<{ client: Client; id: string }> {
  const client = await registerUser(t, w.admin, 'dave', '10.1.0.9');
  return { client, id: json(await client.get('/api/auth/me')).user.id };
}
function connect(c: Client): Promise<Socket> {
  const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: c.cookie! } });
  sockets.push(s);
  return new Promise((resolve, reject) => {
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

describe('friend requests', () => {
  it('goes through request, accept, and shows up on both sides', async () => {
    const res = await ask(w.alice, w.ids.bob);
    expect(res.statusCode).toBe(201);
    expect(json(res).status).toBe('pending');
    expect(names((await lists(w.alice)).outgoing)).toEqual(['bob']);
    expect(names((await lists(w.bob)).incoming)).toEqual(['alice']);
    expect((await lists(w.bob)).friends).toEqual([]);

    expect((await accept(w.bob, w.ids.alice)).statusCode).toBe(204);
    for (const [c, other] of [[w.alice, 'bob'], [w.bob, 'alice']] as const) {
      const l = await lists(c);
      expect(names(l.friends)).toEqual([other]);
      expect(l.incoming).toEqual([]);
      expect(l.outgoing).toEqual([]);
    }
  });

  it('only the person asked can accept, and only an existing request', async () => {
    await ask(w.alice, w.ids.bob);
    expect((await accept(w.alice, w.ids.bob)).statusCode).toBe(400); // the sender cannot accept their own request
    expect((await accept(w.carol, w.ids.alice)).statusCode).toBe(400); // nobody asked carol
    expect((await accept(w.bob, w.ids.carol)).statusCode).toBe(400);
    expect(names((await lists(w.bob)).friends)).toEqual([]);
  });

  it('is idempotent, and asking back accepts', async () => {
    await ask(w.alice, w.ids.bob);
    expect(json(await ask(w.alice, w.ids.bob)).status).toBe('pending');
    expect(await count('friendships')).toBe(1);
    const back = await ask(w.bob, w.ids.alice); // bob asks alice, who already asked him
    expect(json(back).status).toBe('friends');
    expect(names((await lists(w.alice)).friends)).toEqual(['bob']);
    expect(json(await ask(w.alice, w.ids.bob)).status).toBe('friends');
    expect(await count('friendships')).toBe(1);
  });

  it('can be declined by the receiver or cancelled by the sender, and the sender can ask again', async () => {
    await ask(w.alice, w.ids.bob);
    expect((await w.bob.del(`/api/friends/requests/${w.ids.alice}`)).statusCode).toBe(204);
    expect((await lists(w.alice)).outgoing).toEqual([]);
    await ask(w.alice, w.ids.bob);
    expect((await w.alice.del(`/api/friends/requests/${w.ids.bob}`)).statusCode).toBe(204);
    expect((await lists(w.bob)).incoming).toEqual([]);
    expect((await w.alice.del(`/api/friends/requests/${w.ids.bob}`)).statusCode).toBe(204); // nothing left: still fine
    expect(json(await ask(w.alice, w.ids.bob)).status).toBe('pending');
  });

  it('cannot end a friendship through the request route, but can remove a friend', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await w.alice.del(`/api/friends/requests/${w.ids.bob}`);
    expect(names((await lists(w.alice)).friends)).toEqual(['bob']);
    expect((await w.bob.del(`/api/friends/${w.ids.alice}`)).statusCode).toBe(204);
    expect((await lists(w.alice)).friends).toEqual([]);
    expect((await lists(w.bob)).friends).toEqual([]);
  });

  it('needs a shared server and no block, and says the same thing for every failure', async () => {
    const dave = await makeDave();
    const stranger = await ask(w.alice, dave.id);
    const ghost = await ask(w.alice, '01ZZZZZZZZZZZZZZZZZZZZZZZZ');
    expect(stranger.statusCode).toBe(403);
    expect(json(stranger).error.code).toBe('friend_unavailable');
    expect(json(ghost).error).toEqual(json(stranger).error);
    expect((await ask(w.alice, w.ids.alice)).statusCode).toBe(400);
    expect(await count('friendships')).toBe(0);

    await w.carol.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    expect(json(await ask(w.alice, w.ids.carol)).error).toEqual(json(stranger).error);
    expect(json(await ask(w.carol, w.ids.alice)).error).toEqual(json(stranger).error); // the blocker cannot either

    await w.admin.post(`/api/admin/users/${w.ids.bob}/disable`);
    expect(json(await ask(w.alice, w.ids.bob)).error).toEqual(json(stranger).error);
  });

  it('is rate limited (20 requests an hour)', async () => {
    let last = 0;
    for (let i = 0; i < 22; i++) {
      const target = i % 2 ? w.ids.bob : w.ids.carol;
      last = (await ask(w.alice, target)).statusCode;
      await w.alice.del(`/api/friends/requests/${target}`); // withdraw so the pair row does not block the next request
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });

  it('requires a session', async () => {
    expect((await new Client(t).get('/api/friends')).statusCode).toBe(401);
    expect((await new Client(t).post('/api/friends/requests', { userId: w.ids.bob })).statusCode).toBe(401);
  });
});

describe('blocking and friends', () => {
  it('a block ends the friendship and cancels pending requests', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await ask(w.alice, w.ids.carol);
    await w.bob.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    await w.carol.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    expect((await lists(w.alice)).friends).toEqual([]);
    expect((await lists(w.alice)).outgoing).toEqual([]);
    expect(await count('friendships')).toBe(0);
  });
});

describe('what a friendship changes for conversations', () => {
  it('lets friends start conversations and add each other to groups, strangers not', async () => {
    expect((await w.alice.post('/api/dms', { userId: w.ids.bob })).statusCode).toBe(403);
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    expect((await w.alice.post('/api/dms', { userId: w.ids.bob })).statusCode).toBe(201);
    expect((await w.alice.post('/api/dms', { memberIds: [w.ids.bob, w.ids.carol] })).statusCode).toBe(403); // carol is not a friend yet
    await befriend(w.alice, w.ids.alice, w.carol, w.ids.carol);
    expect((await w.alice.post('/api/dms', { memberIds: [w.ids.bob, w.ids.carol] })).statusCode).toBe(201);
  });

  it('keeps an existing conversation after the friendship ends', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    const dm = json(await w.alice.post('/api/dms', { userId: w.ids.bob }));
    await w.alice.del(`/api/friends/${w.ids.bob}`);
    expect((await w.alice.post(`/api/channels/${dm.id}/messages`, { content: 'still here' })).statusCode).toBe(201);
  });

  it('the people search shows how each person relates to you', async () => {
    await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    await ask(w.alice, w.ids.carol);
    const dave = await makeDave();
    const invite = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {})).code;
    await dave.client.post(`/api/invites/${invite}/join`);
    await ask(dave.client, w.ids.alice);
    const rel = Object.fromEntries(json(await w.alice.get('/api/people?q=a')).people.map((p: any) => [p.username, p.relation]));
    expect(rel).toEqual({ carol: 'pending_out', dave: 'pending_in' });
    const rel2 = Object.fromEntries(json(await w.alice.get('/api/people?q=b')).people.map((p: any) => [p.username, p.relation]));
    expect(rel2.bob).toBe('friends');
  });

  it('the platform setting is visible in the friends response and editable only by admins', async () => {
    expect((await lists(w.alice)).dmRequiresFriends).toBe(true);
    expect((await w.alice.put('/api/admin/settings', { dmRequiresFriends: false })).statusCode).toBe(403);
    expect(json(await w.admin.put('/api/admin/settings', { dmRequiresFriends: false })).dmRequiresFriends).toBe(false);
    expect((await lists(w.alice)).dmRequiresFriends).toBe(false);
    expect(json(await w.admin.get('/api/admin/settings')).dmRequiresFriends).toBe(false);
  });
});

describe('live updates', () => {
  it('tells both people when a request is made, accepted or removed', async () => {
    const a = await connect(w.alice);
    const b = await connect(w.bob);
    const forA: unknown[] = [];
    const forB: unknown[] = [];
    a.on('friend.changed', (p) => forA.push(p));
    b.on('friend.changed', (p) => forB.push(p));
    await ask(w.alice, w.ids.bob);
    await accept(w.bob, w.ids.alice);
    await w.alice.del(`/api/friends/${w.ids.bob}`);
    await sleep(200);
    expect(forA).toHaveLength(3);
    expect(forB).toHaveLength(3);
  });
});
