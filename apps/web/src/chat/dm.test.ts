import { describe, expect, it } from 'vitest';
import { has, Permission, parsePerms } from '@kenareham/shared';
import type { Dm } from '../api';
import { DM_PERMS, byActivity, dmChannel, dmMembers, dmTitle, totalUnread } from './dm';

const person = (id: string, name: string) => ({ id, username: name.toLowerCase(), displayName: name });
const base: Dm = { id: 'c1', type: 'dm', name: null, encryptionMode: 'server', ownerId: null, participants: [person('a', 'Alice'), person('b', 'Bob')], lastMessageId: null, lastReadId: null, unread: 0, createdAt: '2026-01-01T00:00:00Z' };

describe('dmTitle', () => {
  it('names a 1:1 after the other person', () => {
    expect(dmTitle(base, 'a')).toBe('Bob');
    expect(dmTitle(base, 'b')).toBe('Alice');
  });
  it('uses the group name, or lists the other people', () => {
    const g: Dm = { ...base, type: 'group_dm', ownerId: 'a', participants: [person('a', 'Alice'), person('b', 'Bob'), person('c', 'Carol')] };
    expect(dmTitle({ ...g, name: 'Gold crew' }, 'a')).toBe('Gold crew');
    expect(dmTitle(g, 'a')).toBe('Bob, Carol');
    const big: Dm = { ...g, participants: ['A', 'B', 'C', 'D', 'E', 'F'].map((n) => person(n, `User${n}`)) };
    expect(dmTitle(big, 'A')).toBe('UserB, UserC, UserD +2');
  });
});

describe('adapters', () => {
  it('builds a channel with exactly the direct-message permissions', () => {
    const c = dmChannel(base, 'a');
    expect(c.name).toBe('Bob');
    const p = parsePerms(c.permissions);
    for (const f of [Permission.ViewChannel, Permission.SendMessages, Permission.ReadHistory, Permission.AttachFiles, Permission.AddReactions]) expect(has(p, f)).toBe(true);
    for (const f of [Permission.CreateThreads, Permission.MentionEveryone, Permission.ManageMessages, Permission.Administrator]) expect(has(p, f)).toBe(false);
    expect(c.permissions).toBe(DM_PERMS);
  });
  it('maps participants to members and flags the owner', () => {
    const g: Dm = { ...base, type: 'group_dm', ownerId: 'b' };
    expect(dmMembers(g).map((m) => [m.userId, m.isOwner])).toEqual([['a', false], ['b', true]]);
  });
});

describe('list helpers', () => {
  it('adds up unread messages', () => {
    expect(totalUnread([{ ...base, unread: 2 }, { ...base, id: 'c2', unread: 3 }])).toBe(5);
    expect(totalUnread([])).toBe(0);
  });
  it('sorts by latest message, falling back to creation order', () => {
    const a = { ...base, id: 'c1', lastMessageId: '05' };
    const b = { ...base, id: 'c2', lastMessageId: '09' };
    const c = { ...base, id: 'c3', lastMessageId: null };
    expect([a, b, c].sort(byActivity).map((d) => d.id)).toEqual(['c3', 'c2', 'c1']);
  });
});
