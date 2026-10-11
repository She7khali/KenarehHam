import { sql } from 'drizzle-orm';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { multipartFile } from './fakes';
import { Client, json, makeTestApp, makeWorld, promote, registerUser, type TestApp, type World } from './helpers';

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
const send = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content }).then(json);
const report = (c: Client, messageId: string, reason = 'abusive') => c.post(`/api/messages/${messageId}/report`, { reason });
const queue = async (status = 'open') => json(await w.admin.get(`/api/admin/reports?status=${status}`));
const auditActions = async () => json(await w.admin.get('/api/admin/audit?limit=100')).items.map((e: any) => e.action);

describe('reporting a message', () => {
  it('stores a sealed snapshot of that one message and queues it for admins', async () => {
    const bad = await send(w.bob, 'You are all idiots and I will find you');
    const res = await report(w.carol, bad.id, 'Threats against members');
    expect(res.statusCode).toBe(201);

    const q = await queue();
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ status: 'open', reason: 'Threats against members', serverName: 'Gold Hall', channelName: 'general', messageExists: true });
    expect(q.items[0].reporter.username).toBe('carol');
    expect(q.items[0].author.username).toBe('bob');
    // the queue itself never contains message text
    expect(JSON.stringify(q)).not.toContain('idiots');

    // the database holds the snapshot encrypted, bound to its report id
    const raw: any = await t.rt.ctx.db.execute(sql`select id, snapshot_enc, reason from reports`);
    const row = (raw.rows ?? raw)[0];
    expect(row.snapshot_enc).not.toContain('idiots');
    expect(t.rt.ctx.keyring.openText(row.snapshot_enc, 'messages', `report:${row.id}`)).toContain('idiots');
    expect(() => t.rt.ctx.keyring.openText(row.snapshot_enc, 'messages', 'report:other')).toThrow();
  });

  it('an admin sees the message only by opening the report, and that is audited', async () => {
    const bad = await send(w.bob, 'badword spam spam');
    const { id } = json(await report(w.carol, bad.id));
    expect(await auditActions()).not.toContain('report.view');
    const detail = json(await w.admin.get(`/api/admin/reports/${id}`));
    expect(detail.snapshot).toMatchObject({ content: 'badword spam spam', authorName: 'bob', channelName: 'general', serverName: 'Gold Hall' });
    expect(await auditActions()).toContain('report.view');
    expect(JSON.stringify(json(await w.admin.get('/api/admin/audit?limit=100')))).not.toContain('badword'); // content is never written to the audit log
  });

  it('the snapshot survives edits and deletion of the original', async () => {
    const bad = await send(w.bob, 'original offensive text');
    const { id } = json(await report(w.carol, bad.id));
    await w.bob.req('PATCH', `/api/messages/${bad.id}`, { content: 'innocent now' });
    expect(json(await w.admin.get(`/api/admin/reports/${id}`)).snapshot.content).toBe('original offensive text');
    await w.bob.del(`/api/messages/${bad.id}`);
    const detail = json(await w.admin.get(`/api/admin/reports/${id}`));
    expect(detail.snapshot.content).toBe('original offensive text');
    expect(detail.messageExists).toBe(false);
  });

  it('includes attachment names in the snapshot', async () => {
    const m = multipartFile('evidence.txt', Buffer.from('x'), 'text/plain');
    const att = json(await w.bob.req('POST', `/api/channels/${w.generalId}/attachments`, m.payload, m.headers));
    const msg = json(await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'look', attachmentIds: [att.id] }));
    const { id } = json(await report(w.carol, msg.id));
    expect(json(await w.admin.get(`/api/admin/reports/${id}`)).snapshot.attachments).toEqual(['evidence.txt']);
  });

  it('only people who can read the message can report it; no self-reports; no duplicates; rate limited', async () => {
    const m = await send(w.bob, 'reportable');
    const dave = await registerUser(t, w.admin, 'dave', '10.80.0.1');
    expect((await report(dave, m.id)).statusCode).toBe(404); // outsiders cannot even see it
    const self = await report(w.bob, m.id);
    expect(self.statusCode).toBe(400);
    expect(json(self).error.code).toBe('cannot_report_self');
    expect((await report(w.carol, m.id)).statusCode).toBe(201);
    const dup = await report(w.carol, m.id);
    expect(dup.statusCode).toBe(409);
    expect(json(dup).error.code).toBe('already_reported');
    expect((await report(w.carol, 'nope')).statusCode).toBe(404);

    // 5 reports per hour
    let last = 0;
    for (let i = 0; i < 6; i++) {
      const x = await send(w.bob, `report me ${i}`);
      last = (await report(w.alice, x.id)).statusCode;
    }
    expect(last).toBe(429);
  });

  it('is invisible to non-admins', async () => {
    const m = await send(w.bob, 'x');
    const { id } = json(await report(w.carol, m.id));
    for (const c of [w.alice, w.bob, w.carol]) {
      expect((await c.get('/api/admin/reports')).statusCode).toBe(403);
      expect((await c.get(`/api/admin/reports/${id}`)).statusCode).toBe(403);
      expect((await c.post(`/api/admin/reports/${id}/resolve`, { action: 'dismiss' })).statusCode).toBe(403);
    }
  });
});

describe('handling reports', () => {
  it('dismiss: closes every open report about the same message', async () => {
    const m = await send(w.bob, 'borderline joke');
    const a = json(await report(w.carol, m.id)).id;
    await report(w.alice, m.id);
    expect((await queue()).items).toHaveLength(2);
    expect((await w.admin.post(`/api/admin/reports/${a}/resolve`, { action: 'dismiss', note: 'fine' })).statusCode).toBe(204);
    expect((await queue()).items).toHaveLength(0);
    const resolved = (await queue('resolved')).items;
    expect(resolved).toHaveLength(2);
    expect(resolved[0]).toMatchObject({ status: 'dismissed', note: 'fine', resolvedBy: { username: 'owner' } });
    expect((await w.admin.post(`/api/admin/reports/${a}/resolve`, { action: 'dismiss' })).statusCode).toBe(409);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`).then(json)).items).toHaveLength(1); // the message stays
  });

  it('delete message: removes it (and its files) for everyone', async () => {
    const m = await send(w.bob, 'remove me');
    const { id } = json(await report(w.carol, m.id));
    expect((await w.admin.post(`/api/admin/reports/${id}/resolve`, { action: 'delete_message' })).statusCode).toBe(204);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`).then(json)).items).toEqual([]);
    expect((await queue('resolved')).items[0]).toMatchObject({ status: 'actioned', messageExists: false });
    expect(await auditActions()).toEqual(expect.arrayContaining(['report.create', 'report.resolve']));
  });

  it('suspend author: disables the account and ends their sessions immediately', async () => {
    const m = await send(w.bob, 'last straw');
    const { id } = json(await report(w.carol, m.id));
    expect((await w.admin.post(`/api/admin/reports/${id}/resolve`, { action: 'suspend_author' })).statusCode).toBe(204);
    expect((await w.bob.get('/api/auth/me')).statusCode).toBe(401);
    const users = json(await w.admin.get('/api/admin/users?q=bob')).items;
    expect(users[0].status).toBe('disabled');
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`).then(json)).items).toHaveLength(1); // message kept
  });

  it('delete and suspend does both; hierarchy rules still apply to who may be suspended', async () => {
    // a second platform admin cannot suspend another admin, so the whole action is refused and nothing changes
    await promote(t, 'alice', 'admin');
    const admin2 = await registerUser(t, w.admin, 'admin2', '10.81.0.1');
    await promote(t, 'admin2', 'admin');
    const m = await send(w.alice, 'an admin said this');
    const { id } = json(await report(w.carol, m.id));
    const refused = await admin2.post(`/api/admin/reports/${id}/resolve`, { action: 'delete_and_suspend' });
    expect(refused.statusCode).toBe(403);
    expect((await queue()).items).toHaveLength(1);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`).then(json)).items).toHaveLength(1);

    // the owner may
    expect((await w.admin.post(`/api/admin/reports/${id}/resolve`, { action: 'delete_and_suspend', note: 'rules' })).statusCode).toBe(204);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`).then(json)).items).toEqual([]);
    expect((await w.alice.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('shows open reports in the admin overview', async () => {
    expect(json(await w.admin.get('/api/admin/overview')).reports.open).toBe(0);
    const m = await send(w.bob, 'x');
    await report(w.carol, m.id);
    expect(json(await w.admin.get('/api/admin/overview')).reports.open).toBe(1);
  });
});

describe('realtime', () => {
  const connect = (c: Client): Promise<Socket> => {
    const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: c.cookie! } });
    sockets.push(s);
    return new Promise((res, rej) => {
      s.once('connect', () => res(s));
      s.once('connect_error', rej);
    });
  };

  it('pushes new reports to connected admins only', async () => {
    const adminSock = await connect(w.admin);
    const memberSock = await connect(w.alice);
    const forAdmin: any[] = [];
    const forMember: any[] = [];
    adminSock.on('report.new', (p) => forAdmin.push(p));
    memberSock.on('report.new', (p) => forMember.push(p));
    const m = await send(w.bob, 'x');
    const { id } = json(await report(w.carol, m.id));
    await sleep(250);
    expect(forAdmin).toEqual([{ id, serverId: w.serverId }]);
    expect(forMember).toEqual([]);
  });
});
