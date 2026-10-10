import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Client, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  w = await makeWorld(t);
});

const send = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content });
const history = async (c: Client, qs = '', ch = w.generalId) => json(await c.get(`/api/channels/${ch}/messages${qs}`));
const P = (...f: bigint[]) => permsToString(f.reduce((a, b) => a | b, 0n));

describe('sending and reading', () => {
  it('stores messages encrypted, returns plaintext to authorized members', async () => {
    const res = await send(w.bob, 'The vault code is 4-8-15-16-23-42');
    expect(res.statusCode).toBe(201);
    const msg = json(res);
    expect(msg).toMatchObject({ content: 'The vault code is 4-8-15-16-23-42', author: { username: 'bob' }, editedAt: null });

    // what the database actually holds
    const raw: any = await t.rt.ctx.db.execute(sql`select content_enc from messages where id = ${msg.id}`);
    const stored = (raw.rows ?? raw)[0].content_enc as string;
    expect(stored).not.toContain('vault');
    expect(stored).not.toContain('4-8-15');
    expect(t.rt.ctx.keyring.openText(stored, 'messages', `msg:${msg.id}`)).toBe('The vault code is 4-8-15-16-23-42');
    // bound to its row: the same ciphertext does not decrypt as another message
    expect(() => t.rt.ctx.keyring.openText(stored, 'messages', 'msg:other')).toThrow();

    expect((await history(w.carol)).items[0].content).toBe('The vault code is 4-8-15-16-23-42');
  });

  it('paginates newest-first with a cursor', async () => {
    for (let i = 1; i <= 7; i++) await send(w.alice, `message ${i}`); // 7 < 10: under the flood limit
    const p1 = await history(w.bob, '?limit=3');
    expect(p1.items.map((m: any) => m.content)).toEqual(['message 7', 'message 6', 'message 5']);
    expect(p1.hasMore).toBe(true);
    const p2 = await history(w.bob, `?limit=3&before=${p1.items[2].id}`);
    expect(p2.items.map((m: any) => m.content)).toEqual(['message 4', 'message 3', 'message 2']);
    const p3 = await history(w.bob, `?limit=3&before=${p2.items[2].id}`);
    expect(p3.items.map((m: any) => m.content)).toEqual(['message 1']);
    expect(p3.hasMore).toBe(false);
  });

  it('validates content: trims, rejects empty and oversized, keeps unicode and newlines', async () => {
    expect((await send(w.bob, '   \n  ')).statusCode).toBe(400);
    const big = await send(w.bob, 'x'.repeat(4001));
    expect(json(big).error.code).toBe('message_too_long');
    const fa = await send(w.bob, '  سلام دنیا 🌟\nخط دوم  ');
    expect(json(fa).content).toBe('سلام دنیا 🌟\nخط دوم');
  });

  it('rate-limits floods (10 messages / 10 s per user)', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await send(w.bob, `spam ${i}`)).statusCode;
    expect(last).toBe(429);
    expect((await send(w.carol, 'still fine')).statusCode).toBe(201); // other users unaffected
  });

  it('only text channels hold messages', async () => {
    const voice = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Lounge', type: 'voice' })).id;
    expect((await send(w.alice, 'hi', voice)).statusCode).toBe(400);
    expect((await w.alice.get(`/api/channels/${voice}/messages`)).statusCode).toBe(400);
  });
});

describe('channel permissions on messages', () => {
  it('SendMessages denied: can read, cannot write', async () => {
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.SendMessages) });
    expect((await send(w.bob, 'blocked')).statusCode).toBe(403);
    expect((await history(w.bob)).items).toEqual([]);
    expect((await send(w.alice, 'owner always can')).statusCode).toBe(201);
    expect((await history(w.bob)).items).toHaveLength(1);
  });

  it('ReadHistory denied: can see the channel but not its history', async () => {
    await send(w.alice, 'old news');
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: '0', deny: P(Permission.ReadHistory) });
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(403);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(200);
  });
});

describe('editing and deleting', () => {
  it('authors edit their own messages; others cannot', async () => {
    const m = json(await send(w.bob, 'teh message'));
    const edit = await w.bob.req('PATCH', `/api/messages/${m.id}`, { content: 'the message' });
    expect(edit.statusCode).toBe(200);
    expect(json(edit)).toMatchObject({ content: 'the message' });
    expect(json(edit).editedAt).not.toBeNull();
    expect((await w.carol.req('PATCH', `/api/messages/${m.id}`, { content: 'hijack' })).statusCode).toBe(403);
    expect((await w.alice.req('PATCH', `/api/messages/${m.id}`, { content: 'even the owner' })).statusCode).toBe(403);
    expect((await history(w.carol)).items[0].content).toBe('the message');
    expect((await w.bob.req('PATCH', `/api/messages/${m.id}`, { content: '  ' })).statusCode).toBe(400);
  });

  it('deleting needs authorship or ManageMessages, and really removes the row', async () => {
    const m = json(await send(w.bob, 'delete me'));
    expect((await w.carol.del(`/api/messages/${m.id}`)).statusCode).toBe(403);
    expect((await w.bob.del(`/api/messages/${m.id}`)).statusCode).toBe(204);
    const raw: any = await t.rt.ctx.db.execute(sql`select count(*)::int as n from messages where id = ${m.id}`);
    expect((raw.rows ?? raw)[0].n).toBe(0);
    expect((await w.bob.del(`/api/messages/${m.id}`)).statusCode).toBe(404);

    // a moderator role may delete others' messages
    const mod = json(await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'Mod', permissions: P(Permission.ManageMessages) })).id;
    await w.alice.req('PUT', `/api/servers/${w.serverId}/members/${w.ids.carol}/roles`, { roleIds: [mod] });
    const m2 = json(await send(w.bob, 'rude words'));
    expect((await w.carol.del(`/api/messages/${m2.id}`)).statusCode).toBe(204);
  });

  it('messages of a removed member stay for the server, but the member loses access', async () => {
    await send(w.bob, 'I was here');
    await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`);
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);
    expect((await history(w.carol)).items[0].content).toBe('I was here');
  });

  it('hides messages of other servers behind 404 for edit/delete too', async () => {
    const m = json(await send(w.bob, 'private'));
    const stranger = await (await import('./helpers')).registerUser(t, w.admin, 'dave', '10.9.9.9');
    expect((await stranger.del(`/api/messages/${m.id}`)).statusCode).toBe(404);
    expect((await stranger.req('PATCH', `/api/messages/${m.id}`, { content: 'x' })).statusCode).toBe(404);
  });
});

describe('unread tracking', () => {
  it('reports last message / last read per channel and updates on mark-read', async () => {
    const m1 = json(await send(w.alice, 'one'));
    const m2 = json(await send(w.alice, 'two'));

    const bobView = async () => (await w.bob.get(`/api/servers/${w.serverId}`).then(json)).channels.find((c: any) => c.id === w.generalId);
    let ch = await bobView();
    expect(ch.lastMessageId).toBe(m2.id);
    expect(ch.lastReadId).toBeNull(); // bob has read nothing: unread

    expect((await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: m1.id })).statusCode).toBe(204);
    ch = await bobView();
    expect(ch.lastReadId).toBe(m1.id);
    expect(ch.lastReadId! < ch.lastMessageId!).toBe(true); // still unread

    await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: m2.id });
    // never moves backwards
    await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: m1.id });
    ch = await bobView();
    expect(ch.lastReadId).toBe(m2.id);

    // the author's own messages count as read for them
    const aliceCh = (await w.alice.get(`/api/servers/${w.serverId}`).then(json)).channels.find((c: any) => c.id === w.generalId);
    expect(aliceCh.lastReadId).toBe(m2.id);
    expect((await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: 'nonexistent' })).statusCode).toBe(404);
  });
});
