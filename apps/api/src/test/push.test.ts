import { sql } from 'drizzle-orm';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAllowedPushEndpoint } from '../push';
import { Client, befriend, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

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
  await befriend(w.alice, w.ids.alice, w.bob, w.ids.bob);
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** push delivery runs in the background: wait until the fake sender has seen n messages (or give up) */
async function pushes(n: number, timeoutMs = 1500): Promise<typeof t.pushSender.payloads> {
  const until = Date.now() + timeoutMs;
  while (t.pushSender.sent.length < n && Date.now() < until) await sleep(15);
  return t.pushSender.payloads;
}
/** nothing (more) should arrive */
async function quiet(): Promise<number> {
  await sleep(150);
  return t.pushSender.sent.length;
}

let counter = 0;
const sub = (host = 'fcm.googleapis.com') => ({
  endpoint: `https://${host}/fcm/send/device-${++counter}`,
  keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
  lang: 'en',
});
const subscribe = (c: Client, body = sub()) => c.post('/api/push/subscribe', body);
const dmWith = async (a: Client, bId: string) => json(await a.post('/api/dms', { userId: bId })).id as string;
const send = (c: Client, ch: string, content: string) => c.post(`/api/channels/${ch}/messages`, { content });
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

describe('which push services are accepted', () => {
  it('accepts the browser vendors and nothing else (the server must not be steered at internal addresses)', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/abc', 'https://wns2-par02p.notify.windows.com/w/?token=x']) {
      expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc', // not https
      'https://fcm.googleapis.com:8443/x', // other port
      'https://fcm.googleapis.com.evil.example/x', // look-alike
      'https://evil.example/fcm.googleapis.com',
      'https://user:pw@fcm.googleapis.com/x',
      'https://postgres/x',
      'https://localhost/x',
      'https://127.0.0.1/x',
      'https://169.254.169.254/latest/meta-data',
      'https://caddy:8081/twirp/x',
      'not a url',
    ]) {
      expect(isAllowedPushEndpoint(bad), bad).toBe(false);
    }
  });

  it('rejects other endpoints at the API and stores nothing', async () => {
    for (const host of ['169.254.169.254', 'postgres', 'evil.example']) {
      const res = await subscribe(w.bob, sub(host));
      expect(res.statusCode, host).toBe(400);
    }
    expect(await count('push_subscriptions')).toBe(0);
  });
});

describe('setup and sign-in', () => {
  it('needs a login for every route', async () => {
    const anon = new Client(t);
    expect((await anon.get('/api/push/config')).statusCode).toBe(401);
    expect((await anon.post('/api/push/subscribe', sub())).statusCode).toBe(401);
    expect((await anon.get('/api/me/notifications')).statusCode).toBe(401);
  });

  it('hands out a stable public key and keeps the private half sealed', async () => {
    const a = json(await w.bob.get('/api/push/config'));
    const b = json(await w.alice.get('/api/push/config'));
    expect(a.enabled).toBe(true);
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b.publicKey).toBe(a.publicKey);
    const res: any = await t.rt.ctx.db.execute(sql`select value from settings where key = 'push_vapid'`);
    const stored = (res.rows ?? res)[0].value;
    expect(stored.publicKey).toBe(a.publicKey);
    expect(stored.privateEnc).not.toMatch(/^[A-Za-z0-9_-]{43}$/); // a raw P-256 private key would be 43 characters
    expect(JSON.stringify(stored)).not.toContain('PRIVATE');
  });

  it('stores the endpoint sealed, not readable in the database', async () => {
    const s = sub();
    expect((await subscribe(w.bob, s)).statusCode).toBe(204);
    const res: any = await t.rt.ctx.db.execute(sql`select endpoint_hash, data_enc from push_subscriptions`);
    const row = (res.rows ?? res)[0];
    expect(JSON.stringify(row)).not.toContain('device-');
    expect(JSON.stringify(row)).not.toContain(s.keys.auth);
  });

  it('keeps one row per browser and hands it to whoever signs in last; at most 10 per person', async () => {
    const s = sub();
    await subscribe(w.bob, s);
    await subscribe(w.bob, s);
    expect(await count('push_subscriptions')).toBe(1);
    await subscribe(w.carol, s); // same browser, different account
    expect(await count('push_subscriptions')).toBe(1);
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'hello');
    expect(await quiet()).toBe(0); // it belongs to carol now, who is not in that conversation

    for (let i = 0; i < 12; i++) await subscribe(w.bob, sub());
    const res: any = await t.rt.ctx.db.execute(sql`select count(*)::int as n from push_subscriptions where user_id = ${w.ids.bob}`);
    expect((res.rows ?? res)[0].n).toBe(10);
  });

  it('only lets people remove their own subscription', async () => {
    const s = sub();
    await subscribe(w.bob, s);
    await w.carol.post('/api/push/unsubscribe', { endpoint: s.endpoint });
    expect(await count('push_subscriptions')).toBe(1);
    expect((await w.bob.post('/api/push/unsubscribe', { endpoint: s.endpoint })).statusCode).toBe(204);
    expect(await count('push_subscriptions')).toBe(0);
  });
});

describe('what is sent, and when', () => {
  it('pushes a direct message to the other person with an empty message: no text, no name', async () => {
    await subscribe(w.bob);
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'the secret plan is at midnight');
    const got = await pushes(1);
    expect(got).toHaveLength(1);
    expect(got[0]).toEqual({ kind: 'dm', title: 'Kenareham', body: 'New message', url: `/dm/${dm}`, tag: 'dm' });
    const raw = t.pushSender.sent[0].payload;
    expect(raw).not.toContain('secret');
    expect(raw).not.toContain('alice');
    expect(t.pushSender.sent[0].target.endpoint).toMatch(/^https:\/\/fcm\.googleapis\.com\//);
  });

  it('does not push to the author, and a person with no subscription costs nothing', async () => {
    await subscribe(w.alice);
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'hello');
    expect(await quiet()).toBe(0);
  });

  it('speaks Persian to a browser that subscribed in Persian', async () => {
    await subscribe(w.bob, { ...sub(), lang: 'fa' });
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'salam');
    expect((await pushes(1))[0].body).toBe('پیام جدید');
  });

  it('pushes a mention in a channel, but not @everyone and not a mention inside a DM on top of the DM push', async () => {
    await subscribe(w.bob);
    await send(w.alice, w.generalId, 'hi @bob look');
    const got = await pushes(1);
    expect(got[0]).toMatchObject({ kind: 'mention', body: 'You were mentioned', url: `/s/${w.serverId}/${w.generalId}` });

    t.pushSender.reset();
    t.advanceKv(60_000);
    await send(w.alice, w.generalId, '@everyone read this');
    expect(await quiet()).toBe(0);

    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'psst @bob');
    await pushes(1);
    await sleep(100);
    expect(t.pushSender.payloads.map((p) => p.kind)).toEqual(['dm']);
  });

  it('rings for a call (high urgency, short life) and announces a friend request', async () => {
    await subscribe(w.bob);
    const dm = await dmWith(w.alice, w.ids.bob);
    expect((await w.alice.post('/api/voice/join', { channelId: dm })).statusCode).toBe(200);
    const got = await pushes(1);
    expect(got[0]).toMatchObject({ kind: 'call', body: 'Incoming call', url: `/dm/${dm}` });
    expect(t.pushSender.sent[0]).toMatchObject({ urgency: 'high', ttlSec: 30 });

    t.pushSender.reset();
    await subscribe(w.carol);
    expect((await w.alice.post('/api/friends/requests', { userId: w.ids.carol })).statusCode).toBe(201);
    expect((await pushes(1))[0]).toMatchObject({ kind: 'friend', url: '/dm/friends' });
  });

  it('respects the per-kind switches', async () => {
    await subscribe(w.bob);
    expect(json(await w.bob.get('/api/me/notifications'))).toEqual({ dm: true, mention: true, call: true, friend: true, devices: 1 });
    expect(json(await w.bob.put('/api/me/notifications', { dm: false }))).toMatchObject({ dm: false, mention: true });
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'hello');
    expect(await quiet()).toBe(0);
    await w.bob.put('/api/me/notifications', { dm: true });
    t.advanceKv(60_000);
    await send(w.alice, dm, 'hello again');
    expect(await pushes(1)).toHaveLength(1);
  });

  it('sends at most one message of a kind every 15 seconds', async () => {
    await subscribe(w.bob);
    const dm = await dmWith(w.alice, w.ids.bob);
    for (let i = 0; i < 4; i++) await send(w.alice, dm, `m${i}`);
    await pushes(1);
    expect(await quiet()).toBe(1);
    t.advanceKv(16_000);
    await send(w.alice, dm, 'later');
    expect(await pushes(2)).toHaveLength(2);
  });

  it('stays silent while the person has the app open and visible, and speaks up once the tab is hidden', async () => {
    await subscribe(w.bob);
    const dm = await dmWith(w.alice, w.ids.bob);
    const s = await connect(w.bob);
    await sleep(30);
    await send(w.alice, dm, 'one');
    expect(await quiet()).toBe(0);

    s.emit('visibility', { visible: false });
    await sleep(60);
    t.advanceKv(20_000);
    await send(w.alice, dm, 'two');
    expect(await pushes(1)).toHaveLength(1);
  });

  it('sends a test notification on request, rate limited', async () => {
    await subscribe(w.bob);
    expect(json(await w.bob.post('/api/push/test')).sent).toBe(1);
    expect(t.pushSender.payloads[0]).toMatchObject({ kind: 'test', url: '/account' });
    for (let i = 0; i < 4; i++) await w.bob.post('/api/push/test');
    expect((await w.bob.post('/api/push/test')).statusCode).toBe(429);
  });
});

describe('cleaning up', () => {
  it('drops a subscription the push service reports as gone', async () => {
    await subscribe(w.bob);
    t.pushSender.result = 'gone';
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'hello');
    await pushes(1);
    await sleep(100);
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('gives up on a subscription that keeps failing, but not at the first failure', async () => {
    await subscribe(w.bob);
    t.pushSender.result = 'failed';
    const dm = await dmWith(w.alice, w.ids.bob);
    for (let i = 0; i < 9; i++) {
      t.advanceKv(20_000);
      await send(w.alice, dm, `try ${i}`);
      await pushes(i + 1);
      await sleep(40);
    }
    expect(await count('push_subscriptions')).toBe(1);
    t.advanceKv(20_000);
    await send(w.alice, dm, 'last try');
    await pushes(10);
    await sleep(60);
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('ends notifications when the login session ends (logout, logout everywhere, expiry)', async () => {
    await subscribe(w.bob);
    expect(await count('push_subscriptions')).toBe(1);
    await w.bob.post('/api/auth/logout');
    await sleep(100);
    expect(await count('push_subscriptions')).toBe(0);

    // a session that simply expired (no revoke event): the row is still there, but nothing is sent and the row is removed
    const login = new Client(t, undefined, '10.9.9.9');
    await login.post('/api/auth/login', { username: 'carol', password: 'correct-horse-battery' });
    await subscribe(login);
    await befriend(w.alice, w.ids.alice, login, w.ids.carol);
    const dm = await dmWith(w.alice, w.ids.carol);
    t.pushSender.reset();
    for (const info of await t.rt.ctx.sessions.list(w.ids.carol)) await t.kv.del('sess:' + info.sid);
    await send(w.alice, dm, 'hello');
    await sleep(200);
    expect(t.pushSender.sent).toHaveLength(0);
    expect(await count('push_subscriptions')).toBe(0);
  });

  it('is switched off by the platform owner', async () => {
    await subscribe(w.bob);
    const off = await w.admin.req('PUT', '/api/admin/settings', { pushEnabled: false });
    expect(off.statusCode).toBe(200);
    expect(json(await w.bob.get('/api/push/config'))).toEqual({ enabled: false, publicKey: null });
    expect((await subscribe(w.bob)).statusCode).toBe(400);
    const dm = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, dm, 'hello');
    expect(await quiet()).toBe(0);
  });
});

describe('push log', () => {
  const pushLines = () => t.lines.filter((l) => l.category === 'push').map((l) => l.line);

  it('writes what happened to each delivery, without names, text or the endpoint', async () => {
    await subscribe(w.bob);
    const ch = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, ch, 'a-private-sentence-for-bob');
    await pushes(1);
    await sleep(50);
    const line = pushLines().find((l) => l.includes('push.delivery'))!;
    expect(line).toContain('kind=dm');
    expect(line).toContain('sent=1');
    expect(pushLines().join('')).not.toContain('a-private-sentence');
    expect(pushLines().join('')).not.toContain('device-');
  });

  it('writes why a subscription was removed', async () => {
    await subscribe(w.bob);
    t.pushSender.result = 'gone';
    const ch = await dmWith(w.alice, w.ids.bob);
    await send(w.alice, ch, 'hello');
    await pushes(1);
    await sleep(80);
    expect(pushLines().some((l) => l.includes('push.subscription_removed') && l.includes('why=unsubscribed_by_browser'))).toBe(true);
    expect(pushLines().some((l) => l.includes('push.delivery') && l.includes('gone=1'))).toBe(true);
  });
});
