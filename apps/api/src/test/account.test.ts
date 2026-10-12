import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { totpAt } from '../security/totp';
import { Client, PASSWORD, befriend, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  w = await makeWorld(t);
  await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
  await befriend(w.carol, w.ids.carol, w.bob, w.ids.bob);
});

const del = (c: Client, body: object = {}) => c.post('/api/auth/delete-account', { password: PASSWORD, ...body });
const send = (c: Client, ch: string, content: string) => c.post(`/api/channels/${ch}/messages`, { content });
const history = async (c: Client, ch: string) => json(await c.get(`/api/channels/${ch}/messages`)).items as any[];
const count = async (q: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(q));
  return (res.rows ?? res)[0].n;
};
const members = async (c: Client) => (json(await c.get(`/api/servers/${w.serverId}/members`)).members as any[]).map((m) => m.userId);

describe('who may delete their account', () => {
  it('needs a login and the right password', async () => {
    expect((await del(new Client(t))).statusCode).toBe(401);
    expect((await del(w.bob, { password: 'not-the-password' })).statusCode).toBe(401);
    expect(json(await w.bob.get('/api/auth/me')).user.status).toBe('active');
  });

  it('refuses the platform owner, and people who still own a server', async () => {
    expect(json(await del(w.admin)).error.code).toBe('owner_cannot_delete');
    const res = await del(w.alice);
    expect(res.statusCode).toBe(409);
    expect(json(res).error.code).toBe('owns_servers');
    expect((await w.alice.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Gold Hall' })).statusCode).toBeLessThan(300);
    expect((await del(w.alice)).statusCode).toBe(204);
  });

  it('asks for the authenticator code when two-factor is on', async () => {
    const setup = json(await w.bob.post('/api/auth/2fa/setup', { password: PASSWORD }));
    expect((await w.bob.post('/api/auth/2fa/enable', { code: totpAt(setup.secret, t.rt.ctx.now()) })).statusCode).toBe(200);
    t.advanceKv(0);
    expect((await del(w.bob)).statusCode).toBe(400);
    expect((await del(w.bob, { code: '000000' })).statusCode).toBe(400);
    expect(json(await w.bob.get('/api/auth/me')).user.status).toBe('active');
    t.rt.ctx.now = () => Date.now() + 60_000; // the code of the next time step (the first one was used when enabling)
    expect((await del(w.bob, { code: totpAt(setup.secret, t.rt.ctx.now()) })).statusCode).toBe(204);
  });

  it('limits password guessing here like everywhere else', async () => {
    for (let i = 0; i < 10; i++) await del(w.bob, { password: 'wrong-password-123' });
    expect((await del(w.bob, { password: PASSWORD })).statusCode).toBe(429);
  });
});

describe('what deleting removes', () => {
  it('signs the person out everywhere, frees the username and removes them from servers, friends and groups', async () => {
    const group = json(await w.bob.post('/api/dms', { memberIds: [w.ids.alice, w.ids.carol], name: 'trio' })).id as string;
    expect(await members(w.alice)).toContain(w.ids.bob);

    expect((await del(w.bob)).statusCode).toBe(204);

    expect((await w.bob.get('/api/auth/me')).statusCode).toBe(401);
    expect((await new Client(t, undefined, '10.7.7.7').post('/api/auth/login', { username: 'bob', password: PASSWORD })).statusCode).toBe(401);
    expect(await members(w.alice)).not.toContain(w.ids.bob);
    const friends = json(await w.alice.get('/api/friends')).friends as any[];
    expect(friends.map((f) => f.id)).not.toContain(w.ids.bob);
    const g = json(await w.alice.get(`/api/dms/${group}`));
    expect(g.participants.map((p: any) => p.id).sort()).toEqual([w.ids.alice, w.ids.carol].sort());

    const [row] = ((await t.rt.ctx.db.execute(sql`select username, username_lower, display_name, password_hash, status from users where id = ${w.ids.bob}`)) as any).rows ?? [];
    expect(row).toMatchObject({ display_name: 'Deleted user', status: 'deleted', password_hash: '!deleted' });
    expect(row.username).not.toBe('bob');
    expect(row.username_lower).toBe(`deleted:${w.ids.bob}`);

    // the name can be taken again by somebody else
    const again = await registerUser(t, w.admin, 'bob', '10.7.7.8');
    expect(json(await again.get('/api/auth/me')).user.username).toBe('bob');
  });

  it('keeps messages as "Deleted user" when asked to, so conversations still make sense', async () => {
    await send(w.bob, w.generalId, 'a message that stays');
    const dm = json(await w.alice.post('/api/dms', { userId: w.ids.bob })).id as string;
    await send(w.bob, dm, 'a private one that stays too');

    await del(w.bob, { deleteMessages: false });

    const general = await history(w.alice, w.generalId);
    expect(general.map((m) => m.content)).toContain('a message that stays');
    expect(general.find((m) => m.content === 'a message that stays').author.displayName).toBe('Deleted user');
    expect((await history(w.alice, dm)).map((m) => m.content)).toContain('a private one that stays too');
    // nobody can write to a person who is gone
    expect((await send(w.alice, dm, 'hello?')).statusCode).toBe(403);
  });

  it('removes every message and file when asked to', async () => {
    await send(w.bob, w.generalId, 'gone soon');
    const reply = await send(w.alice, w.generalId, 'a reply to bob');
    expect(reply.statusCode).toBe(201);
    const dm = json(await w.alice.post('/api/dms', { userId: w.ids.bob })).id as string;
    await send(w.bob, dm, 'private, gone soon');
    await send(w.alice, dm, 'alice keeps writing');
    const before = await count(`select count(*)::int as n from messages where author_id = '${w.ids.bob}'`);
    expect(before).toBe(2);

    await del(w.bob, { deleteMessages: true });

    expect(await count(`select count(*)::int as n from messages where author_id = '${w.ids.bob}'`)).toBe(0);
    expect((await history(w.alice, w.generalId)).map((m) => m.content)).toEqual(['a reply to bob']);
    expect((await history(w.alice, dm)).map((m) => m.content)).toEqual(['alice keeps writing']);
  });

  it('drops reactions, mentions, blocks, notification devices and the audit trail records it', async () => {
    const m = json(await send(w.alice, w.generalId, 'react to me')).id as string;
    await w.bob.put(`/api/channels/${w.generalId}/messages/${m}/reactions/%F0%9F%91%8D`);
    await w.carol.put(`/api/me/blocks/${w.ids.bob}`);
    await w.bob.post('/api/push/subscribe', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
    });

    await del(w.bob);

    expect(await count(`select count(*)::int as n from message_reactions where user_id = '${w.ids.bob}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from user_blocks where blocked_id = '${w.ids.bob}' or blocker_id = '${w.ids.bob}'`)).toBe(0);
    expect(await count(`select count(*)::int as n from push_subscriptions where user_id = '${w.ids.bob}'`)).toBe(0);
    const audit = json(await w.admin.get('/api/admin/audit?action=account.delete'));
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0].meta).toMatchObject({ deleteMessages: false });
  });

  it('is visible to admins as a deleted account that cannot be brought back', async () => {
    await del(w.bob);
    const detail = json(await w.admin.get(`/api/admin/users/${w.ids.bob}`));
    expect(detail.user).toMatchObject({ status: 'deleted', displayName: 'Deleted user' });
    expect((await w.admin.post(`/api/admin/users/${w.ids.bob}/enable`)).statusCode).toBe(400);
    const list = json(await w.admin.get('/api/admin/users?q=deleted')).items as any[];
    expect(list.find((u) => u.id === w.ids.bob)?.status).toBe('deleted');
  });

  it('does not show a deleted person in people search or let anyone start a conversation with them', async () => {
    await del(w.bob);
    const found = json(await w.alice.get('/api/people?q=bob')).people as any[];
    expect(found.map((p) => p.id)).not.toContain(w.ids.bob);
    expect((await w.alice.post('/api/dms', { userId: w.ids.bob })).statusCode).toBe(403); // the same generic answer as for anybody who is not available
    expect((await w.alice.post('/api/friends/requests', { userId: w.ids.bob })).statusCode).toBeGreaterThanOrEqual(400);
  });
});
