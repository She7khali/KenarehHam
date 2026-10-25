import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { io as connectClient, type Socket } from 'socket.io-client';
import { Permission, permsToString } from '@kenareham/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { totpAt } from '../security/totp';
import { multipartFile } from './fakes';
import { Client, PASSWORD, json, makeTestApp, makeWorld, promote, registerUser, type TestApp, type World } from './helpers';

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
const connect = (c: Client): Promise<Socket> => {
  const s = connectClient(url, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: c.cookie! } });
  sockets.push(s);
  return new Promise((resolve, reject) => {
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
};
const idOf = async (c: Client) => json(await c.get('/api/auth/me')).user.id as string;

// ---------------------------------------------------------------------------------------------------------------------
describe('who may open the new owner pages', () => {
  it('administrators only', async () => {
    for (const path of ['/api/admin/storage', '/api/admin/activity', '/api/admin/security']) {
      expect((await new Client(t).get(path)).statusCode, path).toBe(401);
      expect((await w.bob.get(path)).statusCode, path).toBe(403);
      expect((await w.admin.get(path)).statusCode, path).toBe(200);
    }
  });
});

describe('storage and capacity', () => {
  it('counts messages and files per server, direct messages apart, and reports the disk', async () => {
    await send(w.alice, 'one');
    await send(w.bob, 'two');
    const dm = json(await (async () => {
      await (await import('./helpers')).befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
      return w.alice.post('/api/dms', { userId: w.ids.bob });
    })()).id as string;
    await send(w.alice, 'private', dm);
    const m = multipartFile('note.txt', Buffer.from('x'.repeat(1000)));
    const up = json(await w.bob.req('POST', `/api/channels/${w.generalId}/attachments`, m.payload, m.headers));
    await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'with a file', attachmentIds: [up.id] });

    const s = json(await w.admin.get('/api/admin/storage'));
    expect(s.messages).toBe(4);
    expect(s.uploads).toEqual({ files: 1, bytes: 1000 });
    expect(s.topServers[0]).toMatchObject({ id: w.serverId, name: 'Gold Hall', files: 1, bytes: 1000, messages: 3 });
    expect(s.directMessages).toMatchObject({ files: 0, messages: 1 });
    expect(s.disk.totalBytes).toBeGreaterThan(0);
    expect(s.disk.freeBytes).toBeGreaterThan(0);
    // sizes and counts only: no names or text
    expect(JSON.stringify(s)).not.toContain('note.txt');
    expect(JSON.stringify(s)).not.toContain('private');
  });

  it('answers quickly the second time (short cache) and refreshes after it', async () => {
    await send(w.alice, 'one');
    expect(json(await w.admin.get('/api/admin/storage')).messages).toBe(1);
    await send(w.alice, 'two');
    expect(json(await w.admin.get('/api/admin/storage')).messages).toBe(1); // cached
    t.advanceKv(31_000);
    expect(json(await w.admin.get('/api/admin/storage')).messages).toBe(2);
  });
});

describe('live activity', () => {
  it('counts people online and live voice rooms, and the days of the last two weeks', async () => {
    const before = json(await w.admin.get('/api/admin/activity'));
    expect(before.onlineNow).toBe(0);
    expect(before.voice).toEqual({ rooms: 0, people: 0, calls: 0, screens: 0, cameras: 0, shareOutMbps: 0 });
    expect(before.days).toHaveLength(14);

    await connect(w.alice);
    await connect(w.bob);
    await connect(w.bob); // two tabs of one person count once
    const lounge = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Lounge', type: 'voice' })).id as string;
    expect((await w.bob.post('/api/voice/join', { channelId: lounge })).statusCode).toBe(200);
    await send(w.alice, 'hello');
    t.advanceKv(10_000); // the day counts are cached for 30 seconds; the live numbers are not
    t.advanceKv(25_000);
    await w.bob.post('/api/voice/heartbeat', { channelId: lounge, muted: false, deafened: false, video: false, screen: false });

    const now = json(await w.admin.get('/api/admin/activity'));
    expect(now.onlineNow).toBe(2);
    expect(now.voice).toEqual({ rooms: 1, people: 1, calls: 0, screens: 0, cameras: 0, shareOutMbps: 0 });
    const today = now.days[now.days.length - 1];
    expect(today.messages).toBe(1);
    expect(today.newAccounts).toBeGreaterThanOrEqual(4); // owner, alice, bob, carol
    expect(now.totals.messagesToday).toBe(1);

    expect((await w.bob.post('/api/voice/leave')).statusCode).toBe(204);
    expect(json(await w.admin.get('/api/admin/activity')).voice.rooms).toBe(0);
  });
});

describe('account security overview', () => {
  it('lists administrators without two-step sign-in and counts failed sign-ins per day (no names)', async () => {
    let s = json(await w.admin.get('/api/admin/security'));
    expect(s.accounts).toMatchObject({ active: 4, withTwoFactor: 0, disabled: 0 });
    expect(s.adminsWithoutTwoFactor.map((a: any) => a.username)).toEqual(['owner']);
    expect(s.registrationOpen).toBe(true);
    expect(s.failedSignIns).toHaveLength(7);

    const stranger = new Client(t, undefined, '10.5.5.5');
    await stranger.post('/api/auth/login', { username: 'alice', password: 'wrong-password-123' });
    await stranger.post('/api/auth/login', { username: 'nobody', password: 'wrong-password-123' });
    s = json(await w.admin.get('/api/admin/security'));
    expect(s.failedSignIns[s.failedSignIns.length - 1].count).toBe(2);
    expect(JSON.stringify(s)).not.toContain('nobody');

    const setup = json(await w.admin.post('/api/auth/2fa/setup', { password: PASSWORD }));
    await w.admin.post('/api/auth/2fa/enable', { code: totpAt(setup.secret, t.rt.ctx.now()) });
    s = json(await w.admin.get('/api/admin/security'));
    expect(s.adminsWithoutTwoFactor).toEqual([]);
    expect(s.accounts.withTwoFactor).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('handing the platform to another person', () => {
  const transfer = (c: Client, userId: string, extra: object = {}) => c.post('/api/admin/owner/transfer', { userId, password: PASSWORD, ...extra });

  it('only the owner, with the right password, to an active account', async () => {
    await promote(t, 'alice', 'admin');
    expect((await transfer(w.alice, w.ids.bob)).statusCode).toBe(403);
    expect((await w.admin.post('/api/admin/owner/transfer', { userId: w.ids.bob, password: 'not-the-password' })).statusCode).toBe(401);
    expect(json(await transfer(w.admin, await idOf(w.admin))).error.code).toBe('already_owner');
    await w.admin.post(`/api/admin/users/${w.ids.carol}/disable`);
    expect(json(await transfer(w.admin, w.ids.carol)).error.code).toBe('user_not_active');
    expect((await transfer(w.admin, 'no-such-user')).statusCode).toBe(404);
    expect(json(await w.admin.get('/api/auth/me')).user.role).toBe('owner');
  });

  it('swaps the roles, is audited, and the old owner loses owner-only powers', async () => {
    expect((await transfer(w.admin, w.ids.bob)).statusCode).toBe(204);
    expect(json(await w.bob.get('/api/auth/me')).user.role).toBe('owner');
    expect(json(await w.admin.get('/api/auth/me')).user.role).toBe('admin');
    const count: any = await t.rt.ctx.db.execute(sql`select count(*)::int as n from users where role = 'owner'`);
    expect((count.rows ?? count)[0].n).toBe(1);
    // the old owner can no longer hand over, rename the site or change roles; the new owner can
    expect((await transfer(w.admin, w.ids.carol)).statusCode).toBe(403);
    expect((await w.admin.req('PUT', '/api/admin/brand', { name: 'X' })).statusCode).toBe(403);
    expect((await w.bob.req('PUT', '/api/admin/brand', { name: 'Bob Hall' })).statusCode).toBe(200);
    const audit = json(await w.bob.get('/api/admin/audit?action=owner.transfer')).items;
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toMatchObject({ to: w.ids.bob });
  });

  it('asks for the authenticator code when the owner uses two-step sign-in', async () => {
    const setup = json(await w.admin.post('/api/auth/2fa/setup', { password: PASSWORD }));
    await w.admin.post('/api/auth/2fa/enable', { code: totpAt(setup.secret, t.rt.ctx.now()) });
    expect((await transfer(w.admin, w.ids.bob)).statusCode).toBe(400);
    expect(json(await w.admin.get('/api/auth/me')).user.role).toBe('owner');
    t.rt.ctx.now = () => Date.now() + 60_000;
    expect((await transfer(w.admin, w.ids.bob, { code: totpAt(setup.secret, t.rt.ctx.now()) })).statusCode).toBe(204);
  });
});

describe('handing a server to another member', () => {
  const give = (c: Client, userId: string, confirmName = 'Gold Hall') => c.post(`/api/servers/${w.serverId}/transfer`, { userId, confirmName });
  const owners = async () => {
    const res: any = await t.rt.ctx.db.execute(sql`select owner_id from servers where id = ${w.serverId}`);
    return (res.rows ?? res)[0].owner_id as string;
  };

  it('the owner can, a member cannot, and a stranger learns nothing', async () => {
    expect((await give(w.bob, w.ids.carol)).statusCode).toBe(403);
    const outsider = await registerUser(t, w.admin, 'dave', '10.6.0.9');
    expect((await give(outsider, w.ids.carol)).statusCode).toBe(404);
    expect(await owners()).toBe(w.ids.alice);
  });

  it('needs the server name, an active member, and respects the server limit', async () => {
    expect(json(await give(w.alice, w.ids.bob, 'wrong name')).error.code).toBe('name_mismatch');
    expect(json(await give(w.alice, w.ids.alice)).error.code).toBe('already_owner');
    const outsider = await registerUser(t, w.admin, 'dave', '10.6.0.9');
    expect(json(await give(w.alice, await idOf(outsider))).error.code).toBe('not_a_member');
    await w.admin.post(`/api/admin/users/${w.ids.carol}/disable`);
    expect(json(await give(w.alice, w.ids.carol)).error.code).toBe('not_a_member');
    expect(await owners()).toBe(w.ids.alice);
  });

  it('moves ownership: the new owner has full rights, the old one is an ordinary member and may leave or delete their account', async () => {
    expect((await give(w.alice, w.ids.bob)).statusCode).toBe(204);
    expect(await owners()).toBe(w.ids.bob);
    const members = json(await w.bob.get(`/api/servers/${w.serverId}/members`)).members as any[];
    expect(members.find((m) => m.userId === w.ids.bob).isOwner).toBe(true);
    expect(members.find((m) => m.userId === w.ids.alice).isOwner).toBe(false);
    // alice can now leave (owners cannot) and delete her account
    expect((await w.alice.post(`/api/servers/${w.serverId}/leave`)).statusCode).toBe(204);
    expect((await w.alice.post('/api/auth/delete-account', { password: PASSWORD })).statusCode).toBe(204);
    // bob can delete the server, alice could not
    expect((await w.bob.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Gold Hall' })).statusCode).toBe(204);
  });

  it('a platform administrator can rescue a server whose owner is gone, and it is audited', async () => {
    expect((await give(w.admin, w.ids.carol)).statusCode).toBe(204);
    expect(await owners()).toBe(w.ids.carol);
    const audit = json(await w.admin.get('/api/admin/audit?action=server.transfer')).items;
    expect(audit[0].meta).toMatchObject({ from: w.ids.alice, to: w.ids.carol });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('branding', () => {
  const png = (size = 600) => sharp({ create: { width: size, height: size, channels: 3, background: '#d4af37' } }).png().toBuffer();
  const uploadLogo = (c: Client, data: Buffer, name = 'logo.png') => {
    const m = multipartFile(name, data, 'image/png');
    return c.req('POST', '/api/admin/brand/logo', m.payload, m.headers);
  };
  const brand = async () => json(await new Client(t).get('/api/public-config')).brand;

  it('starts with the default name and no logo, visible without signing in', async () => {
    expect(await brand()).toEqual({ name: 'Kenareham', welcome: '', logoVersion: null });
    expect((await new Client(t).get('/api/brand/logo')).statusCode).toBe(404);
  });

  it('the owner sets the name and welcome text; nobody else can; limits apply', async () => {
    await promote(t, 'alice', 'admin');
    expect((await w.alice.req('PUT', '/api/admin/brand', { name: 'Evil' })).statusCode).toBe(403);
    expect((await w.bob.req('PUT', '/api/admin/brand', { name: 'Evil' })).statusCode).toBe(403);
    const ok = await w.admin.req('PUT', '/api/admin/brand', { name: '  Gold Hall Chat ', welcome: 'Welcome, friends. Be kind.' });
    expect(ok.statusCode).toBe(200);
    expect(await brand()).toMatchObject({ name: 'Gold Hall Chat', welcome: 'Welcome, friends. Be kind.' });
    expect((await w.admin.req('PUT', '/api/admin/brand', { name: '' })).statusCode).toBe(400);
    expect((await w.admin.req('PUT', '/api/admin/brand', { name: 'x'.repeat(41) })).statusCode).toBe(400);
    expect((await w.admin.req('PUT', '/api/admin/brand', { welcome: 'x'.repeat(301) })).statusCode).toBe(400);
    expect((await w.admin.req('PUT', '/api/admin/brand', { welcome: '' })).statusCode).toBe(200);
    expect((await brand()).welcome).toBe('');
    expect(await brand()).toMatchObject({ name: 'Gold Hall Chat' });
  });

  it('stores only a clean, small WebP of an uploaded picture, served publicly', async () => {
    const res = await uploadLogo(w.admin, await png(600));
    expect(res.statusCode, res.body).toBe(200);
    expect((await brand()).logoVersion).toEqual(expect.any(Number));
    const img = await new Client(t).get('/api/brand/logo');
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/webp');
    const meta = await sharp(img.rawPayload).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(256);
    expect(img.rawPayload.length).toBeLessThan(100_000);
  });

  it('refuses what is not a picture, scripts in disguise, and files that are too big; only the owner may upload', async () => {
    await promote(t, 'alice', 'admin');
    expect((await uploadLogo(w.alice, await png(64))).statusCode).toBe(403);
    expect(json(await uploadLogo(w.admin, Buffer.from('just some text'))).error.code).toBe('logo_type');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(json(await uploadLogo(w.admin, svg, 'logo.svg')).error.code).toBe('logo_type');
    expect((await uploadLogo(w.admin, Buffer.alloc(3 * 1024 * 1024, 1))).statusCode).toBe(413);
    expect((await brand()).logoVersion).toBeNull();
  });

  it('can be removed again', async () => {
    await uploadLogo(w.admin, await png(100));
    expect((await w.admin.del('/api/admin/brand/logo')).statusCode).toBe(200);
    expect((await brand()).logoVersion).toBeNull();
    expect((await new Client(t).get('/api/brand/logo')).statusCode).toBe(404);
    expect((await w.bob.del('/api/admin/brand/logo')).statusCode).toBe(403);
  });
});

describe('announcement', () => {
  const read = async (c: Client) => json(await c.get('/api/announcement')).announcement;

  it('is shown to every signed-in person, set by administrators only, and can be cleared', async () => {
    expect((await new Client(t).get('/api/announcement')).statusCode).toBe(401);
    expect(await read(w.bob)).toBeNull();
    expect((await w.bob.req('PUT', '/api/admin/announcement', { text: 'hi' })).statusCode).toBe(403);
    const res = await w.admin.req('PUT', '/api/admin/announcement', { text: 'Maintenance tonight at 22:00', level: 'warning' });
    expect(res.statusCode).toBe(200);
    expect(await read(w.bob)).toMatchObject({ text: 'Maintenance tonight at 22:00', level: 'warning', expiresAt: null });
    expect(await read(w.carol)).toMatchObject({ text: 'Maintenance tonight at 22:00' });
    expect((await w.admin.del('/api/admin/announcement')).statusCode).toBe(204);
    expect(await read(w.bob)).toBeNull();
  });

  it('expires by itself, is plain text with a length limit, and a new one replaces the old', async () => {
    await w.admin.req('PUT', '/api/admin/announcement', { text: 'short lived', expiresInHours: 1 });
    expect(await read(w.bob)).toMatchObject({ text: 'short lived' });
    t.rt.ctx.now = () => Date.now() + 2 * 3_600_000;
    expect(await read(w.bob)).toBeNull();
    t.rt.ctx.now = Date.now;
    expect((await w.admin.req('PUT', '/api/admin/announcement', { text: '' })).statusCode).toBe(400);
    expect((await w.admin.req('PUT', '/api/admin/announcement', { text: 'x'.repeat(501) })).statusCode).toBe(400);
    await w.admin.req('PUT', '/api/admin/announcement', { text: 'first' });
    const second = json(await w.admin.req('PUT', '/api/admin/announcement', { text: 'second' }));
    expect((await read(w.bob)).id).toBe(second.id);
  });

  it('tells connected people at once', async () => {
    const s = await connect(w.bob);
    const got: unknown[] = [];
    s.on('announcement.changed', (p) => got.push(p));
    await w.admin.req('PUT', '/api/admin/announcement', { text: 'live' });
    await sleep(100);
    expect(got).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('moderators and reports', () => {
  const modRole = async () => {
    const res = await w.alice.post(`/api/servers/${w.serverId}/roles`, { name: 'Mods', color: '#d4af37', permissions: permsToString(Permission.ManageMessages) });
    const roleId = json(res).id as string;
    await w.alice.req('PUT', `/api/servers/${w.serverId}/members/${w.ids.carol}/roles`, { roleIds: [roleId] });
  };
  const report = (c: Client, messageId: string, reason = 'abusive') => c.post(`/api/messages/${messageId}/report`, { reason });
  const queue = async (c: Client, status = 'open') => json(await c.get(`/api/servers/${w.serverId}/reports?status=${status}`));

  it("only members who can manage messages see the server's reports", async () => {
    const bad = await send(w.bob, 'rude words');
    await report(w.alice, bad.id);
    expect((await w.bob.get(`/api/servers/${w.serverId}/reports`)).statusCode).toBe(403);
    expect((await w.carol.get(`/api/servers/${w.serverId}/reports`)).statusCode).toBe(403);
    await modRole();
    const q = await queue(w.carol);
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ status: 'open', serverName: 'Gold Hall' });
    expect(JSON.stringify(q)).not.toContain('rude words'); // the queue never holds text
    const outsider = await registerUser(t, w.admin, 'dave', '10.6.0.9');
    expect((await outsider.get(`/api/servers/${w.serverId}/reports`)).statusCode).toBe(404);
    // the platform administrators' queue is unchanged
    expect(json(await w.admin.get('/api/admin/reports')).items).toHaveLength(1);
  });

  it('a moderator opens a report (audited), dismisses or deletes the message, but cannot suspend accounts', async () => {
    await modRole();
    const bad = await send(w.bob, 'rude words');
    const { id } = json(await report(w.alice, bad.id));
    const detail = json(await w.carol.get(`/api/servers/${w.serverId}/reports/${id}`));
    expect(detail.snapshot.content).toBe('rude words');
    expect(json(await w.admin.get('/api/admin/audit?action=report.view')).items).toHaveLength(1);

    for (const action of ['suspend_author', 'delete_and_suspend']) {
      const r = await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action });
      expect(r.statusCode, action).toBe(400);
    }
    expect(json(await w.bob.get('/api/auth/me')).user.status).toBe('active');

    expect((await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action: 'delete_message', note: 'removed' })).statusCode).toBe(204);
    const history = json(await w.alice.get(`/api/channels/${w.generalId}/messages`)).items;
    expect(history.map((m: any) => m.content)).not.toContain('rude words');
    expect((await queue(w.carol, 'resolved')).items[0]).toMatchObject({ status: 'actioned', note: 'removed' });
    expect(json(await w.admin.get('/api/admin/reports?status=resolved')).items).toHaveLength(1);
    expect((await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action: 'dismiss' })).statusCode).toBe(409);
  });

  it('a moderator cannot judge a report about their own message or one they filed', async () => {
    await modRole();
    const mine = await send(w.carol, 'my own message');
    const { id } = json(await report(w.bob, mine.id));
    const own = await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action: 'dismiss' });
    expect(own.statusCode).toBe(403);
    expect(json(own).error.code).toBe('own_report');
    const other = await send(w.bob, 'something rude');
    const filed = json(await report(w.carol, other.id)).id as string;
    expect((await w.carol.post(`/api/servers/${w.serverId}/reports/${filed}/resolve`, { action: 'dismiss' })).statusCode).toBe(403);
    // a platform administrator can, and sees both
    expect((await w.admin.post(`/api/admin/reports/${id}/resolve`, { action: 'dismiss' })).statusCode).toBe(204);
  });

  it("cannot reach another server's reports or direct-message reports", async () => {
    await modRole();
    const other = json(await w.admin.post('/api/servers', { name: 'Other' }));
    const otherChannel = other.channels.find((c: any) => c.type === 'text').id as string;
    const invite = json(await w.admin.post(`/api/servers/${other.server.id}/invites`, {})).code as string;
    await w.bob.post(`/api/invites/${invite}/join`);
    await w.alice.post(`/api/invites/${invite}/join`);
    const msg = await send(w.bob, 'bad over there', otherChannel);
    const { id } = json(await report(w.alice, msg.id));
    expect((await w.carol.get(`/api/servers/${w.serverId}/reports/${id}`)).statusCode).toBe(404);
    expect((await w.carol.post(`/api/servers/${w.serverId}/reports/${id}/resolve`, { action: 'dismiss' })).statusCode).toBe(404);
    expect((await queue(w.carol)).items).toHaveLength(0);

    await (await import('./helpers')).befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
    const dm = json(await w.alice.post('/api/dms', { userId: w.ids.bob })).id as string;
    const dmMsg = await send(w.bob, 'private bad', dm);
    await report(w.alice, dmMsg.id);
    expect((await queue(w.carol)).items).toHaveLength(0);
    expect(json(await w.admin.get('/api/admin/reports')).items).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('bulk actions', () => {
  it('disables, enables and signs out several people; what the actor may not manage is skipped', async () => {
    await promote(t, 'carol', 'admin');
    const ownerId = await idOf(w.admin);
    const r = json(await w.alice.post('/api/admin/users/bulk', { ids: [w.ids.bob], action: 'disable' }));
    expect(r.error?.code).toBe('admin_only'); // members cannot use the admin area at all

    // an administrator (carol) may manage normal members, not the owner, not herself, not other administrators
    const res = json(await w.carol.post('/api/admin/users/bulk', { ids: [w.ids.bob, w.ids.alice, ownerId, w.ids.carol, 'no-such-user'], action: 'disable' }));
    expect(res).toEqual({ done: 2, skipped: 3 });
    expect(json(await w.admin.get(`/api/admin/users/${w.ids.bob}`)).user.status).toBe('disabled');
    expect((await w.bob.get('/api/auth/me')).statusCode).toBe(401); // signed out at once
    expect(json(await w.admin.get('/api/admin/users/' + ownerId)).user.status).toBe('active');

    expect(json(await w.carol.post('/api/admin/users/bulk', { ids: [w.ids.bob, w.ids.alice], action: 'enable' }))).toEqual({ done: 2, skipped: 0 });
    expect(json(await w.admin.get(`/api/admin/users/${w.ids.bob}`)).user.status).toBe('active');

    await w.bob.post('/api/auth/login', { username: 'bob', password: PASSWORD });
    expect(json(await w.carol.post('/api/admin/users/bulk', { ids: [w.ids.bob], action: 'logout' }))).toEqual({ done: 1, skipped: 0 });
    expect((await w.bob.get('/api/auth/me')).statusCode).toBe(401);
    const audit = json(await w.admin.get('/api/admin/audit?action=user.disable&limit=10')).items;
    expect(audit).toHaveLength(2);
  });

  it('validates the request and limits its size', async () => {
    expect((await w.admin.post('/api/admin/users/bulk', { ids: [], action: 'disable' })).statusCode).toBe(400);
    expect((await w.admin.post('/api/admin/users/bulk', { ids: ['a'], action: 'delete' })).statusCode).toBe(400);
    expect((await w.admin.post('/api/admin/users/bulk', { ids: Array.from({ length: 101 }, (_, i) => `u${i}`), action: 'disable' })).statusCode).toBe(400);
  });

  it('revokes several referral codes at once', async () => {
    const made = json(await w.admin.post('/api/admin/referrals', { count: 3, maxUses: 1, expiresInDays: 7 })).items as any[];
    const ids = made.map((c) => c.id);
    expect(json(await w.admin.post('/api/admin/referrals/bulk-revoke', { ids: [ids[0], ids[1], 'unknown'] }))).toEqual({ done: 2, skipped: 1 });
    expect(json(await w.admin.post('/api/admin/referrals/bulk-revoke', { ids: [ids[0], ids[2]] }))).toEqual({ done: 1, skipped: 1 }); // the first is already revoked
    const stranger = new Client(t, undefined, '10.7.0.1');
    const used = await stranger.post('/api/auth/register', { username: 'eve', displayName: 'Eve', password: PASSWORD, referralCode: made[0].code });
    expect(used.statusCode).toBe(400);
    expect((await w.bob.post('/api/admin/referrals/bulk-revoke', { ids })).statusCode).toBe(403);
  });
});
