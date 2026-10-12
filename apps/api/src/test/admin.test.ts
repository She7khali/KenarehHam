import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { Client, json, makeTestApp, promote, registerUser, setupOwner, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(() => t.reset());

const idOf = async (c: Client) => json(await c.get('/api/auth/me')).user.id as string;

describe('admin access control', () => {
  it('blocks anonymous and normal users from every admin route', async () => {
    const owner = await setupOwner(t);
    const alice = await registerUser(t, owner, 'alice');
    const anon = new Client(t, undefined, '10.9.0.1');
    const routes: Array<[string, string]> = [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/referrals'],
      ['POST', '/api/admin/referrals'],
      ['GET', '/api/admin/users'],
      ['GET', '/api/admin/audit'],
      ['GET', '/api/admin/audit/verify'],
      ['GET', '/api/admin/settings'],
      ['PUT', '/api/admin/settings'],
    ];
    for (const [m, url] of routes) {
      expect((await anon.req(m as never, url, {})).statusCode, `anon ${m} ${url}`).toBe(401);
      expect((await alice.req(m as never, url, {})).statusCode, `user ${m} ${url}`).toBe(403);
    }
  });

  it('a role change takes effect on the next request', async () => {
    const owner = await setupOwner(t);
    const alice = await registerUser(t, owner, 'alice');
    expect((await alice.get('/api/admin/overview')).statusCode).toBe(403);
    await promote(t, 'alice', 'admin');
    expect((await alice.get('/api/admin/overview')).statusCode).toBe(200);
    await promote(t, 'alice', 'user');
    expect((await alice.get('/api/admin/overview')).statusCode).toBe(403);
  });

  it('enforces the owner > admin > user hierarchy', async () => {
    const owner = await setupOwner(t);
    const admin1 = await registerUser(t, owner, 'admin1', '10.9.1.1');
    const admin2 = await registerUser(t, owner, 'admin2', '10.9.1.2');
    const alice = await registerUser(t, owner, 'alice', '10.9.1.3');
    await promote(t, 'admin1', 'admin');
    await promote(t, 'admin2', 'admin');
    const [id1, id2, ownerId, aliceId] = await Promise.all([idOf(admin1), idOf(admin2), idOf(owner), idOf(alice)]);

    // admin can manage a normal user
    expect((await admin1.post(`/api/admin/users/${aliceId}/disable`)).statusCode).toBe(204);
    // admin cannot manage another admin, the owner, or themselves
    expect((await admin1.post(`/api/admin/users/${id2}/disable`)).statusCode).toBe(403);
    expect((await admin1.post(`/api/admin/users/${ownerId}/disable`)).statusCode).toBe(403);
    expect((await admin1.post(`/api/admin/users/${id1}/disable`)).statusCode).toBe(403);
    expect((await admin1.post(`/api/admin/users/${id2}/reset-password`)).statusCode).toBe(403);
    // admins cannot change roles; the owner can, but never on themselves
    expect((await admin1.post(`/api/admin/users/${aliceId}/role`, { role: 'admin' })).statusCode).toBe(403);
    expect((await owner.post(`/api/admin/users/${aliceId}/role`, { role: 'admin' })).statusCode).toBe(204);
    expect((await owner.post(`/api/admin/users/${ownerId}/role`, { role: 'user' })).statusCode).toBe(403);
    // owner can manage admins
    expect((await owner.post(`/api/admin/users/${id2}/disable`)).statusCode).toBe(204);
  });
});

describe('admin dashboard data', () => {
  it('reports overview numbers and health', async () => {
    const owner = await setupOwner(t);
    await registerUser(t, owner, 'alice');
    const o = json(await owner.get('/api/admin/overview'));
    expect(o.users.total).toBe(2);
    expect(o.health).toEqual({ database: true, cache: true });
    expect(o.registrationEnabled).toBe(true);
  });

  it('shows what the backup tool last reported, and how old it is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kn-status-'));
    const owner = await setupOwner(t);
    const backup = async () => json(await owner.get('/api/admin/overview')).backup;
    try {
      expect(await backup()).toMatchObject({ configured: false, known: false });

      t.rt.ctx.config.statusDir = dir;
      expect(await backup()).toMatchObject({ configured: true, known: false, ageHours: null });

      const at = new Date(Date.now() - 5 * 3_600_000).toISOString();
      writeFileSync(join(dir, 'backup.json'), JSON.stringify({ ok: true, at, message: 'Backup complete.', dir: 'kenareham-20261012-031500', bytes: 123456, seconds: 9, copyError: '', scheduled: true, keep: 14 }));
      expect(await backup()).toMatchObject({ configured: true, known: true, ok: true, at, ageHours: 5, bytes: 123456, scheduled: true, dir: 'kenareham-20261012-031500' });

      writeFileSync(join(dir, 'backup.json'), JSON.stringify({ ok: false, at, message: 'The database dump failed.' }));
      expect(await backup()).toMatchObject({ ok: false, message: 'The database dump failed.', scheduled: false });

      writeFileSync(join(dir, 'backups.json'), JSON.stringify([{ name: 'kenareham-20261012-031500', at, bytes: 99, app: '1.0.0' }]));
      expect((await backup()).history).toEqual([{ name: 'kenareham-20261012-031500', at, bytes: 99, app: '1.0.0' }]);
      writeFileSync(join(dir, 'backups.json'), 'not json');
      expect((await backup()).history).toEqual([]);

      writeFileSync(join(dir, 'backup.json'), '{ this is not json');
      expect(await backup()).toMatchObject({ configured: true, known: false });
    } finally {
      t.rt.ctx.config.statusDir = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('searches and paginates users', async () => {
    const owner = await setupOwner(t);
    for (let i = 0; i < 5; i++) await registerUser(t, owner, `member${i}`, `10.9.2.${i + 1}`);
    const page1 = json(await owner.get('/api/admin/users?limit=3'));
    expect(page1.items).toHaveLength(3);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = json(await owner.get(`/api/admin/users?limit=3&before=${page1.nextCursor}`));
    expect(page2.items.length).toBe(3);
    const ids = new Set([...page1.items, ...page2.items].map((u: any) => u.id));
    expect(ids.size).toBe(6);
    const found = json(await owner.get('/api/admin/users?q=member3'));
    expect(found.items.map((u: any) => u.username)).toEqual(['member3']);
    // LIKE wildcards are treated literally
    expect(json(await owner.get('/api/admin/users?q=%25')).items).toHaveLength(0);
  });

  it('shows a user with their sessions and can force-logout them', async () => {
    const owner = await setupOwner(t);
    const alice = await registerUser(t, owner, 'alice');
    const id = await idOf(alice);
    const detail = json(await owner.get(`/api/admin/users/${id}`));
    expect(detail.sessions).toHaveLength(1);
    expect(json(await owner.post(`/api/admin/users/${id}/logout`)).revoked).toBe(1);
    expect((await alice.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('404s on unknown users and validates input', async () => {
    const owner = await setupOwner(t);
    expect((await owner.get('/api/admin/users/doesnotexist')).statusCode).toBe(404);
    expect((await owner.post('/api/admin/referrals', { maxUses: 0 })).statusCode).toBe(400);
    expect((await owner.post('/api/admin/referrals/zzz/revoke')).statusCode).toBe(404);
  });
});

describe('audit log', () => {
  it('records sensitive actions without secrets and keeps a valid hash chain', async () => {
    const owner = await setupOwner(t);
    const alice = await registerUser(t, owner, 'alice');
    const id = await idOf(alice);
    await owner.post(`/api/admin/users/${id}/disable`);
    await owner.post(`/api/admin/users/${id}/reset-password`);

    const log = json(await owner.get('/api/admin/audit?limit=100'));
    const actions = log.items.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['setup.owner_created', 'referral.create', 'user.register', 'user.disable', 'user.password_reset_issued']));
    // action names may mention "password"; actual secret values must never appear
    expect(JSON.stringify(log)).not.toMatch(/RST-[0-9A-Z]{5}|KNR-[0-9A-Z]{4}|correct-horse|argon2/);
    expect(log.items[0].seq).toBeGreaterThan(log.items[log.items.length - 1].seq); // newest first

    const filtered = json(await owner.get('/api/admin/audit?action=user.disable'));
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0].actorName).toBe('owner');

    const verify = json(await owner.get('/api/admin/audit/verify'));
    expect(verify.ok).toBe(true);
    expect(verify.checked).toBeGreaterThan(4);
  });

  it('detects tampering with a past entry, and deletion of one', async () => {
    const owner = await setupOwner(t);
    await registerUser(t, owner, 'alice');
    await registerUser(t, owner, 'bob', '10.9.3.1');

    await t.rt.ctx.db.execute(sql`update audit_log set action = 'nothing.to.see' where seq = 3`);
    const bad = json(await owner.get('/api/admin/audit/verify'));
    expect(bad.ok).toBe(false);
    expect(bad.brokenAtSeq).toBe(3);

    await t.reset();
    const owner2 = await setupOwner(t);
    await registerUser(t, owner2, 'alice');
    await registerUser(t, owner2, 'bob', '10.9.3.2');
    await t.rt.ctx.db.execute(sql`delete from audit_log where seq = 3`);
    expect(json(await owner2.get('/api/admin/audit/verify')).ok).toBe(false);
  });

  it('serializes concurrent writers without forking the chain', async () => {
    const owner = await setupOwner(t);
    await Promise.all(Array.from({ length: 8 }, () => owner.post('/api/admin/referrals', { count: 1 })));
    expect(json(await owner.get('/api/admin/audit/verify')).ok).toBe(true);
  });
});
