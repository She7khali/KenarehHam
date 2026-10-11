import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { isEmoji } from '../services/reactions';
import { extractMentions } from '../lib/content';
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
const send = (c: Client, body: object | string, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, typeof body === 'string' ? { content: body } : body);
const history = async (c: Client, ch = w.generalId, qs = '') => json(await c.get(`/api/channels/${ch}/messages${qs}`));
const server = async (c: Client) => json(await c.get(`/api/servers/${w.serverId}`));
const general = async (c: Client) => (await server(c)).channels.find((x: any) => x.id === w.generalId);
const count = async (table: string): Promise<number> => {
  const res: any = await t.rt.ctx.db.execute(sql.raw(`select count(*)::int as n from ${table}`));
  return (res.rows ?? res)[0].n;
};

describe('content parsing', () => {
  it('finds mentions, ignores emails, handles trailing punctuation and specials', () => {
    expect(extractMentions('hi @Bob, and @carol.dev! mail me@bob.com or a@b.c')).toEqual({ usernames: ['bob', 'carol.dev'], everyone: false });
    expect(extractMentions('(@bob) ok? @bob. @everyone and @here')).toEqual({ usernames: ['bob'], everyone: true });
    expect(extractMentions('@ab no, @abc yes')).toEqual({ usernames: ['abc'], everyone: false });
  });

  it('accepts one emoji at a time, including sequences, and nothing else', () => {
    for (const e of ['👍', '❤️', '👍🏽', '👨‍👩‍👧', '🇮🇷', '1️⃣', '🏳️‍🌈']) expect(isEmoji(e), e).toBe(true);
    for (const e of ['', 'a', 'ab', '👍👍', '<b>', '👍 ', 'x👍']) expect(isEmoji(e), JSON.stringify(e)).toBe(false);
  });
});

describe('replies', () => {
  it('quotes the original and survives deletion of it', async () => {
    const orig = json(await send(w.bob, 'What time is the meeting?'));
    const reply = json(await send(w.alice, { content: 'At noon', replyToId: orig.id }));
    expect(reply.replyTo).toEqual({ id: orig.id, author: 'bob', snippet: 'What time is the meeting?', deleted: false });
    expect((await history(w.carol)).items[0].replyTo.snippet).toBe('What time is the meeting?');

    await w.bob.del(`/api/messages/${orig.id}`);
    expect((await history(w.carol)).items[0].replyTo).toEqual({ id: orig.id, author: '', snippet: '', deleted: true });
  });

  it('rejects replies to unknown messages or messages of another channel', async () => {
    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'other', type: 'text' })).id;
    const m = json(await send(w.alice, 'elsewhere', other));
    expect((await send(w.bob, { content: 'x', replyToId: 'nope' })).statusCode).toBe(400);
    const res = await send(w.bob, { content: 'x', replyToId: m.id });
    expect(res.statusCode).toBe(400);
    expect(json(res).error.code).toBe('invalid_reply');
  });

  it('validates message content: empty is only allowed with files', async () => {
    expect((await send(w.bob, { content: '   ' })).statusCode).toBe(400);
    expect((await send(w.bob, { attachmentIds: ['nope'] })).statusCode).toBe(400); // unknown upload
  });
});

describe('mentions', () => {
  it('stores mentions for people who can see the channel, and counts them as unread mentions', async () => {
    const m = json(await send(w.alice, 'hey @bob and @carol, also @nobody'));
    expect(m.mentions.userIds.sort()).toEqual([w.ids.bob, w.ids.carol].sort());
    expect(m.mentions.everyone).toBe(false);
    expect((await general(w.bob)).mentionCount).toBe(1);
    expect((await general(w.carol)).mentionCount).toBe(1);
    expect((await general(w.alice)).mentionCount).toBe(0); // the author is never notified

    await w.bob.post(`/api/channels/${w.generalId}/read`, { messageId: m.id });
    expect((await general(w.bob)).mentionCount).toBe(0);
    expect((await general(w.carol)).mentionCount).toBe(1); // carol has not read it
  });

  it('does not notify (or reveal) people who cannot see a private channel', async () => {
    const secret = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'vault', type: 'text' })).id;
    await w.alice.req('PUT', `/api/channels/${secret}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.ViewChannel) });
    await w.alice.req('PUT', `/api/channels/${secret}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: P(Permission.ViewChannel), deny: '0' });
    const m = json(await send(w.alice, 'bob and carol: gold bars', secret));
    const withCarol = json(await send(w.alice, '@bob @carol meet in the vault', secret));
    expect(m.mentions.userIds).toEqual([]);
    expect(withCarol.mentions.userIds).toEqual([w.ids.bob]); // carol cannot see the channel: not mentioned
  });

  it('@everyone needs the MentionEveryone right; without it the text is just text', async () => {
    const plain = json(await send(w.bob, 'hello @everyone'));
    expect(plain.mentions.everyone).toBe(false);
    expect((await general(w.carol)).mentionCount).toBe(0);

    const m = json(await send(w.alice, 'announcement for @everyone')); // the owner holds every right
    expect(m.mentions.everyone).toBe(true);
    expect((await general(w.carol)).mentionCount).toBe(1);
    expect((await general(w.bob)).mentionCount).toBe(1);
  });

  it('editing re-evaluates mentions', async () => {
    const m = json(await send(w.alice, 'hi @bob'));
    expect((await general(w.bob)).mentionCount).toBe(1);
    const edited = json(await w.alice.req('PATCH', `/api/messages/${m.id}`, { content: 'hi @carol' }));
    expect(edited.mentions.userIds).toEqual([w.ids.carol]);
    expect((await general(w.bob)).mentionCount).toBe(0);
    expect((await general(w.carol)).mentionCount).toBe(1);
  });

  it('reserves the usernames everyone and here', async () => {
    const { code } = json(await w.admin.post('/api/admin/referrals', { count: 1, maxUses: 1, expiresInDays: 1 })).items[0];
    const res = await new Client(t, undefined, '10.50.0.1').post('/api/auth/register', { username: 'Everyone', displayName: 'x', password: 'correct-horse-battery', referralCode: code });
    expect(res.statusCode).toBe(400);
  });
});

describe('threads', () => {
  it('keeps replies out of the channel timeline and unread state', async () => {
    const parent = json(await send(w.alice, 'Anyone up for a game night?'));
    const th = json(await w.bob.post(`/api/messages/${parent.id}/thread`, { name: 'Game night' }));
    expect(th.name).toBe('Game night');
    expect((await w.carol.post(`/api/messages/${parent.id}/thread`, {})).statusCode).toBe(201); // idempotent
    expect(json(await w.carol.post(`/api/messages/${parent.id}/thread`, {})).id).toBe(th.id);
    await w.bob.post('/api/channels/' + w.generalId + '/read', { messageId: parent.id });

    const r1 = json(await send(w.bob, { content: 'Friday?', threadId: th.id }));
    const r2 = json(await send(w.carol, { content: 'Works for me', threadId: th.id }));
    expect(r1.threadId).toBe(th.id);

    const main = await history(w.alice);
    expect(main.items.map((m: any) => m.content)).toEqual(['Anyone up for a game night?']); // replies are not in the timeline
    expect(main.items[0].thread).toMatchObject({ id: th.id, name: 'Game night', replyCount: 2 });

    const inThread = json(await w.alice.get(`/api/threads/${th.id}/messages`));
    expect(inThread.items.map((m: any) => m.content)).toEqual(['Works for me', 'Friday?']); // newest first
    expect(inThread.thread.parent.content).toBe('Anyone up for a game night?');

    // thread replies never make the channel unread or bump its last message
    const ch = await general(w.alice);
    expect(ch.lastMessageId).toBe(parent.id);
    expect(r2.id > parent.id).toBe(true);
  });

  it('rules: no nested threads, replies stay inside their thread, permissions are enforced', async () => {
    const parent = json(await send(w.alice, 'topic'));
    const th = json(await w.alice.post(`/api/messages/${parent.id}/thread`, {}));
    const inner = json(await send(w.alice, { content: 'inside', threadId: th.id }));
    expect((await w.alice.post(`/api/messages/${inner.id}/thread`, {})).statusCode).toBe(400);
    // a reply must target a message of the same context
    expect((await send(w.bob, { content: 'x', replyToId: parent.id, threadId: th.id })).statusCode).toBe(400);
    expect((await send(w.bob, { content: 'ok', replyToId: inner.id, threadId: th.id })).statusCode).toBe(201);
    expect((await send(w.bob, { content: 'x', threadId: 'nope' })).statusCode).toBe(404);

    // CreateThreads can be withheld
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'role', targetId: w.everyoneId, allow: '0', deny: P(Permission.CreateThreads) });
    const other = json(await send(w.alice, 'another topic'));
    expect((await w.bob.post(`/api/messages/${other.id}/thread`, {})).statusCode).toBe(403);
    // outsiders cannot read threads
    const dave = await registerUser(t, w.admin, 'dave', '10.51.0.1');
    expect((await dave.get(`/api/threads/${th.id}/messages`)).statusCode).toBe(404);
  });

  it('deleting the starting message deletes the whole thread', async () => {
    const parent = json(await send(w.alice, 'short lived topic'));
    const th = json(await w.alice.post(`/api/messages/${parent.id}/thread`, {}));
    await send(w.bob, { content: 'a reply', threadId: th.id });
    expect(await count('threads')).toBe(1);
    expect((await w.alice.del(`/api/messages/${parent.id}`)).statusCode).toBe(204);
    expect(await count('threads')).toBe(0);
    expect(await count('messages')).toBe(0);
    expect((await w.alice.get(`/api/threads/${th.id}/messages`)).statusCode).toBe(404);
  });
});

describe('reactions', () => {
  it('adds, aggregates and removes reactions; me is personal', async () => {
    const m = json(await send(w.alice, 'good news'));
    const url = (e: string) => `/api/messages/${m.id}/reactions/${encodeURIComponent(e)}`;
    expect((await w.bob.req('PUT', url('👍'))).statusCode).toBe(204);
    expect((await w.carol.req('PUT', url('👍'))).statusCode).toBe(204);
    expect((await w.carol.req('PUT', url('🎉'))).statusCode).toBe(204);
    expect((await w.bob.req('PUT', url('👍'))).statusCode).toBe(204); // idempotent

    const asBob = (await history(w.bob)).items[0].reactions;
    expect(asBob).toEqual([{ emoji: '👍', count: 2, me: true }, { emoji: '🎉', count: 1, me: false }]);
    const asCarol = (await history(w.carol)).items[0].reactions;
    expect(asCarol.find((r: any) => r.emoji === '🎉').me).toBe(true);

    expect((await w.bob.req('DELETE', url('👍'))).statusCode).toBe(204);
    expect((await history(w.alice)).items[0].reactions.find((r: any) => r.emoji === '👍').count).toBe(1);
    expect((await w.bob.req('DELETE', url('👍'))).statusCode).toBe(204); // removing twice is fine
  });

  it('validates emoji, respects permissions and membership', async () => {
    const m = json(await send(w.alice, 'react to me'));
    const url = (e: string) => `/api/messages/${m.id}/reactions/${encodeURIComponent(e)}`;
    expect((await w.bob.req('PUT', url('hello'))).statusCode).toBe(400);
    expect((await w.bob.req('PUT', url('👍👍'))).statusCode).toBe(400);

    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: '0', deny: P(Permission.AddReactions) });
    expect((await w.bob.req('PUT', url('👍'))).statusCode).toBe(403);
    expect((await w.carol.req('PUT', url('👍'))).statusCode).toBe(204);

    const dave = await registerUser(t, w.admin, 'dave', '10.52.0.1');
    expect((await dave.req('PUT', url('👍'))).statusCode).toBe(404);
  });

  it('caps the number of different reactions per message', async () => {
    const m = json(await send(w.alice, 'popular'));
    const emojis = ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘', '😗', '😙', '😚', '😋'];
    let last = 0;
    for (const e of emojis) last = (await w.bob.req('PUT', `/api/messages/${m.id}/reactions/${encodeURIComponent(e)}`)).statusCode;
    expect(last).toBe(400); // the 21st different emoji
    expect((await history(w.bob)).items[0].reactions).toHaveLength(20);
  });

  it('reactions disappear with their message', async () => {
    const m = json(await send(w.alice, 'bye'));
    await w.bob.req('PUT', `/api/messages/${m.id}/reactions/${encodeURIComponent('👍')}`);
    await w.alice.del(`/api/messages/${m.id}`);
    expect(await count('message_reactions')).toBe(0);
    expect(await count('search_tokens')).toBe(0);
  });
});
