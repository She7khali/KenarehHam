import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, ORIGIN, PASSWORD, json, makeTestApp, makeWorld, setupOwner, type TestApp, type World } from './helpers';
import { multipartFile } from './fakes';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(() => t.reset());

const lines = (category?: string) => t.lines.filter((l) => !category || l.category === category).map((l) => l.line);
const find = (category: string, event: string) => lines(category).filter((l) => l.includes(` ${category}.${event}`));
const everything = () => lines().join('');

describe('request log', () => {
  it('answers every request with an id and writes one http line carrying it', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/public-config?secret=querystring-value' });
    const id = String(res.headers['x-request-id']);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    const line = find('http', 'request').find((l) => l.includes(`req=${id}`))!;
    expect(line).toBeTruthy();
    expect(line).toContain('method=GET');
    expect(line).toContain('route=/api/public-config');
    expect(line).toContain('status=200');
    expect(line).toMatch(/ms=\d+/);
    // the address is the pattern, never the raw URL: a query string (search words, tokens) is never written
    expect(everything()).not.toContain('querystring-value');
  });

  it('does not trust an id sent by the client', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'evil-id' } });
    expect(res.headers['x-request-id']).not.toBe('evil-id');
  });

  it('keeps health checks and voice heartbeats out of the normal level', async () => {
    await t.app.inject({ method: 'GET', url: '/api/health' });
    const line = find('http', 'request').find((l) => l.includes('route=/api/health'))!;
    expect(line).toContain(' DEBUG ');
  });

  it('names the person once they are signed in, and the unknown path for scanners', async () => {
    const owner = await setupOwner(t);
    t.lines.length = 0;
    const me = json(await owner.get('/api/auth/me')).user.id;
    expect(find('http', 'request').some((l) => l.includes('route=/api/auth/me') && l.includes(`user=${me}`))).toBe(true);
    await t.app.inject({ method: 'GET', url: '/api/wp-admin/setup.php?x=1' });
    const probe = find('http', 'request').find((l) => l.includes('path=/api/wp-admin/setup.php'))!;
    expect(probe).toContain('status=404');
    expect(probe).not.toContain('x=1');
  });

  it('records which fields a 400 complained about, never their values', async () => {
    await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: ORIGIN }, payload: { username: 'someone', password: 12345 } as never });
    const line = find('http', 'request').find((l) => l.includes('route=/api/auth/login'))!;
    expect(line).toContain('status=400');
    expect(line).toContain('code=validation');
    expect(line).toContain('invalid=password');
    expect(line).not.toContain('12345');
  });
});

describe('what is never written', () => {
  let w: World;
  beforeEach(async () => {
    w = await makeWorld(t);
  });

  it('message text, search words, passwords and session cookies appear in no log line', async () => {
    await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'the-launch-code-is-swordfish' });
    await w.bob.get(`/api/channels/${w.generalId}/search?q=swordfish`);
    await w.bob.get(`/api/servers/${w.serverId}/search?q=swordfish`);
    await new Client(t).post('/api/auth/login', { username: 'bob', password: 'not-the-password-xyz' });
    const text = everything();
    expect(text).not.toContain('swordfish');
    expect(text).not.toContain('not-the-password-xyz');
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(w.bob.cookie!.split('=')[1]);
  });

  it('uploads are logged without the file name', async () => {
    const m = multipartFile('private-holiday-photo.txt', Buffer.from('x'), 'text/plain');
    const res = await w.bob.req('POST', `/api/channels/${w.generalId}/attachments`, m.payload, m.headers);
    expect(res.statusCode).toBe(201);
    expect(find('files', 'stored')).toHaveLength(1);
    expect(everything()).not.toContain('private-holiday-photo');
  });
});

describe('auth log', () => {
  it('logs sign-ins, and for a wrong name only a tag of what was typed', async () => {
    await setupOwner(t);
    t.lines.length = 0;
    const c = new Client(t, undefined, '10.9.9.9');
    await c.post('/api/auth/login', { username: 'mallory-typed-this', password: 'whatever-123456' });
    await c.post('/api/auth/login', { username: 'owner', password: 'wrong-password-123' });
    await c.post('/api/auth/login', { username: 'owner', password: PASSWORD });
    const fails = find('auth', 'login_failed');
    expect(fails).toHaveLength(2);
    expect(fails[0]).toMatch(/reason=unknown_user name_tag=[0-9a-f]{8} ip=10\.9\.9\.9/);
    expect(fails[1]).toContain('reason=wrong_password');
    expect(fails[1]).toMatch(/user=\w+/);
    expect(find('auth', 'login_ok')).toHaveLength(1);
    expect(everything()).not.toContain('mallory-typed-this');
    // the same refusal also shows with its status in the auth log (the sign-in page said "401")
    expect(find('auth', 'refused').some((l) => l.includes('status=401') && l.includes('code=invalid_credentials'))).toBe(true);
  });

  it('logs the owner being created and signing out', async () => {
    const owner = await setupOwner(t);
    expect(find('auth', 'owner_created')).toHaveLength(1);
    await owner.post('/api/auth/logout');
    expect(find('auth', 'logout')).toHaveLength(1);
  });
});

describe('security log', () => {
  it('logs forbidden requests, rate limits and foreign origins', async () => {
    const w = await makeWorld(t);
    t.lines.length = 0;
    expect((await w.bob.get('/api/admin/users')).statusCode).toBe(403);
    expect(find('security', 'forbidden').some((l) => l.includes('code=admin_only'))).toBe(true);

    await new Client(t).post('/api/auth/login', { username: 'bob', password: 'x' }, { origin: 'https://evil.example' });
    const bad = find('security', 'bad_origin')[0];
    expect(bad).toContain('origin=https://evil.example');

    const c = new Client(t, undefined, '10.7.7.7');
    for (let i = 0; i < 7; i++) await c.post('/api/auth/login', { username: 'bob', password: `wrong-${i}-password` });
    expect(find('security', 'rate_limited').length).toBeGreaterThan(0);
    expect(find('http', 'request').some((l) => l.includes(' WARN ') && l.includes('status=429'))).toBe(true);
  });

  it('does not log plain "not signed in" answers as incidents', async () => {
    await new Client(t).get('/api/auth/me');
    expect(find('auth', 'refused')).toHaveLength(0);
    expect(find('security', 'forbidden')).toHaveLength(0);
  });
});

describe('error log', () => {
  it('writes an unexpected failure with its id, message and stack, and shows the person only the id', async () => {
    const owner = await setupOwner(t);
    const real = t.rt.ctx.sessions.validate.bind(t.rt.ctx.sessions);
    t.rt.ctx.sessions.validate = async () => {
      throw new Error('database exploded: password authentication failed');
    };
    let res;
    try {
      res = await owner.get('/api/auth/me');
    } finally {
      t.rt.ctx.sessions.validate = real;
    }
    expect(res.statusCode).toBe(500);
    const body = json(res).error;
    expect(body.code).toBe('internal');
    expect(body.requestId).toBe(res.headers['x-request-id']);
    expect(body.message).not.toContain('exploded');
    const err = find('error', 'unhandled')[0];
    expect(err).toContain(`req=${body.requestId}`);
    expect(err).toContain('route=/api/auth/me');
    expect(err).toContain('err="database exploded: password authentication failed"');
    expect(err).toContain('stack=');
    // the request line carries the same id, so grep finds the whole story
    expect(find('http', 'request').some((l) => l.includes(`req=${body.requestId}`) && l.includes('status=500') && l.includes(' ERROR '))).toBe(true);
  });
});

describe('admin log', () => {
  it('records which administrator did what, by route', async () => {
    const owner = await setupOwner(t);
    t.lines.length = 0;
    const res = await owner.post('/api/admin/referrals', { count: 1, maxUses: 1, expiresInDays: 7 });
    expect(res.statusCode).toBe(201);
    const line = find('admin', 'action')[0];
    expect(line).toContain('method=POST');
    expect(line).toContain('route=/api/admin/referrals');
    expect(line).toContain('status=201');
    expect(line).toMatch(/user=\w+/);
    // reading is not an action
    await owner.get('/api/admin/referrals');
    expect(find('admin', 'action')).toHaveLength(1);
  });
});

describe('problems reported by browsers', () => {
  const post = (c: Client, body: unknown) => c.post('/api/client-log', body);

  it('writes them to the client log with the page, the version and the person when known', async () => {
    const owner = await setupOwner(t);
    t.lines.length = 0;
    const res = await post(owner, {
      page: '/channels/abc?token=zzz#frag',
      version: '1.2.0',
      events: [{ kind: 'voice', message: 'Permission denied', name: 'NotAllowedError', area: 'microphone', data: { phase: 'start', granted: false } }],
    });
    expect(res.statusCode).toBe(204);
    const line = find('client', 'voice')[0];
    expect(line).toContain(' WARN ');
    expect(line).toContain('message="Permission denied"');
    expect(line).toContain('name=NotAllowedError');
    expect(line).toContain('area=microphone');
    expect(line).toContain('page=/channels/abc');
    expect(line).toContain('app_version=1.2.0');
    expect(line).toContain('d_phase=start');
    expect(line).toContain('d_granted=false');
    expect(line).toMatch(/user=\w+/);
    expect(line).not.toContain('token=zzz');
  });

  it('works without being signed in (the sign-in page can break too)', async () => {
    const res = await post(new Client(t), { events: [{ kind: 'render', message: 'x is not a function', stack: 'at a (b.js:1)\n  at c (d.js:2)' }] });
    expect(res.statusCode).toBe(204);
    const line = find('client', 'render')[0];
    expect(line).toContain(' ERROR ');
    expect(line).toContain('stack="at a (b.js:1) | at c (d.js:2)"');
    expect(line).not.toContain('user=');
  });

  it('cannot be used to forge log lines', async () => {
    await post(new Client(t), { events: [{ kind: 'info', message: 'hello\n2026-01-01T00:00:00.000Z ERROR auth.owner_created user=fake', area: 'a b=c' }] });
    const l = lines('client');
    expect(l).toHaveLength(1);
    expect(l[0].trimEnd().split('\n')).toHaveLength(1);
    expect(find('auth', 'owner_created')).toHaveLength(0);
  });

  it('refuses oversized or malformed reports and limits how many one address may send', async () => {
    const c = new Client(t, undefined, '10.5.5.5');
    expect((await post(c, { events: [] })).statusCode).toBe(400);
    expect((await post(c, { events: [{ kind: 'error', message: 'x'.repeat(400) }] })).statusCode).toBe(400);
    expect((await post(c, { events: [{ kind: 'nonsense', message: 'x' }] })).statusCode).toBe(400);
    expect((await post(c, { events: Array.from({ length: 6 }, () => ({ kind: 'info', message: 'x' })) })).statusCode).toBe(400);
    let limited = 0;
    for (let i = 0; i < 35; i++) if ((await post(c, { events: [{ kind: 'info', message: 'x' }] })).statusCode === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });
});
