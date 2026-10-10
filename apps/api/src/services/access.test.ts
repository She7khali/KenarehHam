import { describe, expect, it } from 'vitest';
import { Permission } from '@kenareham/shared';
import { mergeOverwrites } from './access';

const role = (targetId: string, allow = 0n, deny = 0n) => ({ targetType: 'role' as const, targetId, allow, deny });

describe('mergeOverwrites (category -> channel inheritance)', () => {
  it('inherits everything when the channel has no overwrites', () => {
    const parent = [role('everyone', 0n, Permission.ViewChannel)];
    expect(mergeOverwrites(parent, [])).toEqual(parent);
  });

  it('uses only the channel rows when the category has none', () => {
    const own = [role('r1', Permission.SendMessages)];
    expect(mergeOverwrites([], own)).toEqual(own);
  });

  it('an empty channel row does not cancel the category rule', () => {
    const merged = mergeOverwrites([role('everyone', 0n, Permission.SendMessages)], [role('everyone')]);
    expect(merged).toHaveLength(1);
    expect(merged[0].deny).toBe(Permission.SendMessages);
  });

  it('explicit channel bits beat the category, unset bits are inherited', () => {
    const parent = [role('everyone', Permission.AddReactions, Permission.SendMessages | Permission.ReadHistory)];
    const own = [role('everyone', Permission.SendMessages, Permission.AddReactions)]; // flips two bits
    const [m] = mergeOverwrites(parent, own);
    expect(m.allow).toBe(Permission.SendMessages);
    expect(m.deny).toBe(Permission.AddReactions | Permission.ReadHistory);
    expect(m.allow & m.deny).toBe(0n);
  });

  it('keeps targets separate (role vs member with the same id string)', () => {
    const parent = [role('x', 0n, Permission.ViewChannel)];
    const own = [{ targetType: 'member' as const, targetId: 'x', allow: Permission.ViewChannel, deny: 0n }];
    expect(mergeOverwrites(parent, own)).toHaveLength(2);
  });

  it('never produces overlapping allow/deny bits, whatever the inputs', () => {
    const bits = Object.values(Permission);
    for (const a of bits) {
      for (const b of bits) {
        // parent allows a and denies b (if different); channel allows b and denies a (if different)
        const parent = role('r', a, a === b ? 0n : b);
        const own = role('r', a === b ? 0n : b, a === b ? 0n : a);
        const [m] = mergeOverwrites([parent], [own]);
        expect(m.allow & m.deny).toBe(0n);
      }
    }
  });
});
