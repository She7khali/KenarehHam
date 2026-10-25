import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMaintenance } from '../jobs';
import { recordSnapshot, samplePeaks } from '../services/stats';
import { Client, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

/** Statistics for administrators: counts and sizes over time, and the same as a spreadsheet (1.3.0). */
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
const today = () => new Date().toISOString().slice(0, 10);
const send = (c: Client, content: string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, { content }).then(json);
/** the report is cached for a minute: drop the cache (not the whole store, which also holds the sessions) */
const dropCache = () => t.rt.ctx.kv.del('stats:7', 'stats:30', 'stats:90', 'stats:365');
const stats = async (days = 7) => {
  await dropCache();
  return json(await w.admin.get(`/api/admin/stats?days=${days}`));
};

describe('statistics', () => {
  it('are for administrators only, and only for the offered ranges', async () => {
    expect((await w.bob.get('/api/admin/stats')).statusCode).toBe(403);
    expect((await w.bob.get('/api/admin/stats.csv')).statusCode).toBe(403);
    for (const d of [7, 30, 90, 365]) expect((await w.admin.get(`/api/admin/stats?days=${d}`)).statusCode).toBe(200);
    expect((await w.admin.get('/api/admin/stats?days=5')).statusCode).toBe(400);
    expect((await w.admin.get('/api/admin/stats?days=abc')).statusCode).toBe(400);
  });

  it('count messages, the people who wrote them, new accounts, servers and reports per day', async () => {
    await send(w.bob, 'one');
    await send(w.bob, 'two');
    const m = await send(w.carol, 'three');
    await w.bob.post(`/api/messages/${m.id}/report`, { category: 'spam' });
    const withdrawn = json(await w.carol.post(`/api/users/${w.ids.bob}/report`, { category: 'other' })).id;
    await w.carol.del(`/api/me/reports/${withdrawn}`);

    const s = await stats(7);
    expect(s.range).toBe(7);
    expect(s.days).toHaveLength(7);
    expect(s.days.map((d: any) => d.day)).toEqual([...s.days.map((d: any) => d.day)].sort());
    const d = s.days.at(-1);
    expect(d.day).toBe(today());
    expect(s.to).toBe(today());
    expect(d).toMatchObject({ messages: 3, activePeople: 2, newAccounts: 4, newServers: 1, reports: 1 }); // the withdrawn report does not count
    expect(s.totals).toMatchObject({ messages: 3, activePeople: 2, newAccounts: 4, newServers: 1, reports: 1, reportsActioned: 0 });
    expect(s.previous).toEqual({ messages: 0, activePeople: 0, newAccounts: 0, newServers: 0, reports: 0 });
    expect(s.topServers).toEqual([{ id: w.serverId, name: 'Gold Hall', messages: 3, activePeople: 2 }]);
    expect(s.now).toMatchObject({ accounts: 4, servers: 1 });
  });

  it('put older activity on its own day and compare with the period before', async () => {
    t.rt.ctx.now = () => Date.now() - 3 * DAY;
    await send(w.bob, 'three days ago');
    t.rt.ctx.now = () => Date.now() - 10 * DAY;
    await send(w.bob, 'ten days ago');
    t.rt.ctx.now = Date.now;
    const s = await stats(7);
    const threeAgo = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10);
    expect(s.days.find((d: any) => d.day === threeAgo).messages).toBe(1);
    expect(s.totals.messages).toBe(1);
    expect(s.previous.messages).toBe(1); // the one ten days ago is in the 7 days before
    expect((await stats(30)).totals.messages).toBe(2);
  });

  it('count direct messages together, never per conversation', async () => {
    await w.bob.post('/api/friends/requests', { userId: w.ids.carol });
    await w.carol.post(`/api/friends/requests/${w.ids.bob}/accept`);
    const dm = json(await w.bob.post('/api/dms', { userId: w.ids.carol })).id;
    await send(w.bob, 'private', dm);
    await send(w.carol, 'private too', dm);
    const s = await stats(7);
    expect(s.directMessages).toEqual({ messages: 2, activePeople: 2 });
    expect(s.topServers).toEqual([]);
  });

  it('contain no names of people and no message text', async () => {
    await send(w.bob, 'a-very-private-sentence');
    const text = JSON.stringify(await stats(30));
    for (const secret of ['a-very-private-sentence', 'bob', 'carol', 'alice', w.ids.bob]) expect(text).not.toContain(secret);
  });
});

describe('daily snapshots', () => {
  it('record sizes once a day and keep the highest online and voice figures', async () => {
    const rt = t.rt.ctx.rt;
    const original = rt.onlineUserCount;
    try {
      rt.onlineUserCount = () => 2;
      await samplePeaks(t.rt.ctx); // the first sample of the day writes the whole row
      rt.onlineUserCount = () => 7;
      await samplePeaks(t.rt.ctx);
      rt.onlineUserCount = () => 3;
      await samplePeaks(t.rt.ctx);
      await recordSnapshot(t.rt.ctx);
    } finally {
      rt.onlineUserCount = original;
    }
    const rows: any = await t.rt.ctx.db.execute(sql`select * from stat_days`);
    const [row] = rows.rows ?? rows;
    expect(row).toMatchObject({ day: today(), accounts: 4, servers: 1, peak_online: 7, peak_voice: 0 });
    const s = await stats(7);
    expect(s.days.at(-1)).toMatchObject({ accounts: 4, peakOnline: 7, peakVoice: 0 });
    expect(s.days[0].accounts).toBeNull(); // days before collection started
  });

  it('are written by the hourly maintenance', async () => {
    const r = await runMaintenance(t.rt.ctx);
    expect(r.stats).toBe(true);
    const rows: any = await t.rt.ctx.db.execute(sql`select count(*)::int as n from stat_days`);
    expect((rows.rows ?? rows)[0].n).toBe(1);
  });
});

describe('the spreadsheet', () => {
  it('has one row per day with a header, as a download', async () => {
    await send(w.bob, 'x');
    await dropCache();
    const res = await w.admin.get('/api/admin/stats.csv?days=30');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename="kenareham-statistics-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = res.body.trim().split('\r\n');
    expect(lines[0]).toBe('day,messages,active_people,new_accounts,new_servers,reports,accounts,peak_online,peak_in_voice,database_bytes,file_bytes');
    expect(lines).toHaveLength(31);
    expect(lines.at(-1)).toMatch(new RegExp(`^${today()},1,1,4,1,0,`));
  });
});
