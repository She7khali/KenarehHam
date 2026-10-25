import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  decryptText,
  encryptText,
  generateIdentity,
  lockBackup,
  newConversationKey,
  openBackup,
  publicKeyOf,
  unwrap,
  wrapFor,
  type Identity,
  type Key,
} from '@kenareham/shared/src/e2ee';
import { channels } from '../db/schema';
import { rotate as rotateService } from '../services/e2ee';
import { multipartFile } from './fakes';
import { Client, PASSWORD, befriend, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

/** End-to-end encrypted direct messages (1.4.0): the server only ever sees public keys, locked backups and ciphertext. */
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

const ITER = 310_000; // the server's minimum (the app uses 600,000)
const rows = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<Record<string, any>>;

interface Person {
  c: Client;
  id: string;
  ident: Identity;
  version: number;
}

async function enable(c: Client, id: string, secret = 'TEST-RECOVERY-KEY'): Promise<Person> {
  const ident = await generateIdentity();
  const backup = await lockBackup(ident.pkcs8, secret, 'recovery-key', id, ITER);
  const res = await c.post('/api/me/e2ee', { publicKey: ident.publicKey, backup });
  if (res.statusCode !== 201) throw new Error(`setup failed ${res.body}`);
  return { c, id, ident, version: 1 };
}

/** What a browser does to make a new key generation: one fresh key, wrapped for everybody in the conversation. */
async function rotate(me: Person, people: Person[], channelId: string, epoch: number) {
  const { raw, key } = await newConversationKey();
  const keys = [];
  for (const p of people) keys.push({ recipientId: p.id, recipientKeyVersion: p.version, wrapped: await wrapFor(me.ident.privateKey, p.ident.publicKey, raw, { channelId, epoch, recipientId: p.id, wrapperId: me.id }) });
  const res = await me.c.post(`/api/dms/${channelId}/e2ee/rotate`, { epoch, keys });
  return { res, key, keys };
}

/** Create an encrypted conversation and give it its first key, as the app does. */
async function createDm(a: Person, b: Person): Promise<{ id: string; key: Key }> {
  const res = await a.c.post('/api/dms', { userId: b.id, encryption: 'e2ee' });
  if (res.statusCode !== 201) throw new Error(`create failed ${res.body}`);
  const id = json(res).id as string;
  const r = await rotate(a, [a, b], id, 1);
  if (r.res.statusCode !== 200) throw new Error(`first key failed ${r.res.body}`);
  return { id, key: r.key };
}

async function myKey(p: Person, channelId: string, epoch: number): Promise<Key | null> {
  const info = json(await p.c.get(`/api/dms/${channelId}/e2ee`));
  const k = info.keys.find((x: any) => x.epoch === epoch);
  if (!k) return null;
  return unwrap(p.ident.privateKey, k.wrapperPublicKey, k.wrapped, { channelId, epoch, recipientId: p.id, wrapperId: k.wrapperId });
}

const sendE2ee = async (p: Person, channelId: string, key: Key, epoch: number, text: string) =>
  p.c.post(`/api/channels/${channelId}/messages`, { e2ee: { epoch, ciphertext: await encryptText(key, text, { channelId, epoch, senderId: p.id }) } });

async function pair() {
  const bob = await enable(w.bob, w.ids.bob);
  const carol = await enable(w.carol, w.ids.carol);
  await befriend(w.bob, w.ids.bob, w.carol, w.ids.carol);
  return { bob, carol };
}

describe('my keys', () => {
  it('are set up once; the backup comes back only to me and opens only with my recovery key', async () => {
    const bob = await enable(w.bob, w.ids.bob, 'ABCD-EFGH-JKMN-PQRS');
    const mine = json(await w.bob.get('/api/me/e2ee')).identity;
    expect(mine).toMatchObject({ publicKey: bob.ident.publicKey, keyVersion: 1 });
    expect(await publicKeyOf(await openBackup(mine.backup, 'abcd efgh jkmn pqrs', w.ids.bob))).toBe(bob.ident.publicKey);
    const again = await w.bob.post('/api/me/e2ee', { publicKey: bob.ident.publicKey, backup: mine.backup });
    expect(again.statusCode).toBe(409);
    expect(json(again).error.code).toBe('e2ee_already_set_up');
    expect(json(await w.carol.get('/api/me/e2ee')).identity).toBeNull();
  });

  it('refuse malformed keys and weak backups, and need a sign-in', async () => {
    const ident = await generateIdentity();
    const good = await lockBackup(ident.pkcs8, 'x', 'recovery-key', w.ids.bob, ITER);
    expect((await w.bob.post('/api/me/e2ee', { publicKey: 'nonsense', backup: good })).statusCode).toBe(400);
    expect((await w.bob.post('/api/me/e2ee', { publicKey: ident.publicKey, backup: { ...good, iterations: 1000 } })).statusCode).toBe(400);
    expect((await new Client(t).get('/api/me/e2ee')).statusCode).toBe(401);
  });

  it('a reset needs the password, raises the key version and asks every conversation for a new key', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const fresh = await generateIdentity();
    const backup = await lockBackup(fresh.pkcs8, 'NEW', 'recovery-key', w.ids.bob, ITER);
    expect((await w.bob.post('/api/me/e2ee/reset', { password: 'wrong-password-123', publicKey: fresh.publicKey, backup })).statusCode).toBe(401);
    const res = await w.bob.post('/api/me/e2ee/reset', { password: PASSWORD, publicKey: fresh.publicKey, backup });
    expect(res.statusCode).toBe(200);
    expect(json(res).identity.keyVersion).toBe(2);
    const info = json(await w.carol.get(`/api/dms/${dm.id}/e2ee`));
    expect(info.rotationNeeded).toBe(true);
    expect(info.members.find((m: any) => m.userId === w.ids.bob).keyVersion).toBe(2);
    const send = await sendE2ee(carol, dm.id, dm.key, 1, 'hi');
    expect(send.statusCode).toBe(409);
    expect(json(send).error.code).toBe('e2ee_rotate_needed');
    // a key set for bob's old key is refused; one for the new key works
    expect((await rotate(carol, [carol, bob], dm.id, 2)).res.statusCode).toBe(409);
    const bob2: Person = { c: w.bob, id: w.ids.bob, ident: fresh, version: 2 };
    expect((await rotate(carol, [carol, bob2], dm.id, 2)).res.statusCode).toBe(200);
  });
});

describe("other people's public keys", () => {
  it('are given only for people you know', async () => {
    await enable(w.bob, w.ids.bob);
    await enable(w.carol, w.ids.carol);
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    const daveId = json(await dave.get('/api/auth/me')).user.id;
    await enable(dave, daveId);
    const keys = json(await w.bob.get(`/api/e2ee/keys?ids=${w.ids.carol},${daveId},nobody,${w.ids.alice}`)).keys;
    expect(keys.map((k: any) => k.userId)).toEqual([w.ids.carol]); // dave: stranger, nobody: unknown, alice: no keys
  });
});

describe('an encrypted conversation', () => {
  it('needs everybody to have keys, is separate from the standard one, and is born without a key', async () => {
    const bob = await enable(w.bob, w.ids.bob);
    await befriend(w.bob, w.ids.bob, w.carol, w.ids.carol);
    const notReady = await w.bob.post('/api/dms', { userId: w.ids.carol, encryption: 'e2ee' });
    expect(notReady.statusCode).toBe(409);
    expect(json(notReady).error.code).toBe('e2ee_not_ready');
    const carol = await enable(w.carol, w.ids.carol);
    const standard = json(await w.bob.post('/api/dms', { userId: w.ids.carol })).id;
    const created = json(await w.bob.post('/api/dms', { userId: w.ids.carol, encryption: 'e2ee' }));
    expect(created.encryptionMode).toBe('e2ee');
    expect(created.id).not.toBe(standard);
    expect(json(await w.bob.post('/api/dms', { userId: w.ids.carol, encryption: 'e2ee' })).id).toBe(created.id);
    const info = json(await w.carol.get(`/api/dms/${created.id}/e2ee`));
    expect(info).toMatchObject({ epoch: 0, rotationNeeded: true, keys: [] });
    expect(info.members.map((m: any) => m.userId).sort()).toEqual([w.ids.bob, w.ids.carol].sort());
    // the first key: for both of them, and only them
    expect((await rotate(bob, [bob], created.id, 1)).res.statusCode).toBe(400);
    expect((await rotate(bob, [bob, carol], created.id, 1)).res.statusCode).toBe(200);
    expect(json(await w.carol.get(`/api/dms/${created.id}/e2ee`))).toMatchObject({ epoch: 1, rotationNeeded: false });
    // the key of a standard conversation cannot be asked for
    expect((await w.bob.get(`/api/dms/${standard}/e2ee`)).statusCode).toBe(400);
  });

  it('carries only ciphertext: both people read it, the database never holds the text, nothing is searchable', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const secret = 'the-meeting-is-at-noon';
    const sent = await sendE2ee(bob, dm.id, dm.key, 1, secret);
    expect(sent.statusCode).toBe(201);
    const dto = json(sent);
    expect(dto.content).toBe('');
    expect(dto.e2ee.epoch).toBe(1);
    // carol: her own copy of the key opens it
    const ck = await myKey(carol, dm.id, 1);
    const list = json(await w.carol.get(`/api/channels/${dm.id}/messages`)).items;
    expect(await decryptText(ck!, list[0].e2ee.ciphertext, { channelId: dm.id, epoch: 1, senderId: w.ids.bob })).toBe(secret);
    // the server: no plaintext anywhere, no search tokens
    const dump = JSON.stringify(rows(await t.rt.ctx.db.execute(sql`select * from messages`)));
    expect(dump).not.toContain(secret);
    expect(rows(await t.rt.ctx.db.execute(sql`select count(*)::int as n from search_tokens`))[0].n).toBe(0);
    const search = await w.carol.get(`/api/dms/${dm.id}/search?q=meeting`);
    expect(search.statusCode).toBe(400);
    expect(json(search).error.code).toBe('e2ee_no_search');
  });

  it('refuses plain text, files, old keys and broken ciphertext; standard conversations refuse ciphertext', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const plain = await w.bob.post(`/api/channels/${dm.id}/messages`, { content: 'hello in the clear' });
    expect(plain.statusCode).toBe(400);
    expect(json(plain).error.code).toBe('e2ee_required');
    expect((await w.bob.post(`/api/channels/${dm.id}/messages`, { e2ee: { epoch: 1, ciphertext: 'not-ciphertext' } })).statusCode).toBe(400);
    const old = await sendE2ee(bob, dm.id, dm.key, 7, 'x');
    expect(old.statusCode).toBe(409);
    expect(json(old).error.code).toBe('e2ee_epoch_moved');
    const m = multipartFile('a.txt', Buffer.from('x'), 'text/plain');
    const file = await w.bob.req('POST', `/api/channels/${dm.id}/attachments`, m.payload, m.headers);
    expect(file.statusCode).toBe(400);
    expect(json(file).error.code).toBe('e2ee_no_files');
    const poll = await w.bob.post(`/api/channels/${dm.id}/messages`, { content: 'Which?', poll: { options: ['a', 'b'] } });
    expect(poll.statusCode).toBe(400);
    expect(json(poll).error.code).toBe('e2ee_no_polls');
    const standard = json(await w.bob.post('/api/dms', { userId: w.ids.carol })).id;
    const wrong = await w.bob.post(`/api/channels/${standard}/messages`, { e2ee: { epoch: 1, ciphertext: await encryptText(dm.key, 'x', { channelId: standard, epoch: 1, senderId: w.ids.bob }) } });
    expect(wrong.statusCode).toBe(400);
    expect(json(wrong).error.code).toBe('not_e2ee');
  });

  it('edits are encrypted too', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const id = json(await sendE2ee(bob, dm.id, dm.key, 1, 'first')).id;
    expect((await w.bob.req('PATCH', `/api/messages/${id}`, { content: 'in the clear' })).statusCode).toBe(400);
    const ct = await encryptText(dm.key, 'second', { channelId: dm.id, epoch: 1, senderId: w.ids.bob });
    const edited = await w.bob.req('PATCH', `/api/messages/${id}`, { e2ee: { epoch: 1, ciphertext: ct } });
    expect(edited.statusCode).toBe(200);
    expect(json(edited).e2ee.ciphertext).toBe(ct);
    expect(json(edited).editedAt).toBeTruthy();
  });

  it('replies leave the quote to the app', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const first = json(await sendE2ee(bob, dm.id, dm.key, 1, 'question')).id;
    const ct = await encryptText(dm.key, 'answer', { channelId: dm.id, epoch: 1, senderId: w.ids.carol });
    const reply = json(await w.carol.post(`/api/channels/${dm.id}/messages`, { e2ee: { epoch: 1, ciphertext: ct }, replyToId: first }));
    expect(reply.replyTo).toMatchObject({ id: first, snippet: '', e2ee: true, deleted: false });
  });

  it('a report carries the text the reporter saw, marked as such', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    const id = json(await sendE2ee(bob, dm.id, dm.key, 1, 'a threat')).id;
    const empty = await w.carol.post(`/api/messages/${id}/report`, { category: 'violence' });
    expect(empty.statusCode).toBe(400);
    expect(json(empty).error.code).toBe('e2ee_report_needs_text');
    const r = json(await w.carol.post(`/api/messages/${id}/report`, { category: 'violence', content: 'a threat' }));
    const detail = json(await w.admin.get(`/api/admin/reports/${r.id}`));
    expect(detail.snapshot).toMatchObject({ content: 'a threat', supplied: true });
  });
});

describe('an encrypted group', () => {
  async function group() {
    const { bob, carol } = await pair();
    const alice = await enable(w.alice, w.ids.alice);
    await befriend(w.bob, w.ids.bob, w.alice, w.ids.alice);
    const created = await w.bob.post('/api/dms', { memberIds: [w.ids.carol, w.ids.alice], encryption: 'e2ee' });
    expect(created.statusCode).toBe(201);
    const id = json(created).id as string;
    const first = await rotate(bob, [bob, carol, alice], id, 1);
    expect(first.res.statusCode).toBe(200);
    return { bob, carol, alice, id, key: first.key };
  }

  it('makes a new key when someone joins: the newcomer cannot read what came before', async () => {
    const g = await group();
    await sendE2ee(g.bob, g.id, g.key, 1, 'before dave');
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    const daveId = json(await dave.get('/api/auth/me')).user.id;
    // dave shares Gold Hall? no: join it, become bob's friend, set up keys
    const invite = json(await w.alice.post(`/api/servers/${w.serverId}/invites`, {})).code;
    await dave.post(`/api/invites/${invite}/join`);
    await befriend(w.bob, w.ids.bob, dave, daveId);
    const d = await enable(dave, daveId);
    expect((await w.bob.post(`/api/dms/${g.id}/participants`, { memberIds: [daveId] })).statusCode).toBe(200);
    const blocked = await sendE2ee(g.bob, g.id, g.key, 1, 'still the old key');
    expect(json(blocked).error.code).toBe('e2ee_rotate_needed');
    // a key set that forgets dave is refused; the full one works, and only the first of two rotations wins
    expect((await rotate(g.carol, [g.bob, g.carol, g.alice], g.id, 2)).res.statusCode).toBe(400);
    const second = await rotate(g.carol, [g.bob, g.carol, g.alice, d], g.id, 2);
    expect(second.res.statusCode).toBe(200);
    const late = await rotate(g.alice, [g.bob, g.carol, g.alice, d], g.id, 2);
    expect(late.res.statusCode).toBe(409);
    expect(json(late.res).error.code).toBe('e2ee_epoch_moved');
    // dave: a key for epoch 2 only
    expect(await myKey(d, g.id, 1)).toBeNull();
    const dk = await myKey(d, g.id, 2);
    expect(dk).toBeTruthy();
    expect((await sendE2ee(d, g.id, dk!, 2, 'hello all')).statusCode).toBe(201);
  });

  it('two browsers making a key at the same instant: the one that read the conversation too early loses', async () => {
    const g = await group();
    await w.carol.post(`/api/dms/${g.id}/leave`);
    // alice's request read the conversation (epoch 1) ...
    const [stale] = await t.rt.ctx.db.select().from(channels).where(eq(channels.id, g.id));
    // ... then bob's key landed first
    expect((await rotate(g.bob, [g.bob, g.alice], g.id, 2)).res.statusCode).toBe(200);
    const { raw } = await newConversationKey();
    const keys = [];
    for (const p of [g.bob, g.alice]) keys.push({ recipientId: p.id, recipientKeyVersion: 1, wrapped: await wrapFor(g.alice.ident.privateKey, p.ident.publicKey, raw, { channelId: g.id, epoch: 2, recipientId: p.id, wrapperId: g.alice.id }) });
    await expect(rotateService(t.rt.ctx, g.alice.id, stale, [g.bob.id, g.alice.id], { epoch: 2, keys })).rejects.toMatchObject({ code: 'e2ee_epoch_moved' });
    // bob's keys stay the ones of epoch 2
    expect(await myKey(g.alice, g.id, 2)).toBeTruthy();
  });

  it('makes a new key when someone leaves, and the person who left loses access', async () => {
    const g = await group();
    expect((await w.carol.post(`/api/dms/${g.id}/leave`)).statusCode).toBe(204);
    expect(json(await w.bob.get(`/api/dms/${g.id}/e2ee`)).rotationNeeded).toBe(true);
    expect((await w.carol.get(`/api/dms/${g.id}/e2ee`)).statusCode).toBe(404);
    expect((await rotate(g.bob, [g.bob, g.alice], g.id, 2)).res.statusCode).toBe(200);
  });

  it('a stranger cannot read anybody\'s keys of it', async () => {
    const g = await group();
    const dave = await registerUser(t, w.admin, 'dave', '10.8.0.9');
    expect((await dave.get(`/api/dms/${g.id}/e2ee`)).statusCode).toBe(404);
    expect((await dave.post(`/api/dms/${g.id}/e2ee/rotate`, { epoch: 2, keys: [{ recipientId: 'x', recipientKeyVersion: 1, wrapped: 'AAAAAAAAAAAAAAAA.AAAA' }] })).statusCode).toBe(404);
  });
});

describe('deleting the account', () => {
  it('removes the keys, and the conversations make a new key', async () => {
    const { bob, carol } = await pair();
    const dm = await createDm(bob, carol);
    expect((await w.carol.post('/api/auth/delete-account', { password: PASSWORD })).statusCode).toBe(204);
    expect(rows(await t.rt.ctx.db.execute(sql`select count(*)::int as n from e2ee_identities`))[0].n).toBe(1);
    expect(rows(await t.rt.ctx.db.execute(sql`select count(*)::int as n from e2ee_channel_keys where recipient_id = ${w.ids.carol}`))[0].n).toBe(0);
    expect(json(await w.bob.get(`/api/dms/${dm.id}/e2ee`)).rotationNeeded).toBe(true);
  });
});
