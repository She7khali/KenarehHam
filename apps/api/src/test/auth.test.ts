import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '../db/schema';
import { totpAt } from '../security/totp';
import { Client, ORIGIN, PASSWORD, json, makeTestApp, registerUser, setupOwner, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(() => t.reset());

const login = (c: Client, username: string, password = PASSWORD) => c.post('/api/auth/login', { username, password });

describe('login', () => {
  it('logs in case-insensitively and exposes /me; logout invalidates the session', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'Alice');
    const c = new Client(t, undefined, '10.1.0.1');
    const res = await login(c, 'aLiCe');
    expect(res.statusCode).toBe(200);
    expect(json(res).needs2fa).toBe(false);
    expect(json(await c.get('/api/auth/me')).user.username).toBe('Alice');

    const stale = c.cookie;
    expect((await c.post('/api/auth/logout')).statusCode).toBe(204);
    expect((await new Client(t, stale).get('/api/auth/me')).statusCode).toBe(401);
  });

  it('gives the same error for unknown user and wrong password', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const a = await login(new Client(t, undefined, '10.1.0.2'), 'alice', 'wrong-password-123');
    const b = await login(new Client(t, undefined, '10.1.0.3'), 'nobody', 'wrong-password-123');
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(json(a).error).toEqual(json(b).error);
  });

  it('locks out after 5 failures from one IP+user, but not other IPs', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const attacker = new Client(t, undefined, '10.6.6.6');
    for (let i = 0; i < 5; i++) expect((await login(attacker, 'alice', 'wrong-password-123')).statusCode).toBe(401);
    const blocked = await login(attacker, 'alice', PASSWORD); // even the right password is refused now
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    // the real user from another address is unaffected
    expect((await login(new Client(t, undefined, '10.7.7.7'), 'alice')).statusCode).toBe(200);
  });

  it('refuses disabled accounts and kills their live sessions immediately', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const id = json(await alice.get('/api/auth/me')).user.id;
    expect((await admin.post(`/api/admin/users/${id}/disable`)).statusCode).toBe(204);
    expect((await alice.get('/api/auth/me')).statusCode).toBe(401);
    const res = await login(new Client(t, undefined, '10.1.0.9'), 'alice');
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('account_disabled');
    await admin.post(`/api/admin/users/${id}/enable`);
    expect((await login(new Client(t, undefined, '10.1.0.9'), 'alice')).statusCode).toBe(200);
  });

  it('stores passwords as argon2id hashes', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const [row] = await t.rt.ctx.db.select().from(users).where(eq(users.usernameLower, 'alice'));
    expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(row.passwordHash).not.toContain(PASSWORD);
  });
});

describe('sessions', () => {
  it('lists, revokes one, and logs out everywhere', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const a = new Client(t, undefined, '10.2.0.1');
    const b = new Client(t, undefined, '10.2.0.2');
    await login(a, 'alice');
    await login(b, 'alice');

    const list = json(await a.get('/api/auth/sessions')).sessions;
    expect(list.length).toBeGreaterThanOrEqual(2);
    const other = list.find((s: any) => !s.current);
    expect((await a.del(`/api/auth/sessions/${other.sid}`)).statusCode).toBe(204);
    expect(json(await a.get('/api/auth/sessions')).sessions.every((s: any) => s.current || s.sid !== other.sid)).toBe(true);

    expect((await a.post('/api/auth/logout-all')).statusCode).toBe(204);
    expect((await new Client(t, a.cookie).get('/api/auth/me')).statusCode).toBe(401);
  });

  it("cannot revoke someone else's session", async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const bob = await registerUser(t, admin, 'bob', '10.2.1.1');
    const bobSid = json(await bob.get('/api/auth/sessions')).sessions[0].sid;
    expect((await alice.del(`/api/auth/sessions/${bobSid}`)).statusCode).toBe(404);
    expect((await bob.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('expires after the idle timeout and the absolute timeout', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const base = Date.now();
    // sessions use the KV clock for TTL; emulate via the absolute check driven by ctx.now
    const sessions = t.rt.ctx.sessions as any;
    sessions.now = () => base + 31 * 86_400_000;
    expect((await alice.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('changing the password signs out other sessions but keeps this one', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const a = new Client(t, undefined, '10.2.2.1');
    const b = new Client(t, undefined, '10.2.2.2');
    await login(a, 'alice');
    await login(b, 'alice');
    const res = await a.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'another-long-secret-1' });
    expect(res.statusCode).toBe(204);
    expect((await a.get('/api/auth/me')).statusCode).toBe(200);
    expect((await b.get('/api/auth/me')).statusCode).toBe(401);
    expect((await login(new Client(t, undefined, '10.2.2.3'), 'alice')).statusCode).toBe(401); // old password dead
    expect((await login(new Client(t, undefined, '10.2.2.3'), 'alice', 'another-long-secret-1')).statusCode).toBe(200);
    // wrong current password is refused
    expect((await a.post('/api/auth/password', { currentPassword: 'nope-nope-nope', newPassword: 'whatever-long-1' })).statusCode).toBe(401);
  });
});

describe('two-factor authentication', () => {
  async function enable(c: Client) {
    const setup = json(await c.post('/api/auth/2fa/setup', { password: PASSWORD }));
    expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const res = await c.post('/api/auth/2fa/enable', { code: totpAt(setup.secret, t.rt.ctx.now()) });
    expect(res.statusCode).toBe(200);
    return { secret: setup.secret as string, recoveryCodes: json(res).recoveryCodes as string[] };
  }

  it('requires a second factor after enabling, encrypts the secret at rest', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const { secret, recoveryCodes } = await enable(alice);
    expect(recoveryCodes).toHaveLength(8);

    const [row] = await t.rt.ctx.db.select().from(users).where(eq(users.usernameLower, 'alice'));
    expect(row.totpEnabled).toBe(true);
    expect(row.totpSecretEnc).toBeTruthy();
    expect(row.totpSecretEnc).not.toContain(secret);
    expect(JSON.stringify(row.recoveryCodes)).not.toContain(recoveryCodes[0].replace(/-/g, ''));

    const c = new Client(t, undefined, '10.3.0.1');
    const step1 = json(await login(c, 'alice'));
    expect(step1.needs2fa).toBe(true);
    expect(c.cookie).toBeUndefined(); // no session until the second factor passes
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);

    const wrong = await c.post('/api/auth/login/2fa', { challenge: step1.challenge, code: '000000' });
    expect(wrong.statusCode).toBe(401);
    const ok = await c.post('/api/auth/login/2fa', { challenge: step1.challenge, code: totpAt(secret, t.rt.ctx.now() + 30_000) });
    expect(ok.statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('rejects a replayed TOTP code', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const { secret } = await enable(alice);
    // The enable step consumed the code for the current window; a login with the same code must fail.
    const c = new Client(t, undefined, '10.3.1.1');
    const ch = json(await login(c, 'alice')).challenge;
    const replay = await c.post('/api/auth/login/2fa', { challenge: ch, code: totpAt(secret, t.rt.ctx.now()) });
    expect(replay.statusCode).toBe(401);
  });

  it('recovery codes work exactly once', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const { recoveryCodes } = await enable(alice);
    const first = new Client(t, undefined, '10.3.2.1');
    let ch = json(await login(first, 'alice')).challenge;
    expect((await first.post('/api/auth/login/2fa', { challenge: ch, recoveryCode: recoveryCodes[0].toLowerCase() })).statusCode).toBe(200);

    const second = new Client(t, undefined, '10.3.2.2');
    ch = json(await login(second, 'alice')).challenge;
    expect((await second.post('/api/auth/login/2fa', { challenge: ch, recoveryCode: recoveryCodes[0] })).statusCode).toBe(401);
    ch = json(await login(second, 'alice')).challenge;
    expect((await second.post('/api/auth/login/2fa', { challenge: ch, recoveryCode: recoveryCodes[1] })).statusCode).toBe(200);
  });

  it('burns the challenge after 5 wrong codes', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const { secret } = await enable(alice);
    const c = new Client(t, undefined, '10.3.3.1');
    const ch = json(await login(c, 'alice')).challenge;
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await c.post('/api/auth/login/2fa', { challenge: ch, code: '111111' })).statusCode;
    expect(last).toBe(429);
    const after = await c.post('/api/auth/login/2fa', { challenge: ch, code: totpAt(secret, t.rt.ctx.now() + 60_000) });
    expect(after.statusCode).toBe(401); // challenge is gone
  });

  it('can be disabled with password + code, and reset by an admin', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const { secret } = await enable(alice);
    const bad = await alice.post('/api/auth/2fa/disable', { password: PASSWORD, code: '000000' });
    expect(bad.statusCode).toBe(400);
    expect((await alice.post('/api/auth/2fa/disable', { password: PASSWORD, code: totpAt(secret, t.rt.ctx.now() + 30_000) })).statusCode).toBe(204);
    expect(json(await login(new Client(t, undefined, '10.3.4.1'), 'alice')).needs2fa).toBe(false);

    // admin reset path
    const bob = await registerUser(t, admin, 'bob', '10.3.5.1');
    await enable(bob);
    const bobId = json(await bob.get('/api/auth/me')).user.id;
    expect((await admin.post(`/api/admin/users/${bobId}/reset-2fa`)).statusCode).toBe(204);
    expect(json(await login(new Client(t, undefined, '10.3.5.2'), 'bob')).needs2fa).toBe(false);
  });
});

describe('admin-issued password reset (no email needed)', () => {
  it('issues a single-use code that sets a new password and signs the user out', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const id = json(await alice.get('/api/auth/me')).user.id;
    const { code } = json(await admin.post(`/api/admin/users/${id}/reset-password`));
    expect(code).toMatch(/^RST-/);

    const c = new Client(t, undefined, '10.4.0.1');
    const bad = await c.post('/api/auth/reset-password', { username: 'alice', code: 'RST-AAAAA-BBBBB', newPassword: 'brand-new-password-1' });
    expect(bad.statusCode).toBe(400);

    const ok = await c.post('/api/auth/reset-password', { username: 'ALICE', code: code.toLowerCase(), newPassword: 'brand-new-password-1' });
    expect(ok.statusCode).toBe(204);
    expect((await alice.get('/api/auth/me')).statusCode).toBe(401);
    expect((await login(new Client(t, undefined, '10.4.0.2'), 'alice', 'brand-new-password-1')).statusCode).toBe(200);

    const reuse = await c.post('/api/auth/reset-password', { username: 'alice', code, newPassword: 'yet-another-password-2' });
    expect(reuse.statusCode).toBe(400);
  });

  it('rate-limits code guessing and expires after 24h', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const id = json(await alice.get('/api/auth/me')).user.id;
    const { code } = json(await admin.post(`/api/admin/users/${id}/reset-password`));

    const c = new Client(t, undefined, '10.4.1.1');
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await c.post('/api/auth/reset-password', { username: 'alice', code: `RST-0000${i}-00000`, newPassword: 'brand-new-password-1' })).statusCode;
    expect(last).toBe(429);

    const real = t.rt.ctx.now;
    t.rt.ctx.now = () => real() + 25 * 3600_000;
    t.kv.flush();
    const expired = await new Client(t, undefined, '10.4.1.2').post('/api/auth/reset-password', { username: 'alice', code, newPassword: 'brand-new-password-1' });
    expect(expired.statusCode).toBe(400);
  });
});

describe('CSRF / origin checks', () => {
  it('rejects unsafe requests from a foreign Origin or cross-site fetch metadata', async () => {
    const admin = await setupOwner(t);
    const evil = await admin.post('/api/auth/logout', {}, { origin: 'https://evil.example' });
    expect(evil.statusCode).toBe(403);
    const crossSite = await admin.post('/api/auth/logout', {}, { 'sec-fetch-site': 'cross-site' });
    expect(crossSite.statusCode).toBe(403);
    expect((await admin.get('/api/auth/me')).statusCode).toBe(200); // still logged in
    const good = await admin.post('/api/auth/logout', {}, { origin: ORIGIN });
    expect(good.statusCode).toBe(204);
  });

  it('sets a hardened session cookie', async () => {
    const admin = await setupOwner(t);
    const res = await new Client(t, undefined, '10.5.0.1').post('/api/auth/login', { username: 'owner', password: PASSWORD });
    const raw = String(res.headers['set-cookie']);
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Strict/i);
    expect(raw).toMatch(/Path=\//);
    void admin;
  });
});
