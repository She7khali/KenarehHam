import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, befriend, json, makeTestApp, makeWorld, type TestApp, type World } from './helpers';

/** Pinned messages, polls and nicknames (1.5.0). */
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

const rows = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<Record<string, any>>;
const say = async (c: World['bob'], text: string, channelId = w.generalId) => json(await c.post(`/api/channels/${channelId}/messages`, { content: text })).id as string;
const poll = (c: World['bob'], question: string, options: string[], extra: object = {}, channelId = w.generalId) =>
  c.post(`/api/channels/${channelId}/messages`, { content: question, poll: { options, ...extra } });

describe('pinned messages', () => {
  it('moderators pin and unpin in a server; members cannot; the pins list follows', async () => {
    const id = await say(w.bob, 'the rules are in the topic');
    expect((await w.bob.put(`/api/messages/${id}/pin`)).statusCode).toBe(403);
    const pinned = await w.alice.put(`/api/messages/${id}/pin`);
    expect(pinned.statusCode).toBe(200);
    expect(json(pinned).pinnedAt).toBeTruthy();
    const list = json(await w.carol.get(`/api/channels/${w.generalId}/pins`)).items;
    expect(list.map((m: any) => m.content)).toEqual(['the rules are in the topic']);
    expect(json(await w.carol.get(`/api/channels/${w.generalId}/messages`)).items[0].pinnedAt).toBeTruthy();
    expect(json(await w.alice.req('DELETE', `/api/messages/${id}/pin`)).pinnedAt).toBeNull();
    expect(json(await w.carol.get(`/api/channels/${w.generalId}/pins`)).items).toEqual([]);
  });

  it('anybody in a conversation can pin; strangers see nothing', async () => {
    await befriend(w.bob, w.ids.bob, w.carol, w.ids.carol);
    const dm = json(await w.bob.post('/api/dms', { userId: w.ids.carol })).id;
    const id = await say(w.bob, 'address: 12 Gold St', dm);
    expect((await w.carol.put(`/api/messages/${id}/pin`)).statusCode).toBe(200);
    expect((await w.alice.put(`/api/messages/${id}/pin`)).statusCode).toBe(404);
    expect((await w.alice.get(`/api/channels/${dm}/pins`)).statusCode).toBe(404);
    expect(json(await w.bob.get(`/api/channels/${dm}/pins`)).items).toHaveLength(1);
  });

  it('holds at most 50 per channel', async () => {
    for (let i = 0; i < 50; i++) await t.rt.ctx.db.execute(sql`insert into messages (id, channel_id, author_id, content_enc, pinned_at) values (${'pin' + String(i).padStart(3, '0')}, ${w.generalId}, ${w.ids.bob}, 'x', now())`);
    const id = await say(w.bob, 'one more');
    const res = await w.alice.put(`/api/messages/${id}/pin`);
    expect(res.statusCode).toBe(409);
    expect(json(res).error.code).toBe('too_many_pins');
  });
});

describe('polls', () => {
  it('counts votes without saying who voted, lets people change or take back their vote', async () => {
    const res = await poll(w.bob, 'Movie on Friday?', ['Dune', 'Arrival', 'Interstellar']);
    expect(res.statusCode).toBe(201);
    const id = json(res).id;
    expect(json(res).poll).toMatchObject({ multi: false, closed: false, voters: 0, myVotes: [], options: [{ text: 'Dune', votes: 0 }, { text: 'Arrival', votes: 0 }, { text: 'Interstellar', votes: 0 }] });
    expect(json(await w.carol.req('PUT', `/api/messages/${id}/vote`, { options: [1] })).poll).toMatchObject({ voters: 1, myVotes: [1] });
    const alice = json(await w.alice.req('PUT', `/api/messages/${id}/vote`, { options: [1] })).poll;
    expect(alice.options.map((o: any) => o.votes)).toEqual([0, 2, 0]);
    expect(json(await w.carol.req('PUT', `/api/messages/${id}/vote`, { options: [2] })).poll.options.map((o: any) => o.votes)).toEqual([0, 1, 1]);
    expect(json(await w.carol.req('PUT', `/api/messages/${id}/vote`, { options: [] })).poll).toMatchObject({ voters: 1, myVotes: [] });
    // the list shows my own choice only; nothing names the voters
    const listed = json(await w.alice.get(`/api/channels/${w.generalId}/messages`)).items[0];
    expect(listed.poll.myVotes).toEqual([1]);
    expect(JSON.stringify(listed)).not.toContain(w.ids.carol);
    // the answers are sealed in the database
    expect(JSON.stringify(rows(await t.rt.ctx.db.execute(sql`select * from polls`)))).not.toContain('Arrival');
  });

  it('one answer unless several are allowed; unknown answers are refused', async () => {
    const single = json(await poll(w.bob, 'Pick one', ['a', 'b'])).id;
    expect((await w.carol.req('PUT', `/api/messages/${single}/vote`, { options: [0, 1] })).statusCode).toBe(400);
    expect((await w.carol.req('PUT', `/api/messages/${single}/vote`, { options: [5] })).statusCode).toBe(400);
    const multi = json(await poll(w.bob, 'Pick any', ['a', 'b', 'c'], { multi: true })).id;
    expect(json(await w.carol.req('PUT', `/api/messages/${multi}/vote`, { options: [0, 2, 2] })).poll.myVotes).toEqual([0, 2]);
  });

  it('checks the question and answers, and is not offered where it cannot work', async () => {
    expect((await poll(w.bob, 'Too few', ['only'])).statusCode).toBe(400);
    expect(json(await poll(w.bob, 'Same twice', ['Yes', 'yes'])).error.code).toBe('poll_options_duplicate');
    expect((await poll(w.bob, 'x'.repeat(301), ['a', 'b'])).statusCode).toBe(400);
    expect((await poll(w.bob, 'Forever?', ['a', 'b'], { hours: 24 * 30 })).statusCode).toBe(400);
    const id = json(await poll(w.bob, 'No edits', ['a', 'b'])).id;
    expect(json(await w.bob.req('PATCH', `/api/messages/${id}`, { content: 'changed question' })).error.code).toBe('poll_no_edit');
    expect((await w.bob.req('PUT', `/api/messages/${await say(w.bob, 'plain')}/vote`, { options: [0] })).statusCode).toBe(400);
  });

  it('closes early by its author or a moderator, or by itself at the end time', async () => {
    const id = json(await poll(w.bob, 'Quick one', ['a', 'b'], { hours: 1 })).id;
    expect((await w.carol.post(`/api/messages/${id}/poll/close`)).statusCode).toBe(403);
    expect(json(await w.alice.post(`/api/messages/${id}/poll/close`)).poll.closed).toBe(true);
    const closed = await w.carol.req('PUT', `/api/messages/${id}/vote`, { options: [0] });
    expect(closed.statusCode).toBe(409);
    expect(json(closed).error.code).toBe('poll_closed');
    const timed = json(await poll(w.bob, 'Timed', ['a', 'b'], { hours: 1 })).id;
    t.rt.ctx.now = () => Date.now() + 2 * 3_600_000; // two hours later (reset by t.reset)
    expect((await w.carol.req('PUT', `/api/messages/${timed}/vote`, { options: [0] })).statusCode).toBe(409);
  });

  it('a deleted account takes its votes along', async () => {
    const id = json(await poll(w.bob, 'Count me', ['a', 'b'])).id;
    await w.carol.req('PUT', `/api/messages/${id}/vote`, { options: [0] });
    expect((await w.carol.post('/api/auth/delete-account', { password: PASSWORD })).statusCode).toBe(204);
    expect(rows(await t.rt.ctx.db.execute(sql`select count(*)::int as n from poll_votes where user_id = ${w.ids.carol}`))[0].n).toBe(0);
    expect(json(await w.bob.get(`/api/channels/${w.generalId}/messages`)).items[0].poll.voters).toBe(0);
  });
});

describe('nicknames', () => {
  it('each member sets their own name in a server; it shows in the member list; empty goes back', async () => {
    const res = await w.bob.req('PUT', `/api/servers/${w.serverId}/me/nickname`, { nickname: '  Captain   Bob ' });
    expect(json(res)).toEqual({ nickname: 'Captain Bob' });
    const members = json(await w.carol.get(`/api/servers/${w.serverId}/members`));
    const list = (members.members ?? members.items ?? members) as any[];
    expect(list.find((m) => m.userId === w.ids.bob).nickname).toBe('Captain Bob');
    expect((await w.bob.req('PUT', `/api/servers/${w.serverId}/me/nickname`, { nickname: 'x'.repeat(33) })).statusCode).toBe(400);
    expect(json(await w.bob.req('PUT', `/api/servers/${w.serverId}/me/nickname`, { nickname: '' }))).toEqual({ nickname: null });
  });

  it('only in servers you are in', async () => {
    const other = json(await w.alice.post('/api/servers', { name: 'Private Hall' }));
    const otherId = other.id ?? other.server?.id;
    expect((await w.bob.req('PUT', `/api/servers/${otherId}/me/nickname`, { nickname: 'spy' })).statusCode).toBe(404);
  });
});
