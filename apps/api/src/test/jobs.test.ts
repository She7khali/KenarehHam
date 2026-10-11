import { existsSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { effectiveRetention, gcUploads, purgeOldReports, runMaintenance, runRetention } from '../jobs';
import { multipartFile } from './fakes';
import { Client, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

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

const DAY = 86_400_000;
const real = Date.now;
const at = (msAgo: number) => {
  t.rt.ctx.now = () => real() - msAgo;
};
const back = () => {
  t.rt.ctx.now = real;
};
const send = (c: Client, body: object, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, body).then(json);
const texts = async () => (await w.alice.get(`/api/channels/${w.generalId}/messages?limit=100`).then(json)).items.map((m: any) => m.content).reverse();
const count = async (table: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(`select count(*)::int as n from ${table}`));
  return (res.rows ?? res)[0].n;
};
const blobFiles = (): string[] =>
  existsSync(t.uploadDir) ? readdirSync(t.uploadDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)) : [];
const setServerRetention = (days: number | null) => w.alice.req('PATCH', `/api/servers/${w.serverId}`, { retentionDays: days });

describe('effective retention', () => {
  it('is the smaller of the server setting and the platform maximum', () => {
    expect(effectiveRetention(null, null)).toBeNull();
    expect(effectiveRetention(30, null)).toBe(30);
    expect(effectiveRetention(null, 20)).toBe(20);
    expect(effectiveRetention(90, 20)).toBe(20);
    expect(effectiveRetention(10, 20)).toBe(10);
  });
});

describe('message retention', () => {
  it('keeps everything when nothing is configured', async () => {
    at(400 * DAY);
    await send(w.bob, { content: 'ancient' });
    back();
    expect(await runRetention(t.rt.ctx)).toEqual({ messages: 0, servers: 0, dmMessages: 0 });
    expect(await texts()).toEqual(['ancient']);
  });

  it('deletes messages older than the server setting, with their files, threads, reactions and search tokens', async () => {
    at(40 * DAY);
    const oldMsg = await send(w.bob, { content: 'old gold words' });
    const m = multipartFile('old.txt', Buffer.from('old file'), 'text/plain');
    const att = json(await w.bob.req('POST', `/api/channels/${w.generalId}/attachments`, m.payload, m.headers));
    await send(w.bob, { content: 'old with file', attachmentIds: [att.id] });
    const th = json(await w.alice.post(`/api/messages/${oldMsg.id}/thread`, {}));
    await send(w.carol, { content: 'old thread reply', threadId: th.id });
    await w.carol.req('PUT', `/api/messages/${oldMsg.id}/reactions/${encodeURIComponent('👍')}`);
    at(10 * DAY);
    await send(w.alice, { content: 'recent one' });
    back();
    await send(w.alice, { content: 'fresh one' });
    expect(blobFiles().length).toBeGreaterThan(0);

    expect((await setServerRetention(30)).statusCode).toBe(204);
    const res = await runRetention(t.rt.ctx);
    expect(res).toEqual({ messages: 3, servers: 1, dmMessages: 0 }); // the old message, the one with the file, and the thread reply
    expect(await texts()).toEqual(['recent one', 'fresh one']);
    expect(blobFiles()).toHaveLength(0);
    for (const table of ['threads', 'message_reactions', 'attachments']) expect(await count(table), table).toBe(0);
    expect(await count('search_tokens')).toBe(4); // "recent one" + "fresh one" -> recent, one, fresh, one(de-duplicated per message)

    // counts only in the audit log
    const audit = json(await w.admin.get('/api/admin/audit?action=retention.purge')).items;
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toEqual({ messages: 3, days: 30 });
    expect(JSON.stringify(audit)).not.toContain('gold');
  });

  it('applies the platform maximum even when the server keeps messages forever or longer', async () => {
    at(25 * DAY);
    await send(w.bob, { content: 'twenty five days old' });
    back();
    await send(w.bob, { content: 'today' });
    await setServerRetention(90);
    expect((await runRetention(t.rt.ctx)).messages).toBe(0);

    expect((await w.admin.put('/api/admin/settings', { retentionMaxDays: 20 })).statusCode).toBe(200);
    expect((await runRetention(t.rt.ctx)).messages).toBe(1); // platform ceiling (20 d) is lower than the server's 90 d
    expect(await texts()).toEqual(['today']);

    // a server without its own setting is covered by the platform maximum too
    await setServerRetention(null);
    at(25 * DAY);
    await send(w.bob, { content: 'old again' });
    back();
    expect((await runRetention(t.rt.ctx)).messages).toBe(1);
  });

  it('validates the settings and who may change them', async () => {
    expect((await setServerRetention(0)).statusCode).toBe(400);
    expect((await setServerRetention(99999)).statusCode).toBe(400);
    expect((await w.bob.req('PATCH', `/api/servers/${w.serverId}`, { retentionDays: 7 })).statusCode).toBe(403);
    await w.admin.put('/api/admin/settings', { retentionMaxDays: 30 });
    const tooLong = await setServerRetention(60);
    expect(tooLong.statusCode).toBe(400);
    expect(json(tooLong).error.code).toBe('retention_exceeds_platform');
    expect((await setServerRetention(30)).statusCode).toBe(204);
    expect((await w.admin.put('/api/admin/settings', { retentionMaxDays: 0 })).statusCode).toBe(400);
    expect((await w.admin.put('/api/admin/settings', { retentionMaxDays: null })).statusCode).toBe(200);
    const detail = json(await w.alice.get(`/api/servers/${w.serverId}`));
    expect(detail.server.retentionDays).toBe(30);
    expect(detail.platformRetentionMaxDays).toBeNull();
  });

  it('only touches servers that have a retention', async () => {
    const other = json(await w.alice.post('/api/servers', { name: 'Keeper' }));
    const otherCh = other.channels.find((c: any) => c.type === 'text').id;
    at(60 * DAY);
    await send(w.bob, { content: 'old in first' });
    await send(w.alice, { content: 'old in second' }, otherCh);
    back();
    await setServerRetention(30);
    expect((await runRetention(t.rt.ctx)).servers).toBe(1);
    expect((await w.alice.get(`/api/channels/${otherCh}/messages`).then(json)).items).toHaveLength(1);
  });
});

describe('upload cleanup', () => {
  const upload = (c: Client, name: string) => {
    const m = multipartFile(name, Buffer.from(name), 'text/plain');
    return c.req('POST', `/api/channels/${w.generalId}/attachments`, m.payload, m.headers).then(json);
  };

  it('removes uploads that were never sent after an hour, but keeps sent ones and fresh ones', async () => {
    const sent = await upload(w.bob, 'sent.txt');
    await send(w.bob, { content: 'x', attachmentIds: [sent.id] });
    await upload(w.bob, 'abandoned.txt');
    expect(blobFiles()).toHaveLength(2);
    expect(await gcUploads(t.rt.ctx)).toEqual({ abandoned: 0, orphans: 0 }); // too fresh to touch

    t.rt.ctx.now = () => real() + 2 * 3_600_000;
    expect(await gcUploads(t.rt.ctx)).toEqual({ abandoned: 1, orphans: 0 });
    back();
    expect(await count('attachments')).toBe(1);
    expect(blobFiles()).toHaveLength(1);
  });

  it('removes encrypted files that no database row points to (only when old enough)', async () => {
    const a = await upload(w.bob, 'real.txt');
    await send(w.bob, { content: 'x', attachmentIds: [a.id] });
    // a leftover file from a crashed upload / failed delete
    await t.rt.ctx.blobs.put('01HZZZZZZZZZZZZZZZZZZZZZZZ', 'file', Buffer.alloc(32, 1), Buffer.from('leftover'));
    expect(blobFiles()).toHaveLength(2);
    expect((await gcUploads(t.rt.ctx)).orphans).toBe(0); // fresh: might be an upload in flight

    const old = new Date(real() - 3 * 3_600_000);
    for (const f of blobFiles()) utimesSync(f, old, old);
    expect((await gcUploads(t.rt.ctx)).orphans).toBe(1);
    expect(blobFiles()).toHaveLength(1);
    expect((await w.carol.get(`/api/attachments/${a.id}`)).statusCode).toBe(200); // the real one survived
  });
});

describe('report cleanup and the scheduler lock', () => {
  it('deletes handled reports after 90 days, never open ones', async () => {
    const m1 = await send(w.bob, { content: 'one' });
    const m2 = await send(w.bob, { content: 'two' });
    const r1 = json(await w.carol.post(`/api/messages/${m1.id}/report`, { reason: 'x' })).id;
    await w.carol.post(`/api/messages/${m2.id}/report`, { reason: 'y' });
    await w.admin.post(`/api/admin/reports/${r1}/resolve`, { action: 'dismiss' });
    expect(await purgeOldReports(t.rt.ctx)).toBe(0);
    t.rt.ctx.now = () => real() + 91 * DAY;
    expect(await purgeOldReports(t.rt.ctx)).toBe(1); // only the handled one
    back();
    expect(await count('reports')).toBe(1);
  });

  it('runs once per window even when triggered twice', async () => {
    const first = await runMaintenance(t.rt.ctx);
    expect(first.skipped).toBeUndefined();
    expect(first).toMatchObject({ retention: { messages: 0 }, uploads: { abandoned: 0 }, reports: 0 });
    expect(await runMaintenance(t.rt.ctx)).toEqual({ skipped: true });
  });
});
