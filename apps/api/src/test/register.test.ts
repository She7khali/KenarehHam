import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, Client, createCode, json, makeTestApp, registerUser, setupOwner, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(() => t.reset());

const reg = (c: Client, code: string, username = 'alice') =>
  c.post('/api/auth/register', { username, displayName: 'Alice', password: PASSWORD, referralCode: code });

describe('first-admin setup', () => {
  it('requires the one-time token, works once, and creates the owner', async () => {
    const { initSetupToken } = await import('../services/setup');
    const token = (await initSetupToken(t.rt.ctx))!;
    const anon = new Client(t);
    expect(json(await anon.get('/api/public-config')).needsSetup).toBe(true);

    const bad = await anon.post('/api/setup', { token: 'nope', username: 'owner', displayName: 'O', password: PASSWORD });
    expect(bad.statusCode).toBe(403);

    const ok = await anon.post('/api/setup', { token, username: 'owner', displayName: 'O', password: PASSWORD });
    expect(ok.statusCode).toBe(201);
    expect(json(ok).user.role).toBe('owner');
    expect(ok.headers['set-cookie']).toBeDefined();
    expect(json(await anon.get('/api/auth/me')).user.username).toBe('owner');

    // token is burned
    const again = await new Client(t).post('/api/setup', { token, username: 'evil', displayName: 'E', password: PASSWORD });
    expect(again.statusCode).toBe(403);
    expect(json(await anon.get('/api/public-config')).needsSetup).toBe(false);
  });

  it('rate-limits wrong setup tokens', async () => {
    const { initSetupToken } = await import('../services/setup');
    await initSetupToken(t.rt.ctx);
    const c = new Client(t);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await c.post('/api/setup', { token: 'x' + i, username: 'owner', displayName: 'O', password: PASSWORD })).statusCode;
    expect(last).toBe(429);
  });
});

describe('referral-code registration', () => {
  it('rejects a missing/invalid code with a generic message', async () => {
    await setupOwner(t);
    const res = await reg(new Client(t, undefined, '10.9.9.9'), 'KNR-AAAA-BBBB-CCCC');
    expect(res.statusCode).toBe(400);
    expect(json(res).error.code).toBe('invalid_referral');
  });

  it('registers with a valid code, logs in, and consumes a use', async () => {
    const admin = await setupOwner(t);
    const { code, id } = await createCode(admin, { maxUses: 2 });
    const alice = new Client(t, undefined, '10.1.1.1');
    const res = await reg(alice, code.toLowerCase().replace(/-/g, ' '));
    expect(res.statusCode).toBe(201);
    expect(json(res).user).toMatchObject({ username: 'alice', role: 'user', totpEnabled: false });
    expect(json(await alice.get('/api/auth/me')).user.username).toBe('alice');

    const list = json(await admin.get('/api/admin/referrals')).items;
    expect(list.find((c: any) => c.id === id).uses).toBe(1);
    const uses = json(await admin.get(`/api/admin/referrals/${id}/uses`)).items;
    expect(uses.map((u: any) => u.username)).toEqual(['alice']);
  });

  it('never leaks password material in any response', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice');
    const bodies = [(await alice.get('/api/auth/me')).body, (await admin.get('/api/admin/users')).body];
    for (const b of bodies) {
      expect(b).not.toMatch(/passwordHash|password_hash|argon2|totpSecret|recoveryCodes/i);
    }
  });

  it('a code with maxUses=1 cannot be used twice', async () => {
    const admin = await setupOwner(t);
    const { code } = await createCode(admin);
    expect((await reg(new Client(t, undefined, '10.1.1.1'), code, 'alice')).statusCode).toBe(201);
    const second = await reg(new Client(t, undefined, '10.1.1.2'), code, 'bob');
    expect(second.statusCode).toBe(400);
    expect(json(second).error.code).toBe('invalid_referral');
  });

  it('is race-safe: parallel registrations never exceed maxUses', async () => {
    const admin = await setupOwner(t);
    const { code, id } = await createCode(admin, { maxUses: 2 });
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => reg(new Client(t, undefined, `10.2.0.${i + 1}`), code, `user${i}`)),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(2);
    const row = json(await admin.get('/api/admin/referrals')).items.find((c: any) => c.id === id);
    expect(row.uses).toBe(2);
  });

  it('rejects expired and revoked codes', async () => {
    const admin = await setupOwner(t);
    const expired = await createCode(admin, { expiresInDays: 1 });
    const revoked = await createCode(admin);
    expect((await admin.post(`/api/admin/referrals/${revoked.id}/revoke`)).statusCode).toBe(204);
    expect((await reg(new Client(t, undefined, '10.3.0.1'), revoked.code, 'rev')).statusCode).toBe(400);

    const real = t.rt.ctx.now;
    t.rt.ctx.now = () => real() + 2 * 86_400_000; // two days later
    expect((await reg(new Client(t, undefined, '10.3.0.2'), expired.code, 'exp')).statusCode).toBe(400);
  });

  it('does not consume the code when the username is taken', async () => {
    const admin = await setupOwner(t);
    await registerUser(t, admin, 'alice');
    const { code, id } = await createCode(admin);
    const res = await reg(new Client(t, undefined, '10.4.0.1'), code, 'ALICE'); // case-insensitive clash
    expect(res.statusCode).toBe(409);
    const row = json(await admin.get('/api/admin/referrals')).items.find((c: any) => c.id === id);
    expect(row.uses).toBe(0);
  });

  it('enforces password rules and username format', async () => {
    const admin = await setupOwner(t);
    const { code } = await createCode(admin);
    const c = new Client(t, undefined, '10.5.0.1');
    const short = await c.post('/api/auth/register', { username: 'bob', displayName: 'B', password: 'short', referralCode: code });
    expect(json(short).error.code).toBe('password_too_short');
    const badName = await c.post('/api/auth/register', { username: 'b o b!', displayName: 'B', password: PASSWORD, referralCode: code });
    expect(json(badName).error.code).toBe('validation');
  });

  it('rate-limits referral-code guessing per IP', async () => {
    await setupOwner(t);
    const c = new Client(t, undefined, '10.6.0.1');
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await reg(c, `KNR-0000-0000-00${i % 10}${i % 10}`, `guesser${i}`)).statusCode;
    expect(last).toBe(429);
  });

  it('can be switched off by an admin', async () => {
    const admin = await setupOwner(t);
    const { code } = await createCode(admin);
    expect((await admin.put('/api/admin/settings', { registrationEnabled: false })).statusCode).toBe(200);
    const res = await reg(new Client(t, undefined, '10.7.0.1'), code);
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('registration_closed');
  });

  it('supports bulk creation up to 50', async () => {
    const admin = await setupOwner(t);
    const res = await admin.post('/api/admin/referrals', { count: 50, maxUses: 1, expiresInDays: 3, note: 'batch' });
    expect(json(res).items).toHaveLength(50);
    expect(new Set(json(res).items.map((i: any) => i.code)).size).toBe(50);
    expect((await admin.post('/api/admin/referrals', { count: 51 })).statusCode).toBe(400);
  });
});
