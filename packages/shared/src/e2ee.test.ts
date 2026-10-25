import { describe, expect, it } from 'vitest';
import {
  decryptText,
  encryptText,
  fingerprint,
  generateIdentity,
  generateRecoveryKey,
  importPrivate,
  lockBackup,
  newConversationKey,
  normalizeRecoveryKey,
  openBackup,
  publicKeyOf,
  safetyNumber,
  unwrap,
  wrapFor,
} from './e2ee';

// small PBKDF2 count in tests only (the app uses 600,000)
const FAST = 1000;
const conv = { channelId: 'c1', epoch: 1 };

describe('identity and backup', () => {
  it('locks the private key with a recovery key and opens it again, only with the right key', async () => {
    const me = await generateIdentity();
    expect(me.publicKey).toMatch(/^[A-Za-z0-9+/]{87}=$/);
    const rk = generateRecoveryKey();
    expect(rk).toMatch(/^([A-Z2-9]{4}-){7}[A-Z2-9]{4}$/);
    const b = await lockBackup(me.pkcs8, rk, 'recovery-key', 'u1', FAST);
    expect(b).toMatchObject({ v: 1, kdf: 'PBKDF2-SHA256', iterations: FAST, kind: 'recovery-key' });
    // typed with spaces and lower case: still the same key
    const back = await openBackup(b, rk.toLowerCase().replace(/-/g, ' '), 'u1');
    expect(await publicKeyOf(back)).toBe(me.publicKey);
    await expect(openBackup(b, generateRecoveryKey(), 'u1')).rejects.toThrow();
    // bound to the account: another user id cannot open it
    await expect(openBackup(b, rk, 'u2')).rejects.toThrow();
  });

  it('works with a passphrase too (exact characters count)', async () => {
    const me = await generateIdentity();
    const b = await lockBackup(me.pkcs8, 'correct horse battery staple', 'passphrase', 'u1', FAST);
    expect(await publicKeyOf(await openBackup(b, 'correct horse battery staple', 'u1'))).toBe(me.publicKey);
    await expect(openBackup(b, 'Correct horse battery staple', 'u1')).rejects.toThrow();
  });

  it('normalizes recovery keys the way people type them', () => {
    expect(normalizeRecoveryKey('abcd-efgh ijkl')).toBe('ABCDEFGHIJKL');
  });
});

describe('conversation keys', () => {
  it('a key wrapped by one person opens for the recipient and for nobody else', async () => {
    const ann = await generateIdentity();
    const ben = await generateIdentity();
    const eve = await generateIdentity();
    const { raw, key } = await newConversationKey();
    const ctxBen = { ...conv, recipientId: 'ben', wrapperId: 'ann' };
    const wrapped = await wrapFor(ann.privateKey, ben.publicKey, raw, ctxBen);
    const benKey = await unwrap(ben.privateKey, ann.publicKey, wrapped, ctxBen);
    // the same key: what ann encrypts, ben reads
    const ct = await encryptText(key, 'hello ben', { ...conv, senderId: 'ann' });
    expect(await decryptText(benKey, ct, { ...conv, senderId: 'ann' })).toBe('hello ben');
    // someone else's private key does not open it
    await expect(unwrap(eve.privateKey, ann.publicKey, wrapped, ctxBen)).rejects.toThrow();
    // nor does the same wrapped key presented for another person, conversation or epoch
    await expect(unwrap(ben.privateKey, ann.publicKey, wrapped, { ...ctxBen, recipientId: 'eve' })).rejects.toThrow();
    await expect(unwrap(ben.privateKey, ann.publicKey, wrapped, { ...ctxBen, channelId: 'c2' })).rejects.toThrow();
    await expect(unwrap(ben.privateKey, ann.publicKey, wrapped, { ...ctxBen, epoch: 2 })).rejects.toThrow();
  });

  it('a person can wrap a key for themselves', async () => {
    const ann = await generateIdentity();
    const { raw } = await newConversationKey();
    const c = { ...conv, recipientId: 'ann', wrapperId: 'ann' };
    const k = await unwrap(ann.privateKey, ann.publicKey, await wrapFor(ann.privateKey, ann.publicKey, raw, c), c);
    expect(k).toBeTruthy();
  });

  it('a restored private key opens what the old one could', async () => {
    const ann = await generateIdentity();
    const ben = await generateIdentity();
    const { raw } = await newConversationKey();
    const c = { ...conv, recipientId: 'ben', wrapperId: 'ann' };
    const wrapped = await wrapFor(ann.privateKey, ben.publicKey, raw, c);
    const restored = await importPrivate(ben.pkcs8);
    await expect(unwrap(restored, ann.publicKey, wrapped, c)).resolves.toBeTruthy();
  });
});

describe('messages', () => {
  it('are bound to their conversation, epoch and sender: the server cannot move them or change who wrote them', async () => {
    const { key } = await newConversationKey();
    const c = { ...conv, senderId: 'ann' };
    const ct = await encryptText(key, 'سلام، this is private', c);
    expect(await decryptText(key, ct, c)).toBe('سلام، this is private');
    expect(ct).not.toContain('private');
    await expect(decryptText(key, ct, { ...c, senderId: 'ben' })).rejects.toThrow();
    await expect(decryptText(key, ct, { ...c, channelId: 'c2' })).rejects.toThrow();
    await expect(decryptText(key, ct, { ...c, epoch: 2 })).rejects.toThrow();
    const other = await newConversationKey();
    await expect(decryptText(other.key, ct, c)).rejects.toThrow();
  });

  it('use a fresh IV every time (the same text never looks the same)', async () => {
    const { key } = await newConversationKey();
    const c = { ...conv, senderId: 'ann' };
    expect(await encryptText(key, 'same', c)).not.toBe(await encryptText(key, 'same', c));
  });

  it('a changed byte is refused', async () => {
    const { key } = await newConversationKey();
    const c = { ...conv, senderId: 'ann' };
    const ct = await encryptText(key, 'hello', c);
    const [iv, body] = ct.split('.');
    const bytes = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0));
    bytes[0] ^= 1;
    const tampered = `${iv}.${btoa(String.fromCharCode(...bytes))}`;
    await expect(decryptText(key, tampered, c)).rejects.toThrow();
  });
});

describe('safety numbers', () => {
  it('are the same on both sides, 60 digits, and change when either key changes', async () => {
    const ann = await generateIdentity();
    const ben = await generateIdentity();
    const a = await safetyNumber({ id: 'ann', publicKey: ann.publicKey }, { id: 'ben', publicKey: ben.publicKey });
    const b = await safetyNumber({ id: 'ben', publicKey: ben.publicKey }, { id: 'ann', publicKey: ann.publicKey });
    expect(a).toBe(b);
    expect(a).toMatch(/^(\d{5} ){11}\d{5}$/);
    const ben2 = await generateIdentity();
    expect(await safetyNumber({ id: 'ann', publicKey: ann.publicKey }, { id: 'ben', publicKey: ben2.publicKey })).not.toBe(a);
  });

  it('fingerprints are short, stable and differ between keys', async () => {
    const a = await generateIdentity();
    const b = await generateIdentity();
    expect(await fingerprint(a.publicKey)).toBe(await fingerprint(a.publicKey));
    expect(await fingerprint(a.publicKey)).not.toBe(await fingerprint(b.publicKey));
    expect(await fingerprint(a.publicKey)).toMatch(/^[0-9a-f]{16}$/);
  });
});
