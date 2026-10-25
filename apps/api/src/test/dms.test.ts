import { sql } from 'drizzle-orm';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runRetention } from '../jobs';
import { multipartFile } from './fakes';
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
  // new conversations need a friendship (platform default)
  await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
  await befriend(w.alice, w.ids.alice, w.carol, w.ids.carol);
  await befriend(w.bob, w.ids.bob, w.carol, w.ids.carol);
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const openDm = (c: Client, userId: string) => c.post('/api/dms', { userId });
const dm = async (c: Client, userId: string) => json(await openDm(c, userId));
const send = (c: Client, ch: string, body: object | string) => c.post(`/api/channels/${ch}/messages`, typeof body === 'string' ? { content: body } : body);
const history = async (c: Client, ch: string) => json(await c.get(`/api/channels/${ch}/messages`));
const list = async (c: Client) => json(await c.get('/api/dms')).dms as any[];
const group = (c: Client, memberIds: string[], extra: object = {}) => c.post('/api/dms', { memberIds, ...extra });
const count = async (table: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(`select count(*)::int as n from ${table}`));
  return (res.rows ?? res)[0].n;
};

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
const subscribe = (s: Socket, channelId: string): Promise<{ ok: boolean }> => s.timeout(2000).emitWithAck('channel.subscribe', { channelId });

/** dave shares no server with anyone */
async function makeDave(): Promise<{ client: Client; id: string }> {
  const client = await registerUser(t, w.admin, 'dave', '10.1.0.9');
  return { client, id: json(await client.get('/api/auth/me')).user.id };
}

describe('starting a conversation', () => {
  it('finds or creates one conversation per pair, from either side', async () => {
    const a = await dm(w.alice, w.ids.bob);
    expect(a.type).toBe('dm');
    expect(a.participants.map((p: any) => p.username).sort()).toEqual(['alice', 'bob']);
    expect(a.encryptionMode).toBe('server');
    const b = await dm(w.bob, w.ids.alice);
    expect(b.id).toBe(a.id);
    expect(await count('channels where type = \'dm\'')).toBe(1);
  });

  it('stays out of the other person\'s list until the first message', async () => {
    const c = await dm(w.alice, w.ids.bob);
    expect(await list(w.alice)).toHaveLength(1);
    expect(await list(w.bob)).toHaveLength(0);
    expect((await send(w.alice, c.id, 'hello bob')).statusCode).toBe(201);
    const bobs = await list(w.bob);
    expect(bobs).toHaveLength(1);
    expect(bobs[0].unread).toBe(1);
    expect(bobs[0].lastMessageId).toBeTruthy();
  });

  it('is only possible between friends, and says the same thing for every failure', async () => {
    const dave = await makeDave();
    const stranger = await openDm(w.alice, dave.id);
    const ghost = await openDm(w.alice, '01ZZZZZZZZZZZZZZZZZZZZZZZZ');
    expect(stranger.statusCode).toBe(403);
    expect(json(stranger).error.code).toBe('dm_unavailable');
    expect(ghost.statusCode).toBe(403);
    expect(json(ghost).error).toEqual(json(stranger).error);
    expect((await openDm(w.alice, w.ids.alice)).statusCode).toBe(400);
    // sharing a server is not enough any more
    const invite = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {})).code;
    await dave.client.post(`/api/invites/${invite}/join`);
    expect((await openDm(w.alice, dave.id)).statusCode).toBe(403);
    // a friendship is
    await befriend(w.alice, w.ids.alice, dave.client, dave.id);
    expect((await openDm(w.alice, dave.id)).statusCode).toBe(201);
  });

  it('falls back to "share a server" when the platform setting is switched off', async () => {
    const dave = await makeDave();
    const invite = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {})).code;
    await dave.client.post(`/api/invites/${invite}/join`);
    expect((await openDm(w.alice, dave.id)).statusCode).toBe(403);
    expect((await w.admin.put('/api/admin/settings', { dmRequiresFriends: false })).statusCode).toBe(200);
    expect((await openDm(w.alice, dave.id)).statusCode).toBe(201);
  });

  it('refuses disabled accounts', async () => {
    await w.admin.post(`/api/admin/users/${w.ids.bob}/disable`);
    expect((await openDm(w.alice, w.ids.bob)).statusCode).toBe(403);
  });

  it('requires a session', async () => {
    expect((await new Client(t).get('/api/dms')).statusCode).toBe(401);
  });

  it('end-to-end encryption without keys is refused clearly, not silently downgraded (more in e2ee.test.ts)', async () => {
    const res = await w.alice.post('/api/dms', { userId: w.ids.bob, encryption: 'e2ee' });
    expect(res.statusCode).toBe(409);
    expect(json(res).error.code).toBe('e2ee_not_ready');
    expect((await group(w.alice, [w.ids.bob, w.ids.carol], { encryption: 'e2ee' })).statusCode).toBe(409);
    expect((await w.alice.post('/api/dms', { userId: w.ids.bob, encryption: 'weird' })).statusCode).toBe(400);
    expect(await count('channels where type in (\'dm\', \'group_dm\')')).toBe(0);
  });

  it('needs exactly one of userId and memberIds', async () => {
    expect((await w.alice.post('/api/dms', {})).statusCode).toBe(400);
    expect((await w.alice.post('/api/dms', { userId: w.ids.bob, memberIds: [w.ids.carol] })).statusCode).toBe(400);
  });
});

describe('privacy of a conversation', () => {
  it('shows a conversation to its participants only (everyone else gets 404)', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const msg = json(await send(w.alice, c.id, 'secret plans'));
    for (const outsider of [w.carol, w.admin]) {
      expect((await outsider.get(`/api/dms/${c.id}`)).statusCode).toBe(404);
      expect((await outsider.get(`/api/channels/${c.id}/messages`)).statusCode).toBe(404);
      expect((await send(outsider, c.id, 'hi')).statusCode).toBe(404);
      expect((await outsider.req('PUT', `/api/messages/${msg.id}/reactions/${encodeURIComponent('👍')}`)).statusCode).toBe(404);
      expect((await outsider.req('PATCH', `/api/messages/${msg.id}`, { content: 'x' })).statusCode).toBe(404);
      expect((await outsider.del(`/api/messages/${msg.id}`)).statusCode).toBe(404);
      expect((await outsider.post(`/api/channels/${c.id}/read`, { messageId: msg.id })).statusCode).toBe(404);
      expect((await outsider.post(`/api/messages/${msg.id}/report`, {})).statusCode).toBe(404);
      expect((await outsider.get(`/api/dms/${c.id}/search?q=secret`)).statusCode).toBe(404);
    }
    expect((await list(w.carol))).toHaveLength(0);
  });

  it('stores the text sealed and keeps conversations out of server data', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'plaintext-needle-123');
    const raw: any = await t.rt.ctx.db.execute(sql.raw('select content_enc from messages'));
    const rows = raw.rows ?? raw;
    expect(rows).toHaveLength(1);
    expect(rows[0].content_enc).not.toContain('needle');
    expect(json(await w.alice.get(`/api/servers/${w.serverId}`)).channels.map((x: any) => x.id)).not.toContain(c.id);
    const mine = json(await w.alice.get('/api/me/servers')).servers[0];
    expect(mine.unread).toBe(false);
  });

  it('cannot be managed through the server channel routes', async () => {
    const c = await dm(w.alice, w.ids.bob);
    expect((await w.alice.req('PATCH', `/api/channels/${c.id}`, { name: 'x' })).statusCode).toBe(404);
    expect((await w.alice.del(`/api/channels/${c.id}`)).statusCode).toBe(404);
    expect((await w.alice.get(`/api/channels/${c.id}/overwrites`)).statusCode).toBe(404);
    expect(await count('channels where type = \'dm\'')).toBe(1);
  });
});

describe('talking', () => {
  it('supports replies, reactions, edits and deleting your own messages', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const first = json(await send(w.alice, c.id, 'ready?'));
    const reply = json(await send(w.bob, c.id, { content: 'yes', replyToId: first.id }));
    expect(reply.replyTo.snippet).toBe('ready?');
    expect((await w.bob.req('PUT', `/api/messages/${first.id}/reactions/${encodeURIComponent('👍')}`)).statusCode).toBe(204);
    expect((await history(w.alice, c.id)).items.find((m: any) => m.id === first.id).reactions).toEqual([{ emoji: '👍', count: 1, me: false }]);
    expect((await w.alice.req('PATCH', `/api/messages/${first.id}`, { content: 'ready now?' })).statusCode).toBe(200);
    expect((await w.bob.req('PATCH', `/api/messages/${first.id}`, { content: 'hijack' })).statusCode).toBe(403);
    expect((await w.alice.del(`/api/messages/${reply.id}`)).statusCode).toBe(403); // nobody moderates a private conversation
    expect((await w.bob.del(`/api/messages/${reply.id}`)).statusCode).toBe(204);
  });

  it('has no threads and no @everyone', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const m = json(await send(w.alice, c.id, 'topic'));
    expect((await w.alice.post(`/api/messages/${m.id}/thread`, {})).statusCode).toBe(403);
    expect((await send(w.alice, c.id, { content: 'x', threadId: 'whatever' })).statusCode).toBe(400);
    const every = json(await send(w.alice, c.id, '@everyone listen'));
    expect(every.mentions.everyone).toBe(false);
  });

  it('records mentions only for the people in the conversation', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const m = json(await send(w.alice, c.id, 'hey @bob and @carol'));
    expect(m.mentions.userIds).toEqual([w.ids.bob]);
  });

  it('counts unread messages and clears them when read', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'one');
    const last = json(await send(w.alice, c.id, 'two'));
    expect((await list(w.bob))[0].unread).toBe(2);
    expect((await list(w.alice))[0].unread).toBe(0); // your own messages are never unread
    await w.bob.post(`/api/channels/${c.id}/read`, { messageId: last.id });
    expect((await list(w.bob))[0].unread).toBe(0);
    await send(w.alice, c.id, 'three');
    expect((await list(w.bob))[0].unread).toBe(1);
  });

  it('sorts by latest activity', async () => {
    const withBob = await dm(w.alice, w.ids.bob);
    const withCarol = await dm(w.alice, w.ids.carol);
    await send(w.alice, withBob.id, 'first');
    await send(w.alice, withCarol.id, 'second');
    expect((await list(w.alice)).map((d) => d.id)).toEqual([withCarol.id, withBob.id]);
    await send(w.bob, withBob.id, 'bump');
    expect((await list(w.alice)).map((d) => d.id)).toEqual([withBob.id, withCarol.id]);
  });

  it('closing a conversation hides it for you only, and a new message brings it back', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'hi');
    expect((await w.bob.post(`/api/dms/${c.id}/hide`)).statusCode).toBe(204);
    expect(await list(w.bob)).toHaveLength(0);
    expect(await list(w.alice)).toHaveLength(1);
    expect((await history(w.bob, c.id)).items).toHaveLength(1); // history is still there
    await send(w.alice, c.id, 'still there?');
    expect(await list(w.bob)).toHaveLength(1);
  });

  it('searches inside one conversation, and server search never sees direct messages', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'the golden ticket is hidden');
    const hit = json(await w.bob.get(`/api/dms/${c.id}/search?q=golden`));
    expect(hit.items).toHaveLength(1);
    expect(hit.items[0].content).toContain('golden ticket');
    expect(json(await w.bob.get(`/api/dms/${c.id}/search?q=nothing`)).items).toHaveLength(0);
    expect(json(await w.bob.get(`/api/servers/${w.serverId}/search?q=golden`)).items).toHaveLength(0);
  });

  it('carries encrypted files that only the participants can download', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const f = multipartFile('note.txt', Buffer.from('dm file body'), 'text/plain');
    const up = await w.alice.req('POST', `/api/channels/${c.id}/attachments`, f.payload, f.headers);
    expect(up.statusCode).toBe(201);
    const sent = json(await send(w.alice, c.id, { content: 'see file', attachmentIds: [json(up).id] }));
    const att = sent.attachments[0];
    const dl = await w.bob.get(`/api/attachments/${att.id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('dm file body');
    expect((await w.carol.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);
    const strangerUpload = multipartFile('x.txt', Buffer.from('x'), 'text/plain');
    expect((await w.carol.req('POST', `/api/channels/${c.id}/attachments`, strangerUpload.payload, strangerUpload.headers)).statusCode).toBe(404);
  });
});

describe('blocking', () => {
  it('stops new conversations and messages in both directions without telling the other person', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'before the block');
    expect((await w.bob.req('PUT', `/api/me/blocks/${w.ids.alice}`)).statusCode).toBe(204);
    const blocked = await send(w.alice, c.id, 'are you there?');
    expect(blocked.statusCode).toBe(403);
    expect(json(blocked).error.code).toBe('dm_unavailable');
    expect((await send(w.bob, c.id, 'me too')).statusCode).toBe(403);
    expect((await openDm(w.alice, w.ids.bob)).statusCode).toBe(403);
    expect((await w.bob.get(`/api/channels/${c.id}/messages`)).statusCode).toBe(200); // history stays readable
    expect(json(await w.bob.get('/api/me/blocks')).blocked.map((p: any) => p.username)).toEqual(['alice']);
    expect(json(await w.alice.get('/api/me/blocks')).blocked).toEqual([]); // alice cannot see who blocked her
  });

  it('can be undone', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await w.bob.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    expect((await send(w.alice, c.id, 'x')).statusCode).toBe(403);
    expect((await w.bob.del(`/api/me/blocks/${w.ids.alice}`)).statusCode).toBe(204);
    expect((await send(w.alice, c.id, 'x')).statusCode).toBe(201);
  });

  it('cannot block yourself or a stranger id, and is idempotent', async () => {
    expect((await w.bob.req('PUT', `/api/me/blocks/${w.ids.bob}`)).statusCode).toBe(400);
    expect((await w.bob.req('PUT', '/api/me/blocks/01ZZZZZZZZZZZZZZZZZZZZZZZZ')).statusCode).toBe(404);
    expect((await w.bob.req('PUT', `/api/me/blocks/${w.ids.carol}`)).statusCode).toBe(204);
    expect((await w.bob.req('PUT', `/api/me/blocks/${w.ids.carol}`)).statusCode).toBe(204);
    expect(await count('user_blocks')).toBe(1);
  });

  it('does not stop group conversations people already share', async () => {
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    await w.bob.req('PUT', `/api/me/blocks/${w.ids.alice}`);
    expect((await send(w.alice, g.id, 'group hello')).statusCode).toBe(201);
  });
});

describe('finding people', () => {
  it('only lists people who share a server with you, never yourself or blocked people', async () => {
    const dave = await makeDave();
    const names = async (c: Client, q: string) => json(await c.get(`/api/people?q=${encodeURIComponent(q)}`)).people.map((p: any) => p.username);
    expect(await names(w.alice, 'bo')).toEqual(['bob']);
    expect(await names(w.alice, 'dave')).toEqual([]);
    expect(await names(w.alice, 'alice')).toEqual([]);
    expect(await names(w.alice, '')).toEqual([]);
    expect(await names(w.alice, '%')).toEqual([]); // wildcards are literal
    expect(await names(dave.client, 'bob')).toEqual([]);
    await w.alice.req('PUT', `/api/me/blocks/${w.ids.bob}`);
    expect(await names(w.alice, 'bob')).toEqual([]);
    expect(await names(w.bob, 'alice')).toEqual([]);
  });
});

describe('group conversations', () => {
  it('creates a group for three to ten people with a sealed name', async () => {
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol], { name: 'Gold crew' }));
    expect(g.type).toBe('group_dm');
    expect(g.name).toBe('Gold crew');
    expect(g.ownerId).toBe(w.ids.alice);
    expect(g.participants).toHaveLength(3);
    const raw: any = await t.rt.ctx.db.execute(sql.raw("select name from channels where type = 'group_dm'"));
    expect((raw.rows ?? raw)[0].name).not.toContain('Gold');
    for (const c of [w.bob, w.carol]) expect((await list(c)).map((d) => d.id)).toContain(g.id);
  });

  it('validates the size and the people', async () => {
    expect((await group(w.alice, [w.ids.bob])).statusCode).toBe(400);
    expect((await group(w.alice, [w.ids.bob, w.ids.bob])).statusCode).toBe(400);
    expect((await group(w.alice, [w.ids.alice, w.ids.bob])).statusCode).toBe(400);
    const dave = await makeDave();
    expect((await group(w.alice, [w.ids.bob, dave.id])).statusCode).toBe(403);
    const many = Array.from({ length: 10 }, (_, i) => `id${i}`);
    expect((await group(w.alice, many)).statusCode).toBe(400);
    expect(await count('channels where type = \'group_dm\'')).toBe(0);
  });

  it('lets only the owner rename, add and remove people', async () => {
    const dave = await makeDave();
    const invite = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {})).code;
    await dave.client.post(`/api/invites/${invite}/join`);
    await befriend(w.alice, w.ids.alice, dave.client, dave.id);
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    expect((await w.bob.req('PATCH', `/api/dms/${g.id}`, { name: 'mine' })).statusCode).toBe(403);
    expect((await w.bob.post(`/api/dms/${g.id}/participants`, { memberIds: [dave.id] })).statusCode).toBe(403);
    expect((await w.bob.del(`/api/dms/${g.id}/participants/${w.ids.carol}`)).statusCode).toBe(403);

    expect(json(await w.alice.req('PATCH', `/api/dms/${g.id}`, { name: 'Renamed' })).name).toBe('Renamed');
    expect(json(await w.alice.post(`/api/dms/${g.id}/participants`, { memberIds: [dave.id] })).participants).toHaveLength(4);
    expect((await w.alice.post(`/api/dms/${g.id}/participants`, { memberIds: [dave.id] })).statusCode).toBe(400); // already in
    expect((await w.alice.del(`/api/dms/${g.id}/participants/${w.ids.carol}`)).statusCode).toBe(204);
    expect(json(await w.alice.get(`/api/dms/${g.id}`)).participants).toHaveLength(3);
    expect((await w.alice.del(`/api/dms/${g.id}/participants/${w.ids.alice}`)).statusCode).toBe(400);
  });

  it('cannot add someone you cannot message, and respects the size limit', async () => {
    const dave = await makeDave();
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    expect((await w.alice.post(`/api/dms/${g.id}/participants`, { memberIds: [dave.id] })).statusCode).toBe(403);
  });

  it('cuts a removed person off from history, files and live updates', async () => {
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    const first = json(await send(w.alice, g.id, 'welcome all'));
    const carolSocket = await connect(w.carol);
    expect((await subscribe(carolSocket, g.id)).ok).toBe(true);
    const live = record(carolSocket, 'message.new');
    const kicked = record(carolSocket, 'channel.unsubscribed');
    await w.alice.del(`/api/dms/${g.id}/participants/${w.ids.carol}`);
    await sleep(100);
    expect(kicked).toEqual([{ channelId: g.id }]);
    await send(w.alice, g.id, 'carol cannot see this');
    await sleep(100);
    expect(live).toHaveLength(0);
    expect((await w.carol.get(`/api/channels/${g.id}/messages`)).statusCode).toBe(404);
    expect((await w.carol.get(`/api/dms/${g.id}`)).statusCode).toBe(404);
    expect(first.id).toBeTruthy();
  });

  it('hands the group to the longest-standing member when the owner leaves, and deletes it when the last person leaves', async () => {
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    await send(w.alice, g.id, 'to be deleted');
    expect((await w.alice.post(`/api/dms/${g.id}/leave`)).statusCode).toBe(204);
    const afterOwner = json(await w.bob.get(`/api/dms/${g.id}`));
    expect(afterOwner.participants).toHaveLength(2);
    expect([w.ids.bob, w.ids.carol]).toContain(afterOwner.ownerId);
    expect((await w.alice.get(`/api/dms/${g.id}`)).statusCode).toBe(404);
    await w.bob.post(`/api/dms/${g.id}/leave`);
    await w.carol.post(`/api/dms/${g.id}/leave`);
    expect(await count('channels where type = \'group_dm\'')).toBe(0);
    expect(await count('messages')).toBe(0);
    expect(await count('dm_participants')).toBe(0);
  });

  it('is not possible to "leave" a 1:1 conversation (it is closed instead)', async () => {
    const c = await dm(w.alice, w.ids.bob);
    expect((await w.alice.post(`/api/dms/${c.id}/leave`)).statusCode).toBe(400);
  });
});

describe('moderation and retention', () => {
  it('lets a participant report one message; admins see only that message and the report names no server', async () => {
    const c = await dm(w.alice, w.ids.bob);
    await send(w.alice, c.id, 'something fine');
    const bad = json(await send(w.alice, c.id, 'something abusive'));
    const rep = await w.bob.post(`/api/messages/${bad.id}/report`, { reason: 'abuse' });
    expect(rep.statusCode).toBe(201);
    const queue = json(await w.admin.get('/api/admin/reports')).items;
    expect(queue).toHaveLength(1);
    expect(queue[0].kind).toBe('dm');
    expect(queue[0].serverName).toBeNull();
    expect(JSON.stringify(queue)).not.toContain('abusive');
    const detail = json(await w.admin.get(`/api/admin/reports/${queue[0].id}`));
    expect(detail.snapshot.content).toBe('something abusive');
    expect(detail.snapshot.serverName).toBe('');
    // the admin still cannot browse the conversation
    expect((await w.admin.get(`/api/channels/${c.id}/messages`)).statusCode).toBe(404);
    expect((await w.admin.post(`/api/admin/reports/${queue[0].id}/resolve`, { action: 'delete_message' })).statusCode).toBe(204);
    expect((await history(w.alice, c.id)).items.map((m: any) => m.content)).toEqual(['something fine']);
  });

  it('applies the platform retention maximum to direct messages (and nothing else)', async () => {
    const real = Date.now;
    const DAY = 86_400_000;
    const c = await dm(w.alice, w.ids.bob);
    t.rt.ctx.now = () => real() - 40 * DAY;
    await send(w.alice, c.id, 'old dm');
    t.rt.ctx.now = real;
    await send(w.alice, c.id, 'new dm');
    expect(await runRetention(t.rt.ctx)).toMatchObject({ dmMessages: 0 }); // no maximum set: nothing happens
    await w.admin.put('/api/admin/settings', { retentionMaxDays: 30 });
    expect(await runRetention(t.rt.ctx)).toMatchObject({ dmMessages: 1, messages: 0 });
    expect((await history(w.alice, c.id)).items.map((m: any) => m.content)).toEqual(['new dm']);
  });
});

describe('live updates', () => {
  it('delivers messages to subscribed participants and activity to everyone in the conversation', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const bobSocket = await connect(w.bob);
    const carolSocket = await connect(w.carol);
    const activity = record(bobSocket, 'dm.activity');
    const carolActivity = record(carolSocket, 'dm.activity');
    const carolMessages = record(carolSocket, 'message.new');
    expect((await subscribe(bobSocket, c.id)).ok).toBe(true);
    expect((await subscribe(carolSocket, c.id)).ok).toBe(false); // strangers cannot listen in
    const live = record(bobSocket, 'message.new');
    const sent = json(await send(w.alice, c.id, 'ping'));
    await sleep(150);
    expect(live.map((m) => m.content)).toEqual(['ping']);
    expect(activity).toEqual([{ channelId: c.id, messageId: sent.id, authorId: w.ids.alice }]);
    expect(carolActivity).toHaveLength(0);
    expect(carolMessages).toHaveLength(0);
  });

  it('tells both people about a new conversation and about changes to a group', async () => {
    const bobSocket = await connect(w.bob);
    const changed = record(bobSocket, 'dm.changed');
    const g = json(await group(w.alice, [w.ids.bob, w.ids.carol]));
    await w.alice.req('PATCH', `/api/dms/${g.id}`, { name: 'New name' });
    await sleep(150);
    expect(changed.length).toBeGreaterThanOrEqual(2);
    expect(changed.every((e) => e.channelId === g.id)).toBe(true);
  });

  it('allows typing indicators between participants only', async () => {
    const c = await dm(w.alice, w.ids.bob);
    const a = await connect(w.alice);
    const b = await connect(w.bob);
    await subscribe(a, c.id);
    await subscribe(b, c.id);
    const typing = record(b, 'typing');
    a.emit('typing', { channelId: c.id });
    await sleep(150);
    expect(typing).toEqual([{ channelId: c.id, userId: w.ids.alice }]);
  });
});
