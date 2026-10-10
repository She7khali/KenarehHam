import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Client, json, makeTestApp, makeWorld, meId, registerUser, setupOwner, type TestApp, type World } from './helpers';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(() => t.close());
beforeEach(() => t.reset());

const P = (...flags: bigint[]) => permsToString(flags.reduce((a, b) => a | b, 0n));
const countRows = async (table: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(`select count(*)::int as n from ${table}`));
  return (res.rows ?? res)[0].n;
};
const detail = async (c: Client, serverId: string) => json(await c.get(`/api/servers/${serverId}`));

async function makeRole(c: Client, w: World, name: string, perms: string) {
  const res = await c.post(`/api/servers/${w.serverId}/roles`, { name, color: '#d4af37', permissions: perms });
  expect(res.statusCode, res.body).toBe(201);
  return json(res).id as string;
}
const give = (c: Client, w: World, userId: string, roleIds: string[]) => c.req('PUT', `/api/servers/${w.serverId}/members/${userId}/roles`, { roleIds });

describe('who can create servers', () => {
  it('members need an admin to switch it on; admins always can', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice', '10.2.0.1');
    const denied = await alice.post('/api/servers', { name: 'Nope' });
    expect(denied.statusCode).toBe(403);
    expect(json(denied).error.code).toBe('cannot_create_servers');

    expect((await admin.post(`/api/admin/users/${await meId(alice)}/can-create-servers`, { value: true })).statusCode).toBe(204);
    expect((await alice.post('/api/servers', { name: 'Now Yes' })).statusCode).toBe(201);
    expect(json(await alice.get('/api/auth/me')).user.canCreateServers).toBe(true);

    expect((await admin.post('/api/servers', { name: 'Admin Hall' })).statusCode).toBe(201);
    // the switch itself is audited and only meaningful for normal users
    expect((await admin.post(`/api/admin/users/${await meId(admin)}/can-create-servers`, { value: true })).statusCode).toBe(400);
    const audit = json(await admin.get('/api/admin/audit?action=user.can_create_servers'));
    expect(audit.items).toHaveLength(1);
  });

  it('switching it off stops further creation; normal members cannot flip the switch', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice', '10.2.1.1');
    const id = await meId(alice);
    expect((await alice.post(`/api/admin/users/${id}/can-create-servers`, { value: true })).statusCode).toBe(403);
    await admin.post(`/api/admin/users/${id}/can-create-servers`, { value: true });
    await admin.post(`/api/admin/users/${id}/can-create-servers`, { value: false });
    expect((await alice.post('/api/servers', { name: 'Again' })).statusCode).toBe(403);
  });

  it('limits members to 10 owned servers', async () => {
    const admin = await setupOwner(t);
    const alice = await registerUser(t, admin, 'alice', '10.2.2.1');
    await admin.post(`/api/admin/users/${await meId(alice)}/can-create-servers`, { value: true });
    for (let i = 0; i < 10; i++) expect((await alice.post('/api/servers', { name: `Server ${i}` })).statusCode).toBe(201);
    const res = await alice.post('/api/servers', { name: 'One too many' });
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('server_limit');
  });

  it('creates @everyone, a category, a #general channel and makes the creator the owner', async () => {
    const w = await makeWorld(t);
    const d = await detail(w.alice, w.serverId);
    expect(d.me.isOwner).toBe(true);
    expect(d.roles.map((r: any) => r.name)).toEqual(['@everyone']);
    expect(d.channels.map((c: any) => `${c.type}:${c.name}`)).toEqual(['category:Text channels', 'text:general']);
    expect(d.channels[1].parentId).toBe(d.channels[0].id);
    expect(d.memberCount).toBe(3);
    // per-channel permissions are reported for the UI
    const bobGeneral = (await detail(w.bob, w.serverId)).channels.find((c: any) => c.name === 'general');
    expect(BigInt(bobGeneral.permissions) & Permission.SendMessages).toBe(Permission.SendMessages);
    expect(BigInt(bobGeneral.permissions) & Permission.ManageMessages).toBe(0n);
  });
});

describe('server privacy', () => {
  it('hides servers and channels from non-members (404, not 403)', async () => {
    const w = await makeWorld(t);
    const stranger = await registerUser(t, w.admin, 'dave', '10.3.0.1');
    for (const url of [`/api/servers/${w.serverId}`, `/api/servers/${w.serverId}/members`, `/api/channels/${w.generalId}/messages`]) {
      expect((await stranger.get(url)).statusCode, url).toBe(404);
    }
    expect((await stranger.post(`/api/channels/${w.generalId}/messages`, { content: 'hi' })).statusCode).toBe(404);
    expect(json(await stranger.get('/api/me/servers')).servers).toEqual([]);
    // platform admins are not automatically members either
    expect((await w.admin.get(`/api/servers/${w.serverId}`)).statusCode).toBe(404);
  });
});

describe('invites', () => {
  it('previews and joins; a used-up, revoked or expired invite stops working', async () => {
    const w = await makeWorld(t);
    const dave = await registerUser(t, w.admin, 'dave', '10.4.0.1');
    const erin = await registerUser(t, w.admin, 'erin', '10.4.0.2');
    const inv = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, { maxUses: 1, expiresInHours: 1 }));

    const preview = json(await dave.get(`/api/invites/${inv.code.toLowerCase()}`));
    expect(preview.server.name).toBe('Gold Hall');
    expect(preview.memberCount).toBe(3);

    expect((await dave.post(`/api/invites/${inv.code}/join`)).statusCode).toBe(200);
    expect(json(await dave.get('/api/me/servers')).servers).toHaveLength(1);
    // already a member: idempotent, does not burn another use
    expect(json(await dave.post(`/api/invites/${inv.code}/join`)).alreadyMember).toBe(true);
    // used up
    expect((await erin.post(`/api/invites/${inv.code}/join`)).statusCode).toBe(404);

    const inv2 = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {}));
    await w.alice.del(`/api/servers/${w.serverId}/invites/${inv2.id}`);
    expect((await erin.post(`/api/invites/${inv2.code}/join`)).statusCode).toBe(404);

    const inv3 = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, { expiresInHours: 1 }));
    const real = t.rt.ctx.now;
    t.rt.ctx.now = () => real() + 2 * 3_600_000;
    expect((await erin.post(`/api/invites/${inv3.code}/join`)).statusCode).toBe(404);
  });

  it('is race-safe: parallel joins never exceed maxUses', async () => {
    const w = await makeWorld(t);
    const inv = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, { maxUses: 2 }));
    const users = await Promise.all(Array.from({ length: 5 }, (_, i) => registerUser(t, w.admin, `racer${i}`, `10.4.1.${i + 1}`)));
    const results = await Promise.all(users.map((u) => u.post(`/api/invites/${inv.code}/join`)));
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(2);
    expect((await detail(w.alice, w.serverId)).memberCount).toBe(5);
  });

  it('only people with CreateInvite can make invites; banned users cannot rejoin', async () => {
    const w = await makeWorld(t);
    // default @everyone has no CreateInvite
    expect((await w.bob.post(`/api/servers/${w.serverId}/invites`, {})).statusCode).toBe(403);
    const inv = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {}));
    expect((await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/ban`, { reason: 'spam' })).statusCode).toBe(204);
    const res = await w.bob.post(`/api/invites/${inv.code}/join`);
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('banned');
    expect(json(await w.alice.get(`/api/servers/${w.serverId}/bans`)).bans[0].reason).toBe('spam');
    expect((await w.alice.del(`/api/servers/${w.serverId}/bans/${w.ids.bob}`)).statusCode).toBe(204);
    expect((await w.bob.post(`/api/invites/${inv.code}/join`)).statusCode).toBe(200);
  });
});

describe('roles and permissions', () => {
  it('plain members cannot manage anything', async () => {
    const w = await makeWorld(t);
    const forbidden = [
      w.bob.post(`/api/servers/${w.serverId}/channels`, { name: 'x', type: 'text' }),
      w.bob.post(`/api/servers/${w.serverId}/roles`, { name: 'x', permissions: '0' }),
      w.bob.req('PATCH', `/api/servers/${w.serverId}`, { name: 'Hijacked' }),
      w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`),
      w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/ban`),
      w.bob.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Gold Hall' }),
      w.bob.req('PATCH', `/api/channels/${w.generalId}`, { name: 'renamed' }),
      w.bob.req('DELETE', `/api/channels/${w.generalId}`),
    ];
    for (const r of await Promise.all(forbidden)) expect([403, 404]).toContain(r.statusCode);
    expect((await detail(w.alice, w.serverId)).server.name).toBe('Gold Hall');
  });

  it('a role grants exactly its permissions', async () => {
    const w = await makeWorld(t);
    const modRole = await makeRole(w.alice, w, 'Architect', P(Permission.ManageChannels));
    await give(w.alice, w, w.ids.bob, [modRole]);
    const created = await w.bob.post(`/api/servers/${w.serverId}/channels`, { name: 'Gold Room', type: 'text' });
    expect(created.statusCode).toBe(201);
    expect(json(created).name).toBe('gold-room'); // text channels are normalized
    // ...but not other powers
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`)).statusCode).toBe(403);
    expect((await w.bob.post(`/api/servers/${w.serverId}/roles`, { name: 'x', permissions: '0' })).statusCode).toBe(403);
  });

  it('cannot grant permissions you do not hold, nor touch roles at or above your own', async () => {
    const w = await makeWorld(t);
    const roleMgr = await makeRole(w.alice, w, 'Role manager', P(Permission.ManageRoles, Permission.ManageChannels));
    const admins = await makeRole(w.alice, w, 'Admins', P(Permission.Administrator));
    // new roles start at the bottom; the owner moves Admins above the role manager
    expect((await w.alice.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [admins, roleMgr] })).statusCode).toBe(204);
    await give(w.alice, w, w.ids.bob, [roleMgr]);

    // escalation: bob lacks KickMembers
    const esc = await w.bob.post(`/api/servers/${w.serverId}/roles`, { name: 'Sneaky', permissions: P(Permission.KickMembers) });
    expect(esc.statusCode).toBe(403);
    expect(json(esc).error.code).toBe('cannot_grant_permission');
    // allowed: a subset of his own
    expect((await w.bob.post(`/api/servers/${w.serverId}/roles`, { name: 'Builders', permissions: P(Permission.ManageChannels) })).statusCode).toBe(201);

    // bob's own role and the admin role (above him) are untouchable
    const roles = (await detail(w.bob, w.serverId)).roles;
    const bobRole = roles.find((r: any) => r.id === roleMgr);
    const adminRole = roles.find((r: any) => r.id === admins);
    expect(adminRole.position).toBeGreaterThan(bobRole.position);
    const attempts = await Promise.all([
      w.bob.req('PATCH', `/api/servers/${w.serverId}/roles/${admins}`, { permissions: '0' }),
      w.bob.req('DELETE', `/api/servers/${w.serverId}/roles/${admins}`),
      w.bob.req('PATCH', `/api/servers/${w.serverId}/roles/${roleMgr}`, { name: 'Boss' }),
      give(w.bob, w, w.ids.carol, [admins]),
      give(w.bob, w, w.ids.bob, [roleMgr, admins]), // self-promotion
    ]);
    for (const r of attempts) expect(r.statusCode, r.body).toBe(403);
  });

  it('the owner outranks everyone; the owner cannot be kicked, banned or demoted', async () => {
    const w = await makeWorld(t);
    const admins = await makeRole(w.alice, w, 'Admins', P(Permission.Administrator));
    await give(w.alice, w, w.ids.bob, [admins]);
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.alice}/kick`)).statusCode).toBe(403);
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.alice}/ban`)).statusCode).toBe(403);
    expect((await give(w.bob, w, w.ids.alice, [])).statusCode).toBe(403);
    // an Administrator can still manage regular members
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`)).statusCode).toBe(204);
    // and the owner can kick the administrator
    expect((await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`)).statusCode).toBe(204);
  });

  it('a moderator cannot kick someone with an equal or higher role', async () => {
    const w = await makeWorld(t);
    const mod = await makeRole(w.alice, w, 'Mod', P(Permission.KickMembers));
    await give(w.alice, w, w.ids.bob, [mod]);
    await give(w.alice, w, w.ids.carol, [mod]);
    const res = await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`);
    expect(res.statusCode).toBe(403);
    expect(json(res).error.code).toBe('target_outranks');
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`)).statusCode).toBe(403); // self
  });

  it('editing @everyone changes what every member can do', async () => {
    const w = await makeWorld(t);
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'hello' })).statusCode).toBe(201);
    const without = permsToString(BigInt((await detail(w.alice, w.serverId)).roles[0].permissions) & ~Permission.SendMessages);
    expect((await w.alice.req('PATCH', `/api/servers/${w.serverId}/roles/${w.everyoneId}`, { permissions: without })).statusCode).toBe(204);
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'again' })).statusCode).toBe(403);
    expect((await w.alice.post(`/api/channels/${w.generalId}/messages`, { content: 'owner can' })).statusCode).toBe(201);
  });

  it('deleting a role removes it from members and from overwrites', async () => {
    const w = await makeWorld(t);
    const role = await makeRole(w.alice, w, 'Temp', P(Permission.ManageChannels));
    await give(w.alice, w, w.ids.bob, [role]);
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: role, allow: '0', deny: P(Permission.SendMessages) });
    expect((await w.alice.del(`/api/servers/${w.serverId}/roles/${role}`)).statusCode).toBe(204);
    expect((await w.bob.post(`/api/servers/${w.serverId}/channels`, { name: 'x', type: 'text' })).statusCode).toBe(403);
    expect(json(await w.alice.get(`/api/channels/${w.generalId}/overwrites`)).overwrites).toEqual([]);
    expect((await w.alice.del(`/api/servers/${w.serverId}/roles/${w.everyoneId}`)).statusCode).toBe(400);
  });
});

describe('role order', () => {
  it('the owner can reorder; the order decides who outranks whom', async () => {
    const w = await makeWorld(t);
    const low = await makeRole(w.alice, w, 'Low', P(Permission.KickMembers));
    const high = await makeRole(w.alice, w, 'High', P(Permission.KickMembers));
    const order = async () => (await detail(w.alice, w.serverId)).roles.filter((r: any) => !r.isEveryone).map((r: any) => r.name);
    // a new role starts at the bottom, so the first-created role is the more senior one
    expect(await order()).toEqual(['Low', 'High']);
    await give(w.alice, w, w.ids.bob, [high]);
    await give(w.alice, w, w.ids.carol, [low]);
    // bob holds "High" but it currently ranks below carol's "Low"
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`)).statusCode).toBe(403);

    expect((await w.alice.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [high, low] })).statusCode).toBe(204);
    expect(await order()).toEqual(['High', 'Low']);
    expect((await w.carol.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`)).statusCode).toBe(403);
    expect((await w.bob.post(`/api/servers/${w.serverId}/members/${w.ids.carol}/kick`)).statusCode).toBe(204);
  });

  it('rejects incomplete lists and lets a non-owner move only roles below their own', async () => {
    const w = await makeWorld(t);
    const a = await makeRole(w.alice, w, 'A', P(Permission.ManageRoles));
    const b = await makeRole(w.alice, w, 'B', '0');
    const c = await makeRole(w.alice, w, 'C', '0');
    expect((await w.alice.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [a, b] })).statusCode).toBe(400);
    expect((await w.alice.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [a, a, b, c] })).statusCode).toBe(400);
    // top -> bottom: A (bob's role), B, C
    expect((await w.alice.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [a, b, c] })).statusCode).toBe(204);
    await give(w.alice, w, w.ids.bob, [a]);
    // bob may swap B and C, which are below him...
    expect((await w.bob.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [a, c, b] })).statusCode).toBe(204);
    // ...but cannot move himself or anything above
    expect((await w.bob.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [b, a, c] })).statusCode).toBe(403);
    expect((await w.carol.req('PUT', `/api/servers/${w.serverId}/roles/order`, { roleIds: [a, b, c] })).statusCode).toBe(403);
  });
});

describe('channels and overwrites', () => {
  it('a private channel is invisible to members without access', async () => {
    const w = await makeWorld(t);
    const secret = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Vault', type: 'text' })).id;
    // deny @everyone, allow bob only
    await w.alice.req('PUT', `/api/channels/${secret}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    await w.alice.req('PUT', `/api/channels/${secret}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: P(Permission.ViewChannel), deny: '0' });
    await w.alice.post(`/api/channels/${secret}/messages`, { content: 'gold bars' });

    const seenBy = async (c: Client) => (await detail(c, w.serverId)).channels.map((x: any) => x.name);
    expect(await seenBy(w.alice)).toContain('vault');
    expect(await seenBy(w.bob)).toContain('vault');
    expect(await seenBy(w.carol)).not.toContain('vault');

    expect((await w.carol.get(`/api/channels/${secret}/messages`)).statusCode).toBe(404);
    expect((await w.carol.post(`/api/channels/${secret}/messages`, { content: 'let me in' })).statusCode).toBe(404);
    expect((await w.bob.get(`/api/channels/${secret}/messages`)).statusCode).toBe(200);
  });

  it('members cannot read overwrites or edit them; overwrites reject nonsense', async () => {
    const w = await makeWorld(t);
    expect((await w.bob.get(`/api/channels/${w.generalId}/overwrites`)).statusCode).toBe(403);
    const both = await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: P(Permission.SendMessages), deny: P(Permission.SendMessages) });
    expect(both.statusCode).toBe(400);
    const badTarget = await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: 'nonexistent', allow: '0', deny: '0' });
    expect(badTarget.statusCode).toBe(400);
    const badBits = await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: (1n << 50n).toString(), deny: '0' });
    expect(badBits.statusCode).toBe(400);
  });

  it('deleting a channel removes its messages; deleting a category keeps its children', async () => {
    const w = await makeWorld(t);
    const d0 = await detail(w.alice, w.serverId);
    const cat = d0.channels.find((c: any) => c.type === 'category');
    await w.alice.post(`/api/channels/${w.generalId}/messages`, { content: 'bye' });
    expect((await w.alice.del(`/api/channels/${cat.id}`)).statusCode).toBe(204);
    const d1 = await detail(w.alice, w.serverId);
    expect(d1.channels.map((c: any) => c.name)).toEqual(['general']);
    expect(d1.channels[0].parentId).toBeNull();
    expect((await w.alice.del(`/api/channels/${w.generalId}`)).statusCode).toBe(204);
    expect((await w.alice.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);
    expect(await countRows('messages')).toBe(0); // messages cascade with their channel
  });

  it('validates names, parents and nesting', async () => {
    const w = await makeWorld(t);
    const cat = (await detail(w.alice, w.serverId)).channels.find((c: any) => c.type === 'category').id;
    expect((await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: '   ', type: 'text' })).statusCode).toBe(400);
    expect((await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'x'.repeat(60), type: 'text' })).statusCode).toBe(400);
    expect((await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'inner', type: 'category', parentId: cat })).statusCode).toBe(400);
    expect((await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'orphan', type: 'text', parentId: w.generalId })).statusCode).toBe(400);
    const voice = await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'Lounge', type: 'voice', parentId: cat });
    expect(voice.statusCode).toBe(201);
    expect(json(voice).name).toBe('Lounge'); // only text channels are lower-cased
  });
});

describe('category permission inheritance', () => {
  const setup = async () => {
    const w = await makeWorld(t);
    const cat = (await detail(w.alice, w.serverId)).channels.find((c: any) => c.type === 'category').id as string;
    const put = (channel: string, body: object) => w.alice.req('PUT', `/api/channels/${channel}/overwrites`, body);
    const names = async (c: Client) => (await detail(c, w.serverId)).channels.map((x: any) => x.name);
    return { w, cat, put, names };
  };

  it('a category overwrite applies to the channels inside it', async () => {
    const { w, cat, put, names } = await setup();
    expect(await names(w.bob)).toContain('general');
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    expect(await names(w.bob)).not.toContain('general'); // hidden through the category
    expect(await names(w.alice)).toContain('general'); // the owner is unaffected
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'hi' })).statusCode).toBe(404);
  });

  it('a more specific channel overwrite (member) can open it again', async () => {
    const { w, cat, put } = await setup();
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    await put(w.generalId, { targetType: 'member', targetId: w.ids.bob, allow: P(Permission.ViewChannel), deny: '0' });
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(200);
    expect((await w.carol.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);
  });

  it('on the same role the channel wins per bit and the rest is inherited', async () => {
    const { w, cat, put } = await setup();
    // category: everyone may not send and may not read history
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.SendMessages, Permission.ReadHistory) });
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'x' })).statusCode).toBe(403);
    // channel: allow sending again, say nothing about history
    await put(w.generalId, { targetType: 'role', targetId: w.everyoneId, allow: P(Permission.SendMessages), deny: '0' });
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'now allowed' })).statusCode).toBe(201);
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(403); // history still inherited deny
    const ch = (await detail(w.bob, w.serverId)).channels.find((c: any) => c.name === 'general');
    expect(BigInt(ch.permissions) & Permission.SendMessages).toBe(Permission.SendMessages);
    expect(BigInt(ch.permissions) & Permission.ReadHistory).toBe(0n);
  });

  it('an empty channel row does not undo the category rule', async () => {
    const { w, cat, put } = await setup();
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.SendMessages) });
    await put(w.generalId, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: '0' });
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'x' })).statusCode).toBe(403);
  });

  it('channels outside the category are not affected, and removing the category rule restores access', async () => {
    const { w, cat, put, names } = await setup();
    const loose = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'lobby', type: 'text' })).id;
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    expect(await names(w.bob)).toContain('lobby');
    expect((await w.bob.get(`/api/channels/${loose}/messages`)).statusCode).toBe(200);
    await w.alice.del(`/api/channels/${cat}/overwrites/role/${w.everyoneId}`);
    expect(await names(w.bob)).toContain('general');
  });

  it('deleting the category drops the inherited rules', async () => {
    const { w, cat, put } = await setup();
    await put(cat, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);
    await w.alice.del(`/api/channels/${cat}`);
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(200);
  });

  it('you cannot allow through a category what you do not hold', async () => {
    const { w, cat } = await setup();
    const mgr = await makeRole(w.alice, w, 'Builder', P(Permission.ManageChannels));
    await give(w.alice, w, w.ids.bob, [mgr]);
    const res = await w.bob.req('PUT', `/api/channels/${cat}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: P(Permission.BanMembers), deny: '0' });
    expect(res.statusCode).toBe(403);
  });
});

describe('membership lifecycle', () => {
  it('leave, kick and server deletion', async () => {
    const w = await makeWorld(t);
    expect((await w.alice.post(`/api/servers/${w.serverId}/leave`)).statusCode).toBe(403); // owner cannot leave
    expect((await w.carol.post(`/api/servers/${w.serverId}/leave`)).statusCode).toBe(204);
    expect((await w.carol.get(`/api/servers/${w.serverId}`)).statusCode).toBe(404);
    expect((await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`)).statusCode).toBe(204);
    expect((await w.bob.get(`/api/channels/${w.generalId}/messages`)).statusCode).toBe(404);

    await w.alice.post(`/api/channels/${w.generalId}/messages`, { content: 'last words' });
    const wrong = await w.alice.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Wrong' });
    expect(wrong.statusCode).toBe(400);
    expect((await w.alice.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Gold Hall' })).statusCode).toBe(204);
    expect((await w.alice.get(`/api/servers/${w.serverId}`)).statusCode).toBe(404);
    for (const table of ['messages', 'channels', 'roles', 'server_members', 'read_states']) expect(await countRows(table), table).toBe(0);
    const audit = json(await w.admin.get('/api/admin/audit?limit=100')).items.map((e: any) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['server.create', 'server.delete']));
  });

  it('lists members with roles; nobody sees emails or hashes', async () => {
    const w = await makeWorld(t);
    const role = await makeRole(w.alice, w, 'Gilded', '0');
    await give(w.alice, w, w.ids.bob, [role]);
    const res = await w.carol.get(`/api/servers/${w.serverId}/members`);
    const members = json(res).members;
    expect(members.map((m: any) => m.username).sort()).toEqual(['alice', 'bob', 'carol']);
    expect(members.find((m: any) => m.username === 'bob').roleIds).toEqual([role]);
    expect(members.find((m: any) => m.username === 'alice').isOwner).toBe(true);
    expect(res.body).not.toMatch(/passwordHash|totp|email/i);
  });
});

describe('platform admin controls', () => {
  it('lists servers and suspends/unsuspends them', async () => {
    const w = await makeWorld(t);
    const list = json(await w.admin.get('/api/admin/servers')).servers;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Gold Hall', ownerName: 'alice', members: 3, suspended: false });
    expect((await w.bob.get('/api/admin/servers')).statusCode).toBe(403);

    expect((await w.admin.post(`/api/admin/servers/${w.serverId}/suspend`)).statusCode).toBe(204);
    const blocked = await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'hi' });
    expect(blocked.statusCode).toBe(403);
    expect(json(blocked).error.code).toBe('server_suspended');
    expect((await w.alice.get(`/api/servers/${w.serverId}`)).statusCode).toBe(403);

    expect((await w.admin.post(`/api/admin/servers/${w.serverId}/unsuspend`)).statusCode).toBe(204);
    expect((await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'hi again' })).statusCode).toBe(201);
    expect((await w.admin.post('/api/admin/servers/nope/suspend')).statusCode).toBe(404);
  });
});
