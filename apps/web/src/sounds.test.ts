import { describe, expect, it } from 'vitest';
import { DEFAULT_SOUNDS, normalizeSounds, shouldChime, viewingChannel } from './sounds';

const ctx = { me: 'me', viewingChannelId: 'c-open', visible: true };

describe('message sounds', () => {
  it('by default: direct messages and mentions, never my own messages or what I am looking at', () => {
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'dm', channelId: 'd1', authorId: 'bob' }, ctx)).toBe(true);
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'mention', channelId: 'c2' }, ctx)).toBe(true);
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'dm', channelId: 'd1', authorId: 'me' }, ctx)).toBe(false);
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'dm', channelId: 'c-open', authorId: 'bob' }, ctx)).toBe(false);
    // the same conversation while the tab is in the background: yes
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'dm', channelId: 'c-open', authorId: 'bob' }, { ...ctx, visible: false })).toBe(true);
    expect(shouldChime(DEFAULT_SOUNDS, { kind: 'channel', channelId: 'c-open', authorId: 'bob' }, { ...ctx, visible: false })).toBe(false);
  });

  it('"all" adds channel messages while the tab is hidden; "off" is silent', () => {
    const all = { ...DEFAULT_SOUNDS, messages: 'all' as const };
    expect(shouldChime(all, { kind: 'channel', channelId: 'c-open', authorId: 'bob' }, { ...ctx, visible: false })).toBe(true);
    expect(shouldChime(all, { kind: 'channel', channelId: 'c-open', authorId: 'bob' }, ctx)).toBe(false);
    const off = { ...DEFAULT_SOUNDS, messages: 'off' as const };
    expect(shouldChime(off, { kind: 'mention', channelId: 'c2' }, ctx)).toBe(false);
  });

  it('stored preferences are checked', () => {
    expect(normalizeSounds({ messages: 'loud', calls: 'yes' })).toEqual(DEFAULT_SOUNDS);
    expect(normalizeSounds({ messages: 'off', calls: false })).toEqual({ messages: 'off', calls: false });
  });
});

describe('which conversation is on screen', () => {
  it('reads it from the address', () => {
    expect(viewingChannel('/dm/abc')).toBe('abc');
    expect(viewingChannel('/dm/friends')).toBeNull();
    expect(viewingChannel('/s/srv/chan')).toBe('chan');
    expect(viewingChannel('/s/srv')).toBeNull();
    expect(viewingChannel('/account')).toBeNull();
  });
});
