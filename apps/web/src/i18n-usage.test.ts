import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import { PERMISSION_GROUPS } from '@kenareham/shared';

function has(obj: unknown, path: string): boolean {
  let cur: any = obj;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || !(part in cur)) return false;
    cur = cur[part];
  }
  return typeof cur === 'string';
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'locales' ? [] : sources(p);
    return /\.(tsx?)$/.test(f) && !f.endsWith('.test.ts') ? [p] : [];
  });
}

describe('translation keys used in the code', () => {
  const usedKeys = new Map<string, string>();
  for (const file of sources(join(__dirname))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bt\(\s*['"]([A-Za-z0-9_.]+)['"]/g)) usedKeys.set(m[1], file);
  }

  it('finds a reasonable number of keys (guards against a broken scanner)', () => {
    expect(usedKeys.size).toBeGreaterThan(150);
  });

  it('every literal t("key") exists in the English file', () => {
    const missing = [...usedKeys].filter(([k]) => !has(en, k)).map(([k, f]) => `${k}  (${f.split(/[\\/]src[\\/]/)[1]})`);
    expect(missing).toEqual([]);
  });

  it('every permission has a label, and every dynamic key family is complete', () => {
    for (const g of PERMISSION_GROUPS) {
      expect(has(en, `perm.group.${g.id}`), g.id).toBe(true);
      for (const p of g.perms) expect(has(en, `perm.${p}`), p).toBe(true);
    }
    for (const tab of ['overview', 'roles', 'channels', 'invites', 'bans']) expect(has(en, `settings.tab.${tab}`)).toBe(true);
    for (const s of ['active', 'usedUp', 'expired', 'revoked']) expect(has(en, `admin.referrals.${s}`)).toBe(true);
    for (const r of ['owner', 'admin', 'user', 'active', 'disabled']) expect(has(en, `admin.users.${r}`)).toBe(true);
  });
});
