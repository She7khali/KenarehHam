import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Client, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

/** Reporting a person or a server, "my reports", and the administrators' filters and actions (1.3.0). */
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

const send = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content }).then(json);
const reportUser = (c: Client, userId: string, body: Record<string, unknown> = {}) => c.post(`/api/users/${userId}/report`, { category: 'harassment', reason: 'keeps insulting people', ...body });
const reportServer = (c: Client, serverId: string, body: Record<string, unknown> = {}) => c.post(`/api/servers/${serverId}/report`, { category: 'illegal', reason: 'selling stolen accounts', ...body });
const adminQueue = async (query = 'status=open') => json(await w.admin.get(`/api/admin/reports?${query}`)).items as any[];
const resolve = (c: Client, id: string, action: string, note = '') => c.post(`/api/admin/reports/${id}/resolve`, { action, note });
const myReports = async (c: Client) => json(await c.get('/api/me/reports')).items as any[];

describe('reporting a person', () => {
  it('reaches the administrators with the category, the reason and the server it came from, sealed in the database', async () => {
    const res = await reportUser(w.bob, w.ids.carol, { serverId: w.serverId });
    expect(res.statusCode).toBe(201);
    const [item] = await adminQueue();
    expect(item).toMatchObject({ target: 'user', category: 'harassment', reason: 'keeps insulting people', serverName: 'Gold Hall', kind: null, channelName: null });
    expect(item.reporter.username).toBe('bob');
    expect(item.author.username).toBe('carol');

    const raw: any = await t.rt.ctx.db.execute(sql`select snapshot_enc from reports where target_type = 'user'`);
    const sealed = (raw.rows ?? raw)[0].snapshot_enc as string;
    expect(sealed).not.toContain('carol');

    const detail = json(await w.admin.get(`/api/admin/reports/${item.id}`));
    expect(detail.snapshot).toMatchObject({ username: 'carol', displayName: 'carol', serverName: 'Gold Hall' });
    expect(detail.actions).toEqual(['dismiss', 'suspend_author']);
    expect(detail.history).toEqual({ total: 1, open: 1, actioned: 0 });
  });

  it('only people you know can be reported: strangers look exactly like unknown ids', async () => {
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    const daveId = json(await dave.get('/api/auth/me')).user.id;
    const stranger = await reportUser(w.bob, daveId);
    const unknown = await reportUser(w.bob, 'no-such-user');
    expect(stranger.statusCode).toBe(404);
    expect(unknown.statusCode).toBe(404);
    expect(json(stranger).error.code).toBe(json(unknown).error.code);
    const self = await reportUser(w.bob, w.ids.bob);
    expect(self.statusCode).toBe(400);
    expect(json(self).error.code).toBe('cannot_report_self');
  });

  it('keeps the server only when both people are in it', async () => {
    await reportUser(w.bob, w.ids.carol, { serverId: 'some-other-server' });
    // a server only the reporter is in: not kept either (it would tell the administrators where the reporter is, for nothing)
    const other = json(await w.admin.post('/api/servers', { name: 'Side Room' }));
    const invite = json(await w.admin.post(`/api/servers/${other.server.id}/invites`, {})).code;
    expect((await w.bob.post(`/api/invites/${invite}/join`)).statusCode).toBe(200);
    await reportUser(w.bob, w.ids.alice, { serverId: other.server.id });
    const items = await adminQueue();
    expect(items.map((i) => i.serverId)).toEqual([null, null]);
  });

  it('one open report per person, a new one after it was handled, and a limit per hour', async () => {
    const first = json(await reportUser(w.bob, w.ids.carol)).id;
    const dup = await reportUser(w.bob, w.ids.carol);
    expect(dup.statusCode).toBe(409);
    expect(json(dup).error.code).toBe('already_reported_user');
    expect((await resolve(w.admin, first, 'dismiss')).statusCode).toBe(204);
    expect((await reportUser(w.bob, w.ids.carol)).statusCode).toBe(201);
    expect((await reportUser(w.bob, w.ids.alice)).statusCode).toBe(201);
    let last = 0;
    for (let i = 0; i < 4; i++) last = (await reportUser(w.bob, w.ids.alice)).statusCode;
    expect(last).toBe(429);
  });

  it('refuses unknown categories', async () => {
    expect((await reportUser(w.bob, w.ids.carol, { category: 'boring' })).statusCode).toBe(400);
  });
});

describe('reporting a server', () => {
  it('a member can report the server, the owner cannot, strangers get 404, one open report each', async () => {
    const res = await reportServer(w.bob, w.serverId);
    expect(res.statusCode).toBe(201);
    const [item] = await adminQueue('status=open&target=server');
    expect(item).toMatchObject({ target: 'server', category: 'illegal', serverName: 'Gold Hall' });
    expect(item.author.username).toBe('alice'); // the owner
    const detail = json(await w.admin.get(`/api/admin/reports/${item.id}`));
    expect(detail.snapshot).toMatchObject({ serverName: 'Gold Hall', ownerName: 'alice', members: 3 });
    expect(detail.actions).toEqual(['dismiss', 'suspend_server']);

    const own = await reportServer(w.alice, w.serverId);
    expect(own.statusCode).toBe(400);
    expect(json(own).error.code).toBe('cannot_report_own_server');
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    expect((await reportServer(dave, w.serverId)).statusCode).toBe(404);
    const dup = await reportServer(w.bob, w.serverId);
    expect(dup.statusCode).toBe(409);
    expect(json(dup).error.code).toBe('already_reported_server');
  });

  it('suspending it from the report closes every open report about it', async () => {
    const a = json(await reportServer(w.bob, w.serverId)).id;
    await reportServer(w.carol, w.serverId);
    expect((await resolve(w.admin, a, 'suspend_server', 'abuse')).statusCode).toBe(204);
    expect(await adminQueue()).toHaveLength(0);
    expect((await w.bob.get(`/api/servers/${w.serverId}`)).statusCode).toBe(403);
  });
});

describe("a server's moderators", () => {
  it('see the message reports of their server, never person or server reports', async () => {
    const res = await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'Mods', color: '#d4af37', permissions: permsToString(Permission.ManageMessages) });
    const roleId = json(res).id;
    await w.alice.req('PUT', `/api/servers/${w.serverId}/members/${w.ids.carol}/roles`, { roleIds: [roleId] });

    const m = await send(w.alice, 'something rude');
    await w.bob.post(`/api/messages/${m.id}/report`, { category: 'harassment' });
    const person = json(await reportUser(w.bob, w.ids.alice, { serverId: w.serverId })).id;
    const server = json(await reportServer(w.bob, w.serverId)).id;

    const mod = json(await w.carol.get(`/api/servers/${w.serverId}/reports`)).items as any[];
    expect(mod.map((r) => r.target)).toEqual(['message']);
    for (const id of [person, server]) {
      expect((await w.carol.get(`/api/servers/${w.serverId}/reports/${id}`)).statusCode).toBe(404);
      expect((await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action: 'dismiss' })).statusCode).toBe(404);
    }
    const detail = json(await w.carol.get(`/api/servers/${w.serverId}/reports/${mod[0].id}`));
    expect(detail.history).toBeNull(); // a person's record is for the platform administrators
    expect(detail.actions).toEqual(['dismiss', 'delete_message']);
  });
});

describe('the administrators', () => {
  it('filter the queue by kind, category, person and server', async () => {
    const m = await send(w.carol, 'spam spam spam');
    await w.bob.post(`/api/messages/${m.id}/report`, { category: 'spam' });
    await reportUser(w.bob, w.ids.carol);
    await reportServer(w.carol, w.serverId);
    expect((await adminQueue('status=all')).length).toBe(3);
    expect((await adminQueue('target=message')).map((r) => r.category)).toEqual(['spam']);
    expect((await adminQueue('category=harassment')).map((r) => r.target)).toEqual(['user']);
    expect((await adminQueue(`personId=${w.ids.carol}`)).map((r) => r.target).sort()).toEqual(['message', 'user']);
    expect((await adminQueue(`serverId=${w.serverId}`)).map((r) => r.target).sort()).toEqual(['message', 'server']);
    expect((await w.admin.get('/api/admin/reports?category=nope')).statusCode).toBe(400);
  });

  it('suspend a reported person; actions that do not fit are refused', async () => {
    const id = json(await reportUser(w.bob, w.ids.carol)).id;
    await reportUser(w.alice, w.ids.carol);
    const wrong = await resolve(w.admin, id, 'delete_message');
    expect(wrong.statusCode).toBe(400);
    expect(json(wrong).error.code).toBe('invalid_action');
    expect((await resolve(w.admin, id, 'suspend_server')).statusCode).toBe(400);
    expect((await resolve(w.admin, id, 'suspend_author', 'repeated harassment')).statusCode).toBe(204);
    expect(json(await w.admin.get(`/api/admin/users/${w.ids.carol}`)).user.status).toBe('disabled');
    // both reports about carol were handled together
    expect(await adminQueue()).toHaveLength(0);
    expect(json(await w.admin.get(`/api/admin/users/${w.ids.carol}/reports`))).toEqual({ total: 2, open: 0, actioned: 2 });
  });

  it('have a cheap count for the menu badge, and nobody else can read it', async () => {
    await reportUser(w.bob, w.ids.carol);
    await reportServer(w.bob, w.serverId);
    expect(json(await w.admin.get('/api/admin/reports/count'))).toEqual({ open: 2 });
    expect((await w.bob.get('/api/admin/reports/count')).statusCode).toBe(403);
    expect((await w.bob.get(`/api/admin/users/${w.ids.carol}/reports`)).statusCode).toBe(403);
  });

  it('message reports carry a category too', async () => {
    const m = await send(w.carol, 'hello');
    expect((await w.bob.post(`/api/messages/${m.id}/report`, { category: 'hate', reason: 'slur' })).statusCode).toBe(201);
    expect((await w.bob.post(`/api/messages/${m.id}/report`, { category: 'weird' })).statusCode).toBe(400);
    const [item] = await adminQueue();
    expect(item).toMatchObject({ target: 'message', category: 'hate', kind: 'channel', channelName: 'general' });
  });
});

describe('my reports', () => {
  it('lists what I reported and what became of it, without the moderator note or who handled it', async () => {
    const m = await send(w.carol, 'nasty');
    await w.bob.post(`/api/messages/${m.id}/report`, { category: 'harassment' });
    const person = json(await reportUser(w.bob, w.ids.carol, { serverId: w.serverId })).id;
    await reportServer(w.bob, w.serverId);
    await resolve(w.admin, person, 'suspend_author', 'secret admin note');

    const mine = await myReports(w.bob);
    expect(mine.map((r) => r.target)).toEqual(['server', 'user', 'message']);
    const p = mine.find((r) => r.target === 'user')!;
    expect(p).toMatchObject({ status: 'actioned', category: 'harassment', person: 'carol', username: 'carol', serverName: 'Gold Hall' });
    expect(p.resolvedAt).toBeTruthy();
    expect(mine.find((r) => r.target === 'message')).toMatchObject({ status: 'open', place: 'channel', channelName: 'general', person: 'carol' });
    expect(mine.find((r) => r.target === 'server')).toMatchObject({ serverName: 'Gold Hall', person: null });
    const text = JSON.stringify(mine);
    expect(text).not.toContain('secret admin note');
    expect(text).not.toContain('nasty'); // the reported message is not repeated
    for (const r of mine) {
      expect(r).not.toHaveProperty('note');
      expect(r).not.toHaveProperty('resolvedBy');
      expect(r).not.toHaveProperty('reporter');
    }
    // other people see only their own
    expect(await myReports(w.alice)).toHaveLength(0);
  });

  it('an open report can be withdrawn by the one who filed it, once, and leaves the queue', async () => {
    const id = json(await reportUser(w.bob, w.ids.carol)).id;
    expect((await w.carol.del(`/api/me/reports/${id}`)).statusCode).toBe(404);
    expect((await w.admin.del(`/api/me/reports/${id}`)).statusCode).toBe(404);
    expect((await w.bob.del(`/api/me/reports/${id}`)).statusCode).toBe(204);
    expect((await w.bob.del(`/api/me/reports/${id}`)).statusCode).toBe(409);
    expect((await myReports(w.bob))[0].status).toBe('withdrawn');
    expect(await adminQueue()).toHaveLength(0);
    expect(json(await w.admin.get('/api/admin/reports/count')).open).toBe(0);
    // withdrawn reports do not count against the person
    expect(json(await w.admin.get(`/api/admin/users/${w.ids.carol}/reports`)).total).toBe(0);
    // and the person can be reported again
    expect((await reportUser(w.bob, w.ids.carol)).statusCode).toBe(201);
  });

  it('needs a sign-in', async () => {
    expect((await new Client(t).get('/api/me/reports')).statusCode).toBe(401);
  });
});
