import { describe, expect, it } from 'vitest';
import type { Msg } from '../api';
import { initial, normalize, reducer, type State } from './useMessages';

const msg = (id: string, extra: Partial<Msg> = {}): Msg => ({
  id,
  channelId: 'c1',
  threadId: null,
  author: { id: 'u1', username: 'alice', displayName: 'Alice' },
  content: `message ${id}`,
  createdAt: '2026-01-01T00:00:00.000Z',
  editedAt: null,
  replyTo: null,
  attachments: [],
  reactions: [],
  mentions: { userIds: [], everyone: false },
  thread: null,
  ...extra,
});

const state = (items: Msg[]): State => ({ ...initial, loading: false, items });
const ME = 'me';

describe('normalize', () => {
  it('sorts real messages by id, drops duplicates, keeps local ones last', () => {
    const out = normalize([msg('03'), msg('~tmp', { pending: true }), msg('01'), msg('02'), msg('02')]);
    expect(out.map((m) => m.id)).toEqual(['01', '02', '03', '~tmp']);
  });
});

describe('feed reducer', () => {
  it('replaces an optimistic message with the real one without duplicating it', () => {
    let s = reducer(state([msg('01')]), { type: 'add', msg: msg('~1', { pending: true }) });
    // the realtime echo may arrive before the HTTP response
    s = reducer(s, { type: 'add', msg: msg('02') });
    s = reducer(s, { type: 'replace', tmpId: '~1', msg: msg('02') });
    expect(s.items.map((m) => m.id)).toEqual(['01', '02']);
  });

  it('marks a failed send and lets it be removed', () => {
    let s = reducer(state([]), { type: 'add', msg: msg('~1', { pending: true }) });
    s = reducer(s, { type: 'fail', tmpId: '~1' });
    expect(s.items[0]).toMatchObject({ failed: true, pending: false });
    expect(reducer(s, { type: 'remove', id: '~1' }).items).toEqual([]);
  });

  it('an edit keeps my reactions (broadcasts carry none) but takes the new text and thread info', () => {
    const start = state([msg('01', { reactions: [{ emoji: '👍', count: 2, me: true }] })]);
    const s = reducer(start, { type: 'update', msg: msg('01', { content: 'edited', editedAt: 'now', reactions: [], thread: { id: 't1', name: 'T', replyCount: 0, lastReplyAt: null } }) });
    expect(s.items[0].content).toBe('edited');
    expect(s.items[0].reactions).toEqual([{ emoji: '👍', count: 2, me: true }]);
    expect(s.items[0].thread?.id).toBe('t1');
  });

  it('counts a thread reply on its parent', () => {
    const start = state([msg('01', { thread: { id: 't1', name: 'T', replyCount: 2, lastReplyAt: null } }), msg('02')]);
    const s = reducer(start, { type: 'threadReply', threadId: 't1', at: '2026-02-02T00:00:00.000Z' });
    expect(s.items[0].thread).toMatchObject({ replyCount: 3, lastReplyAt: '2026-02-02T00:00:00.000Z' });
    expect(s.items[1].thread).toBeNull();
  });
});

describe('reaction deltas', () => {
  const react = (s: State, emoji: string, userId: string, added: boolean) => reducer(s, { type: 'reaction', messageId: '01', emoji, userId, added, me: ME });
  const reactionsOf = (s: State) => s.items[0].reactions;

  it('adds and removes reactions of other people', () => {
    let s = state([msg('01')]);
    s = react(s, '🎉', 'bob', true);
    s = react(s, '🎉', 'carol', true);
    expect(reactionsOf(s)).toEqual([{ emoji: '🎉', count: 2, me: false }]);
    s = react(s, '🎉', 'bob', false);
    expect(reactionsOf(s)).toEqual([{ emoji: '🎉', count: 1, me: false }]);
    s = react(s, '🎉', 'carol', false);
    expect(reactionsOf(s)).toEqual([]); // the last one removes the chip
  });

  it('my own optimistic reaction is not counted twice when the server echoes it', () => {
    let s = state([msg('01')]);
    s = react(s, '👍', ME, true); // optimistic
    expect(reactionsOf(s)).toEqual([{ emoji: '👍', count: 1, me: true }]);
    s = react(s, '👍', ME, true); // echo from the socket
    expect(reactionsOf(s)).toEqual([{ emoji: '👍', count: 1, me: true }]);
    s = react(s, '👍', ME, false); // optimistic removal
    s = react(s, '👍', ME, false); // echo
    expect(reactionsOf(s)).toEqual([]);
  });

  it('keeps the count right when others and I react to the same emoji', () => {
    let s = state([msg('01', { reactions: [{ emoji: '👍', count: 2, me: false }] })]);
    s = react(s, '👍', ME, true);
    expect(reactionsOf(s)).toEqual([{ emoji: '👍', count: 3, me: true }]);
    s = react(s, '👍', 'bob', false);
    expect(reactionsOf(s)).toEqual([{ emoji: '👍', count: 2, me: true }]);
  });

  it('ignores reactions on messages that are not in the list', () => {
    const s = state([msg('02')]);
    expect(react(s, '👍', 'bob', true)).toEqual(s);
  });
});
