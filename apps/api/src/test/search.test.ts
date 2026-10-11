import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { Keyring } from '../crypto';
import { reindexAll } from '../services/search';
import { Client, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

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

const P = (...f: bigint[]) => permsToString(f.reduce((a, b) => a | b, 0n));
const send = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content }).then(json);
const search = async (c: Client, q: string, extra = '') => json(await c.get(`/api/servers/${w.serverId}/search?q=${encodeURIComponent(q)}${extra}`));
const contents = (r: any) => r.items.map((m: any) => m.content);

describe('search', () => {
  it('finds whole words, case-insensitively, newest first, with the channel name', async () => {
    await send(w.alice, 'The Golden vault opens at noon');
    await send(w.bob, 'nothing to see here');
    await send(w.carol, 'golden hour photos');
    const r = await search(w.bob, 'GOLDEN');
    expect(contents(r)).toEqual(['golden hour photos', 'The Golden vault opens at noon']);
    expect(r.items[0].channelName).toBe('general');
    expect(r.words).toEqual(['golden']);
  });

  it('matches whole words only and requires all words', async () => {
    await send(w.alice, 'the vault is golden');
    await send(w.alice, 'goldenrod is a colour');
    await send(w.alice, 'the vault is empty');
    expect(contents(await search(w.bob, 'gold'))).toEqual([]); // no substring matches
    expect(contents(await search(w.bob, 'golden'))).toEqual(['the vault is golden']);
    expect(contents(await search(w.bob, 'vault golden'))).toEqual(['the vault is golden']); // AND
    expect(contents(await search(w.bob, 'vault'))).toHaveLength(2);
    expect(contents(await search(w.bob, 'golden silver'))).toEqual([]);
  });

  it('folds Persian and Arabic letter variants, digits and half-spaces', async () => {
    await send(w.alice, 'کتاب علی را خواندم');
    await send(w.alice, 'می‌روم به مدرسه ۱۲۳');
    expect(contents(await search(w.bob, 'كتاب'))).toEqual(['کتاب علی را خواندم']); // Arabic kaf
    expect(contents(await search(w.bob, 'علي'))).toEqual(['کتاب علی را خواندم']); // Arabic yeh
    expect(contents(await search(w.bob, 'میروم'))).toEqual(['می‌روم به مدرسه ۱۲۳']); // ZWNJ removed
    expect(contents(await search(w.bob, '123'))).toEqual(['می‌روم به مدرسه ۱۲۳']); // Persian digits
  });

  it('rejects empty or one-letter queries', async () => {
    for (const q of ['a', '!!', '  ']) {
      const res = await w.bob.get(`/api/servers/${w.serverId}/search?q=${encodeURIComponent(q)}`);
      expect([400]).toContain(res.statusCode);
    }
    expect(json(await w.bob.get(`/api/servers/${w.serverId}/search?q=a`)).error.code).toBe('search_too_short');
  });

  it('paginates with a cursor', async () => {
    for (let i = 0; i < 6; i++) await send(w.alice, `needle number ${i}`);
    const p1 = await search(w.bob, 'needle', '&limit=4');
    expect(p1.items).toHaveLength(4);
    expect(p1.hasMore).toBe(true);
    const p2 = await search(w.bob, 'needle', `&limit=4&before=${p1.items[3].id}`);
    expect(p2.items).toHaveLength(2);
    expect(p2.hasMore).toBe(false);
  });

  it('can be limited to one channel', async () => {
    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'other', type: 'text' })).id;
    await send(w.alice, 'shared word here');
    await send(w.alice, 'shared word there', other);
    expect(await search(w.bob, 'shared').then((r) => r.items.length)).toBe(2);
    expect(contents(await search(w.bob, 'shared', `&channelId=${other}`))).toEqual(['shared word there']);
    expect((await w.bob.get(`/api/servers/${w.serverId}/search?q=shared&channelId=nope`)).statusCode).toBe(404);
  });
});

describe('search respects permissions', () => {
  it('never returns messages from channels the caller cannot read', async () => {
    const vault = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'vault', type: 'text' })).id;
    await w.alice.req('PUT', `/api/channels/${vault}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    await w.alice.req('PUT', `/api/channels/${vault}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: P(Permission.ViewChannel), deny: '0' });
    await send(w.alice, 'bars of platinum in the vault', vault);
    await send(w.alice, 'public platinum news');

    expect(contents(await search(w.bob, 'platinum'))).toEqual(['public platinum news', 'bars of platinum in the vault']);
    expect(contents(await search(w.carol, 'platinum'))).toEqual(['public platinum news']);
    expect((await w.carol.get(`/api/servers/${w.serverId}/search?q=platinum&channelId=${vault}`)).statusCode).toBe(404);
  });

  it('respects ReadHistory, category inheritance, kicks and non-membership', async () => {
    await send(w.alice, 'diamond secret');
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.carol, allow: '0', deny: P(Permission.ReadHistory) });
    expect(contents(await search(w.carol, 'diamond'))).toEqual([]);
    expect(contents(await search(w.bob, 'diamond'))).toHaveLength(1);

    const cat = (await w.alice.get(`/api/servers/${w.serverId}`).then(json)).channels.find((c: any) => c.type === 'category').id;
    await w.alice.req('PUT', `/api/channels/${cat}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    expect(contents(await search(w.bob, 'diamond'))).toEqual([]); // hidden through the category

    const dave = await registerUser(t, w.admin, 'dave', '10.70.0.1');
    expect((await dave.get(`/api/servers/${w.serverId}/search?q=diamond`)).statusCode).toBe(404);
    await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`);
    expect((await w.bob.get(`/api/servers/${w.serverId}/search?q=diamond`)).statusCode).toBe(404);
  });
});

describe('index maintenance', () => {
  it('follows edits and deletions, and includes thread replies', async () => {
    const m = await send(w.alice, 'original ruby text');
    expect(contents(await search(w.bob, 'ruby'))).toHaveLength(1);
    await w.alice.req('PATCH', `/api/messages/${m.id}`, { content: 'edited emerald text' });
    expect(contents(await search(w.bob, 'ruby'))).toEqual([]);
    expect(contents(await search(w.bob, 'emerald'))).toEqual(['edited emerald text']);

    const th = json(await w.alice.post(`/api/messages/${m.id}/thread`, {}));
    await w.bob.post(`/api/channels/${w.generalId}/messages`, { content: 'a sapphire reply', threadId: th.id });
    const hit = (await search(w.carol, 'sapphire')).items[0];
    expect(hit.threadId).toBe(th.id);

    await w.alice.del(`/api/messages/${m.id}`); // deletes the thread too
    expect(contents(await search(w.bob, 'emerald'))).toEqual([]);
    expect(contents(await search(w.bob, 'sapphire'))).toEqual([]);
  });

  it('stores no searchable plaintext and scopes tokens per channel', async () => {
    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'other', type: 'text' })).id;
    await send(w.alice, 'jewelry', w.generalId);
    await send(w.alice, 'jewelry', other);
    const raw: any = await t.rt.ctx.db.execute(sql`select channel_id, token from search_tokens`);
    const rows = raw.rows ?? raw;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain('jewelry');
    expect(rows[0].token).not.toBe(rows[1].token); // the same word looks different in different channels
    expect(rows[0].token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('rebuilds the index after a master-key rotation', async () => {
    await send(w.alice, 'rotating keys makes old index stale');
    const oldKey = t.rt.ctx.config.masterKeys[0];
    const original = t.rt.ctx.keyring;
    try {
      // key 1 becomes the current key; key 0 still decrypts existing bodies
      t.rt.ctx.keyring = new Keyring({ 0: oldKey, 1: Buffer.alloc(32, 9) });
      expect(contents(await search(w.bob, 'rotating'))).toEqual([]); // stale index: tokens were made with key 0
      expect(await reindexAll(t.rt.ctx, 1)).toEqual({ messages: 1 });
      expect(contents(await search(w.bob, 'rotating'))).toEqual(['rotating keys makes old index stale']);
      // new messages use the new key from now on
      await w.alice.post(`/api/channels/${w.generalId}/messages`, { content: 'fresh message after rotation' });
      expect(contents(await search(w.bob, 'fresh'))).toHaveLength(1);
    } finally {
      t.rt.ctx.keyring = original;
    }
  });

  it('rate-limits searching', async () => {
    let last = 0;
    for (let i = 0; i < 22; i++) last = (await w.bob.get(`/api/servers/${w.serverId}/search?q=anything`)).statusCode;
    expect(last).toBe(429);
  });
});
