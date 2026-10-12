import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { MemoryKV } from '../kv';
import { newId, randomCode } from './ids';
import { canonicalReferral } from '../services/auth';
import { stableStringify } from '../audit';

describe('ids', () => {
  it('newId is 26 chars and sorts by time', () => {
    const a = newId(1_700_000_000_000);
    const b = newId(1_700_000_001_000);
    expect(a).toHaveLength(26);
    expect(a < b).toBe(true);
  });

  it('randomCode has the requested shape and no ambiguous letters', () => {
    const c = randomCode(3, 4, 'KNR');
    expect(c).toMatch(/^KNR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });

  it('canonicalReferral tolerates case, spaces and missing dashes', () => {
    expect(canonicalReferral(' knr 12ab-34cd 56ef ')).toBe('KNR-12AB-34CD-56EF');
    expect(canonicalReferral('KNR-12AB-34CD-56EF')).toBe('KNR-12AB-34CD-56EF');
  });
});

describe('stableStringify', () => {
  it('is independent of key order', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } })).toBe(stableStringify({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  });
});

describe('MemoryKV', () => {
  it('expires keys and counts', async () => {
    let t = 1000;
    const kv = new MemoryKV(() => t);
    await kv.set('a', '1', 10);
    expect(await kv.get('a')).toBe('1');
    t += 11_000;
    expect(await kv.get('a')).toBeNull();
    expect(await kv.incr('c', 5)).toBe(1);
    expect(await kv.incr('c', 5)).toBe(2);
    t += 6_000;
    expect(await kv.incr('c', 5)).toBe(1);
  });
});

describe('loadConfig', () => {
  it('refuses an insecure production configuration', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/insecure configuration/);
  });

  it('accepts a complete production configuration', () => {
    const cfg = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://u@db/k',
      REDIS_URL: 'redis://redis:6379',
      MASTER_KEY: 'ab'.repeat(32),
      PUBLIC_ORIGIN: 'https://chat.example.com',
    });
    expect(cfg.cookieSecure).toBe(true);
    expect(cfg.trustProxy).toBe(1); // exactly one hop: Caddy
    expect(cfg.masterKeys[0]).toHaveLength(32);
  });

  it('rejects a malformed master key', () => {
    expect(() => loadConfig({ MASTER_KEY: 'nothex' })).toThrow(/64 hex/);
  });
});
