import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Keyring } from './crypto';

const k0 = randomBytes(32);
const k1 = randomBytes(32);

describe('Keyring', () => {
  it('round-trips text', () => {
    const ring = new Keyring({ 0: k0 });
    const sealed = ring.seal('سلام دنیا', 'messages', 'msg:1');
    expect(sealed).not.toContain('سلام');
    expect(ring.openText(sealed, 'messages', 'msg:1')).toBe('سلام دنیا');
  });

  it('uses a fresh nonce each time', () => {
    const ring = new Keyring({ 0: k0 });
    expect(ring.seal('x', 'messages', 'a')).not.toBe(ring.seal('x', 'messages', 'a'));
  });

  it('rejects wrong AAD (row swapping)', () => {
    const ring = new Keyring({ 0: k0 });
    const sealed = ring.seal('secret', 'messages', 'msg:1');
    expect(() => ring.open(sealed, 'messages', 'msg:2')).toThrow();
  });

  it('rejects wrong purpose', () => {
    const ring = new Keyring({ 0: k0 });
    const sealed = ring.seal('secret', 'messages', 'a');
    expect(() => ring.open(sealed, 'key-wrap', 'a')).toThrow();
  });

  it('detects tampering', () => {
    const ring = new Keyring({ 0: k0 });
    const raw = Buffer.from(ring.seal('secret', 'messages', 'a'), 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(() => ring.open(raw.toString('base64url'), 'messages', 'a')).toThrow();
  });

  it('supports key rotation', () => {
    const old = new Keyring({ 0: k0 });
    const sealedOld = old.seal('hello', 'messages', 'a');
    const rotated = new Keyring({ 0: k0, 1: k1 });
    expect(rotated.openText(sealedOld, 'messages', 'a')).toBe('hello');
    expect(rotated.needsRotation(sealedOld)).toBe(true);
    expect(rotated.needsRotation(rotated.seal('hello', 'messages', 'a'))).toBe(false);
  });

  it('fails when the master key is wrong', () => {
    const sealed = new Keyring({ 0: k0 }).seal('hello', 'messages', 'a');
    expect(() => new Keyring({ 0: k1 }).open(sealed, 'messages', 'a')).toThrow();
  });

  it('blind index is deterministic, scoped, and keyed', () => {
    const ring = new Keyring({ 0: k0 });
    expect(ring.blindIndex('salam', 'chan1')).toBe(ring.blindIndex('salam', 'chan1'));
    expect(ring.blindIndex('salam', 'chan1')).not.toBe(ring.blindIndex('salam', 'chan2'));
    expect(new Keyring({ 0: k1 }).blindIndex('salam', 'chan1')).not.toBe(ring.blindIndex('salam', 'chan1'));
  });

  it('rejects bad key sizes', () => {
    expect(() => new Keyring({ 0: Buffer.alloc(16) })).toThrow();
  });
});
