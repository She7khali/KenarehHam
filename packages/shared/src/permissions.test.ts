import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE, Permission, computePermissions, has } from './permissions';
import { normalizeForSearch, tokenize } from './search-normalize';

const everyone = { id: 'everyone', permissions: DEFAULT_EVERYONE };

describe('computePermissions', () => {
  it('owner has everything', () => {
    const p = computePermissions({ isOwner: true, everyone, memberRoles: [], memberId: 'u1' });
    expect(p).toBe(ALL_PERMISSIONS);
  });

  it('administrator role bypasses channel denies', () => {
    const p = computePermissions({
      isOwner: false,
      everyone,
      memberRoles: [{ id: 'admin', permissions: Permission.Administrator }],
      memberId: 'u1',
      overwrites: [{ targetId: 'everyone', targetType: 'role', allow: 0n, deny: Permission.ViewChannel }],
    });
    expect(p).toBe(ALL_PERMISSIONS);
  });

  it('plain member gets @everyone defaults only', () => {
    const p = computePermissions({ isOwner: false, everyone, memberRoles: [], memberId: 'u1' });
    expect(has(p, Permission.SendMessages)).toBe(true);
    expect(has(p, Permission.ManageMessages)).toBe(false);
    expect(has(p, Permission.KickMembers)).toBe(false);
  });

  it('role overwrite deny beats base grant', () => {
    const p = computePermissions({
      isOwner: false,
      everyone,
      memberRoles: [{ id: 'r1', permissions: 0n }],
      memberId: 'u1',
      overwrites: [{ targetId: 'r1', targetType: 'role', allow: 0n, deny: Permission.SendMessages }],
    });
    expect(has(p, Permission.SendMessages)).toBe(false);
    expect(has(p, Permission.ViewChannel)).toBe(true);
  });

  it('member overwrite allow beats role overwrite deny', () => {
    const p = computePermissions({
      isOwner: false,
      everyone,
      memberRoles: [{ id: 'r1', permissions: 0n }],
      memberId: 'u1',
      overwrites: [
        { targetId: 'r1', targetType: 'role', allow: 0n, deny: Permission.SendMessages },
        { targetId: 'u1', targetType: 'member', allow: Permission.SendMessages, deny: 0n },
      ],
    });
    expect(has(p, Permission.SendMessages)).toBe(true);
  });

  it('no ViewChannel in a channel means no permissions at all', () => {
    const p = computePermissions({
      isOwner: false,
      everyone,
      memberRoles: [],
      memberId: 'u1',
      overwrites: [{ targetId: 'everyone', targetType: 'role', allow: 0n, deny: Permission.ViewChannel }],
    });
    expect(p).toBe(0n);
  });

  it('role overwrites of roles the member does not hold are ignored', () => {
    const p = computePermissions({
      isOwner: false,
      everyone,
      memberRoles: [],
      memberId: 'u1',
      overwrites: [{ targetId: 'other', targetType: 'role', allow: 0n, deny: Permission.SendMessages }],
    });
    expect(has(p, Permission.SendMessages)).toBe(true);
  });
});

describe('search normalization', () => {
  it('unifies Arabic and Persian letter variants', () => {
    expect(normalizeForSearch('كتاب')).toBe(normalizeForSearch('کتاب'));
    expect(normalizeForSearch('علي')).toBe(normalizeForSearch('علی'));
  });

  it('removes ZWNJ and maps Persian digits', () => {
    expect(normalizeForSearch('می‌روم')).toBe(normalizeForSearch('میروم'));
    expect(normalizeForSearch('۱۲۳')).toBe('123');
  });

  it('tokenizes into unique lowercase words', () => {
    expect(tokenize('Hello, hello WORLD! a')).toEqual(['hello', 'world']);
  });
});

import { CHANNEL_PERMS, PERMISSION_GROUPS, parsePerms, permissionNames, permsToString } from './permissions';

describe('permission wire format', () => {
  it('round-trips through strings', () => {
    const p = Permission.ViewChannel | Permission.ManageRoles;
    expect(parsePerms(permsToString(p))).toBe(p);
    expect(permissionNames(p).sort()).toEqual(['ManageRoles', 'ViewChannel']);
  });

  it('rejects junk and unknown bits', () => {
    expect(() => parsePerms('abc')).toThrow();
    expect(() => parsePerms('-1')).toThrow();
    expect(() => parsePerms((1n << 40n).toString())).toThrow();
  });

  it('UI groups cover every permission exactly once', () => {
    const listed = PERMISSION_GROUPS.flatMap((g) => g.perms).sort();
    expect(listed).toEqual(Object.keys(Permission).sort());
    expect(CHANNEL_PERMS.every((n) => n in Permission)).toBe(true);
  });
});
