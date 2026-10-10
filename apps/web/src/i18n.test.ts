import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import fa from './locales/fa.json';

function keys(o: unknown, prefix = ''): string[] {
  if (typeof o !== 'object' || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

function placeholders(s: string): string[] {
  return [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
}

function flat(o: unknown, prefix = ''): Record<string, string> {
  if (typeof o === 'string') return { [prefix]: o };
  return Object.entries(o as object).reduce((acc, [k, v]) => ({ ...acc, ...flat(v, prefix ? `${prefix}.${k}` : k) }), {});
}

describe('translations', () => {
  it('English and Persian have exactly the same keys', () => {
    expect(keys(fa).sort()).toEqual(keys(en).sort());
  });

  it('use the same interpolation placeholders', () => {
    const e = flat(en);
    const f = flat(fa);
    for (const k of Object.keys(e)) expect(placeholders(f[k]), k).toEqual(placeholders(e[k]));
  });

  it('have no empty strings', () => {
    for (const [k, v] of Object.entries({ ...flat(en), ...flat(fa) })) expect(v.trim().length, k).toBeGreaterThan(0);
  });
});
